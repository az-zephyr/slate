import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { cancelAssistantRun, claimNextAssistantRun, streamAssistantRunDelta } from '../src/domain/assistant.js';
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
                status: 'todo',
                priority: 'high',
                tags: ['前端', '鉴权'],
                checklist: ['统一 401 拦截', '补充单测'],
                suggestedAgentIds: [regCodex.agent.id],
              },
              mentions: [regCodex.agent.id],
              skipDefaultAgent: false,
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
        status: 'todo' as const,
        priority: 'medium' as const,
        tags: [],
        checklist: [],
        suggestedAgentIds: [],
      },
      mentions: [],
      skipDefaultAgent: true,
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

  it('enforces agent enabled and projectId scope in claimNextAssistantRun without stranding queued runs', async () => {
    const reg = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '助手测试 Agent', driver: 'codex' },
      })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };

    const projectA = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '助手项目 A', rootPath: sandboxDir },
      })
    ).json();
    const projectB = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '助手项目 B', rootPath: sandboxDir },
      })
    ).json();

    const cardB = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectB.id, title: '项目 B 卡片' },
      })
    ).json();

    // Queue two runs in projectA: one with includeExistingCards=true and one with includeExistingCards=false
    const runAWithCards = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectA.id,
          agentId: reg.agent.id,
          kind: 'assistant_chat',
          prompt: '读取项目 A 卡片',
          options: { includeExistingCards: true },
        },
      })
    ).json();
    const runANoCards = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectA.id,
          agentId: reg.agent.id,
          kind: 'card_draft',
          prompt: '不读卡片的项目 A 草稿',
          options: { includeExistingCards: false },
        },
      })
    ).json();

    // 1. Disable agent after runs were queued -> claim returns null (HTTP + stale-identity domain call) and keeps runs queued
    const disableRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${reg.agent.id}`,
      payload: { enabled: false },
    });
    expect(disableRes.statusCode).toBe(200);

    const disabledClaimRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: agentHeader,
      payload: {},
    });
    expect(disabledClaimRes.statusCode).toBe(200);
    expect(disabledClaimRes.json()).toEqual({ claimed: null });

    const staleIdentityClaim = await claimNextAssistantRun(db.pool, {
      id: reg.agent.id,
      name: reg.agent.name,
      driver: reg.agent.driver,
      authMode: reg.agent.authMode,
      projectId: null,
      enabled: true,
    });
    expect(staleIdentityClaim).toBeNull();

    expect((await app.inject({ method: 'GET', url: `/v1/assistant/runs/${runAWithCards.id}` })).json().status).toBe(
      'queued',
    );
    expect((await app.inject({ method: 'GET', url: `/v1/assistant/runs/${runANoCards.id}` })).json().status).toBe(
      'queued',
    );

    // 2. Re-enable and rebind agent to projectB -> must not 403, must not leak projectA runs, and must keep them queued
    const rebindRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${reg.agent.id}`,
      payload: { enabled: true, projectId: projectB.id },
    });
    expect(rebindRes.statusCode).toBe(200);

    const crossProjectClaimRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: agentHeader,
      payload: {},
    });
    expect(crossProjectClaimRes.statusCode).toBe(200);
    expect(crossProjectClaimRes.json()).toEqual({ claimed: null });

    expect((await app.inject({ method: 'GET', url: `/v1/assistant/runs/${runAWithCards.id}` })).json().status).toBe(
      'queued',
    );
    expect((await app.inject({ method: 'GET', url: `/v1/assistant/runs/${runANoCards.id}` })).json().status).toBe(
      'queued',
    );

    // 3. Queue a run in projectB -> agent skips projectA's queued runs and claims projectB's run cleanly
    const runB = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: projectB.id,
          agentId: reg.agent.id,
          kind: 'assistant_chat',
          prompt: '汇总项目 B',
          options: { includeExistingCards: true },
        },
      })
    ).json();

    const claimBRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: agentHeader,
      payload: {},
    });
    expect(claimBRes.statusCode).toBe(200);
    const claimedB = claimBRes.json().claimed;
    expect(claimedB.run.id).toBe(runB.id);
    expect(claimedB.run.status).toBe('running');
    expect(claimedB.project.id).toBe(projectB.id);
    expect(claimedB.cards.map((c: { id: string }) => c.id)).toEqual([cardB.id]);

    // Project A runs are still untouched and queued
    expect((await app.inject({ method: 'GET', url: `/v1/assistant/runs/${runAWithCards.id}` })).json().status).toBe(
      'queued',
    );

    // 4. Unbind agent back to global -> queued runs in projectA can now be claimed in FIFO order
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${reg.agent.id}`,
      payload: { projectId: null },
    });
    const claimA1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeader,
        payload: {},
      })
    ).json().claimed;
    expect(claimA1.run.id).toBe(runAWithCards.id);
    expect(claimA1.run.status).toBe('running');

    const claimA2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeader,
        payload: {},
      })
    ).json().claimed;
    expect(claimA2.run.id).toBe(runANoCards.id);
    expect(claimA2.cards).toEqual([]);
  });

  it('breaks same-millisecond timestamp ties by rowid in assistant run claiming, listing, and session reuse', async () => {
    const reg = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '同毫秒排序测试 Agent', driver: 'codex' },
      })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };

    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '同毫秒队列项目', rootPath: sandboxDir },
      })
    ).json();

    const first = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: project.id,
          agentId: reg.agent.id,
          kind: 'assistant_chat',
          prompt: '第一条任务',
        },
      })
    ).json();

    const second = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: project.id,
          threadId: first.threadId,
          agentId: reg.agent.id,
          kind: 'assistant_chat',
          prompt: '第二条任务',
        },
      })
    ).json();

    // Force identical created_at and invert lexical UUID order (firstId > secondId) to verify rowid tie-breaking.
    const sameTimestamp = '2026-12-03T00:00:00.000000Z';
    const firstId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const secondId = '00000000-0000-4000-8000-000000000000';
    await db.pool.query('UPDATE project_assistant_runs SET id = $1, created_at = $2 WHERE id = $3', [
      firstId,
      sameTimestamp,
      first.id,
    ]);
    await db.pool.query('UPDATE project_assistant_runs SET id = $1, created_at = $2 WHERE id = $3', [
      secondId,
      sameTimestamp,
      second.id,
    ]);

    // 1. Listing follows insertion order (ASC within thread, DESC across project)
    const threadRunsRes = await app.inject({
      method: 'GET',
      url: `/v1/assistant/runs?projectId=${project.id}&threadId=${first.threadId}`,
    });
    expect(threadRunsRes.statusCode).toBe(200);
    expect(threadRunsRes.json().runs.map((r: { id: string }) => r.id)).toEqual([firstId, secondId]);

    const projectRunsRes = await app.inject({
      method: 'GET',
      url: `/v1/assistant/runs?projectId=${project.id}`,
    });
    expect(projectRunsRes.statusCode).toBe(200);
    expect(projectRunsRes.json().runs.map((r: { id: string }) => r.id)).toEqual([secondId, firstId]);

    // 2. Claiming strictly follows FIFO insertion order even when firstId > secondId
    const claimed1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeader,
        payload: {},
      })
    ).json().claimed;
    expect(claimed1.run.id).toBe(firstId);

    const claimed2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeader,
        payload: {},
      })
    ).json().claimed;
    expect(claimed2.run.id).toBe(secondId);

    // 3. Continuing the same thread reuses the later-inserted run's sessionId on same-ms tie
    await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${firstId}/progress`,
      headers: agentHeader,
      payload: { status: 'succeeded', sessionId: 'sess-first' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/agents/assistant-runs/${secondId}/progress`,
      headers: agentHeader,
      payload: { status: 'succeeded', sessionId: 'sess-second' },
    });

    const third = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: {
          projectId: project.id,
          threadId: first.threadId,
          agentId: reg.agent.id,
          kind: 'assistant_chat',
          prompt: '第三条继续会话',
        },
      })
    ).json();
    expect(third.sessionId).toBe('sess-second');
  });
});
