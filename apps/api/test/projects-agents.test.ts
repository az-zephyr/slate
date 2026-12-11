import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { BoardEventStreams } from '../src/http/event-stream.js';
import { createTestDatabase } from './test-database.js';

describe('Projects & Agents API', () => {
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

  it('supports projects with rootPath/defaultAgent, multi-CLI registration, @ routing, and parallel self-aware status', async () => {
    // 1. Register Codex, Claude Code, and Antigravity
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regClaude = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude Code', driver: 'claude-code' } })
    ).json();
    const regAgy = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();

    expect(regCodex.agent.authMode).toBe('device_flow');
    expect(regClaude.agent.authMode).toBe('local_session');
    expect(regAgy.agent.authMode).toBe('local_session');

    // 2. Create project with real rootPath + default primary agent = Codex
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '核心应用', rootPath: sandboxDir, defaultAgentId: regCodex.agent.id, parallelMode: 'auto' },
      })
    ).json();
    expect(project.defaultAgentId).toBe(regCodex.agent.id);
    expect(project.rootPath).toBe(sandboxDir);

    // 3. Human creates a todo card WITHOUT @ -> stays in todo without waking any agent until moved to doing
    const card1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '设计并实现登录页' },
      })
    ).json();
    expect(card1.events[0].data.targetActorIds).toEqual([]);
    expect(card1.events[0].data.routingReason).toBe('none');

    // Moving card1 from todo -> doing wakes the project default agent (Codex)
    const startCard1 = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card1.id}/status`,
      payload: { status: 'doing' },
    });
    expect(startCard1.statusCode).toBe(200);
    const card1Detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card1.id}` })).json();
    const startEv = card1Detail.events.find((ev: { type: string }) => ev.type === 'status_changed');
    expect(startEv.data.targetActorIds).toEqual([regCodex.agent.id]);
    expect(startEv.data.routingReason).toBe('default_agent');

    // 4. Human creates a card WITH @Claude Code and @Antigravity -> true parallel routing
    const card2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '重构用户中心', mentions: [regClaude.agent.id, regAgy.agent.id] },
      })
    ).json();
    expect(card2.events[0].data.targetActorIds).toEqual([regClaude.agent.id, regAgy.agent.id]);
    expect(card2.events[0].data.routingReason).toBe('mention');

    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const claudeHeader = { authorization: `Bearer ${regClaude.token}` };
    const agyHeader = { authorization: `Bearer ${regAgy.token}` };

    // 5. Agents have full card edit power: edit body/checklist/tags, create child card, add output with file preview
    const updated = (
      await app.inject({
        method: 'PATCH',
        url: `/v1/cards/${card2.id}`,
        headers: claudeHeader,
        payload: {
          body: '## 方案\n- 拆分接口与页面\n- 并行推进',
          tags: ['重构', '前端'],
          checklist: [{ id: 'c1', text: '设计数据结构', done: true }],
          summary: '补充了重构方案与清单',
        },
      })
    ).json();
    expect(updated.body).toContain('拆分接口与页面');
    expect(updated.revisions).toHaveLength(1);
    expect(updated.revisions[0].actorName).toBe('Claude Code');

    // Child card created by Agent
    const childRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      headers: claudeHeader,
      payload: { projectId: project.id, parentId: card2.id, title: '子任务：补单元测试' },
    });
    expect(childRes.statusCode).toBe(201);
    expect(childRes.json().parentId).toBe(card2.id);

    // Output + safe local file preview
    writeFileSync(path.join(sandboxDir, 'report.md'), '# 测试产出\n一切正常');
    const outRes = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/outputs`,
        headers: claudeHeader,
        payload: { label: '方案文档', path: 'report.md', branch: 'slate/test/claude' },
      })
    ).json();
    const preview = (
      await app.inject({
        method: 'GET',
        url: `/v1/cards/${card2.id}/outputs/${outRes.output.id}/preview`,
      })
    ).json();
    expect(preview.content).toContain('# 测试产出');

    // 6. Agent status transitions: allowed todo/doing/review, forbidden done
    const doneAttempt = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card2.id}/status`,
      headers: claudeHeader,
      payload: { status: 'done' },
    });
    expect(doneAttempt.statusCode).toBe(403);

    // Claude moves card2 -> review
    const review1 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/status`,
        headers: claudeHeader,
        payload: { status: 'review', note: '后端接口已完成' },
      })
    ).json();
    expect(review1.changed).toBe(true);
    expect(review1.currentStatus).toBe('review');

    // Parallel Antigravity ALSO tries to move card2 -> review -> receives self-aware info instead of crash
    const review2 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/status`,
        headers: agyHeader,
        payload: { status: 'review', note: '前端页面已完成' },
      })
    ).json();
    expect(review2.changed).toBe(false);
    expect(review2.currentStatus).toBe('review');
    expect(review2.lastStatusChange.actorName).toBe('Claude Code');
    expect(review2.recentOutputs).toHaveLength(1);
    expect(review2.hint).toContain('slate comment');

    // Antigravity adds an extra comment after getting the info
    const agyComment = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card2.id}/comments`,
      headers: agyHeader,
      payload: { text: '已看到 Claude Code 推到待验收，这里补充前端联调说明。' },
    });
    expect(agyComment.statusCode).toBe(201);

    // 7. Multi-participant comment WITHOUT @ -> falls back to project default agent (Codex)
    const fallbackNote = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/comments`,
        payload: { text: '明天发版前再复核一次' },
      })
    ).json();
    expect(fallbackNote.data.targetActorIds).toEqual([regCodex.agent.id]);
    expect(fallbackNote.data.routingReason).toBe('default_agent');

    // Comment WITH @Codex -> wakes only Codex
    const mentionCodex = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/comments`,
        payload: { text: '@Codex 顺便跑一下压测', mentions: [regCodex.agent.id] },
      })
    ).json();
    expect(mentionCodex.data.targetActorIds).toEqual([regCodex.agent.id]);
    expect(mentionCodex.data.routingReason).toBe('mention');

    // Reply to Antigravity comment -> routes only to Antigravity
    const replyAgy = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/comments`,
        payload: { text: '收到，样式再微调一下', replyTo: agyComment.json().id },
      })
    ).json();
    expect(replyAgy.data.targetActorIds).toEqual([regAgy.agent.id]);
    expect(replyAgy.data.routingReason).toBe('reply');

    // 8. Revisions remain read-only audit snapshots (no destructive revert endpoint)
    expect(updated.revisions[0].beforeSnapshot.body).toBe('');
    expect(updated.revisions[0].afterSnapshot.body).toContain('拆分接口与页面');
    const revertAttempt = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card2.id}/revisions/${updated.revisions[0].id}/revert`,
    });
    expect(revertAttempt.statusCode).toBe(404);

    // 9. Human completes card -> Agent gets 409 if trying to change status afterwards
    const humanDone = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/status`,
        payload: { status: 'done' },
      })
    ).json();
    expect(humanDone.currentStatus).toBe('done');

    const agentAfterDone = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card2.id}/status`,
      headers: codexHeader,
      payload: { status: 'doing' },
    });
    expect(agentAfterDone.statusCode).toBe(409);

    // 10. Presence + device login restriction
    await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: claudeHeader,
      payload: {
        adapterInstanceId: 'inst-1',
        hostLabel: 'MacBook',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_in',
      },
    });
    const loginClaude = await app.inject({ method: 'POST', url: `/v1/agents/${regClaude.agent.id}/login` });
    expect(loginClaude.statusCode).toBe(409); // local_session does not use device flow
  });

  it('rejects duplicate decision option IDs and non-http(s) device login verificationUri', async () => {
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '合约校验项目', rootPath: sandboxDir },
      })
    ).json();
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

  it('enforces project deletion 404 vs 422 ordering and blocks cross-project defaultAgentId on creation', async () => {
    const project1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '唯一项目', rootPath: sandboxDir },
      })
    ).json();

    // Deleting a non-existent project should return 404 even when only 1 project exists
    const missingDelete = await app.inject({
      method: 'DELETE',
      url: '/v1/projects/00000000-0000-4000-8000-000000000099',
    });
    expect(missingDelete.statusCode).toBe(404);

    // Deleting the sole existing project should return 422
    const soleDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${project1.id}`,
    });
    expect(soleDelete.statusCode).toBe(422);

    // Register an agent scoped to project1, then ensure a new project cannot claim it as defaultAgentId
    const scopedAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '项目专属 Codex', driver: 'codex', projectId: project1.id },
      })
    ).json();
    const badCreate = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      payload: { name: '冲突项目', defaultAgentId: scopedAgent.agent.id },
    });
    expect(badCreate.statusCode).toBe(400);

    // Creating a second valid project allows deleting the first one
    const project2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '第二个项目' },
      })
    ).json();
    const okDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${project2.id}`,
    });
    expect(okDelete.statusCode).toBe(200);
  });

  it('clears conflicting defaultAgentId when binding an agent to a project and scopes GET /v1/agents', async () => {
    const globalAgent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '全局 Codex', driver: 'codex' },
      })
    ).json();

    const projectA = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '项目 A', defaultAgentId: globalAgent.agent.id },
      })
    ).json();
    const projectB = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '项目 B', defaultAgentId: globalAgent.agent.id },
      })
    ).json();

    // Binding globalAgent to projectA keeps projectA's defaultAgentId but clears projectB's conflict.
    const bindARes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${globalAgent.agent.id}`,
      payload: { projectId: projectA.id },
    });
    expect(bindARes.statusCode).toBe(200);
    expect(bindARes.json().projectId).toBe(projectA.id);

    expect((await app.inject({ method: 'GET', url: `/v1/projects/${projectA.id}` })).json().defaultAgentId).toBe(
      globalAgent.agent.id,
    );
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${projectB.id}` })).json().defaultAgentId).toBeNull();

    // Rebinding from projectA to projectB clears projectA's defaultAgentId.
    const bindBRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${globalAgent.agent.id}`,
      payload: { projectId: projectB.id },
    });
    expect(bindBRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${projectA.id}` })).json().defaultAgentId).toBeNull();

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
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${projectB.id}` })).json().defaultAgentId).toBe(
      globalAgent.agent.id,
    );

    // Register project-scoped agents and create active leases for globalAgent in both projects.
    const scopedA = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '项目A专属', driver: 'claude-code', projectId: projectA.id },
      })
    ).json();
    const scopedB = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: '项目B专属', driver: 'antigravity', projectId: projectB.id },
      })
    ).json();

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

  it('auto-fills project defaultAgentId on registration, creation, rebinding, and deletion', async () => {
    // 1. Project created before any agent exists starts with null defaultAgentId.
    const earlyProject = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '先建的项目' } })
    ).json();
    expect(earlyProject.defaultAgentId).toBeNull();

    // 2. Registering the first global agent fills projects missing a default agent.
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId).toBe(
      regCodex.agent.id,
    );

    // 3. Register a second global agent and report it online; new projects without explicit default prefer online agent.
    const regClaude = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude Code', driver: 'claude-code' } })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: { authorization: `Bearer ${regClaude.token}` },
      payload: {
        adapterInstanceId: 'inst-claude',
        hostLabel: 'MacBook',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_in',
      },
    });
    const newProject = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '后建的项目' } })
    ).json();
    expect(newProject.defaultAgentId).toBe(regClaude.agent.id);

    // 4. Rebinding a project's default agent to another project auto-fills the vacated project when another agent exists.
    await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${earlyProject.id}`,
      payload: { defaultAgentId: regClaude.agent.id },
    });
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${regClaude.agent.id}`,
      payload: { projectId: newProject.id },
    });
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${newProject.id}` })).json().defaultAgentId).toBe(
      regClaude.agent.id,
    );
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId).toBe(
      regCodex.agent.id,
    );

    // 5. Deleting earlyProject's default (Codex) falls back to null when the only remaining agent is scoped elsewhere,
    //    then promoting Claude back to global fills earlyProject automatically.
    await app.inject({ method: 'DELETE', url: `/v1/agents/${regCodex.agent.id}` });
    expect(
      (await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId,
    ).toBeNull();
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${regClaude.agent.id}`,
      payload: { projectId: null },
    });
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId).toBe(
      regClaude.agent.id,
    );

    // 6. Deleting a default agent falls back to another enabled agent, and deleting the last one falls back to null.
    const regAgy = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    await app.inject({ method: 'DELETE', url: `/v1/agents/${regClaude.agent.id}` });
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId).toBe(
      regAgy.agent.id,
    );
    expect((await app.inject({ method: 'GET', url: `/v1/projects/${newProject.id}` })).json().defaultAgentId).toBe(
      regAgy.agent.id,
    );

    await app.inject({ method: 'DELETE', url: `/v1/agents/${regAgy.agent.id}` });
    expect(
      (await app.inject({ method: 'GET', url: `/v1/projects/${earlyProject.id}` })).json().defaultAgentId,
    ).toBeNull();
    expect(
      (await app.inject({ method: 'GET', url: `/v1/projects/${newProject.id}` })).json().defaultAgentId,
    ).toBeNull();
  });

  it('publishes stop commands for running card agents and assistant runs when deleting a project', async () => {
    const published: BoardNotification[] = [];
    const streams = new BoardEventStreams();
    const originalPublish = streams.publish;
    streams.publish = n => {
      published.push(n);
      originalPublish(n);
    };
    const trackedApp = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      uploadsRoot: uploadsDir,
      streams,
    });
    try {
      const reg = (
        await trackedApp.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
      ).json();
      const agentHeaders = { authorization: `Bearer ${reg.token}` };
      await trackedApp.inject({ method: 'POST', url: '/v1/projects', payload: { name: '保留项目' } });
      const project = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/projects',
          payload: { name: '待删项目', defaultAgentId: reg.agent.id },
        })
      ).json();
      const card = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/cards',
          payload: { projectId: project.id, title: '运行中卡片', status: 'doing' },
        })
      ).json();
      await trackedApp.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/processing`,
        headers: agentHeaders,
        payload: { activityText: '处理中' },
      });
      const assistantRun = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/assistant/runs',
          payload: { projectId: project.id, kind: 'assistant_chat', prompt: '盘点进展', agentId: reg.agent.id },
        })
      ).json();
      const claimRes = await trackedApp.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeaders,
        payload: {},
      });
      expect(claimRes.statusCode).toBe(200);

      published.length = 0;
      const delRes = await trackedApp.inject({ method: 'DELETE', url: `/v1/projects/${project.id}` });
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
    } finally {
      await trackedApp.close();
    }
  });

  it('publishes stop commands for running card and assistant runs when deleting an agent', async () => {
    const published: BoardNotification[] = [];
    const streams = new BoardEventStreams();
    const originalPublish = streams.publish;
    streams.publish = n => {
      published.push(n);
      originalPublish(n);
    };
    const trackedApp = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      uploadsRoot: uploadsDir,
      streams,
    });
    try {
      const reg = (
        await trackedApp.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
      ).json();
      const agentHeaders = { authorization: `Bearer ${reg.token}` };
      const project = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/projects',
          payload: { name: '测试项目', defaultAgentId: reg.agent.id },
        })
      ).json();
      const card = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/cards',
          payload: { projectId: project.id, title: '运行中卡片', status: 'doing' },
        })
      ).json();
      await trackedApp.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/processing`,
        headers: agentHeaders,
        payload: { activityText: '处理中' },
      });
      const assistantRun = (
        await trackedApp.inject({
          method: 'POST',
          url: '/v1/assistant/runs',
          payload: { projectId: project.id, kind: 'assistant_chat', prompt: '盘点进展', agentId: reg.agent.id },
        })
      ).json();
      const claimRes = await trackedApp.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: agentHeaders,
        payload: {},
      });
      expect(claimRes.statusCode).toBe(200);

      published.length = 0;
      const delRes = await trackedApp.inject({ method: 'DELETE', url: `/v1/agents/${reg.agent.id}` });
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
    } finally {
      await trackedApp.close();
    }
  });
});
