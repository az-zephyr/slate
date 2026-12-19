import { randomUUID } from 'node:crypto';
import {
  type CardColor,
  type CardCreateInput,
  type CardDetail,
  type CardOutput,
  type CardStatusChangeInput,
  type CardUpdateInput,
  type ChecklistItem,
  type ChecklistOp,
  cardColorLabels,
  checklistSchema,
  type DriverType,
  type Priority,
  type RoutingReason,
  type StatusChangeResult,
} from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { config } from '../config.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { bindAttachmentsToCard, collectStoragePathsForCard, unlinkStoragePaths } from './attachments.js';
import { getCardDetail } from './cards/queries.js';
import { stopRunningCardRuns } from './cards/runs.js';
import {
  appendEvent,
  assertAgentProjectAccess,
  buildCardSummary,
  type EventRow,
  getEffectiveCardDefaultAgent,
  iso,
  readCardRow,
  resolveMentionAgents,
  touchParticipant,
  validateCardDefaultAgent,
} from './cards/shared.js';
import { cleanupCardWorkspaceFiles } from './cards/workspace-cleanup.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

export {
  addComment,
  clearProcessing,
  listEvents,
  reportProcessing,
  requestCardClarify,
  retryCardAgent,
  stopCardAgent,
} from './cards/collaboration.js';
export { createCardDecision, dismissCardDecision, resolveCardDecision } from './cards/decisions.js';
export { addCardOutput, deleteCardOutput, getOutputLocalPath, previewOutputFile } from './cards/outputs.js';
export { getCardDetail, listCards } from './cards/queries.js';
export { appendCardRunSteps, listCardRuns, reconcileStaleRuns } from './cards/runs.js';

export async function createCard(
  pool: Pool,
  actor: RequestActor,
  input: CardCreateInput,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
): Promise<CardDetail> {
  assertAgentProjectAccess(actor, input.projectId);
  if (actor.kind === 'agent' && input.status === 'done') {
    throw new HttpError(403, 'Agents cannot create cards directly in done status; use todo, doing, or review');
  }

  const cardId = randomUUID();
  await transaction(pool, async client => {
    const project = (await client.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [input.projectId]))
      .rows[0];
    if (!project) throw new HttpError(404, 'Project not found');
    if (input.parentId) {
      const parent = (
        await client.query<{ project_id: string }>('SELECT project_id FROM cards WHERE id = $1', [input.parentId])
      ).rows[0];
      if (!parent) throw new HttpError(404, 'Parent card not found');
      if (parent.project_id !== input.projectId)
        throw new HttpError(400, 'Parent card must belong to the same project');
    }
    const cardDefaultAgentId = input.defaultAgentId ?? null;
    if (cardDefaultAgentId) {
      await validateCardDefaultAgent(client, input.projectId, cardDefaultAgentId);
    }

    const posRow = (
      await client.query<{ next_pos: number }>(
        `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM cards WHERE project_id = $1 AND status = $2 AND archived_at IS NULL`,
        [input.projectId, input.status],
      )
    ).rows[0]!;

    const cardColor = input.color ?? null;
    const completedAt = input.status === 'done' ? new Date() : null;
    await client.query(
      `INSERT INTO cards(id, project_id, parent_id, default_agent_id, title, body, status, priority, color, tags, checklist, outputs, position, created_by_kind, created_by_id, created_by_name, completed_at)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '[]', $12, $13, $14, $15, $16)`,
      [
        cardId,
        input.projectId,
        input.parentId ?? null,
        cardDefaultAgentId,
        input.title,
        input.body,
        input.status,
        input.priority,
        cardColor,
        JSON.stringify([...new Set(input.tags)]),
        JSON.stringify(input.checklist),
        posRow.next_pos,
        actor.kind,
        actor.id,
        actor.name,
        completedAt,
      ],
    );

    if (input.attachmentIds.length > 0) {
      await bindAttachmentsToCard(client, input.projectId, cardId, input.attachmentIds);
    }

    let mentionAgents: Array<{ id: string; name: string; driver: DriverType }> = [];
    let targetActorIds: string[] = [];
    let routingReason: RoutingReason = 'none';

    if (actor.kind === 'human') {
      mentionAgents = await resolveMentionAgents(client, input.projectId, input.mentions);
      if (mentionAgents.length > 0) {
        targetActorIds = mentionAgents.map(a => a.id);
        routingReason = 'mention';
      } else if (input.status === 'doing' && !input.skipDefaultAgent) {
        const defaultAgent = await getEffectiveCardDefaultAgent(client, input.projectId, cardDefaultAgentId);
        if (defaultAgent) {
          targetActorIds = [defaultAgent.id];
          routingReason = 'default_agent';
        }
      }
    } else {
      const resolvedMentions = await resolveMentionAgents(client, input.projectId, input.mentions);
      mentionAgents = resolvedMentions.filter(a => a.id !== actor.id);
      if (mentionAgents.length > 0) {
        targetActorIds = mentionAgents.map(a => a.id);
        routingReason = 'mention';
      }
      await touchParticipant(client, cardId, actor.id, `创建了任务卡片「${input.title}」`);
    }

    await appendEvent(
      client,
      input.projectId,
      cardId,
      actor,
      'card_created',
      {
        title: input.title,
        status: input.status,
        color: cardColor,
        defaultAgentId: cardDefaultAgentId,
        mentions: mentionAgents.map(a => a.id),
        mentionNames: mentionAgents.map(a => a.name),
        targetActorIds,
        routingReason,
      },
      publish,
    );
  });

  return getCardDetail(pool, actor, cardId, uploadsRoot);
}

function summarizeChanges(
  changedFields: string[],
  before: {
    title: string;
    body: string;
    priority: Priority;
    color: CardColor | null;
    tags: string[];
    checklist: ChecklistItem[];
    parentId: string | null;
    defaultAgentId: string | null;
  },
  after: {
    title: string;
    body: string;
    priority: Priority;
    color: CardColor | null;
    tags: string[];
    checklist: ChecklistItem[];
    parentId: string | null;
    defaultAgentId: string | null;
  },
  customSummary?: string,
  nextDefaultAgentName?: string | null,
) {
  if (customSummary?.trim()) return customSummary.trim();
  const parts: string[] = [];

  if (changedFields.includes('title')) {
    parts.push(`修改标题为「${after.title}」`);
  }
  if (changedFields.includes('priority')) {
    const pLabels: Record<Priority, string> = { high: '高优先', medium: '中优先', low: '低优先' };
    parts.push(`将优先级调整为「${pLabels[after.priority]}」`);
  }
  if (changedFields.includes('color')) {
    parts.push(after.color ? `将卡片颜色设为「${cardColorLabels[after.color]}」` : '清除了卡片颜色');
  }
  if (changedFields.includes('tags')) {
    const added = after.tags.filter(t => !before.tags.includes(t));
    const removed = before.tags.filter(t => !after.tags.includes(t));
    if (added.length) parts.push(`添加标签 ${added.map(t => `#${t}`).join(' ')}`);
    if (removed.length) parts.push(`移除标签 ${removed.map(t => `#${t}`).join(' ')}`);
  }
  if (changedFields.includes('checklist')) {
    const prevById = new Map(before.checklist.map(i => [i.id, i]));
    const nextById = new Map(after.checklist.map(i => [i.id, i]));
    const added = after.checklist.filter(i => !prevById.has(i.id));
    const removed = before.checklist.filter(i => !nextById.has(i.id));
    const checked = after.checklist.filter(i => prevById.get(i.id)?.done === false && i.done);
    const unchecked = after.checklist.filter(i => prevById.get(i.id)?.done === true && !i.done);

    if (checked.length === 1 && !added.length && !removed.length && !unchecked.length) {
      parts.push(`勾选完成「${checked[0]!.text}」`);
    } else if (unchecked.length === 1 && !added.length && !removed.length && !checked.length) {
      parts.push(`取消勾选「${unchecked[0]!.text}」`);
    } else if (added.length === 1 && !removed.length && !checked.length && !unchecked.length) {
      parts.push(`新增清单项「${added[0]!.text}」`);
    } else if (removed.length === 1 && !added.length && !checked.length && !unchecked.length) {
      parts.push(`移除清单项「${removed[0]!.text}」`);
    } else {
      const sub: string[] = [];
      if (checked.length) sub.push(`完成 ${checked.length} 项`);
      if (unchecked.length) sub.push(`取消完成 ${unchecked.length} 项`);
      if (added.length) sub.push(`新增 ${added.length} 项`);
      if (removed.length) sub.push(`移除 ${removed.length} 项`);
      parts.push(sub.length ? `更新任务清单（${sub.join('、')}）` : '更新了任务清单');
    }
  }
  if (changedFields.includes('body')) {
    parts.push(before.body.trim() ? '更新了任务正文' : '补充了任务正文');
  }
  if (changedFields.includes('parentId')) {
    parts.push(after.parentId ? '关联了父卡片' : '取消了父卡片关联');
  }
  if (changedFields.includes('defaultAgentId')) {
    parts.push(
      after.defaultAgentId
        ? `将卡片默认 Agent 设为「${nextDefaultAgentName ?? after.defaultAgentId.slice(0, 8)}」`
        : '将卡片默认 Agent 改为跟随项目默认',
    );
  }
  return parts.join('；') || '更新了卡片';
}

async function assertValidParentCard(client: Client, cardId: string, projectId: string, nextParentId: string) {
  let cursorId: string | null = nextParentId;
  const visited = new Set<string>([cardId]);
  let isImmediateParent = true;
  while (cursorId) {
    if (visited.has(cursorId)) throw new HttpError(400, 'Circular parent-child card relationship is not allowed');
    visited.add(cursorId);
    const ancestor: { project_id: string; parent_id: string | null } | undefined = (
      await client.query<{ project_id: string; parent_id: string | null }>(
        'SELECT project_id, parent_id FROM cards WHERE id = $1',
        [cursorId],
      )
    ).rows[0];
    if (isImmediateParent) {
      if (!ancestor) throw new HttpError(404, 'Parent card not found');
      if (ancestor.project_id !== projectId) throw new HttpError(400, 'Parent card must belong to the same project');
      isImmediateParent = false;
    } else if (!ancestor) {
      break;
    }
    cursorId = ancestor.parent_id;
  }
}

function applyChecklistOps(current: ChecklistItem[], ops: ChecklistOp[], actorName: string): ChecklistItem[] {
  const next: ChecklistItem[] = current.map(item => ({ ...item }));
  for (const op of ops) {
    if (op.op === 'add') {
      const id = op.id ?? `c-${randomUUID().slice(0, 8)}`;
      if (next.some(item => item.id === id)) {
        throw new HttpError(400, `Checklist item ID already exists: ${id}`, {
          existingIds: next.map(item => item.id),
          hint: 'Use a unique id, or omit id to let the server generate one',
        });
      }
      if (next.length >= 100) {
        throw new HttpError(400, 'Checklist supports at most 100 items');
      }
      next.push({ id, text: op.text, done: Boolean(op.done), updatedBy: actorName });
    } else if (op.op === 'update') {
      const target = next.find(item => item.id === op.id);
      if (!target) {
        throw new HttpError(400, `Checklist item not found: ${op.id}`, {
          availableChecklistIds: next.map(item => ({ id: item.id, text: item.text, done: item.done })),
          hint: 'Check availableChecklistIds for valid item IDs and retry',
        });
      }
      const textChanged = op.text !== undefined && op.text !== target.text;
      const doneChanged = op.done !== undefined && op.done !== target.done;
      if (textChanged) target.text = op.text!;
      if (doneChanged) target.done = op.done!;
      if (textChanged || doneChanged) target.updatedBy = actorName;
    } else {
      const idx = next.findIndex(item => item.id === op.id);
      if (idx === -1) {
        throw new HttpError(400, `Checklist item not found: ${op.id}`, {
          availableChecklistIds: next.map(item => ({ id: item.id, text: item.text, done: item.done })),
          hint: 'Check availableChecklistIds for valid item IDs and retry',
        });
      }
      next.splice(idx, 1);
    }
  }
  return checklistSchema.parse(next);
}

export async function updateCard(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardUpdateInput,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
): Promise<CardDetail> {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    const beforeSnapshot = {
      title: current.title,
      body: current.body,
      priority: current.priority,
      color: current.color ?? null,
      tags: JSON.parse(current.tags) as string[],
      checklist: JSON.parse(current.checklist) as ChecklistItem[],
      parentId: current.parent_id,
      defaultAgentId: current.default_agent_id ?? null,
    };

    if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      throw new HttpError(
        409,
        `Card version conflict: expected v${input.expectedVersion}, but latest is v${current.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: current.version,
          currentStatus: current.status,
          checklist: beforeSnapshot.checklist,
          hint: 'Card was modified concurrently (latest checklist is included in the error payload). Run slate read if you need the latest body or full card details.',
        },
      );
    }

    const nextTitle = input.title ?? beforeSnapshot.title;
    const nextBody = input.body ?? beforeSnapshot.body;
    const nextPriority = input.priority ?? beforeSnapshot.priority;
    const nextColor = input.color !== undefined ? input.color : beforeSnapshot.color;
    const nextTags = input.tags !== undefined ? [...new Set(input.tags)] : beforeSnapshot.tags;
    const nextChecklist =
      input.checklistOps !== undefined
        ? applyChecklistOps(beforeSnapshot.checklist, input.checklistOps, actor.name)
        : input.checklist !== undefined
          ? input.checklist
          : beforeSnapshot.checklist;
    const nextParentId = input.parentId !== undefined ? input.parentId : beforeSnapshot.parentId;
    const nextDefaultAgentId =
      input.defaultAgentId !== undefined ? input.defaultAgentId : beforeSnapshot.defaultAgentId;
    const nextPosition = input.position ?? current.position;

    if (nextParentId === cardId) throw new HttpError(400, 'A card cannot be its own parent');
    if (nextParentId && nextParentId !== beforeSnapshot.parentId) {
      await assertValidParentCard(client, cardId, current.project_id, nextParentId);
    }
    let nextDefaultAgentName: string | null = null;
    if (nextDefaultAgentId && nextDefaultAgentId !== beforeSnapshot.defaultAgentId) {
      const validated = await validateCardDefaultAgent(client, current.project_id, nextDefaultAgentId);
      nextDefaultAgentName = validated.name;
    }

    const afterSnapshot = {
      title: nextTitle,
      body: nextBody,
      priority: nextPriority,
      color: nextColor,
      tags: nextTags,
      checklist: nextChecklist,
      parentId: nextParentId,
      defaultAgentId: nextDefaultAgentId,
    };

    const changedFields: string[] = [];
    if (afterSnapshot.title !== beforeSnapshot.title) changedFields.push('title');
    if (afterSnapshot.body !== beforeSnapshot.body) changedFields.push('body');
    if (afterSnapshot.priority !== beforeSnapshot.priority) changedFields.push('priority');
    if (afterSnapshot.color !== beforeSnapshot.color) changedFields.push('color');
    if (JSON.stringify(afterSnapshot.tags) !== JSON.stringify(beforeSnapshot.tags)) changedFields.push('tags');
    if (JSON.stringify(afterSnapshot.checklist) !== JSON.stringify(beforeSnapshot.checklist))
      changedFields.push('checklist');
    if (afterSnapshot.parentId !== beforeSnapshot.parentId) changedFields.push('parentId');
    if (afterSnapshot.defaultAgentId !== beforeSnapshot.defaultAgentId) changedFields.push('defaultAgentId');

    const positionChanged = nextPosition !== current.position;
    if (changedFields.length === 0 && !positionChanged) {
      return;
    }

    const nextVersion = changedFields.length > 0 ? current.version + 1 : current.version;
    await client.query(
      `UPDATE cards SET
         title = $2, body = $3, priority = $4, color = $5, tags = $6, checklist = $7, parent_id = $8, default_agent_id = $9, position = $10,
         version = $11, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [
        cardId,
        nextTitle,
        nextBody,
        nextPriority,
        nextColor,
        JSON.stringify(nextTags),
        JSON.stringify(nextChecklist),
        nextParentId,
        nextDefaultAgentId,
        nextPosition,
        nextVersion,
      ],
    );

    if (changedFields.length > 0) {
      const revisionId = randomUUID();
      const summary = summarizeChanges(
        changedFields,
        beforeSnapshot,
        afterSnapshot,
        input.summary,
        nextDefaultAgentName,
      );
      await client.query(
        `INSERT INTO card_revisions(id, card_id, version, actor_kind, actor_id, actor_name, summary, before_snapshot, after_snapshot)
         VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          revisionId,
          cardId,
          nextVersion,
          actor.kind,
          actor.id,
          actor.name,
          summary,
          JSON.stringify(beforeSnapshot),
          JSON.stringify(afterSnapshot),
        ],
      );
      if (actor.kind === 'agent') await touchParticipant(client, cardId, actor.id, summary);
      await appendEvent(
        client,
        current.project_id,
        cardId,
        actor,
        'card_updated',
        { summary, changedFields, revisionId, version: nextVersion },
        publish,
      );
    } else {
      notifyAfterCommit(client, publish, {
        type: 'board_updated',
        projectId: current.project_id,
        cardId,
        reason: 'reordered',
      });
    }
  });

  return getCardDetail(pool, actor, cardId, uploadsRoot);
}

export async function changeCardStatus(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardStatusChangeInput,
  publish?: PublishNotification,
): Promise<StatusChangeResult> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    if (actor.kind === 'agent' && input.status === 'done') {
      throw new HttpError(403, 'Agents cannot mark cards as done directly; move to review for human confirmation');
    }

    if (actor.kind === 'agent' && current.status === 'done') {
      throw new HttpError(
        409,
        'Card is already done; use slate comment to add notes so a human can decide whether to reopen it',
        {
          currentStatus: 'done',
        },
      );
    }

    const outputs = JSON.parse(current.outputs) as CardOutput[];

    // Idempotent & self-aware conflict response when card is already in target status.
    if (current.status === input.status && input.position === undefined) {
      const lastStatusEv = (
        await client.query<EventRow>(
          `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
         FROM card_events WHERE card_id = $1 AND type = 'status_changed'
         ORDER BY server_seq DESC LIMIT 1`,
          [cardId],
        )
      ).rows[0];
      const lastData = lastStatusEv ? (JSON.parse(lastStatusEv.data) as Record<string, unknown>) : null;
      const lastBy = lastStatusEv?.actor_name ?? current.created_by_name;
      return {
        changed: false,
        card: await buildCardSummary(client, current),
        currentStatus: current.status,
        ...(lastStatusEv
          ? {
              lastStatusChange: {
                actorName: lastStatusEv.actor_name,
                at: iso(lastStatusEv.created_at),
                ...(typeof lastData?.note === 'string' && lastData.note ? { note: lastData.note } : {}),
              },
            }
          : {}),
        recentOutputs: outputs.slice(-5),
        hint: `卡片当前已处于 ${current.status} 状态（最近由「${lastBy}」变更）。如需添加额外说明或产物，请使用 slate comment 或 slate output。`,
      };
    }

    const statusChanged = current.status !== input.status;
    let nextPos = input.position;
    if (nextPos === undefined) {
      nextPos = (
        await client.query<{ next_pos: number }>(
          `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM cards WHERE project_id = $1 AND status = $2 AND archived_at IS NULL`,
          [current.project_id, input.status],
        )
      ).rows[0]!.next_pos;
    }

    if (!statusChanged && nextPos === current.position) {
      return {
        changed: false,
        card: await buildCardSummary(client, current),
        currentStatus: current.status,
      };
    }

    const completedAt =
      input.status === 'done' ? (statusChanged || !current.completed_at ? new Date() : current.completed_at) : null;
    const nextVersion = statusChanged ? current.version + 1 : current.version;
    await client.query(
      `UPDATE cards SET
         status = $2, position = $3, completed_at = $4, version = $5,
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [cardId, input.status, nextPos, completedAt, nextVersion],
    );

    if (actor.kind === 'agent' && statusChanged) {
      await touchParticipant(client, cardId, actor.id, input.note?.trim() || `将状态改为 ${input.status}`);
    }

    if (statusChanged) {
      let targetActorIds: string[] = [];
      let routingReason: RoutingReason = 'none';
      if (actor.kind === 'human' && current.status === 'todo' && input.status === 'doing') {
        const effectiveAgent = await getEffectiveCardDefaultAgent(
          client,
          current.project_id,
          current.default_agent_id ?? null,
        );
        if (effectiveAgent) {
          targetActorIds = [effectiveAgent.id];
          routingReason = 'default_agent';
        }
      }
      await appendEvent(
        client,
        current.project_id,
        cardId,
        actor,
        'status_changed',
        {
          fromStatus: current.status,
          toStatus: input.status,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
          targetActorIds,
          routingReason,
        },
        publish,
      );

      // Moving a card back to todo by human automatically stops any running agent on this card.
      if (actor.kind === 'human' && input.status === 'todo') {
        const runningAgents = (
          await client.query<{ agent_id: string; agent_name: string }>(
            `SELECT cp.agent_id, a.name AS agent_name
             FROM card_participants cp
             JOIN agents a ON a.id = cp.agent_id
             WHERE cp.card_id = $1
               AND cp.processing_until IS NOT NULL
               AND cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
            [cardId],
          )
        ).rows;
        for (const running of runningAgents) {
          await client.query(
            `UPDATE card_participants
             SET activity_text = '',
                 last_outcome = 'stopped',
                 last_outcome_event_id = COALESCE(processing_event_id, last_outcome_event_id),
                 last_outcome_summary = '卡片已移回待办，已自动停止',
                 processing_event_id = NULL,
                 processing_until = NULL,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
             WHERE card_id = $1 AND agent_id = $2`,
            [cardId, running.agent_id],
          );
          await stopRunningCardRuns(
            client,
            { cardId, agentId: running.agent_id, summary: '卡片已移回待办，已自动停止' },
            publish,
          );
          await appendEvent(
            client,
            current.project_id,
            cardId,
            actor,
            'agent_stop_requested',
            {
              agentId: running.agent_id,
              agentName: running.agent_name,
              targetActorIds: [running.agent_id],
              routingReason: 'stop',
              reason: 'moved_to_todo',
            },
            publish,
          );
          notifyAfterCommit(client, publish, {
            type: 'command',
            command: 'stop-agent',
            agentId: running.agent_id,
            cardId,
          });
        }
      }
    } else {
      notifyAfterCommit(client, publish, {
        type: 'board_updated',
        projectId: current.project_id,
        cardId,
        reason: 'reordered',
      });
    }

    const updatedRow = await readCardRow(client, cardId);
    return {
      changed: statusChanged,
      card: await buildCardSummary(client, updatedRow),
      currentStatus: updatedRow.status,
    };
  });
}

export async function archiveCard(
  pool: Pool,
  cardId: string,
  archived: boolean,
  publish?: PublishNotification,
  cleanupOptions?: { sandboxRoot?: string; localDir?: string },
) {
  let projectRootPath: string | null = null;
  let shouldCleanup = false;
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (Boolean(current.archived_at) === archived) return;
    await client.query(
      `UPDATE cards SET archived_at = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`,
      [cardId, archived ? new Date() : null],
    );
    if (archived) {
      shouldCleanup = true;
      const proj = (
        await client.query<{ root_path: string }>('SELECT root_path FROM projects WHERE id = $1', [current.project_id])
      ).rows[0];
      projectRootPath = proj?.root_path ?? null;
      const runningAgents = (
        await client.query<{ agent_id: string }>(
          `SELECT agent_id
           FROM card_participants
           WHERE card_id = $1
             AND processing_until IS NOT NULL
             AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
          [cardId],
        )
      ).rows;
      for (const running of runningAgents) {
        notifyAfterCommit(client, publish, {
          type: 'command',
          command: 'stop-agent',
          agentId: running.agent_id,
          cardId,
        });
      }
    }
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: archived ? 'archived' : 'unarchived',
    });
  });
  if (shouldCleanup) {
    await cleanupCardWorkspaceFiles({
      cardId,
      projectRootPath,
      sandboxRoot: cleanupOptions?.sandboxRoot ?? config.sandboxRoot,
      localDir: cleanupOptions?.localDir ?? config.localDir,
    }).catch(() => {});
  }
  return { ok: true as const };
}

export async function deleteCard(
  pool: Pool,
  cardId: string,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
  cleanupOptions?: { sandboxRoot?: string; localDir?: string },
) {
  let attachmentPaths: string[] = [];
  let projectRootPath: string | null = null;
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    const proj = (
      await client.query<{ root_path: string }>('SELECT root_path FROM projects WHERE id = $1', [current.project_id])
    ).rows[0];
    projectRootPath = proj?.root_path ?? null;
    const runningAgents = (
      await client.query<{ agent_id: string }>(
        `SELECT agent_id
         FROM card_participants
         WHERE card_id = $1
           AND processing_until IS NOT NULL
           AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
        [cardId],
      )
    ).rows;
    attachmentPaths = await collectStoragePathsForCard(client, cardId);
    await client.query('DELETE FROM cards WHERE id = $1', [cardId]);
    for (const running of runningAgents) {
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'stop-agent',
        agentId: running.agent_id,
        cardId,
      });
    }
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'deleted',
    });
  });
  if (attachmentPaths.length > 0) {
    await unlinkStoragePaths(uploadsRoot, attachmentPaths);
  }
  await cleanupCardWorkspaceFiles({
    cardId,
    projectRootPath,
    sandboxRoot: cleanupOptions?.sandboxRoot ?? config.sandboxRoot,
    localDir: cleanupOptions?.localDir ?? config.localDir,
  }).catch(() => {});
  return { ok: true as const };
}
