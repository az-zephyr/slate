import type {
  CardDetail,
  CardEvent,
  CardOutput,
  CardRevision,
  CardStatus,
  CardSummary,
  ChecklistItem,
  DriverType,
  EventTargetResponse,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { type Pool, transaction } from '../../db/pool.js';
import {
  assertAgentProjectAccess,
  CARD_SELECT,
  type CardRow,
  DECISION_SELECT,
  type DecisionRow,
  decodeEvent,
  type EventRow,
  fetchParticipantsByCards,
  iso,
  mapDecision,
  readCardRow,
  toSummary,
} from './shared.js';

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

      const decoded = rawEvents.map(decodeEvent);
      const lastAgentEventSeq = new Map<string, bigint>();
      const targetedEvents: Array<{ ev: CardEvent; seq: bigint; targets: string[] }> = [];
      const targetIds = new Set<string>();

      for (const ev of decoded) {
        const evSeq = BigInt(ev.serverSeq);
        if (ev.actorKind === 'agent') {
          const prev = lastAgentEventSeq.get(ev.actorId);
          if (prev === undefined || evSeq > prev) {
            lastAgentEventSeq.set(ev.actorId, evSeq);
          }
          continue;
        }
        const targets = Array.isArray(ev.data.targetActorIds) ? (ev.data.targetActorIds as string[]) : [];
        if (ev.actorKind === 'human' && targets.length > 0 && ev.type !== 'agent_stop_requested') {
          targetedEvents.push({ ev, seq: evSeq, targets });
          for (const id of targets) targetIds.add(id);
        }
      }

      if (targetIds.size > 0) {
        const targetIdList = [...targetIds];
        const placeholders = targetIdList.map((_, i) => `$${i + 1}`).join(', ');
        const agentRows = (
          await client.query<{ id: string; name: string; driver: DriverType }>(
            `SELECT id, name, driver FROM agents WHERE id IN (${placeholders})`,
            targetIdList,
          )
        ).rows;
        const agentById = new Map(agentRows.map(a => [a.id, a]));

        const activeLeases = (
          await client.query<{ agent_id: string; processing_event_id: string | null }>(
            `SELECT agent_id, processing_event_id FROM card_participants
         WHERE card_id = $1 AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
            [cardId],
          )
        ).rows;
        const leaseByAgent = new Map(activeLeases.map(l => [l.agent_id, l.processing_event_id]));

        for (const { ev, seq, targets } of targetedEvents) {
          const responses: EventTargetResponse[] = targets.map(agentId => {
            const info = agentById.get(agentId);
            const leaseEventId = leaseByAgent.get(agentId);
            const isProcessing = leaseByAgent.has(agentId) && (!leaseEventId || leaseEventId === ev.id);
            const lastSeq = lastAgentEventSeq.get(agentId);
            const hasResponded = lastSeq !== undefined && lastSeq > seq;
            return {
              agentId,
              agentName: info?.name ?? agentId.slice(0, 8),
              driver: info?.driver,
              status: isProcessing ? 'processing' : hasResponded ? 'responded' : 'pending',
            };
          });
          ev.responses = responses;
        }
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
          `${DECISION_SELECT}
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
