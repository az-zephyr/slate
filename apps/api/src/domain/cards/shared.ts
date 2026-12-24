import { randomUUID } from 'node:crypto';
import {
  CARD_MAX_PARTICIPANTS,
  type CardColor,
  type CardDecision,
  type CardEvent,
  type CardEventType,
  type CardOutput,
  type CardParticipant,
  type CardStatus,
  type CardSummary,
  type CardWallPlacements,
  type ChecklistItem,
  type DecisionOption,
  type DriverType,
  type ParticipantOutcome,
  type Priority,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import type { Client, Pool } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from '../notifications.js';

export type Queryable = Pool | Client;

export interface CardRow {
  id: string;
  project_id: string;
  project_name: string;
  parent_id: string | null;
  default_agent_id: string | null;
  title: string;
  body: string;
  status: CardStatus;
  priority: Priority;
  color: CardColor | null;
  tags: string;
  checklist: string;
  outputs: string;
  position: number;
  wall_placements: string;
  human_read_seq: number;
  version: number;
  created_by_kind: 'human' | 'agent';
  created_by_id: string;
  created_by_name: string;
  archived_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CardCounts {
  attachmentCount: number;
  commentCount: number;
  agentCommentCount: number;
  latestAgentCommentSeq: string | null;
  unreadAgentCommentCount: number;
  pendingDecisionCount: number;
}

export interface DecisionRow {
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

export interface ParticipantRow {
  card_id: string;
  agent_id: string;
  agent_name: string;
  driver: DriverType;
  activity_text: string;
  work_dir: string | null;
  branch: string | null;
  processing_event_id: string | null;
  last_outcome: ParticipantOutcome | null;
  last_outcome_event_id: string | null;
  last_outcome_summary: string | null;
  processing: number;
  updated_at: string;
}

export interface EventRow {
  id: string;
  server_seq: string | number | bigint;
  project_id: string;
  card_id: string;
  type: CardEventType;
  actor_kind: 'human' | 'agent';
  actor_id: string;
  actor_name: string;
  data: string;
  created_at: string;
}

export const CARD_SELECT = `
  SELECT c.*, p.name AS project_name
  FROM cards c
  JOIN projects p ON p.id = c.project_id
`;

export const DECISION_SELECT = `
  SELECT d.id, d.card_id, d.agent_id, a.name AS agent_name, a.driver,
         d.question, d.context, d.options, d.status,
         d.selected_option_id, d.selected_option_label, d.response_note,
         d.created_at, d.resolved_at
  FROM card_decisions d
  JOIN agents a ON a.id = d.agent_id
`;

export const iso = (value: string) => new Date(value).toISOString();

function stripMarkdown(input: string): string {
  return input
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, ' $1 ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*]+)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^\w_])_([^_]+)_(?!_)/g, '$1$2');
}

export function bodyPreview(body: string) {
  const clean = stripMarkdown(body).replace(/\s+/g, ' ').trim();
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

export function assertAgentProjectAccess(actor: RequestActor, projectId: string) {
  if (actor.kind === 'agent' && actor.projectId && actor.projectId !== projectId) {
    throw new HttpError(403, 'This agent does not have access to this project');
  }
}

export async function resolveMentionAgents(client: Client, projectId: string, mentions: string[]) {
  const unique = [...new Set(mentions)];
  if (!unique.length) return [];
  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    id: string;
    name: string;
    driver: DriverType;
    project_id: string | null;
    enabled: number;
  }>(`SELECT id, name, driver, project_id, enabled FROM agents WHERE id IN (${placeholders})`, unique);
  const byId = new Map(rows.map(row => [row.id, row]));
  const agents: Array<{ id: string; name: string; driver: DriverType }> = [];
  for (const agentId of unique) {
    const row = byId.get(agentId);
    if (!row) throw new HttpError(400, `Specified agent not found: ${agentId}`);
    if (row.project_id && row.project_id !== projectId)
      throw new HttpError(403, `Agent "${row.name}" does not belong to this project`);
    if (!row.enabled) throw new HttpError(400, `Agent "${row.name}" is disabled`);
    agents.push({ id: row.id, name: row.name, driver: row.driver });
  }
  return agents;
}

export async function validateCardDefaultAgent(client: Client, projectId: string, agentId: string) {
  const row = (
    await client.query<{ id: string; name: string; project_id: string | null }>(
      'SELECT id, name, project_id FROM agents WHERE id = $1',
      [agentId],
    )
  ).rows[0];
  if (!row) throw new HttpError(400, 'Specified card default agent not found');
  if (row.project_id && row.project_id !== projectId) {
    throw new HttpError(403, `Agent "${row.name}" does not belong to this project`);
  }
  return row;
}

export async function getCardDefaultAgent(client: Client, projectId: string, cardDefaultAgentId: string | null) {
  if (!cardDefaultAgentId) return null;
  const row = (
    await client.query<{ id: string; name: string; driver: DriverType }>(
      `SELECT id, name, driver
       FROM agents
       WHERE id = $1 AND enabled = 1 AND (project_id IS NULL OR project_id = $2)`,
      [cardDefaultAgentId, projectId],
    )
  ).rows[0];
  return row ?? null;
}

export async function getProjectDefaultAgent(client: Client, projectId: string) {
  const row = (
    await client.query<{ id: string; name: string; driver: DriverType }>(
      `SELECT a.id, a.name, a.driver
     FROM projects p JOIN agents a ON a.id = p.default_agent_id
     WHERE p.id = $1 AND a.enabled = 1 AND (a.project_id IS NULL OR a.project_id = p.id)`,
      [projectId],
    )
  ).rows[0];
  return row ?? null;
}

export async function getEffectiveCardDefaultAgent(
  client: Client,
  projectId: string,
  cardDefaultAgentId: string | null,
) {
  return (
    (await getCardDefaultAgent(client, projectId, cardDefaultAgentId)) ?? getProjectDefaultAgent(client, projectId)
  );
}

export async function appendEvent(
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
      `SELECT id, server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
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

export function decodeEvent(row: EventRow): CardEvent {
  return {
    id: row.id,
    serverSeq: String(row.server_seq),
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

const SQL_IN_CHUNK_SIZE = 500;

function chunkUniqueIds(ids: readonly string[], chunkSize = SQL_IN_CHUNK_SIZE): string[][] {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += chunkSize) {
    chunks.push(unique.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function fetchParticipantsByCards(
  db: Queryable,
  cardIds: string[],
): Promise<Map<string, CardParticipant[]>> {
  const map = new Map<string, CardParticipant[]>();
  for (const chunk of chunkUniqueIds(cardIds)) {
    const placeholders = chunk.map((_, i) => `$${i + 1}`).join(', ');
    const { rows } = await db.query<ParticipantRow>(
      `SELECT cp.card_id, cp.agent_id, a.name AS agent_name, a.driver, cp.activity_text,
         cp.work_dir, cp.branch, cp.processing_event_id,
         cp.last_outcome, cp.last_outcome_event_id, cp.last_outcome_summary, cp.updated_at,
         (cp.processing_until IS NOT NULL AND cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')) AS processing
       FROM card_participants cp
       JOIN agents a ON a.id = cp.agent_id
       WHERE cp.card_id IN (${placeholders})
       ORDER BY processing DESC, cp.updated_at DESC`,
      chunk,
    );
    for (const r of rows) {
      const list = map.get(r.card_id) ?? [];
      list.push({
        agentId: r.agent_id,
        agentName: r.agent_name,
        driver: r.driver,
        processing: !!r.processing,
        activityText: r.activity_text,
        workDir: r.work_dir,
        branch: r.branch,
        lastOutcome: r.last_outcome ?? null,
        lastOutcomeEventId: r.last_outcome_event_id ?? null,
        lastOutcomeSummary: r.last_outcome_summary ?? null,
        updatedAt: iso(r.updated_at),
      });
      map.set(r.card_id, list);
    }
  }
  return map;
}

export async function fetchCardCountsByCards(db: Queryable, cardIds: string[]): Promise<Map<string, CardCounts>> {
  const map = new Map<string, CardCounts>();
  for (const chunk of chunkUniqueIds(cardIds)) {
    const placeholders = chunk.map((_, i) => `$${i + 1}`).join(', ');
    const [attachmentRows, commentRows, decisionRows] = await Promise.all([
      db.query<{ card_id: string; count: number }>(
        `SELECT card_id, COUNT(*) AS count
         FROM card_attachments
         WHERE card_id IN (${placeholders}) AND output_id IS NULL
         GROUP BY card_id`,
        chunk,
      ),
      db.query<{
        card_id: string;
        count: number;
        agent_comment_count: number | null;
        latest_agent_comment_seq: number | string | null;
        unread_agent_comment_count: number | null;
      }>(
        `SELECT
           e.card_id,
           COUNT(*) AS count,
           SUM(CASE WHEN e.actor_kind = 'agent' THEN 1 ELSE 0 END) AS agent_comment_count,
           MAX(CASE WHEN e.actor_kind = 'agent' THEN e.server_seq ELSE NULL END) AS latest_agent_comment_seq,
           SUM(CASE WHEN e.actor_kind = 'agent' AND e.server_seq > c.human_read_seq THEN 1 ELSE 0 END) AS unread_agent_comment_count
         FROM card_events e
         JOIN cards c ON c.id = e.card_id
         WHERE e.card_id IN (${placeholders}) AND e.type = 'comment'
         GROUP BY e.card_id`,
        chunk,
      ),
      db.query<{ card_id: string; count: number }>(
        `SELECT card_id, COUNT(*) AS count
         FROM card_decisions
         WHERE card_id IN (${placeholders}) AND status = 'pending'
         GROUP BY card_id`,
        chunk,
      ),
    ]);

    for (const r of attachmentRows.rows) {
      const existing = map.get(r.card_id);
      const attachmentCount = Number(r.count ?? 0);
      if (existing) existing.attachmentCount = attachmentCount;
      else
        map.set(r.card_id, {
          attachmentCount,
          commentCount: 0,
          agentCommentCount: 0,
          latestAgentCommentSeq: null,
          unreadAgentCommentCount: 0,
          pendingDecisionCount: 0,
        });
    }
    for (const r of commentRows.rows) {
      const existing = map.get(r.card_id);
      const commentCount = Number(r.count ?? 0);
      const agentCommentCount = Number(r.agent_comment_count ?? 0);
      const unreadAgentCommentCount = Number(r.unread_agent_comment_count ?? 0);
      const latestAgentCommentSeq =
        r.latest_agent_comment_seq === null || r.latest_agent_comment_seq === undefined
          ? null
          : String(r.latest_agent_comment_seq);
      if (existing) {
        existing.commentCount = commentCount;
        existing.agentCommentCount = agentCommentCount;
        existing.latestAgentCommentSeq = latestAgentCommentSeq;
        existing.unreadAgentCommentCount = unreadAgentCommentCount;
      } else {
        map.set(r.card_id, {
          attachmentCount: 0,
          commentCount,
          agentCommentCount,
          latestAgentCommentSeq,
          unreadAgentCommentCount,
          pendingDecisionCount: 0,
        });
      }
    }
    for (const r of decisionRows.rows) {
      const existing = map.get(r.card_id);
      const pendingDecisionCount = Number(r.count ?? 0);
      if (existing) existing.pendingDecisionCount = pendingDecisionCount;
      else
        map.set(r.card_id, {
          attachmentCount: 0,
          commentCount: 0,
          agentCommentCount: 0,
          latestAgentCommentSeq: null,
          unreadAgentCommentCount: 0,
          pendingDecisionCount,
        });
    }
  }
  return map;
}

export function parseWallPlacements(raw: string | null | undefined): CardWallPlacements {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: CardWallPlacements = {};
    for (const view of ['open', 'done'] as const) {
      const entry = (parsed as Record<string, unknown>)[view];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const x = (entry as Record<string, unknown>).x;
      const y = (entry as Record<string, unknown>).y;
      if (
        typeof x === 'number' &&
        Number.isFinite(x) &&
        x >= 0 &&
        typeof y === 'number' &&
        Number.isFinite(y) &&
        y >= 0
      ) {
        result[view] = { x, y };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function toSummary(row: CardRow, participants: CardParticipant[], counts?: CardCounts): CardSummary {
  const checklist = JSON.parse(row.checklist) as ChecklistItem[];
  const outputs = JSON.parse(row.outputs) as CardOutput[];
  const tags = JSON.parse(row.tags) as string[];
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    parentId: row.parent_id,
    defaultAgentId: row.default_agent_id ?? null,
    title: row.title,
    bodyPreview: bodyPreview(row.body),
    status: row.status,
    priority: row.priority,
    color: row.color ?? null,
    tags,
    checklistTotal: checklist.length,
    checklistDone: checklist.filter(i => i.done).length,
    outputCount: outputs.length,
    attachmentCount: counts?.attachmentCount ?? 0,
    commentCount: counts?.commentCount ?? 0,
    agentCommentCount: counts?.agentCommentCount ?? 0,
    latestAgentCommentSeq: counts?.latestAgentCommentSeq ?? null,
    unreadAgentCommentCount: counts?.unreadAgentCommentCount ?? 0,
    pendingDecisionCount: counts?.pendingDecisionCount ?? 0,
    position: row.position,
    wallPlacements: parseWallPlacements(row.wall_placements),
    version: row.version,
    participants,
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function buildCardSummaries(db: Queryable, rows: CardRow[]): Promise<CardSummary[]> {
  if (!rows.length) return [];
  const cardIds = rows.map(row => row.id);
  const [participants, counts] = await Promise.all([
    fetchParticipantsByCards(db, cardIds),
    fetchCardCountsByCards(db, cardIds),
  ]);
  return rows.map(row => toSummary(row, participants.get(row.id) ?? [], counts.get(row.id)));
}

export async function buildCardSummary(db: Queryable, row: CardRow): Promise<CardSummary> {
  const [summary] = await buildCardSummaries(db, [row]);
  return summary!;
}

export function mapDecision(row: DecisionRow): CardDecision {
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

export async function readCardRow(db: Queryable, cardId: string): Promise<CardRow> {
  const row = (await db.query<CardRow>(`${CARD_SELECT} WHERE c.id = $1`, [cardId])).rows[0];
  if (!row) throw new HttpError(404, 'Card not found');
  return row;
}

export async function assertCardParticipantCapacity(
  client: Client,
  cardId: string,
  candidateAgentIds: readonly string[],
) {
  const uniqueCandidates = [...new Set(candidateAgentIds)];
  if (uniqueCandidates.length === 0) return;
  const { rows } = await client.query<{ agent_id: string }>(
    'SELECT agent_id FROM card_participants WHERE card_id = $1',
    [cardId],
  );
  const existing = new Set(rows.map(r => r.agent_id));
  let nextTotal = existing.size;
  for (const id of uniqueCandidates) {
    if (!existing.has(id)) nextTotal += 1;
  }
  if (nextTotal > CARD_MAX_PARTICIPANTS) {
    const remaining = Math.max(0, CARD_MAX_PARTICIPANTS - existing.size);
    throw new HttpError(
      400,
      remaining > 0
        ? `A card can have at most ${CARD_MAX_PARTICIPANTS} collaborating agents (${existing.size} already joined; at most ${remaining} more can be added)`
        : `A card can have at most ${CARD_MAX_PARTICIPANTS} collaborating agents (limit reached)`,
    );
  }
}

export async function touchParticipant(client: Client, cardId: string, agentId: string, activityText?: string) {
  await assertCardParticipantCapacity(client, cardId, [agentId]);
  await client.query(
    `INSERT INTO card_participants(card_id, agent_id, activity_text, updated_at)
     VALUES($1, $2, $3, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
     ON CONFLICT(card_id, agent_id) DO UPDATE SET
       activity_text = CASE WHEN $4 <> '' THEN $4 ELSE card_participants.activity_text END,
       updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
    [cardId, agentId, activityText ?? '', activityText ?? ''],
  );
}
