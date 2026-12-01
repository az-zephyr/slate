import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  CardCreateInput,
  CardDecision,
  CardDecisionCreateInput,
  CardDecisionResolveInput,
  CardDetail,
  CardEvent,
  CardEventType,
  CardOutput,
  CardOutputInput,
  CardParticipant,
  CardRevision,
  CardStatus,
  CardStatusChangeInput,
  CardSummary,
  CardUpdateInput,
  ChecklistItem,
  CommentCreateInput,
  DecisionOption,
  DriverType,
  EventPage,
  EventTargetResponse,
  OutputPreview,
  Priority,
  ProcessingReportInput,
  RoutingReason,
  StatusChangeResult,
} from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

type Queryable = Pool | Client;

interface CardRow {
  id: string;
  project_id: string;
  project_name: string;
  parent_id: string | null;
  title: string;
  body: string;
  status: CardStatus;
  priority: Priority;
  tags: string;
  checklist: string;
  outputs: string;
  position: number;
  version: number;
  created_by_kind: 'human' | 'agent';
  created_by_id: string;
  created_by_name: string;
  archived_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  comment_count: number;
  pending_decision_count: number;
}

interface DecisionRow {
  id: string;
  card_id: string;
  agent_id: string;
  agent_name: string;
  driver: DriverType;
  question: string;
  context: string | null;
  options: string;
  status: 'pending' | 'resolved' | 'dismissed';
  selected_option_id: string | null;
  selected_option_label: string | null;
  response_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

interface ParticipantRow {
  card_id: string;
  agent_id: string;
  agent_name: string;
  driver: DriverType;
  state: 'idle' | 'running' | 'paused';
  activity_text: string;
  work_dir: string | null;
  branch: string | null;
  processing_event_id: string | null;
  processing: number;
  updated_at: string;
}

interface EventRow {
  id: string;
  server_seq: string;
  project_id: string;
  card_id: string;
  type: CardEventType;
  actor_kind: 'human' | 'agent';
  actor_id: string;
  actor_name: string;
  data: string;
  created_at: string;
}

const iso = (value: string) => new Date(value).toISOString();

function bodyPreview(body: string) {
  const clean = body.replace(/\s+/g, ' ').trim();
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

function assertAgentProjectAccess(actor: RequestActor, projectId: string) {
  if (actor.kind === 'agent' && actor.projectId && actor.projectId !== projectId) {
    throw new HttpError(403, '该 Agent 无权访问此项目');
  }
}

async function resolveMentionAgents(client: Client, projectId: string, mentions: string[]) {
  const unique = [...new Set(mentions)];
  if (!unique.length) return [];
  const agents: Array<{ id: string; name: string; driver: DriverType }> = [];
  for (const agentId of unique) {
    const row = (
      await client.query<{ id: string; name: string; driver: DriverType; project_id: string | null }>(
        'SELECT id, name, driver, project_id FROM agents WHERE id = $1',
        [agentId],
      )
    ).rows[0];
    if (!row) throw new HttpError(400, `指定的 Agent 不存在：${agentId}`);
    if (row.project_id && row.project_id !== projectId) throw new HttpError(403, `Agent「${row.name}」不属于当前项目`);
    agents.push({ id: row.id, name: row.name, driver: row.driver });
  }
  return agents;
}

async function getProjectDefaultAgent(client: Client, projectId: string) {
  const row = (
    await client.query<{ id: string; name: string; driver: DriverType }>(
      `SELECT a.id, a.name, a.driver
     FROM projects p JOIN agents a ON a.id = p.default_agent_id
     WHERE p.id = $1 AND a.enabled = 1`,
      [projectId],
    )
  ).rows[0];
  return row ?? null;
}

async function appendEvent(
  client: Client,
  projectId: string,
  cardId: string,
  actor: RequestActor,
  type: CardEventType,
  data: Record<string, unknown>,
  publish?: PublishNotification,
): Promise<CardEvent> {
  const seqRow = (
    await client.query<{ value: string }>(
      `UPDATE event_counter SET value = value + 1 WHERE id = 1 RETURNING CAST(value AS TEXT) AS value`,
    )
  ).rows[0]!;
  const id = randomUUID();
  await client.query(
    `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [seqRow.value, id, projectId, cardId, type, actor.kind, actor.id, actor.name, JSON.stringify(data)],
  );
  const created = (
    await client.query<EventRow>(
      `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
     FROM card_events WHERE id = $1`,
      [id],
    )
  ).rows[0]!;

  const targetActorIds = Array.isArray(data.targetActorIds) ? (data.targetActorIds as string[]) : [];
  notifyAfterCommit(client, publish, {
    type: 'wake',
    projectId,
    cardId,
    eventId: id,
    serverSeq: seqRow.value,
    eventType: type,
    targetActorIds,
  });
  notifyAfterCommit(client, publish, { type: 'board_updated', projectId, cardId, reason: type });
  return decodeEvent(created);
}

function decodeEvent(row: EventRow): CardEvent {
  return {
    id: row.id,
    serverSeq: row.server_seq,
    projectId: row.project_id,
    cardId: row.card_id,
    type: row.type,
    actorKind: row.actor_kind,
    actorId: row.actor_id,
    actorName: row.actor_name,
    data: JSON.parse(row.data) as Record<string, unknown>,
    createdAt: iso(row.created_at),
  };
}

async function fetchParticipantsByCards(db: Queryable, cardIds: string[]): Promise<Map<string, CardParticipant[]>> {
  const map = new Map<string, CardParticipant[]>();
  if (!cardIds.length) return map;
  const placeholders = cardIds.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await db.query<ParticipantRow>(
    `SELECT cp.card_id, cp.agent_id, a.name AS agent_name, a.driver, cp.state, cp.activity_text,
       cp.work_dir, cp.branch, cp.processing_event_id, cp.updated_at,
       (cp.processing_until IS NOT NULL AND cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')) AS processing
     FROM card_participants cp
     JOIN agents a ON a.id = cp.agent_id
     WHERE cp.card_id IN (${placeholders})
     ORDER BY processing DESC, cp.updated_at DESC`,
    cardIds,
  );
  for (const r of rows) {
    const list = map.get(r.card_id) ?? [];
    list.push({
      agentId: r.agent_id,
      agentName: r.agent_name,
      driver: r.driver,
      state: r.state,
      processing: !!r.processing,
      activityText: r.activity_text,
      workDir: r.work_dir,
      branch: r.branch,
      updatedAt: iso(r.updated_at),
    });
    map.set(r.card_id, list);
  }
  return map;
}

function toSummary(row: CardRow, participants: CardParticipant[]): CardSummary {
  const checklist = JSON.parse(row.checklist) as ChecklistItem[];
  const outputs = JSON.parse(row.outputs) as CardOutput[];
  const tags = JSON.parse(row.tags) as string[];
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    parentId: row.parent_id,
    title: row.title,
    bodyPreview: bodyPreview(row.body),
    status: row.status,
    priority: row.priority,
    tags,
    checklistTotal: checklist.length,
    checklistDone: checklist.filter(i => i.done).length,
    outputCount: outputs.length,
    commentCount: Number(row.comment_count ?? 0),
    pendingDecisionCount: Number(row.pending_decision_count ?? 0),
    position: row.position,
    version: row.version,
    participants,
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const CARD_SELECT = `
  SELECT c.*, p.name AS project_name,
    (SELECT COUNT(*) FROM card_events e WHERE e.card_id = c.id AND e.type = 'comment') AS comment_count,
    (SELECT COUNT(*) FROM card_decisions cd WHERE cd.card_id = c.id AND cd.status = 'pending') AS pending_decision_count
  FROM cards c
  JOIN projects p ON p.id = c.project_id
`;

function mapDecision(row: DecisionRow): CardDecision {
  return {
    id: row.id,
    cardId: row.card_id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    driver: row.driver,
    question: row.question,
    context: row.context,
    options: JSON.parse(row.options || '[]') as DecisionOption[],
    status: row.status,
    selectedOptionId: row.selected_option_id,
    selectedOptionLabel: row.selected_option_label,
    responseNote: row.response_note,
    createdAt: iso(row.created_at),
    resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
  };
}

async function readCardRow(db: Queryable, cardId: string): Promise<CardRow> {
  const row = (await db.query<CardRow>(`${CARD_SELECT} WHERE c.id = $1`, [cardId])).rows[0];
  if (!row) throw new HttpError(404, '卡片不存在');
  return row;
}

export async function listCards(
  pool: Pool,
  actor: RequestActor,
  filters: {
    projectId?: string;
    status?: CardStatus;
    search?: string;
    tag?: string;
    agentId?: string;
    parentId?: string;
    includeArchived?: boolean;
  } = {},
): Promise<CardSummary[]> {
  const projectId = filters.projectId ?? (actor.kind === 'agent' ? (actor.projectId ?? undefined) : undefined);
  if (projectId) assertAgentProjectAccess(actor, projectId);

  const conditions: string[] = [];
  const params: unknown[] = [];
  const push = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (projectId) conditions.push(`c.project_id = ${push(projectId)}`);
  if (filters.status) conditions.push(`c.status = ${push(filters.status)}`);
  if (filters.parentId) conditions.push(`c.parent_id = ${push(filters.parentId)}`);
  if (!filters.includeArchived) conditions.push('c.archived_at IS NULL');
  if (filters.search?.trim()) {
    const kw = `%${filters.search.trim().toLowerCase()}%`;
    const p = push(kw);
    conditions.push(`(LOWER(c.title) LIKE ${p} OR LOWER(c.body) LIKE ${p} OR LOWER(c.tags) LIKE ${p})`);
  }
  if (filters.tag?.trim()) {
    conditions.push(`EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value = ${push(filters.tag.trim())})`);
  }
  if (filters.agentId) {
    conditions.push(
      `EXISTS(SELECT 1 FROM card_participants cp WHERE cp.card_id = c.id AND cp.agent_id = ${push(filters.agentId)})`,
    );
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await pool.query<CardRow>(
    `${CARD_SELECT} ${where} ORDER BY c.position ASC, c.updated_at DESC LIMIT 300`,
    params,
  );
  const participants = await fetchParticipantsByCards(
    pool,
    rows.map(r => r.id),
  );
  return rows.map(row => toSummary(row, participants.get(row.id) ?? []));
}

export async function getCardDetail(pool: Pool, actor: RequestActor, cardId: string): Promise<CardDetail> {
  return transaction(
    pool,
    async client => {
      const row = await readCardRow(client, cardId);
      assertAgentProjectAccess(actor, row.project_id);

      const participantsMap = await fetchParticipantsByCards(client, [cardId]);
      const participants = participantsMap.get(cardId) ?? [];

      const childRows = (
        await client.query<CardRow>(
          `${CARD_SELECT} WHERE c.parent_id = $1 AND c.archived_at IS NULL ORDER BY c.position ASC, c.created_at ASC`,
          [cardId],
        )
      ).rows;
      const childParticipants = await fetchParticipantsByCards(
        client,
        childRows.map(c => c.id),
      );
      const children = childRows.map(c => toSummary(c, childParticipants.get(c.id) ?? []));

      const rawEvents = (
        await client.query<EventRow>(
          `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
       FROM card_events WHERE card_id = $1 ORDER BY server_seq ASC`,
          [cardId],
        )
      ).rows;

      const agentRows = (
        await client.query<{ id: string; name: string; driver: DriverType }>('SELECT id, name, driver FROM agents')
      ).rows;
      const agentById = new Map(agentRows.map(a => [a.id, a]));

      const activeLeases = (
        await client.query<{ agent_id: string; processing_event_id: string | null }>(
          `SELECT agent_id, processing_event_id FROM card_participants
       WHERE card_id = $1 AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
          [cardId],
        )
      ).rows;

      const decoded = rawEvents.map(decodeEvent);
      for (const ev of decoded) {
        const targets = Array.isArray(ev.data.targetActorIds) ? (ev.data.targetActorIds as string[]) : [];
        if (ev.actorKind !== 'human' || !targets.length || ev.type === 'agent_stop_requested') continue;
        const evSeq = BigInt(ev.serverSeq);
        const responses: EventTargetResponse[] = targets.map(agentId => {
          const info = agentById.get(agentId);
          const isProcessing = activeLeases.some(
            l => l.agent_id === agentId && (!l.processing_event_id || l.processing_event_id === ev.id),
          );
          const hasResponded = decoded.some(
            other => other.actorKind === 'agent' && other.actorId === agentId && BigInt(other.serverSeq) > evSeq,
          );
          return {
            agentId,
            agentName: info?.name ?? agentId.slice(0, 8),
            driver: info?.driver,
            status: isProcessing ? 'processing' : hasResponded ? 'responded' : 'pending',
          };
        });
        ev.responses = responses;
      }

      const revisionRows = (
        await client.query<{
          id: string;
          card_id: string;
          version: number;
          actor_kind: 'human' | 'agent';
          actor_id: string;
          actor_name: string;
          summary: string;
          before_snapshot: string;
          after_snapshot: string;
          created_at: string;
        }>(`SELECT * FROM card_revisions WHERE card_id = $1 ORDER BY version DESC LIMIT 50`, [cardId])
      ).rows;

      const revisions: CardRevision[] = revisionRows.map(r => ({
        id: r.id,
        cardId: r.card_id,
        version: r.version,
        actorKind: r.actor_kind,
        actorId: r.actor_id,
        actorName: r.actor_name,
        summary: r.summary,
        beforeSnapshot: JSON.parse(r.before_snapshot) as Record<string, unknown>,
        afterSnapshot: JSON.parse(r.after_snapshot) as Record<string, unknown>,
        createdAt: iso(r.created_at),
      }));

      const decisionRows = (
        await client.query<DecisionRow>(
          `SELECT d.id, d.card_id, d.agent_id, a.name AS agent_name, a.driver,
              d.question, d.context, d.options, d.status,
              d.selected_option_id, d.selected_option_label, d.response_note,
              d.created_at, d.resolved_at
       FROM card_decisions d
       JOIN agents a ON a.id = d.agent_id
       WHERE d.card_id = $1
       ORDER BY CASE WHEN d.status = 'pending' THEN 0 ELSE 1 END ASC, d.created_at DESC
       LIMIT 30`,
          [cardId],
        )
      ).rows;
      const decisions = decisionRows.map(mapDecision);

      return {
        ...toSummary(row, participants),
        body: row.body,
        checklist: JSON.parse(row.checklist) as ChecklistItem[],
        outputs: JSON.parse(row.outputs) as CardOutput[],
        decisions,
        children,
        events: decoded,
        revisions,
        createdByKind: row.created_by_kind,
        createdById: row.created_by_id,
        createdByName: row.created_by_name,
      };
    },
    { readOnly: true },
  );
}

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

async function touchParticipant(
  client: Client,
  cardId: string,
  agentId: string,
  state?: 'idle' | 'running' | 'paused',
  activityText?: string,
) {
  await client.query(
    `INSERT INTO card_participants(card_id, agent_id, state, activity_text, updated_at)
     VALUES($1, $2, $3, $4, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
     ON CONFLICT(card_id, agent_id) DO UPDATE SET
       state = COALESCE($5, card_participants.state),
       activity_text = CASE WHEN $6 <> '' THEN $6 ELSE card_participants.activity_text END,
       updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
    [cardId, agentId, state ?? 'idle', activityText ?? '', state ?? null, activityText ?? ''],
  );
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
    if (nextParentId) {
      const parent = (
        await client.query<{ project_id: string }>('SELECT project_id FROM cards WHERE id = $1', [nextParentId])
      ).rows[0];
      if (!parent || parent.project_id !== current.project_id) throw new HttpError(400, '父卡片无效或不属于同一项目');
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

    let nextPos = input.position;
    if (nextPos === undefined) {
      nextPos = (
        await client.query<{ next_pos: number }>(
          `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM cards WHERE project_id = $1 AND status = $2 AND archived_at IS NULL`,
          [current.project_id, input.status],
        )
      ).rows[0]!.next_pos;
    }

    const completedAt = input.status === 'done' ? new Date() : null;
    const nextVersion = current.version + 1;
    await client.query(
      `UPDATE cards SET
         status = $2, position = $3, completed_at = $4, version = $5,
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [cardId, input.status, nextPos, completedAt, nextVersion],
    );

    if (actor.kind === 'agent') {
      const state = input.status === 'doing' ? 'running' : 'idle';
      await touchParticipant(client, cardId, actor.id, state, input.note?.trim() || `将状态改为 ${input.status}`);
    }

    if (current.status !== input.status) {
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
      changed: current.status !== input.status,
      card: toSummary(updatedRow, updatedParticipants.get(cardId) ?? []),
      currentStatus: updatedRow.status,
    };
  });
}

export async function addCardOutput(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardOutputInput,
  publish?: PublishNotification,
): Promise<{ output: CardOutput; card: CardDetail }> {
  const output: CardOutput = {
    id: randomUUID(),
    ...input,
    actorKind: actor.kind,
    actorId: actor.id,
    actorName: actor.name,
    ...(actor.kind === 'agent' ? { driver: actor.driver } : {}),
    createdAt: new Date().toISOString(),
  };

  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);
    const outputs = JSON.parse(current.outputs) as CardOutput[];
    outputs.push(output);
    await client.query(
      `UPDATE cards SET outputs = $2, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [cardId, JSON.stringify(outputs)],
    );
    if (actor.kind === 'agent') {
      await touchParticipant(client, cardId, actor.id, undefined, `添加了产出：${output.label}`);
    }
    await appendEvent(client, current.project_id, cardId, actor, 'output_added', { output }, publish);
  });

  return { output, card: await getCardDetail(pool, actor, cardId) };
}

export async function createCardDecision(
  pool: Pool,
  actor: Extract<RequestActor, { kind: 'agent' }>,
  cardId: string,
  input: CardDecisionCreateInput,
  publish?: PublishNotification,
): Promise<CardDecision> {
  const decisionId = randomUUID();
  const options: DecisionOption[] = (input.options ?? []).map(o => ({
    id: o.id,
    label: o.label,
    ...(o.description ? { description: o.description } : {}),
    recommended: Boolean(o.recommended),
  }));

  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    await client.query(
      `INSERT INTO card_decisions(id, project_id, card_id, agent_id, question, context, options, status)
       VALUES($1, $2, $3, $4, $5, $6, $7, 'pending')`,
      [
        decisionId,
        current.project_id,
        cardId,
        actor.id,
        input.question,
        input.context ?? null,
        JSON.stringify(options),
      ],
    );

    await touchParticipant(client, cardId, actor.id, 'paused', '等待你确认决策');

    const lines = [`【待你确认】${input.question}`];
    if (input.context) lines.push(input.context);
    if (options.length > 0) {
      lines.push(
        options
          .map(o => `- ${o.label}${o.recommended ? '（推荐）' : ''}${o.description ? `：${o.description}` : ''}`)
          .join('\n'),
      );
    }

    await appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'comment',
      { text: lines.join('\n'), decisionId, targetActorIds: [], routingReason: 'none' },
      publish,
    );
  });

  const row = (
    await pool.query<DecisionRow>(
      `SELECT d.id, d.card_id, d.agent_id, a.name AS agent_name, a.driver,
            d.question, d.context, d.options, d.status,
            d.selected_option_id, d.selected_option_label, d.response_note,
            d.created_at, d.resolved_at
     FROM card_decisions d JOIN agents a ON a.id = d.agent_id
     WHERE d.id = $1`,
      [decisionId],
    )
  ).rows[0]!;
  return mapDecision(row);
}

export async function resolveCardDecision(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  decisionId: string,
  input: CardDecisionResolveInput,
  publish?: PublishNotification,
): Promise<{ decision: CardDecision; event: CardEvent }> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    const row = (
      await client.query<DecisionRow>(
        `SELECT d.id, d.card_id, d.agent_id, a.name AS agent_name, a.driver,
              d.question, d.context, d.options, d.status,
              d.selected_option_id, d.selected_option_label, d.response_note,
              d.created_at, d.resolved_at
       FROM card_decisions d JOIN agents a ON a.id = d.agent_id
       WHERE d.id = $1 AND d.card_id = $2`,
        [decisionId, cardId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, '待确认决策不存在');
    if (row.status !== 'pending') throw new HttpError(409, '该决策已处理');

    const options = JSON.parse(row.options || '[]') as DecisionOption[];
    let selectedOptionLabel: string | null = null;
    if (input.optionId) {
      const matched = options.find(o => o.id === input.optionId);
      if (!matched) throw new HttpError(400, '所选选项无效');
      selectedOptionLabel = matched.label;
    }

    const note = input.note?.trim() || null;
    await client.query(
      `UPDATE card_decisions
       SET status = 'resolved',
           selected_option_id = $2,
           selected_option_label = $3,
           response_note = $4,
           resolved_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [decisionId, input.optionId ?? null, selectedOptionLabel, note],
    );

    const commentParts: string[] = [];
    if (selectedOptionLabel) commentParts.push(`【已拍板：${selectedOptionLabel}】`);
    else commentParts.push('【已回复确认】');
    if (note) commentParts.push(note);

    const targetActorIds = input.wakeAgent ? [row.agent_id] : [];
    const event = await appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'comment',
      {
        text: commentParts.join(' '),
        decisionId,
        selectedOptionId: input.optionId ?? null,
        selectedOptionLabel,
        mentions: targetActorIds,
        mentionNames: targetActorIds.length ? [row.agent_name] : [],
        targetActorIds,
        routingReason: targetActorIds.length ? 'reply' : 'none',
      },
      publish,
    );

    const updated = (
      await client.query<DecisionRow>(
        `SELECT d.id, d.card_id, d.agent_id, a.name AS agent_name, a.driver,
              d.question, d.context, d.options, d.status,
              d.selected_option_id, d.selected_option_label, d.response_note,
              d.created_at, d.resolved_at
       FROM card_decisions d JOIN agents a ON a.id = d.agent_id
       WHERE d.id = $1`,
        [decisionId],
      )
    ).rows[0]!;

    return { decision: mapDecision(updated), event };
  });
}

export async function dismissCardDecision(
  pool: Pool,
  cardId: string,
  decisionId: string,
  publish?: PublishNotification,
): Promise<{ ok: true }> {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    const res = await client.query(
      `UPDATE card_decisions
       SET status = 'dismissed',
           resolved_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1 AND card_id = $2 AND status = 'pending'`,
      [decisionId, cardId],
    );
    if (!res.rowCount) throw new HttpError(404, '待确认决策不存在或已处理');
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'decision_dismissed',
    });
  });
  return { ok: true as const };
}

export async function archiveCard(pool: Pool, cardId: string, archived: boolean, publish?: PublishNotification) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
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

export async function addComment(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CommentCreateInput,
  publish?: PublishNotification,
): Promise<CardEvent> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    let replyEvent: { id: string; actor_kind: 'human' | 'agent'; actor_id: string } | undefined;
    if (input.replyTo) {
      replyEvent = (
        await client.query<{ id: string; actor_kind: 'human' | 'agent'; actor_id: string }>(
          'SELECT id, actor_kind, actor_id FROM card_events WHERE card_id = $1 AND id = $2',
          [cardId, input.replyTo],
        )
      ).rows[0];
      if (!replyEvent) throw new HttpError(400, '回复的目标事件不存在');
    }

    let mentionAgents: Array<{ id: string; name: string; driver: DriverType }> = [];
    let targetActorIds: string[] = [];
    let routingReason: RoutingReason = 'none';

    if (actor.kind === 'human') {
      mentionAgents = await resolveMentionAgents(client, current.project_id, input.mentions);
      if (mentionAgents.length > 0) {
        const ids = new Set(mentionAgents.map(a => a.id));
        if (replyEvent?.actor_kind === 'agent') ids.add(replyEvent.actor_id);
        targetActorIds = [...ids];
        routingReason = 'mention';
      } else if (replyEvent?.actor_kind === 'agent') {
        targetActorIds = [replyEvent.actor_id];
        routingReason = 'reply';
      } else {
        const participants = (
          await client.query<{ agent_id: string }>(
            `SELECT cp.agent_id FROM card_participants cp JOIN agents a ON a.id = cp.agent_id
           WHERE cp.card_id = $1 AND a.enabled = 1`,
            [cardId],
          )
        ).rows;
        if (participants.length === 1) {
          targetActorIds = [participants[0]!.agent_id];
          routingReason = 'sole_participant';
        } else if (participants.length === 0) {
          const defaultAgent = await getProjectDefaultAgent(client, current.project_id);
          if (defaultAgent) {
            targetActorIds = [defaultAgent.id];
            routingReason = 'default_agent';
          }
        }
      }
    } else {
      await touchParticipant(client, cardId, actor.id, undefined, bodyPreview(input.text));
    }

    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);

    return appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'comment',
      {
        text: input.text,
        mentions: mentionAgents.map(a => a.id),
        mentionNames: mentionAgents.map(a => a.name),
        targetActorIds,
        routingReason,
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        ...(input.relatesTo ? { relatesTo: input.relatesTo } : {}),
      },
      publish,
    );
  });
}

export async function stopCardAgent(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  agentId: string,
  publish?: PublishNotification,
) {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    const agent = (
      await client.query<{ id: string; name: string }>('SELECT id, name FROM agents WHERE id = $1', [agentId])
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Agent 不存在');

    await client.query(
      `INSERT INTO card_participants(card_id, agent_id, state, activity_text, processing_event_id, processing_until, updated_at)
       VALUES($1, $2, 'paused', '已请求停止', NULL, NULL, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
       ON CONFLICT(card_id, agent_id) DO UPDATE SET
         state = 'paused', activity_text = '已请求停止', processing_event_id = NULL, processing_until = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
      [cardId, agentId],
    );

    const event = await appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'agent_stop_requested',
      { agentId, agentName: agent.name, targetActorIds: [agentId], routingReason: 'stop' },
      publish,
    );
    notifyAfterCommit(client, publish, { type: 'command', command: 'stop-agent', agentId, cardId });
    return event;
  });
}

export async function reportProcessing(
  pool: Pool,
  actor: Extract<RequestActor, { kind: 'agent' }>,
  cardId: string,
  input: ProcessingReportInput,
  publish?: PublishNotification,
) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);
    await client.query(
      `INSERT INTO card_participants(card_id, agent_id, state, activity_text, work_dir, branch, processing_event_id, processing_until, updated_at)
       VALUES($1, $2, 'running', $3, $4, $5, $6, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '+120 seconds'), strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
       ON CONFLICT(card_id, agent_id) DO UPDATE SET
         state = 'running',
         activity_text = CASE WHEN $3 <> '' THEN $3 ELSE card_participants.activity_text END,
         work_dir = COALESCE($4, card_participants.work_dir),
         branch = COALESCE($5, card_participants.branch),
         processing_event_id = COALESCE($6, card_participants.processing_event_id),
         processing_until = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '+120 seconds'),
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
      [cardId, actor.id, input.activityText, input.workDir ?? null, input.branch ?? null, input.eventId ?? null],
    );
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'processing',
    });
  });
  return { ok: true as const };
}

export async function clearProcessing(
  pool: Pool,
  actor: Extract<RequestActor, { kind: 'agent' }>,
  cardId: string,
  publish?: PublishNotification,
) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);
    await client.query(
      `UPDATE card_participants
       SET state = CASE WHEN state = 'paused' THEN 'paused' ELSE 'idle' END,
           activity_text = CASE WHEN state = 'paused' THEN activity_text ELSE '' END,
           processing_event_id = NULL,
           processing_until = NULL,
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE card_id = $1 AND agent_id = $2`,
      [cardId, actor.id],
    );
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'processing_clear',
    });
  });
  return { ok: true as const };
}

export async function listEvents(
  pool: Pool,
  actor: RequestActor,
  options: { cursor: string; limit: number; projectId?: string; cardId?: string },
): Promise<EventPage> {
  const projectId = options.projectId ?? (actor.kind === 'agent' ? (actor.projectId ?? undefined) : undefined);
  if (projectId) assertAgentProjectAccess(actor, projectId);

  const conditions = ['server_seq > $1'];
  const params: unknown[] = [BigInt(options.cursor)];
  const push = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };
  if (projectId) conditions.push(`project_id = ${push(projectId)}`);
  if (options.cardId) conditions.push(`card_id = ${push(options.cardId)}`);
  const limitParam = push(options.limit + 1);

  const rows = (
    await pool.query<EventRow>(
      `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
     FROM card_events WHERE ${conditions.join(' AND ')} ORDER BY server_seq ASC LIMIT ${limitParam}`,
      params,
    )
  ).rows.map(decodeEvent);

  const page = rows.slice(0, options.limit);
  return {
    events: page,
    nextCursor: page.at(-1)?.serverSeq ?? options.cursor,
    hasMore: rows.length > options.limit,
  };
}

export async function previewOutputFile(
  pool: Pool,
  cardId: string,
  outputId: string,
  sandboxRoot: string,
): Promise<OutputPreview> {
  const row = await readCardRow(pool, cardId);
  const outputs = JSON.parse(row.outputs) as CardOutput[];
  const output = outputs.find(o => o.id === outputId);
  if (!output) throw new HttpError(404, '产出记录不存在');
  if (!output.path) throw new HttpError(400, '该产出没有关联本地文件路径');

  const proj = (
    await pool.query<{ root_path: string }>('SELECT root_path FROM projects WHERE id = $1', [row.project_id])
  ).rows[0];
  const allowedRoots: string[] = [];
  for (const candidate of [proj?.root_path, sandboxRoot]) {
    if (!candidate?.trim()) continue;
    try {
      allowedRoots.push(await realpath(path.resolve(candidate)));
    } catch {
      /* directory may not exist yet */
    }
  }

  const baseDir = proj?.root_path?.trim() ? path.resolve(proj.root_path) : path.resolve(sandboxRoot);
  const rawPath = path.isAbsolute(output.path) ? output.path : path.resolve(baseDir, output.path);
  let actualPath: string;
  try {
    actualPath = await realpath(rawPath);
  } catch {
    throw new HttpError(404, `找不到本地文件：${output.path}`);
  }

  const inAllowed = allowedRoots.some(root => actualPath === root || actualPath.startsWith(root + path.sep));
  if (!inAllowed) throw new HttpError(403, '仅允许预览项目工作目录或沙箱目录内的产出文件');

  const info = await stat(actualPath);
  if (!info.isFile()) throw new HttpError(400, '目标路径不是普通文件');

  const MAX_BYTES = 64 * 1024;
  const buf = await readFile(actualPath);
  const truncated = buf.byteLength > MAX_BYTES;
  const content = (truncated ? buf.subarray(0, MAX_BYTES) : buf).toString('utf8');
  return { outputId: output.id, label: output.label, path: output.path, content, truncated };
}
