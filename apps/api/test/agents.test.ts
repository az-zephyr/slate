import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { BoardEventStreams } from '../src/http/event-stream.js';
import { createTestDatabase } from './test-database.js';

describe('Agents API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;
  let published: BoardNotification[];

  beforeEach(async () => {
    db = await createTestDatabase('agents');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-agents-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-agents-uploads-'));
    published = [];
    const streams = new BoardEventStreams();
    const originalPublish = streams.publish;
    streams.publish = n => {
      published.push(n);
      originalPublish(n);
    };
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir, streams });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  async function registerAgent(payload: Record<string, unknown>) {
    return (await app.inject({ method: 'POST', url: '/v1/agents', payload })).json();
  }

  async function createProject(payload: Record<string, unknown>) {
    return (await app.inject({ method: 'POST', url: '/v1/projects', payload })).json();
  }

  async function getProjectDefaultAgentId(projectId: string) {
    return (await app.inject({ method: 'GET', url: `/v1/projects/${projectId}` })).json().defaultAgentId;
  }

  it('rejects duplicate decision option IDs and non-http(s) device login verificationUri', async () => {
    const regCodex = await registerAgent({ name: 'Codex', driver: 'codex' });
    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const project = await createProject({ name: '合约校验项目', rootPath: sandboxDir });
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '校验决策与登录链接' },
      })
    ).json();

    const dupOptionsRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions`,
      headers: codexHeader,
      payload: {
        question: '选哪个方案？',
        options: [
          { id: 'opt-a', label: '方案 A' },
          { id: 'opt-a', label: '方案 B' },
        ],
      },
    });
    expect(dupOptionsRes.statusCode).toBe(400);

    const presenceRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: codexHeader,
      payload: {
        adapterInstanceId: 'codex-inst-1',
        hostLabel: 'MacBook',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_out',
      },
    });
    expect(presenceRes.statusCode).toBe(200);

    const loginCreateRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/${regCodex.agent.id}/login`,
    });
    expect(loginCreateRes.statusCode).toBe(201);
    const loginReq = loginCreateRes.json();

    const startRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/login/${loginReq.id}/progress`,
      headers: codexHeader,
      payload: { status: 'starting' },
    });
    expect(startRes.statusCode).toBe(200);

    const badUriRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/login/${loginReq.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'waiting_user',
        verificationUri: 'javascript:alert(1)',
        userCode: 'ABCD-12345',
      },
    });
    expect(badUriRes.statusCode).toBe(400);

    const badExpiresRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/login/${loginReq.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'waiting_user',
        verificationUri: 'https://auth.example.com/codex/device',
        userCode: 'ABCD-12345',
        expiresAt: 'not-a-timestamp',
      },
    });
    expect(badExpiresRes.statusCode).toBe(400);

    const okUriRes = await app.inject({
      method: 'POST',
      url: `/v1/agents/login/${loginReq.id}/progress`,
      headers: codexHeader,
      payload: {
        status: 'waiting_user',
        verificationUri: 'https://auth.example.com/codex/device',
        userCode: 'ABCD-12345',
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      },
    });
    expect(okUriRes.statusCode).toBe(200);

    const agentsRes = (await app.inject({ method: 'GET', url: '/v1/agents' })).json();
    const codexInfo = agentsRes.agents.find((a: { id: string }) => a.id === regCodex.agent.id);
    expect(codexInfo.loginRequest.verificationUri).toBe('https://auth.example.com/codex/device');
  });

  it('clears conflicting defaultAgentId when binding an agent to a project and scopes GET /v1/agents', async () => {
    const globalAgent = await registerAgent({ name: '全局 Codex', driver: 'codex' });
    const projectA = await createProject({ name: '项目 A', defaultAgentId: globalAgent.agent.id });
    const projectB = await createProject({ name: '项目 B', defaultAgentId: globalAgent.agent.id });

    // Binding globalAgent to projectA keeps projectA's defaultAgentId but clears projectB's conflict.
    const bindARes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${globalAgent.agent.id}`,
      payload: { projectId: projectA.id },
    });
    expect(bindARes.statusCode).toBe(200);
    expect(bindARes.json().projectId).toBe(projectA.id);

    expect(await getProjectDefaultAgentId(projectA.id)).toBe(globalAgent.agent.id);
    expect(await getProjectDefaultAgentId(projectB.id)).toBeNull();

    // Rebinding from projectA to projectB clears projectA's defaultAgentId.
    const bindBRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${globalAgent.agent.id}`,
      payload: { projectId: projectB.id },
    });
    expect(bindBRes.statusCode).toBe(200);
    expect(await getProjectDefaultAgentId(projectA.id)).toBeNull();

    // Promoting back to global preserves projectB's defaultAgentId.
    await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${projectB.id}`,
      payload: { defaultAgentId: globalAgent.agent.id },
    });
    const unbindRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${globalAgent.agent.id}`,
      payload: { projectId: null },
    });
    expect(unbindRes.statusCode).toBe(200);
    expect(unbindRes.json().projectId).toBeNull();
    expect(await getProjectDefaultAgentId(projectB.id)).toBe(globalAgent.agent.id);

    // Register project-scoped agents and create active leases for globalAgent in both projects.
    const scopedA = await registerAgent({ name: '项目A专属', driver: 'claude-code', projectId: projectA.id });
    const scopedB = await registerAgent({ name: '项目B专属', driver: 'antigravity', projectId: projectB.id });

    const cardA = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, title: '项目 A 敏感任务' },
      })
    ).json();
    const cardB = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectB.id, title: '项目 B 敏感任务' },
      })
    ).json();

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${cardA.id}/processing`,
      headers: { authorization: `Bearer ${globalAgent.token}` },
      payload: { activityText: '处理 A' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${cardB.id}/processing`,
      headers: { authorization: `Bearer ${globalAgent.token}` },
      payload: { activityText: '处理 B' },
    });

    type ListedAgent = { id: string; activeCards: Array<{ cardId: string; title: string }> };

    // Project-scoped agent without ?projectId only sees global + own project agents and own project's activeCards.
    const scopedListRes = await app.inject({
      method: 'GET',
      url: '/v1/agents',
      headers: { authorization: `Bearer ${scopedA.token}` },
    });
    expect(scopedListRes.statusCode).toBe(200);
    const scopedList = scopedListRes.json().agents as ListedAgent[];
    expect(scopedList.map(a => a.id).sort()).toEqual([globalAgent.agent.id, scopedA.agent.id].sort());
    const globalFromScopedA = scopedList.find(a => a.id === globalAgent.agent.id)!;
    expect(globalFromScopedA.activeCards.map(c => c.cardId)).toEqual([cardA.id]);

    // Project-scoped agent with matching ?projectId succeeds with the same scope.
    const sameProjectRes = await app.inject({
      method: 'GET',
      url: `/v1/agents?projectId=${projectA.id}`,
      headers: { authorization: `Bearer ${scopedA.token}` },
    });
    expect(sameProjectRes.statusCode).toBe(200);
    expect((sameProjectRes.json().agents as ListedAgent[]).map(a => a.id).sort()).toEqual(
      [globalAgent.agent.id, scopedA.agent.id].sort(),
    );

    // Project-scoped agent querying another project is rejected with 403.
    const crossProjectRes = await app.inject({
      method: 'GET',
      url: `/v1/agents?projectId=${projectB.id}`,
      headers: { authorization: `Bearer ${scopedA.token}` },
    });
    expect(crossProjectRes.statusCode).toBe(403);

    // Unfiltered human query still sees all agents and all activeCards across projects.
    const humanAllRes = await app.inject({ method: 'GET', url: '/v1/agents' });
    expect(humanAllRes.statusCode).toBe(200);
    const humanAll = humanAllRes.json().agents as ListedAgent[];
    expect(humanAll.map(a => a.id).sort()).toEqual([globalAgent.agent.id, scopedA.agent.id, scopedB.agent.id].sort());
    expect(
      humanAll
        .find(a => a.id === globalAgent.agent.id)!
        .activeCards.map(c => c.cardId)
        .sort(),
    ).toEqual([cardA.id, cardB.id].sort());

    // Human query with ?projectId filters both agents and activeCards to that project.
    const humanScopedRes = await app.inject({ method: 'GET', url: `/v1/agents?projectId=${projectB.id}` });
    expect(humanScopedRes.statusCode).toBe(200);
    const humanScoped = humanScopedRes.json().agents as ListedAgent[];
    expect(humanScoped.map(a => a.id).sort()).toEqual([globalAgent.agent.id, scopedB.agent.id].sort());
    expect(humanScoped.find(a => a.id === globalAgent.agent.id)!.activeCards.map(c => c.cardId)).toEqual([cardB.id]);
  });

  it('publishes stop commands for running card and assistant runs when deleting an agent', async () => {
    const reg = await registerAgent({ name: 'Codex', driver: 'codex' });
    const agentHeaders = { authorization: `Bearer ${reg.token}` };
    const project = await createProject({ name: '测试项目', defaultAgentId: reg.agent.id });
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '运行中卡片', autoStart: true },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: agentHeaders,
      payload: { activityText: '处理中' },
    });
    const assistantRun = (
      await app.inject({
        method: 'POST',
        url: '/v1/assistant/runs',
        payload: { projectId: project.id, kind: 'assistant_chat', prompt: '盘点进展', agentId: reg.agent.id },
      })
    ).json();
    const claimRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/assistant-runs/claim',
      headers: agentHeaders,
      payload: {},
    });
    expect(claimRes.statusCode).toBe(200);

    published.length = 0;
    const delRes = await app.inject({ method: 'DELETE', url: `/v1/agents/${reg.agent.id}` });
    expect(delRes.statusCode).toBe(200);
    expect(published).toContainEqual({
      type: 'command',
      command: 'stop-agent',
      agentId: reg.agent.id,
      cardId: card.id,
    });
    expect(published).toContainEqual({
      type: 'command',
      command: 'stop-assistant-run',
      agentId: reg.agent.id,
      runId: assistantRun.id,
    });
    expect(published).toContainEqual({
      type: 'command',
      command: 'agent-deleted',
      agentId: reg.agent.id,
    });
  });

  it('prefers logged-in online agents over logged-out agents for project default fallback', async () => {
    const codex = await registerAgent({ name: 'Codex', driver: 'codex' });
    const claude = await registerAgent({ name: 'Claude Code', driver: 'claude-code' });

    await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: { authorization: `Bearer ${codex.token}` },
      payload: {
        adapterInstanceId: 'codex-1',
        hostLabel: 'MacBook',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_out',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: { authorization: `Bearer ${claude.token}` },
      payload: {
        adapterInstanceId: 'claude-1',
        hostLabel: 'MacBook',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_in',
      },
    });

    const project = await createProject({ name: '登录优先项目', rootPath: sandboxDir });
    expect(await getProjectDefaultAgentId(project.id)).toBe(claude.agent.id);
  });
});
