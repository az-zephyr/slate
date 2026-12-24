import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { claimNextAssistantRun } from '../src/domain/assistant.js';
import { createTestDatabase } from './test-database.js';

describe('Project Assistant Run Claiming & Queue Ordering API', () => {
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
      config: {},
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
