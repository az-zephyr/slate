import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { cancelAssistantRun, streamAssistantRunDelta } from '../src/domain/assistant.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { createTestDatabase } from './test-database.js';

describe('Project Assistant & AI Drafting API', () => {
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

  it('supports project assistant runs, AI card drafting, session reuse, and proposal application', async () => {
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'Slate', rootPath: sandboxDir, defaultAgentId: regCodex.agent.id },
      })
    ).json();
    const existingCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '旧版同步脚本清理', status: 'done' },
      })
    ).json();

    // 1. Create an assistant_chat run and let Agent claim & complete it with proposals
    const runRes = await app.inject({
      method: 'POST',
      url: '/v1/assistant/runs',
      payload: {
        projectId: project.id,
        agentId: regCodex.agent.id,
        kind: 'assistant_chat',
        preset: 'cleanup',
        prompt: '清理已完成旧卡并补充一张鉴权单卡',
      },
    });
    expect(runRes.statusCode).toBe(201);
    const run1 = runRes.json();
    expect(run1.status).toBe('queued');

    const claimRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: codexHeader,
      payload: {},
    });
    expect(claimRes.statusCode).toBe(200);
    const claimed = claimRes.json().claimed;
    expect(claimed.run.id).toBe(run1.id);
    expect(claimed.run.status).toBe('running');
    expect(claimed.cards).toHaveLength(1);

    // Agent pushes incremental streaming delta before completion
    const streamRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${run1.id}/stream`,
      headers: codexHeader,
      payload: { text: '发现 1 张可归档卡片', stage: 'streaming' },
    });
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.json()).toEqual({ ok: true });

    const dupProposalProgressRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${run1.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'succeeded',
        result: {
          reply: '重复提案 ID 校验',
          proposals: [
            {
              id: 'p-dup',
              type: 'archive_card',
              cardId: existingCard.id,
              cardTitle: existingCard.title,
              summary: '归档 1',
            },
            {
              id: ' p-dup ',
              type: 'archive_card',
              cardId: existingCard.id,
              cardTitle: existingCard.title,
              summary: '归档 2',
            },
          ],
        },
      },
    });
    expect(dupProposalProgressRes.statusCode).toBe(400);

    const dupRefProgressRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${run1.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'succeeded',
        result: {
          reply: '重复引用卡片校验',
          cardRefs: [
            { cardId: existingCard.id, title: existingCard.title, status: 'done' },
            { cardId: existingCard.id, title: existingCard.title, status: 'done' },
          ],
        },
      },
    });
    expect(dupRefProgressRes.statusCode).toBe(400);

    const progressRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${run1.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'succeeded',
        sessionId: 'sess-assistant-1',
        result: {
          reply: '发现 1 张可归档卡片，并整理好 1 张带清单的新卡提案。',
          cardRefs: [{ cardId: existingCard.id, title: existingCard.title, status: 'done' }],
          drafts: [],
          proposals: [
            {
              id: 'p1',
              type: 'archive_card',
              cardId: existingCard.id,
              cardTitle: existingCard.title,
              summary: '归档已完成卡片《旧版同步脚本清理》',
            },
            {
              id: 'p2',
              type: 'create_card',
              summary: '新建《登录态拦截与弹窗统一》',
              draft: {
                title: '登录态拦截与弹窗统一',
                body: '统一 401 拦截器与登录提示。',
                status: 'open',
                priority: 'high',
                tags: ['前端', '鉴权'],
                checklist: ['统一 401 拦截', '补充单测'],
                suggestedAgentIds: [regCodex.agent.id],
              },
              mentions: [regCodex.agent.id],
              autoStart: false,
            },
          ],
        },
      },
    });
    expect(progressRes.statusCode).toBe(200);
    expect(progressRes.json().status).toBe('succeeded');

    // 2. Human applies proposals -> archives old card & creates new card with checklist
    const applyRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${run1.id}/apply`,
      payload: { actions: progressRes.json().result.proposals },
    });
    expect(applyRes.statusCode).toBe(200);
    const applied = applyRes.json();
    expect(applied.archivedCardIds).toEqual([existingCard.id]);
    expect(applied.createdCardIds).toHaveLength(1);

    const newCard = (await app.inject({ method: 'GET', url: `/v1/cards/${applied.createdCardIds[0]}` })).json();
    expect(newCard.checklist).toHaveLength(2);
    expect(newCard.events[0].data.targetActorIds).toEqual([regCodex.agent.id]);

    // 3. Follow-up run in same thread automatically reuses sessionId
    const followUp = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: project.id,
          agentId: regCodex.agent.id,
          kind: 'assistant_chat',
          threadId: run1.threadId,
          prompt: '再帮我看一下优先级',
        },
      })
    ).json();
    expect(followUp.sessionId).toBe('sess-assistant-1');

    // Cancel queued follow-up cleanly
    const cancelled = (
      await app.inject({
        method: 'POST',
        url: `/v1/assistant/runs/${followUp.id}/cancel`,
        payload: {},
      })
    ).json();
    expect(cancelled.status).toBe('cancelled');
  });

  it('evicts assistant stream cache on cancel and enforces proposal idempotency and project isolation', async () => {
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const projectA = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '项目 A', rootPath: sandboxDir },
      })
    ).json();
    const projectB = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '项目 B', rootPath: sandboxDir },
      })
    ).json();

    const cardA = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, title: '项目 A 原有卡片' },
      })
    ).json();
    const cardB = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectB.id, title: '项目 B 卡片' },
      })
    ).json();

    // 1. Streaming delta after cancelAssistantRun must not publish assistant_delta
    const cancelRun = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectA.id,
          agentId: regCodex.agent.id,
          kind: 'assistant_chat',
          prompt: '流式输出后取消测试',
        },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: codexHeader,
      payload: {},
    });

    const notifications: BoardNotification[] = [];
    const publish = (n: BoardNotification) => {
      notifications.push(n);
    };
    const agentIdentity = {
      id: regCodex.agent.id as string,
      name: regCodex.agent.name as string,
      driver: regCodex.agent.driver,
      authMode: regCodex.agent.authMode,
      projectId: regCodex.agent.projectId as string | null,
      enabled: true,
      config: {},
    };

    await streamAssistantRunDelta(
      db.pool,
      agentIdentity,
      cancelRun.id,
      { text: '第一段流式文本', stage: 'streaming' },
      publish,
    );
    expect(notifications.filter(n => n.type === 'assistant_delta')).toHaveLength(1);

    await cancelAssistantRun(db.pool, cancelRun.id, publish);
    expect(notifications.some(n => n.type === 'command' && n.command === 'stop-assistant-run')).toBe(true);

    const deltaCountBefore = notifications.filter(n => n.type === 'assistant_delta').length;
    await streamAssistantRunDelta(
      db.pool,
      agentIdentity,
      cancelRun.id,
      { text: '取消后的残留流式文本', stage: 'streaming' },
      publish,
    );
    expect(notifications.filter(n => n.type === 'assistant_delta')).toHaveLength(deltaCountBefore);

    // 2. Create a succeeded run in projectA to test proposal validation and idempotency
    const runA = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectA.id,
          agentId: regCodex.agent.id,
          kind: 'assistant_chat',
          prompt: '生成提案测试',
        },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: codexHeader,
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${runA.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'succeeded',
        sessionId: 'sess-proj-a',
        result: { reply: '完成', cardRefs: [], drafts: [], proposals: [] },
      },
    });

    // Cross-project threadId must not leak sessionId into projectB
    const runB = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectB.id,
          agentId: regCodex.agent.id,
          kind: 'assistant_chat',
          threadId: runA.threadId,
          prompt: '跨项目同 threadId 测试',
        },
      })
    ).json();
    expect(runB.sessionId).toBeNull();

    const validCreate = {
      id: 'p-create',
      type: 'create_card' as const,
      summary: '新建项目 A 卡片',
      draft: {
        title: '提案新建卡片',
        body: '内容',
        status: 'open' as const,
        priority: 'medium' as const,
        tags: [],
        checklist: [],
        suggestedAgentIds: [],
      },
      mentions: [],
      autoStart: false,
    };

    // Reject cross-project archive_card BEFORE executing an earlier valid create_card
    const crossArchiveRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          validCreate,
          {
            id: 'p-cross-archive',
            type: 'archive_card',
            cardId: cardB.id,
            cardTitle: cardB.title,
            summary: '越权归档项目 B 卡片',
          },
        ],
      },
    });
    expect(crossArchiveRes.statusCode).toBe(400);

    // Reject cross-project update_card even with empty patch
    const crossUpdateRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          {
            id: 'p-cross-update',
            type: 'update_card',
            cardId: cardB.id,
            cardTitle: cardB.title,
            summary: '越权更新项目 B 卡片',
            patch: {},
          },
        ],
      },
    });
    expect(crossUpdateRes.statusCode).toBe(400);

    // Reject cross-project parentId on create_card
    const crossParentRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          {
            ...validCreate,
            id: 'p-cross-parent',
            draft: { ...validCreate.draft, parentId: cardB.id },
          },
        ],
      },
    });
    expect(crossParentRes.statusCode).toBe(400);

    // Reject archiving an open card BEFORE executing an earlier valid create_card
    const openArchiveRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          validCreate,
          {
            id: 'p-open-archive',
            type: 'archive_card',
            cardId: cardA.id,
            cardTitle: cardA.title,
            summary: '归档未完成卡片',
          },
        ],
      },
    });
    expect(openArchiveRes.statusCode).toBe(400);

    // Reject missing target card with 404 before mutating anything
    const missingCardRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          validCreate,
          {
            id: 'p-missing',
            type: 'archive_card',
            cardId: '00000000-0000-4000-8000-000000000099',
            cardTitle: '不存在的卡片',
            summary: '归档不存在卡片',
          },
        ],
      },
    });
    expect(missingCardRes.statusCode).toBe(404);

    // Verify none of the rejected batches created cards or archived cardB
    const projectACardsBefore = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${projectA.id}` })).json();
    expect(projectACardsBefore).toHaveLength(1);
    const projectBCards = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${projectB.id}` })).json();
    expect(projectBCards).toHaveLength(1);

    // 3. Deduplicate duplicate action IDs in the same request & skip already-applied actions on replay
    const firstApplyRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [
          validCreate,
          validCreate,
          {
            id: 'p-update-a',
            type: 'update_card',
            cardId: cardA.id,
            cardTitle: cardA.title,
            summary: '提升优先级',
            patch: { priority: 'high' },
          },
        ],
      },
    });
    expect(firstApplyRes.statusCode).toBe(200);
    const firstApplied = firstApplyRes.json();
    expect(firstApplied.appliedIds).toEqual(['p-create', 'p-update-a']);
    expect(firstApplied.createdCardIds).toHaveLength(1);
    expect(firstApplied.updatedCardIds).toEqual([cardA.id]);

    // Replay the exact same batch -> idempotent no-op
    const replayRes = await app.inject({
      method: 'POST',
      url: `/v1/assistant/runs/${runA.id}/apply`,
      payload: {
        actions: [validCreate],
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json()).toEqual({
      appliedIds: [],
      createdCardIds: [],
      updatedCardIds: [],
      archivedCardIds: [],
    });

    const projectACardsAfter = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${projectA.id}` })).json();
    expect(projectACardsAfter).toHaveLength(2);
  });
});
