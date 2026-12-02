import type {
  CardEvent,
  CommentCreateInput,
  DriverType,
  EventPage,
  ProcessingReportInput,
  RoutingReason,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from '../notifications.js';
import {
  appendEvent,
  assertAgentProjectAccess,
  bodyPreview,
  decodeEvent,
  type EventRow,
  getProjectDefaultAgent,
  readCardRow,
  resolveMentionAgents,
  touchParticipant,
} from './shared.js';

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
      let replyAgentId: string | null = null;
      if (replyEvent?.actor_kind === 'agent') {
        const replyAgent = (
          await client.query<{ id: string; project_id: string | null; enabled: number }>(
            'SELECT id, project_id, enabled FROM agents WHERE id = $1',
            [replyEvent.actor_id],
          )
        ).rows[0];
        if (replyAgent?.enabled && (!replyAgent.project_id || replyAgent.project_id === current.project_id)) {
          replyAgentId = replyAgent.id;
        }
      }
      if (mentionAgents.length > 0) {
        const ids = new Set(mentionAgents.map(a => a.id));
        if (replyAgentId) ids.add(replyAgentId);
        targetActorIds = [...ids];
        routingReason = 'mention';
      } else if (replyEvent?.actor_kind === 'agent') {
        if (replyAgentId) {
          targetActorIds = [replyAgentId];
          routingReason = 'reply';
        }
      } else {
        const participants = (
          await client.query<{ agent_id: string }>(
            `SELECT cp.agent_id FROM card_participants cp JOIN agents a ON a.id = cp.agent_id
           WHERE cp.card_id = $1 AND a.enabled = 1 AND (a.project_id IS NULL OR a.project_id = $2)`,
            [cardId, current.project_id],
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
      await client.query<{ id: string; name: string; project_id: string | null }>(
        'SELECT id, name, project_id FROM agents WHERE id = $1',
        [agentId],
      )
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Agent 不存在');
    if (agent.project_id && agent.project_id !== current.project_id) {
      throw new HttpError(403, `Agent「${agent.name}」不属于当前项目`);
    }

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
