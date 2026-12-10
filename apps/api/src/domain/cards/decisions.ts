import { randomUUID } from 'node:crypto';
import type {
  CardDecision,
  CardDecisionCreateInput,
  CardDecisionResolveInput,
  CardEvent,
  DecisionOption,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from '../notifications.js';
import {
  appendEvent,
  assertAgentProjectAccess,
  DECISION_SELECT,
  type DecisionRow,
  mapDecision,
  readCardRow,
  touchParticipant,
} from './shared.js';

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

  const row = (await pool.query<DecisionRow>(`${DECISION_SELECT} WHERE d.id = $1`, [decisionId])).rows[0]!;
  return {
    ...mapDecision(row),
    hint: '已创建待确认决策并自动写入卡片评论，你的参与态已置为暂停；无需再调用 slate comment 重复提问，请结束本轮等待人确认。',
  };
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
      await client.query<DecisionRow>(`${DECISION_SELECT} WHERE d.id = $1 AND d.card_id = $2`, [decisionId, cardId])
    ).rows[0];
    if (!row) throw new HttpError(404, 'Pending decision not found');
    if (row.status !== 'pending') throw new HttpError(409, 'Decision has already been resolved');

    const options = JSON.parse(row.options || '[]') as DecisionOption[];
    let selectedOptionLabel: string | null = null;
    if (input.optionId) {
      const matched = options.find(o => o.id === input.optionId);
      if (!matched) throw new HttpError(400, 'Invalid decision option');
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

    let canWakeAgent = false;
    if (input.wakeAgent) {
      const targetAgent = (
        await client.query<{ project_id: string | null; enabled: number }>(
          'SELECT project_id, enabled FROM agents WHERE id = $1',
          [row.agent_id],
        )
      ).rows[0];
      canWakeAgent = Boolean(
        targetAgent?.enabled && (!targetAgent.project_id || targetAgent.project_id === current.project_id),
      );
    }

    const targetActorIds = canWakeAgent ? [row.agent_id] : [];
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

    const updated = (await client.query<DecisionRow>(`${DECISION_SELECT} WHERE d.id = $1`, [decisionId])).rows[0]!;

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
    const existing = (
      await client.query<{ status: 'pending' | 'resolved' | 'dismissed' }>(
        'SELECT status FROM card_decisions WHERE id = $1 AND card_id = $2',
        [decisionId, cardId],
      )
    ).rows[0];
    if (!existing) throw new HttpError(404, 'Pending decision not found');
    if (existing.status !== 'pending') throw new HttpError(409, 'Decision has already been resolved');

    await client.query(
      `UPDATE card_decisions
       SET status = 'dismissed',
           resolved_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1 AND card_id = $2 AND status = 'pending'`,
      [decisionId, cardId],
    );
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      cardId,
      reason: 'decision_dismissed',
    });
  });
  return { ok: true as const };
}
