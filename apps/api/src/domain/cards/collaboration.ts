import type {
  CardClarifyInput,
  CardEvent,
  CardParticipantAddInput,
  CardStartInput,
  CommentCreateInput,
  DriverType,
  EventPage,
  ParticipantOutcome,
  ProcessingClearInput,
  ProcessingReportInput,
  RoutingReason,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { config } from '../../config.js';
import { type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { bindAttachmentsToComment, fetchAttachmentsByEventIds, validateCommentAttachments } from '../attachments.js';
import { notifyAfterCommit, type PublishNotification } from '../notifications.js';
import { finalizeCardRun, stopRunningCardRuns, upsertCardRunStart } from './runs.js';
import {
  appendEvent,
  assertAgentProjectAccess,
  assertCardParticipantCapacity,
  bodyPreview,
  decodeEvent,
  type EventRow,
  getCardDefaultAgent,
  getEffectiveCardDefaultAgent,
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
  uploadsRoot = config.uploadsDir,
): Promise<CardEvent> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    const uniqueAttachmentIds = await validateCommentAttachments(client, current.project_id, input.attachmentIds ?? []);

    let replyEvent: { id: string; actor_kind: 'human' | 'agent'; actor_id: string } | undefined;
    if (input.replyTo) {
      const seqMatch = /^#?([1-9]\d{0,17})$/.exec(input.replyTo.trim());
      replyEvent = seqMatch
        ? (
            await client.query<{ id: string; actor_kind: 'human' | 'agent'; actor_id: string }>(
              "SELECT id, actor_kind, actor_id FROM card_events WHERE card_id = $1 AND type = 'comment' AND server_seq = $2",
              [cardId, Number(seqMatch[1])],
            )
          ).rows[0]
        : (
            await client.query<{ id: string; actor_kind: 'human' | 'agent'; actor_id: string }>(
              'SELECT id, actor_kind, actor_id FROM card_events WHERE card_id = $1 AND id = $2',
              [cardId, input.replyTo],
            )
          ).rows[0];
      if (!replyEvent) throw new HttpError(400, 'Reply target event not found');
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
        const cardDefaultAgent = await getCardDefaultAgent(
          client,
          current.project_id,
          current.default_agent_id ?? null,
        );
        if (cardDefaultAgent) {
          targetActorIds = [cardDefaultAgent.id];
          routingReason = 'default_agent';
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
          } else {
            const projectDefaultAgent = await getProjectDefaultAgent(client, current.project_id);
            if (projectDefaultAgent) {
              targetActorIds = [projectDefaultAgent.id];
              routingReason = 'default_agent';
            }
          }
        }
      }
    } else {
      const resolvedMentions = await resolveMentionAgents(client, current.project_id, input.mentions);
      mentionAgents = resolvedMentions.filter(a => a.id !== actor.id);
      if (mentionAgents.length > 0) {
        targetActorIds = mentionAgents.map(a => a.id);
        routingReason = 'mention';
      }
      await assertCardParticipantCapacity(client, cardId, [actor.id, ...targetActorIds]);
      await touchParticipant(client, cardId, actor.id, bodyPreview(input.text || '添加了附件评论'));
    }

    if (actor.kind === 'human' && targetActorIds.length > 0) {
      await assertCardParticipantCapacity(client, cardId, targetActorIds);
    }

    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);

    const event = await appendEvent(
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
        ...(uniqueAttachmentIds.length > 0 ? { attachmentIds: uniqueAttachmentIds } : {}),
        ...(replyEvent ? { replyTo: replyEvent.id } : {}),
        ...(input.relatesTo ? { relatesTo: input.relatesTo } : {}),
      },
      publish,
    );

    if (uniqueAttachmentIds.length > 0) {
      event.attachments = await bindAttachmentsToComment(
        client,
        current.project_id,
        cardId,
        event.id,
        uniqueAttachmentIds,
        uploadsRoot,
      );
    }

    return event;
  });
}

export async function requestCardClarify(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardClarifyInput,
  publish?: PublishNotification,
): Promise<CardEvent> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (current.archived_at) {
      throw new HttpError(400, 'Archived cards cannot be clarified');
    }

    let targetAgent: { id: string; name: string; driver: DriverType } | null = null;
    let routingReason: RoutingReason = 'default_agent';
    if (input.agentId) {
      const resolved = await resolveMentionAgents(client, current.project_id, [input.agentId]);
      targetAgent = resolved[0] ?? null;
      if (!targetAgent) {
        throw new HttpError(400, 'Selected agent is not available for this project');
      }
      routingReason = 'mention';
    } else {
      targetAgent = await getEffectiveCardDefaultAgent(client, current.project_id, current.default_agent_id ?? null);
      if (!targetAgent) {
        throw new HttpError(400, 'No enabled agent is configured to clarify this card');
      }
    }

    await assertCardParticipantCapacity(client, cardId, [targetAgent.id]);

    const note = input.note?.trim() || '';

    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);

    return appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'card_clarify_requested',
      {
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        ...(note ? { note } : {}),
        targetActorIds: [targetAgent.id],
        routingReason,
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
    if (!agent) throw new HttpError(404, 'Agent not found');
    if (agent.project_id && agent.project_id !== current.project_id) {
      throw new HttpError(403, `Agent "${agent.name}" does not belong to this project`);
    }

    await client.query(
      `INSERT INTO card_participants(
         card_id, agent_id, activity_text, processing_event_id, processing_until,
         last_outcome, last_outcome_event_id, last_outcome_summary, updated_at
       )
       VALUES($1, $2, '', NULL, NULL, 'stopped', NULL, '已请求停止', strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
       ON CONFLICT(card_id, agent_id) DO UPDATE SET
         activity_text = '',
         processing_event_id = NULL,
         processing_until = NULL,
         last_outcome = 'stopped',
         last_outcome_event_id = COALESCE(card_participants.processing_event_id, card_participants.last_outcome_event_id),
         last_outcome_summary = '已请求停止',
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
      [cardId, agentId],
    );
    await stopRunningCardRuns(client, { cardId, agentId, summary: '已请求停止' }, publish);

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

export async function addCardParticipant(
  pool: Pool,
  cardId: string,
  input: CardParticipantAddInput,
  publish?: PublishNotification,
): Promise<{ added: boolean; agentId: string; agentName: string }> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (current.archived_at) {
      throw new HttpError(400, 'Archived cards cannot add collaborators');
    }
    if (current.status === 'done') {
      throw new HttpError(400, 'Completed cards cannot add collaborators');
    }

    const agent = (
      await client.query<{ id: string; name: string; project_id: string | null; enabled: number }>(
        'SELECT id, name, project_id, enabled FROM agents WHERE id = $1',
        [input.agentId],
      )
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Agent not found');
    if (agent.project_id && agent.project_id !== current.project_id) {
      throw new HttpError(403, `Agent "${agent.name}" does not belong to this project`);
    }
    if (!agent.enabled) {
      throw new HttpError(400, `Agent "${agent.name}" is disabled`);
    }

    const existing = (
      await client.query<{ agent_id: string }>(
        'SELECT agent_id FROM card_participants WHERE card_id = $1 AND agent_id = $2',
        [cardId, agent.id],
      )
    ).rows[0];

    await touchParticipant(client, cardId, agent.id);
    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'participant_added',
    });

    return {
      added: !existing,
      agentId: agent.id,
      agentName: agent.name,
    };
  });
}

export async function stopAllCardAgents(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  publish?: PublishNotification,
): Promise<{ stoppedAgentIds: string[]; events: CardEvent[] }> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    const activeRows = (
      await client.query<{ agent_id: string; agent_name: string }>(
        `SELECT cp.agent_id, a.name AS agent_name
         FROM card_participants cp
         JOIN agents a ON a.id = cp.agent_id
         WHERE cp.card_id = $1
           AND (
             (cp.processing_until IS NOT NULL AND cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
             OR EXISTS (
               SELECT 1 FROM card_agent_runs r
               WHERE r.card_id = cp.card_id AND r.agent_id = cp.agent_id AND r.status = 'running'
             )
           )
         ORDER BY cp.updated_at ASC`,
        [cardId],
      )
    ).rows;

    const stoppedAgentIds: string[] = [];
    const events: CardEvent[] = [];

    for (const row of activeRows) {
      await client.query(
        `UPDATE card_participants SET
           activity_text = '',
           processing_event_id = NULL,
           processing_until = NULL,
           last_outcome = 'stopped',
           last_outcome_event_id = COALESCE(processing_event_id, last_outcome_event_id),
           last_outcome_summary = '已请求停止',
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
         WHERE card_id = $1 AND agent_id = $2`,
        [cardId, row.agent_id],
      );
      await stopRunningCardRuns(client, { cardId, agentId: row.agent_id, summary: '已请求停止' }, publish);
      const event = await appendEvent(
        client,
        current.project_id,
        cardId,
        actor,
        'agent_stop_requested',
        { agentId: row.agent_id, agentName: row.agent_name, targetActorIds: [row.agent_id], routingReason: 'stop' },
        publish,
      );
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'stop-agent',
        agentId: row.agent_id,
        cardId,
      });
      stoppedAgentIds.push(row.agent_id);
      events.push(event);
    }

    return { stoppedAgentIds, events };
  });
}

export async function retryCardAgent(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  agentId: string,
  publish?: PublishNotification,
): Promise<CardEvent> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (current.archived_at) {
      throw new HttpError(400, 'Archived cards cannot retry agents');
    }
    if (current.status === 'done') {
      throw new HttpError(400, 'Completed cards cannot retry agents');
    }

    const agent = (
      await client.query<{ id: string; name: string; project_id: string | null; enabled: number }>(
        'SELECT id, name, project_id, enabled FROM agents WHERE id = $1',
        [agentId],
      )
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Agent not found');
    if (agent.project_id && agent.project_id !== current.project_id) {
      throw new HttpError(403, `Agent "${agent.name}" does not belong to this project`);
    }
    if (!agent.enabled) {
      throw new HttpError(400, `Agent "${agent.name}" is disabled`);
    }

    const participant = (
      await client.query<{
        processing_until: string | null;
        last_outcome: string | null;
        last_outcome_summary: string | null;
      }>(
        'SELECT processing_until, last_outcome, last_outcome_summary FROM card_participants WHERE card_id = $1 AND agent_id = $2',
        [cardId, agentId],
      )
    ).rows[0];

    const processingUntilMs = participant?.processing_until ? Date.parse(participant.processing_until) : Number.NaN;
    if (Number.isFinite(processingUntilMs) && processingUntilMs > Date.now()) {
      throw new HttpError(409, `Agent "${agent.name}" is already processing this card`);
    }

    await assertCardParticipantCapacity(client, cardId, [agent.id]);

    const previousOutcome = participant?.last_outcome || null;
    const previousSummary = participant?.last_outcome_summary || null;

    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);

    return appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'agent_retry_requested',
      {
        agentId: agent.id,
        agentName: agent.name,
        ...(previousOutcome ? { previousOutcome } : {}),
        ...(previousSummary ? { previousSummary } : {}),
        targetActorIds: [agent.id],
        routingReason: 'retry',
      },
      publish,
    );
  });
}

export async function startCardAgent(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardStartInput = {},
  publish?: PublishNotification,
): Promise<CardEvent> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    if (current.archived_at) {
      throw new HttpError(400, 'Archived cards cannot start agents');
    }
    if (current.status === 'done') {
      throw new HttpError(400, 'Completed cards cannot start agents');
    }

    let targets: Array<{ id: string; name: string; processingUntil: string | null }> = [];
    if (input.agentId) {
      const row = (
        await client.query<{
          id: string;
          name: string;
          project_id: string | null;
          enabled: number;
          processing_until: string | null;
        }>(
          `SELECT a.id, a.name, a.project_id, a.enabled, cp.processing_until
           FROM agents a
           LEFT JOIN card_participants cp ON cp.card_id = $2 AND cp.agent_id = a.id
           WHERE a.id = $1`,
          [input.agentId, cardId],
        )
      ).rows[0];
      if (!row) throw new HttpError(404, 'Agent not found');
      if (row.project_id && row.project_id !== current.project_id) {
        throw new HttpError(403, `Agent "${row.name}" does not belong to this project`);
      }
      if (!row.enabled) {
        throw new HttpError(400, `Agent "${row.name}" is disabled`);
      }
      targets = [{ id: row.id, name: row.name, processingUntil: row.processing_until }];
    } else {
      const participantRows = (
        await client.query<{ id: string; name: string; processing_until: string | null }>(
          `SELECT a.id, a.name, cp.processing_until
           FROM card_participants cp
           JOIN agents a ON a.id = cp.agent_id
           WHERE cp.card_id = $1
             AND a.enabled = 1
             AND (a.project_id IS NULL OR a.project_id = $2)
           ORDER BY cp.updated_at ASC, a.name ASC`,
          [cardId, current.project_id],
        )
      ).rows;

      if (participantRows.length > 0) {
        targets = participantRows.map(r => ({
          id: r.id,
          name: r.name,
          processingUntil: r.processing_until,
        }));
      } else {
        const effective = await getEffectiveCardDefaultAgent(
          client,
          current.project_id,
          current.default_agent_id ?? null,
        );
        if (!effective) {
          throw new HttpError(400, 'No default agent configured for this card or project');
        }
        targets = [{ id: effective.id, name: effective.name, processingUntil: null }];
      }
    }

    const nowMs = Date.now();
    const idleTargets = targets.filter(target => {
      const processingUntilMs = target.processingUntil ? Date.parse(target.processingUntil) : Number.NaN;
      return !(Number.isFinite(processingUntilMs) && processingUntilMs > nowMs);
    });
    if (idleTargets.length === 0) {
      const msg =
        targets.length === 1
          ? `Agent "${targets[0]!.name}" is already processing this card`
          : 'All collaborators are already processing this card';
      throw new HttpError(409, msg);
    }

    const targetActorIds = idleTargets.map(t => t.id);
    await assertCardParticipantCapacity(client, cardId, targetActorIds);

    await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
      cardId,
    ]);

    const note = input.note?.trim();
    const agentNames = idleTargets.map(t => t.name);
    return appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'agent_start_requested',
      {
        ...(idleTargets.length === 1 ? { agentId: idleTargets[0]!.id } : {}),
        agentName: agentNames.join('、'),
        ...(idleTargets.length > 1 ? { agentNames } : {}),
        ...(note ? { note } : {}),
        targetActorIds,
        routingReason: 'start',
      },
      publish,
    );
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
    await assertCardParticipantCapacity(client, cardId, [actor.id]);
    await client.query(
      `INSERT INTO card_participants(card_id, agent_id, activity_text, work_dir, branch, processing_event_id, processing_until, updated_at)
       VALUES($1, $2, $3, $4, $5, $6, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '+120 seconds'), strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
       ON CONFLICT(card_id, agent_id) DO UPDATE SET
         activity_text = CASE WHEN $3 <> '' THEN $3 ELSE card_participants.activity_text END,
         work_dir = COALESCE($4, card_participants.work_dir),
         branch = COALESCE($5, card_participants.branch),
         processing_event_id = COALESCE($6, card_participants.processing_event_id),
         processing_until = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '+120 seconds'),
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
      [cardId, actor.id, input.activityText, input.workDir ?? null, input.branch ?? null, input.eventId ?? null],
    );
    if (input.runId) {
      await upsertCardRunStart(
        client,
        {
          runId: input.runId,
          projectId: current.project_id,
          cardId,
          actor,
          eventId: input.eventId,
          workDir: input.workDir,
          branch: input.branch,
        },
        publish,
      );
    }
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
  input?: ProcessingClearInput,
  publish?: PublishNotification,
) {
  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    const existing = (
      await client.query<{
        processing_event_id: string | null;
      }>(`SELECT processing_event_id FROM card_participants WHERE card_id = $1 AND agent_id = $2`, [cardId, actor.id])
    ).rows[0];

    const resolvedEventId = input?.eventId ?? existing?.processing_event_id ?? null;
    let resolvedOutcome: ParticipantOutcome | null = input?.outcome ?? null;
    let resolvedSummary: string | null = input?.summary?.trim() || null;

    if (resolvedOutcome === 'completed' && resolvedEventId) {
      const triggerRow = (
        await client.query<{ server_seq: string; created_at: string }>(
          `SELECT server_seq, created_at FROM card_events WHERE id = $1 AND card_id = $2`,
          [resolvedEventId, cardId],
        )
      ).rows[0];
      if (triggerRow) {
        const agentWrite = await client.query<{ server_seq: string }>(
          `SELECT server_seq FROM card_events
           WHERE card_id = $1 AND actor_kind = 'agent' AND actor_id = $2 AND server_seq > $3
           LIMIT 1`,
          [cardId, actor.id, triggerRow.server_seq],
        );
        const decisionWrite =
          agentWrite.rowCount === 0
            ? await client.query<{ id: string }>(
                `SELECT id FROM card_decisions
                 WHERE card_id = $1 AND agent_id = $2 AND created_at >= $3
                 LIMIT 1`,
                [cardId, actor.id, triggerRow.created_at],
              )
            : null;
        if (agentWrite.rowCount === 0 && (decisionWrite?.rowCount ?? 0) === 0) {
          resolvedOutcome = 'no_write';
          resolvedSummary = resolvedSummary ?? '本轮执行已结束，但未向卡片写入任何更新';
        }
      }
    }

    if (resolvedOutcome !== null) {
      await client.query(
        `UPDATE card_participants
         SET activity_text = '',
             processing_event_id = NULL,
             processing_until = NULL,
             last_outcome = $3,
             last_outcome_event_id = $4,
             last_outcome_summary = $5,
             updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
         WHERE card_id = $1 AND agent_id = $2`,
        [cardId, actor.id, resolvedOutcome, resolvedEventId, resolvedSummary],
      );
    } else {
      await client.query(
        `UPDATE card_participants
         SET activity_text = '',
             processing_event_id = NULL,
             processing_until = NULL,
             updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
         WHERE card_id = $1 AND agent_id = $2`,
        [cardId, actor.id],
      );
    }
    await finalizeCardRun(
      client,
      {
        cardId,
        actor,
        runId: input?.runId,
        eventId: resolvedEventId,
        outcome: resolvedOutcome,
        summary: resolvedSummary,
      },
      publish,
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
  uploadsRoot = config.uploadsDir,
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
      `SELECT id, server_seq, project_id, card_id, type, actor_kind, actor_id, actor_name, data, created_at
     FROM card_events WHERE ${conditions.join(' AND ')} ORDER BY server_seq ASC LIMIT ${limitParam}`,
      params,
    )
  ).rows.map(decodeEvent);

  const page = rows.slice(0, options.limit);
  const commentEventIds = page.filter(ev => ev.type === 'comment').map(ev => ev.id);
  if (commentEventIds.length > 0) {
    const byEvent = await fetchAttachmentsByEventIds(pool, commentEventIds, uploadsRoot);
    for (const ev of page) {
      const list = byEvent.get(ev.id);
      if (list && list.length > 0) ev.attachments = list;
    }
  }

  return {
    events: page,
    nextCursor: page.at(-1)?.serverSeq ?? options.cursor,
    hasMore: rows.length > options.limit,
  };
}
