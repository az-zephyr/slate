import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { BoardEventStreams } from '../src/http/event-stream.js';
import { createTestDatabase } from './test-database.js';

describe('Projects API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;
  let published: BoardNotification[];

  beforeEach(async () => {
    db = await createTestDatabase('projects');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-projects-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-projects-uploads-'));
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

  it('supports projects with rootPath/defaultAgent, multi-CLI registration, @ routing, and parallel self-aware status', async () => {
    // 1. Register Codex, Claude Code, and Antigravity
    const regCodex = await registerAgent({ name: 'Codex', driver: 'codex' });
    const regClaude = await registerAgent({ name: 'Claude Code', driver: 'claude-code' });
    const regAgy = await registerAgent({ name: 'Antigravity', driver: 'antigravity' });

    expect(regCodex.agent.authMode).toBe('device_flow');
    expect(regClaude.agent.authMode).toBe('local_session');
    expect(regAgy.agent.authMode).toBe('local_session');

    // 2. Create project with real rootPath + default primary agent = Codex
    const project = await createProject({
      name: '核心应用',
      rootPath: sandboxDir,
      defaultAgentId: regCodex.agent.id,
      parallelMode: 'auto',
    });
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

  it('enforces project deletion 404 vs 422 ordering and blocks cross-project defaultAgentId on creation', async () => {
    const project1 = await createProject({ name: '唯一项目', rootPath: sandboxDir });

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
    const scopedAgent = await registerAgent({ name: '项目专属 Codex', driver: 'codex', projectId: project1.id });
    const badCreate = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      payload: { name: '冲突项目', defaultAgentId: scopedAgent.agent.id },
    });
    expect(badCreate.statusCode).toBe(400);

    // Creating a second valid project allows deleting the first one
    const project2 = await createProject({ name: '第二个项目' });
    const okDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${project2.id}`,
    });
    expect(okDelete.statusCode).toBe(200);
  });

  it('auto-fills project defaultAgentId on registration, creation, rebinding, and deletion', async () => {
    // 1. Project created before any agent exists starts with null defaultAgentId.
    const earlyProject = await createProject({ name: '先建的项目' });
    expect(earlyProject.defaultAgentId).toBeNull();

    // 2. Registering the first global agent fills projects missing a default agent.
    const regCodex = await registerAgent({ name: 'Codex', driver: 'codex' });
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBe(regCodex.agent.id);

    // 3. Register a second global agent and report it online; new projects without explicit default prefer online agent.
    const regClaude = await registerAgent({ name: 'Claude Code', driver: 'claude-code' });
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
    const newProject = await createProject({ name: '后建的项目' });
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
    expect(await getProjectDefaultAgentId(newProject.id)).toBe(regClaude.agent.id);
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBe(regCodex.agent.id);

    // 5. Deleting earlyProject's default (Codex) falls back to null when the only remaining agent is scoped elsewhere,
    //    then promoting Claude back to global fills earlyProject automatically.
    await app.inject({ method: 'DELETE', url: `/v1/agents/${regCodex.agent.id}` });
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBeNull();
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${regClaude.agent.id}`,
      payload: { projectId: null },
    });
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBe(regClaude.agent.id);

    // 6. Deleting a default agent falls back to another enabled agent, and deleting the last one falls back to null.
    const regAgy = await registerAgent({ name: 'Antigravity', driver: 'antigravity' });
    await app.inject({ method: 'DELETE', url: `/v1/agents/${regClaude.agent.id}` });
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBe(regAgy.agent.id);
    expect(await getProjectDefaultAgentId(newProject.id)).toBe(regAgy.agent.id);

    await app.inject({ method: 'DELETE', url: `/v1/agents/${regAgy.agent.id}` });
    expect(await getProjectDefaultAgentId(earlyProject.id)).toBeNull();
    expect(await getProjectDefaultAgentId(newProject.id)).toBeNull();
  });

  it('publishes stop commands for running card agents and assistant runs when deleting a project', async () => {
    const reg = await registerAgent({ name: 'Codex', driver: 'codex' });
    const agentHeaders = { authorization: `Bearer ${reg.token}` };
    await createProject({ name: '保留项目' });
    const project = await createProject({ name: '待删项目', defaultAgentId: reg.agent.id });
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '运行中卡片', status: 'doing' },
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
    const delRes = await app.inject({ method: 'DELETE', url: `/v1/projects/${project.id}` });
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
  });
});
