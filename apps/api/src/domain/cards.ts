import { randomUUID } from 'node:crypto';
import type {
  CardCreateInput,
  CardDetail,
  CardOutput,
  CardStatusChangeInput,
  CardUpdateInput,
  ChecklistItem,
  DriverType,
  Priority,
  RoutingReason,
  StatusChangeResult,
} from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { getCardDetail } from './cards/queries.js';
import {
  appendEvent,
  assertAgentProjectAccess,
  type EventRow,
  fetchParticipantsByCards,
  getProjectDefaultAgent,
  iso,
  readCardRow,
  resolveMentionAgents,
  toSummary,
  touchParticipant,
} from './cards/shared.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

export { addComment, clearProcessing, listEvents, reportProcessing, stopCardAgent } from './cards/collaboration.js';
export { createCardDecision, dismissCardDecision, resolveCardDecision } from './cards/decisions.js';
export { addCardOutput, previewOutputFile } from './cards/outputs.js';
export { getCardDetail, listCards } from './cards/queries.js';

export async function createCard(
  pool: Pool,
  actor: RequestActor,
  input: CardCreateInput,
  publish?: PublishNotification,
): Promise<CardDetail> {
  assertAgentProjectAccess(actor, input.projectId);
  if (actor.kind === 'agent' && input.status === 'done') {
    throw new HttpError(403, 'Agent 不能直接创建为已完成状态，请创建为 todo / doing / review');
  }

  const cardId = randomUUID();
  await transaction(pool, async client => {
    const project = (await client.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [input.projectId]))
      .rows[0];
    if (!project) throw new HttpError(404, '项目不存在');
    if (input.parentId) {
      const parent = (
        await client.query<{ project_id: string }>('SELECT project_id FROM cards WHERE id = $1', [input.parentId])
      ).rows[0];
      if (!parent) throw new HttpError(404, '父卡片不存在');
      if (parent.project_id !== input.projectId) throw new HttpError(400, '父卡片必须属于同一项目');
    }

    const posRow = (
      await client.query<{ next_pos: number }>(
        `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM cards WHERE project_id = $1 AND status = $2 AND archived_at IS NULL`,
        [input.projectId, input.status],
      )
    ).rows[0]!;

    const completedAt = input.status === 'done' ? new Date() : null;
    await client.query(
      `INSERT INTO cards(id, project_id, parent_id, title, body, status, priority, tags, checklist, outputs, position, created_by_kind, created_by_id, created_by_name, completed_at)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, '[]', $10, $11, $12, $13, $14)`,
      [
        cardId,
        input.projectId,
        input.parentId ?? null,
        input.title,
        input.body,
        input.status,
        input.priority,
        JSON.stringify([...new Set(input.tags)]),
        JSON.stringify(input.checklist),
        posRow.next_pos,
        actor.kind,
        actor.id,
        actor.name,
        completedAt,
      ],
    );

    let mentionAgents: Array<{ id: string; name: string; driver: DriverType }> = [];
    let targetActorIds: string[] = [];
    let routingReason: RoutingReason = 'none';

    if (actor.kind === 'human') {
      mentionAgents = await resolveMentionAgents(client, input.projectId, input.mentions);
      if (mentionAgents.length > 0) {
        targetActorIds = mentionAgents.map(a => a.id);
        routingReason = 'mention';
      } else if (!input.skipDefaultAgent) {
        const defaultAgent = await getProjectDefaultAgent(client, input.projectId);
        if (defaultAgent) {
          targetActorIds = [defaultAgent.id];
          routingReason = 'default_agent';
        }
      }
    } else {
      await touchParticipant(client, cardId, actor.id, 'idle', `创建了任务卡片「${input.title}」`);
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
        mentions: mentionAgents.map(a => a.id),
        mentionNames: mentionAgents.map(a => a.name),
        targetActorIds,
        routingReason,
      },
      publish,
    );
  });

  return getCardDetail(pool, actor, cardId);
}

function summarizeChanges(
  changedFields: string[],
  before: {
    title: string;
    body: string;
    priority: Priority;
    tags: string[];
    checklist: ChecklistItem[];
    parentId: string | null;
  },
  after: {
    title: string;
    body: string;
    priority: Priority;
    tags: string[];
    checklist: ChecklistItem[];
    parentId: string | null;
  },
  customSummary?: string,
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
  return parts.join('；') || '更新了卡片';
}

async function assertValidParentCard(client: Client, cardId: string, projectId: string, nextParentId: string) {
  let cursorId: string | null = nextParentId;
  const visited = new Set<string>([cardId]);
  let isImmediateParent = true;
  while (cursorId) {
    if (visited.has(cursorId)) throw new HttpError(400, '不能形成循环父子卡片关系');
    visited.add(cursorId);
    const ancestor: { project_id: string; parent_id: string | null } | undefined = (
      await client.query<{ project_id: string; parent_id: string | null }>(
        'SELECT project_id, parent_id FROM cards WHERE id = $1',
        [cursorId],
      )
    ).rows[0];
    if (isImmediateParent) {
      if (!ancestor) throw new HttpError(404, '父卡片不存在');
      if (ancestor.project_id !== projectId) throw new HttpError(400, '父卡片必须属于同一项目');
      isImmediateParent = false;
    } else if (!ancestor) {
      break;
    }
    cursorId = ancestor.parent_id;
  }
}

export async function updateCard(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardUpdateInput,
  publish?: PublishNotification,
): Promise<CardDetail> {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    const beforeSnapshot = {
      title: current.title,
      body: current.body,
      priority: current.priority,
      tags: JSON.parse(current.tags) as string[],
      checklist: JSON.parse(current.checklist) as ChecklistItem[],
      parentId: current.parent_id,
    };

    const nextTitle = input.title ?? beforeSnapshot.title;
    const nextBody = input.body ?? beforeSnapshot.body;
    const nextPriority = input.priority ?? beforeSnapshot.priority;
    const nextTags = input.tags !== undefined ? [...new Set(input.tags)] : beforeSnapshot.tags;
    const nextChecklist = input.checklist !== undefined ? input.checklist : beforeSnapshot.checklist;
    const nextParentId = input.parentId !== undefined ? input.parentId : beforeSnapshot.parentId;
    const nextPosition = input.position ?? current.position;

    if (nextParentId === cardId) throw new HttpError(400, '不能将卡片设为自己的父卡片');
    if (nextParentId && nextParentId !== beforeSnapshot.parentId) {
      await assertValidParentCard(client, cardId, current.project_id, nextParentId);
    }

    const afterSnapshot = {
      title: nextTitle,
      body: nextBody,
      priority: nextPriority,
      tags: nextTags,
      checklist: nextChecklist,
      parentId: nextParentId,
    };

    const changedFields: string[] = [];
    if (afterSnapshot.title !== beforeSnapshot.title) changedFields.push('title');
    if (afterSnapshot.body !== beforeSnapshot.body) changedFields.push('body');
    if (afterSnapshot.priority !== beforeSnapshot.priority) changedFields.push('priority');
    if (JSON.stringify(afterSnapshot.tags) !== JSON.stringify(beforeSnapshot.tags)) changedFields.push('tags');
    if (JSON.stringify(afterSnapshot.checklist) !== JSON.stringify(beforeSnapshot.checklist))
      changedFields.push('checklist');
    if (afterSnapshot.parentId !== beforeSnapshot.parentId) changedFields.push('parentId');

    const positionChanged = nextPosition !== current.position;
    if (changedFields.length === 0 && !positionChanged) {
      return;
    }

    const nextVersion = changedFields.length > 0 ? current.version + 1 : current.version;
    await client.query(
      `UPDATE cards SET
         title = $2, body = $3, priority = $4, tags = $5, checklist = $6, parent_id = $7, position = $8,
         version = $9, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [
        cardId,
        nextTitle,
        nextBody,
        nextPriority,
        JSON.stringify(nextTags),
        JSON.stringify(nextChecklist),
        nextParentId,
        nextPosition,
        nextVersion,
      ],
    );

    if (changedFields.length > 0) {
      const revisionId = randomUUID();
      const summary = summarizeChanges(changedFields, beforeSnapshot, afterSnapshot, input.summary);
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
      if (actor.kind === 'agent') await touchParticipant(client, cardId, actor.id, undefined, summary);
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

  return getCardDetail(pool, actor, cardId);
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
      throw new HttpError(403, 'Agent 不能直接将卡片标记为已完成，请先推进至 review（待验收）由人确认');
    }

    if (actor.kind === 'agent' && current.status === 'done') {
      throw new HttpError(409, '卡片已完成；如需补充信息请使用 slate comment，由人决定是否重新打开', {
        currentStatus: 'done',
      });
    }

    const outputs = JSON.parse(current.outputs) as CardOutput[];
    const participantsMap = await fetchParticipantsByCards(client, [cardId]);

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
        card: toSummary(current, participantsMap.get(cardId) ?? []),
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
        card: toSummary(current, participantsMap.get(cardId) ?? []),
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
      const state = input.status === 'doing' ? 'running' : 'idle';
      await touchParticipant(client, cardId, actor.id, state, input.note?.trim() || `将状态改为 ${input.status}`);
    }

    if (statusChanged) {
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
          targetActorIds: [],
          routingReason: 'none',
        },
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

    const updatedRow = await readCardRow(client, cardId);
    const updatedParticipants = await fetchParticipantsByCards(client, [cardId]);
    return {
      changed: statusChanged,
      card: toSummary(updatedRow, updatedParticipants.get(cardId) ?? []),
      currentStatus: updatedRow.status,
    };
  });
}

export async function archiveCard(pool: Pool, cardId: string, archived: boolean, publish?: PublishNotification) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (Boolean(current.archived_at) === archived) return;
    await client.query(
      `UPDATE cards SET archived_at = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`,
      [cardId, archived ? new Date() : null],
    );
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: archived ? 'archived' : 'unarchived',
    });
  });
  return { ok: true as const };
}

export async function deleteCard(pool: Pool, cardId: string, publish?: PublishNotification) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    await client.query('DELETE FROM cards WHERE id = $1', [cardId]);
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'deleted',
    });
  });
  return { ok: true as const };
}
