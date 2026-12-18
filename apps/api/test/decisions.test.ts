import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

describe('Card Decisions & Mention Guards API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('v2');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-uploads-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('supports structured agent decisions (slate ask), pending count badges, and one-click human resolution waking the agent', async () => {
    const regClaude = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude Code', driver: 'claude-code' } })
    ).json();
    const claudeHeader = { authorization: `Bearer ${regClaude.token}` };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'Slate', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '登录失效交互改造', status: 'doing' },
      })
    ).json();

    // 1. Agent raises a structured decision
    const askRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions`,
      headers: claudeHeader,
      payload: {
        question: '登录失效后采用哪种重登交互？',
        context: '两种方案改动量不同，请拍板。',
        options: [
          { id: 'modal', label: '页内弹窗重登', description: '不丢当前输入', recommended: true },
          { id: 'redirect', label: '跳转独立登录页' },
        ],
      },
    });
    expect(askRes.statusCode).toBe(201);
    const decision = askRes.json();
    expect(decision.status).toBe('pending');
    expect(decision.options).toHaveLength(2);
    expect(decision.hint).toContain('待确认决策已展示在卡片决策区并记入审计日志');
    expect(decision.hint).not.toContain('paused');
    expect(decision.hint).not.toContain('结束本轮');

    // Card summary & detail surface pendingDecisionCount = 1 and pinned decision,
    // without polluting comments, and clearProcessing treats ask as a real write (completed, not no_write)
    const cardsList = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(cardsList[0].pendingDecisionCount).toBe(1);
    expect(cardsList[0].commentCount).toBe(0);
    const detailBefore = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailBefore.decisions).toHaveLength(1);
    expect(detailBefore.decisions[0].question).toContain('登录失效后');
    expect(detailBefore.events.some((ev: { type: string }) => ev.type === 'decision_created')).toBe(true);
    expect(detailBefore.events.some((ev: { type: string }) => ev.type === 'comment')).toBe(false);

    const createdEv = detailBefore.events.find((ev: { type: string }) => ev.type === 'card_created');
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: claudeHeader,
      payload: { eventId: createdEv.id, outcome: 'completed' },
    });
    const detailAfterClear = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailAfterClear.participants[0].lastOutcome).toBe('completed');

    // 2. Human resolves decision with one click -> wakes Claude Code via dedicated decision_resolved event (no comment)
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions/${decision.id}/resolve`,
      payload: { optionId: 'modal', note: '按推荐方案直接改' },
    });
    expect(resolveRes.statusCode).toBe(200);
    const resolved = resolveRes.json();
    expect(resolved.decision.status).toBe('resolved');
    expect(resolved.decision.selectedOptionLabel).toBe('页内弹窗重登');
    expect(resolved.event.type).toBe('decision_resolved');
    expect(resolved.event.data.question).toBe('登录失效后采用哪种重登交互？');
    expect(resolved.event.data.selectedOptionLabel).toBe('页内弹窗重登');
    expect(resolved.event.data.note).toBe('按推荐方案直接改');
    expect(resolved.event.data.targetActorIds).toEqual([regClaude.agent.id]);
    expect(resolved.event.data.routingReason).toBe('reply');

    // Pending decision count drops back to 0 and commentCount remains 0
    const cardsAfter = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(cardsAfter[0].pendingDecisionCount).toBe(0);
    expect(cardsAfter[0].commentCount).toBe(0);
    const detailAfterResolve = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailAfterResolve.events.some((ev: { type: string }) => ev.type === 'decision_resolved')).toBe(true);
    expect(detailAfterResolve.events.some((ev: { type: string }) => ev.type === 'comment')).toBe(false);

    // 3. Agent asks another question and human dismisses it
    const ask2 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/decisions`,
        headers: claudeHeader,
        payload: { question: '是否顺便改暗色主题？' },
      })
    ).json();
    const dismissRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions/${ask2.id}/dismiss`,
      payload: {},
    });
    expect(dismissRes.statusCode).toBe(200);
    const cardsFinal = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(cardsFinal[0].pendingDecisionCount).toBe(0);
  });

  it('guards disabled and cross-project agents in @mentions and decision resolution without leaving stuck pending responses', async () => {
    const projectA = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '校验项目 A' } })
    ).json();
    const projectB = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '校验项目 B' } })
    ).json();

    const activeAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'ActiveAgent', driver: 'codex', projectId: projectA.id },
      })
    ).json();
    const disabledAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'DisabledAgent', driver: 'claude-code', projectId: projectA.id },
      })
    ).json();
    const movingAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'MovingAgent', driver: 'antigravity', projectId: projectA.id },
      })
    ).json();
    const otherProjectAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'OtherProjectAgent', driver: 'codex', projectId: projectB.id },
      })
    ).json();

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, title: '决策与提及边界卡' },
      })
    ).json();

    // Both agents raise pending decisions while still enabled and scoped to projectA
    const decisionByDisabled = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/decisions`,
        headers: { authorization: `Bearer ${disabledAgent.token}` },
        payload: {
          question: '采用方案 A 还是方案 B？',
          options: [
            { id: 'a', label: '方案 A' },
            { id: 'b', label: '方案 B' },
          ],
        },
      })
    ).json();
    const decisionByMoving = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/decisions`,
        headers: { authorization: `Bearer ${movingAgent.token}` },
        payload: {
          question: '是否开启缓存？',
          options: [
            { id: 'yes', label: '开启' },
            { id: 'no', label: '暂不开启' },
          ],
        },
      })
    ).json();

    // Disable disabledAgent and move movingAgent to projectB
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${disabledAgent.agent.id}`,
      payload: { enabled: false },
    });
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${movingAgent.agent.id}`,
      payload: { projectId: projectB.id },
    });

    // 1. Mentioning a disabled agent in card creation or comments is rejected cleanly (400)
    const createWithDisabledMention = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: projectA.id,
        title: '不应被创建的卡',
        mentions: [disabledAgent.agent.id],
      },
    });
    expect(createWithDisabledMention.statusCode).toBe(400);
    expect(createWithDisabledMention.json().message).toContain('disabled');

    const commentWithMixedDisabledMention = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: {
        text: '@ActiveAgent @DisabledAgent 一起看一下',
        mentions: [activeAgent.agent.id, disabledAgent.agent.id],
      },
    });
    expect(commentWithMixedDisabledMention.statusCode).toBe(400);
    expect(commentWithMixedDisabledMention.json().message).toContain('disabled');

    // Cross-project mention remains 403
    const commentWithCrossProjectMention = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: {
        text: '@OtherProjectAgent 越权提及',
        mentions: [otherProjectAgent.agent.id],
      },
    });
    expect(commentWithCrossProjectMention.statusCode).toBe(403);
    expect(commentWithCrossProjectMention.json().message).toContain('does not belong to this project');

    // 2. Resolving a decision whose asking agent is now disabled still resolves cleanly without waking it
    const resolveDisabledRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions/${decisionByDisabled.id}/resolve`,
      payload: { optionId: 'a', note: '按方案 A 记录', wakeAgent: true },
    });
    expect(resolveDisabledRes.statusCode).toBe(200);
    const resolvedDisabled = resolveDisabledRes.json();
    expect(resolvedDisabled.decision.status).toBe('resolved');
    expect(resolvedDisabled.event.type).toBe('decision_resolved');
    expect(resolvedDisabled.event.data.targetActorIds).toEqual([]);
    expect(resolvedDisabled.event.data.routingReason).toBe('none');

    // 3. Resolving a decision whose asking agent moved to another project also skips waking it
    const resolveMovingRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions/${decisionByMoving.id}/resolve`,
      payload: { optionId: 'yes', wakeAgent: true },
    });
    expect(resolveMovingRes.statusCode).toBe(200);
    const resolvedMoving = resolveMovingRes.json();
    expect(resolvedMoving.decision.status).toBe('resolved');
    expect(resolvedMoving.event.type).toBe('decision_resolved');
    expect(resolvedMoving.event.data.targetActorIds).toEqual([]);
    expect(resolvedMoving.event.data.routingReason).toBe('none');

    // Card detail has no stuck pending responses on either decision resolution comment
    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const evDisabled = detail.events.find((e: { id: string }) => e.id === resolvedDisabled.event.id);
    const evMoving = detail.events.find((e: { id: string }) => e.id === resolvedMoving.event.id);
    expect(evDisabled.responses).toBeUndefined();
    expect(evMoving.responses).toBeUndefined();

    // Ensure the rejected card creation rolled back completely
    const cardsInA = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${projectA.id}` })).json();
    expect(cardsInA.map((c: { title: string }) => c.title)).toEqual(['决策与提及边界卡']);
  });
});
