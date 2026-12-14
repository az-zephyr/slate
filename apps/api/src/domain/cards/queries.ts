import type {
  ActorResponseStatus,
  CardDetail,
  CardEvent,
  CardOutput,
  CardParentSummary,
  CardRevision,
  CardStatus,
  CardSummary,
  ChecklistItem,
  DriverType,
  EventTargetResponse,
  ParticipantOutcome,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { config } from '../../config.js';
import { type Pool, transaction } from '../../db/pool.js';
import { fetchAttachmentsByEventIds, fetchAttachmentsByOutputIds, fetchCardAttachments } from '../attachments.js';
import {
  assertAgentProjectAccess,
  buildCardSummaries,
  CARD_SELECT,
  type CardRow,
  DECISION_SELECT,
  type DecisionRow,
  decodeEvent,
  type EventRow,
  iso,
  mapDecision,
  readCardRow,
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
    const p = push(filters.agentId);
    conditions.push(
      `(c.default_agent_id = ${p} OR EXISTS(SELECT 1 FROM card_participants cp WHERE cp.card_id = c.id AND cp.agent_id = ${p}))`,
    );
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return transaction(
    pool,
    async client => {
      const { rows } = await client.query<CardRow>(
        `${CARD_SELECT} ${where} ORDER BY c.position ASC, c.updated_at DESC LIMIT 300`,
        params,
      );
      return buildCardSummaries(client, rows);
    },
    { readOnly: true },
  );
}

export async function getCardDetail(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  uploadsRoot = config.uploadsDir,
  options?: { includeRevisions?: boolean; eventLimit?: number },
): Promise<CardDetail> {
  const includeRevisions = options?.includeRevisions ?? true;
  const eventLimit = options?.eventLimit;
  return transaction(
    pool,
    async client => {
      const row = await readCardRow(client, cardId);
      assertAgentProjectAccess(actor, row.project_id);

      let parent: CardParentSummary | null = null;
      if (row.parent_id) {
        const parentRow = (
          await client.query<{ id: string; title: string; status: CardStatus }>(
            'SELECT id, title, status FROM cards WHERE id = $1',
            [row.parent_id],
          )
        ).rows[0];
        if (parentRow) {
          parent = { id: parentRow.id, title: parentRow.title, status: parentRow.status };
        }
      }

      const childRows = (
        await client.query<CardRow>(
          `${CARD_SELECT} WHERE c.parent_id = $1 AND c.archived_at IS NULL ORDER BY c.position ASC, c.created_at ASC`,
          [cardId],
        )
      ).rows;
      const [summary, ...children] = await buildCardSummaries(client, [row, ...childRows]);

      let totalEventCount: number | undefined;
      let rawEvents: EventRow[];
      if (eventLimit !== undefined) {
        const countRow = (
          await client.query<{ count: number }>('SELECT COUNT(*) AS count FROM card_events WHERE card_id = $1', [
            cardId,
          ])
        ).rows[0]!;
        totalEventCount = Number(countRow.count);
        rawEvents =
          eventLimit === 0
            ? []
            : (
                await client.query<EventRow>(
                  `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
                   FROM (
                     SELECT id, server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
                     FROM card_events
                     WHERE card_id = $1
                     ORDER BY server_seq DESC
                     LIMIT $2
                   ) AS recent
                   ORDER BY server_seq ASC`,
                  [cardId, eventLimit],
                )
              ).rows;
      } else {
        rawEvents = (
          await client.query<EventRow>(
            `SELECT id, CAST(server_seq AS TEXT) AS server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
             FROM card_events WHERE card_id = $1 ORDER BY server_seq ASC`,
            [cardId],
          )
        ).rows;
      }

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

        const participantStates = (
          await client.query<{
            agent_id: string;
            processing_event_id: string | null;
            processing: number;
            last_outcome: ParticipantOutcome | null;
            last_outcome_event_id: string | null;
            last_outcome_summary: string | null;
          }>(
            `SELECT agent_id, processing_event_id, last_outcome, last_outcome_event_id, last_outcome_summary,
                    (processing_until IS NOT NULL AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')) AS processing
             FROM card_participants
             WHERE card_id = $1`,
            [cardId],
          )
        ).rows;
        const stateByAgent = new Map(participantStates.map(p => [p.agent_id, p]));

        for (const { ev, seq, targets } of targetedEvents) {
          const responses: EventTargetResponse[] = targets.map(agentId => {
            const info = agentById.get(agentId);
            const pState = stateByAgent.get(agentId);
            const isProcessing =
              Boolean(pState?.processing) && (!pState?.processing_event_id || pState.processing_event_id === ev.id);
            const lastSeq = lastAgentEventSeq.get(agentId);
            const hasResponded = lastSeq !== undefined && lastSeq > seq;
            const matchedOutcome = pState?.last_outcome_event_id === ev.id ? pState.last_outcome : null;

            let status: ActorResponseStatus;
            let summary: string | undefined;
            if (isProcessing) {
              status = 'processing';
            } else if (matchedOutcome === 'failed' || matchedOutcome === 'stopped') {
              status = matchedOutcome;
              summary = pState?.last_outcome_summary ?? undefined;
            } else if (hasResponded) {
              status = 'responded';
            } else if (matchedOutcome === 'no_write') {
              status = 'no_write';
              summary = pState?.last_outcome_summary ?? undefined;
            } else {
              status = 'pending';
            }

            return {
              agentId,
              agentName: info?.name ?? agentId.slice(0, 8),
              driver: info?.driver,
              status,
              ...(summary ? { summary } : {}),
            };
          });
          ev.responses = responses;
        }
      }

      const revisions: CardRevision[] = includeRevisions
        ? (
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
          ).rows.map(r => ({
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
          }))
        : [];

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
      const attachments = await fetchCardAttachments(client, cardId, uploadsRoot);
      const commentEventIds = decoded.filter(ev => ev.type === 'comment').map(ev => ev.id);
      if (commentEventIds.length > 0) {
        const byEvent = await fetchAttachmentsByEventIds(client, commentEventIds, uploadsRoot);
        for (const ev of decoded) {
          const list = byEvent.get(ev.id);
          if (list && list.length > 0) ev.attachments = list;
        }
      }

      const rawOutputs = JSON.parse(row.outputs) as CardOutput[];
      const outputIdsWithAttachment = rawOutputs.filter(o => Boolean(o.attachmentId)).map(o => o.id);
      const outputAttachments =
        outputIdsWithAttachment.length > 0
          ? await fetchAttachmentsByOutputIds(client, cardId, outputIdsWithAttachment, uploadsRoot)
          : new Map();
      const outputs: CardOutput[] = rawOutputs.map(o => {
        const att = outputAttachments.get(o.id);
        return att ? { ...o, attachment: att } : o;
      });

      return {
        ...summary!,
        body: row.body,
        checklist: JSON.parse(row.checklist) as ChecklistItem[],
        outputs,
        attachments,
        decisions,
        parent,
        children,
        events: decoded,
        revisions,
        ...(totalEventCount !== undefined
          ? { totalEventCount, eventsTruncated: totalEventCount > decoded.length }
          : {}),
        ...(!includeRevisions ? { revisionsOmitted: true } : {}),
        createdByKind: row.created_by_kind,
        createdById: row.created_by_id,
        createdByName: row.created_by_name,
      };
    },
    { readOnly: true },
  );
}
