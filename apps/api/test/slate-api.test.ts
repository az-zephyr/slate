import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { cancelAssistantRun, claimNextAssistantRun, streamAssistantRunDelta } from '../src/domain/assistant.js';
import { fetchCardCountsByCards } from '../src/domain/cards/shared.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { createTestDatabase } from './test-database.js';

describe('V2 Collaborative Kanban API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('v2');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-sandbox-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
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

    // 3. Human creates a card WITHOUT @ -> routed to default primary agent (Codex)
    const card1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '设计并实现登录页' },
      })
    ).json();
    expect(card1.events[0].data.targetActorIds).toEqual([regCodex.agent.id]);
    expect(card1.events[0].data.routingReason).toBe('default_agent');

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

    // 7. Multi-participant comment WITHOUT @ -> silent public note (targetActorIds = [])
    const silentNote = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card2.id}/comments`,
        payload: { text: '记个备忘：明天发版前再复核一次' },
      })
    ).json();
    expect(silentNote.data.targetActorIds).toEqual([]);
    expect(silentNote.data.routingReason).toBe('none');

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

    // Card summary & detail surface pendingDecisionCount = 1 and pinned decision
    const cardsList = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(cardsList[0].pendingDecisionCount).toBe(1);
    const detailBefore = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailBefore.decisions).toHaveLength(1);
    expect(detailBefore.decisions[0].question).toContain('登录失效后');

    // 2. Human resolves decision with one click -> wakes Claude Code via comment event
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions/${decision.id}/resolve`,
      payload: { optionId: 'modal', note: '按推荐方案直接改' },
    });
    expect(resolveRes.statusCode).toBe(200);
    const resolved = resolveRes.json();
    expect(resolved.decision.status).toBe('resolved');
    expect(resolved.decision.selectedOptionLabel).toBe('页内弹窗重登');
    expect(resolved.event.data.targetActorIds).toEqual([regClaude.agent.id]);
    expect(resolved.event.data.text).toContain('页内弹窗重登');

    // Pending decision count drops back to 0
    const cardsAfter = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(cardsAfter[0].pendingDecisionCount).toBe(0);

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

  it('parses includeArchived query booleans strictly without treating "false" or "0" as true', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '归档测试项目', rootPath: sandboxDir },
      })
    ).json();
    const activeCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '活跃卡片' },
      })
    ).json();
    const archivedCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '已归档卡片' },
      })
    ).json();
    const archiveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${archivedCard.id}/archive`,
      payload: { archived: true },
    });
    expect(archiveRes.statusCode).toBe(200);

    for (const query of ['', '&includeArchived=false', '&includeArchived=0']) {
      const res = await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}${query}` });
      expect(res.statusCode).toBe(200);
      expect(res.json().map((c: { id: string }) => c.id)).toEqual([activeCard.id]);
    }

    for (const query of ['&includeArchived=true', '&includeArchived=1']) {
      const res = await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}${query}` });
      expect(res.statusCode).toBe(200);
      expect(
        res
          .json()
          .map((c: { id: string }) => c.id)
          .sort(),
      ).toEqual([activeCard.id, archivedCard.id].sort());
    }

    const invalidRes = await app.inject({
      method: 'GET',
      url: `/v1/cards?projectId=${project.id}&includeArchived=yes`,
    });
    expect(invalidRes.statusCode).toBe(400);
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

  it('bounds output file preview reads at 64 KiB and computes multi-agent event responses accurately', async () => {
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Alpha', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Beta', driver: 'claude-code' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '预览与响应测试', rootPath: sandboxDir },
      })
    ).json();

    // 1. Batched mention resolution preserves mention order and validates missing agents
    const badMentionRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '缺失 Agent 测试',
        mentions: [regA.agent.id, '00000000-0000-4000-8000-000000000099'],
      },
    });
    expect(badMentionRes.statusCode).toBe(400);

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: {
          projectId: project.id,
          title: '多 Agent 响应追踪',
          mentions: [regB.agent.id, regA.agent.id],
        },
      })
    ).json();
    const createEvent = card.events[0];
    expect(createEvent.data.targetActorIds).toEqual([regB.agent.id, regA.agent.id]);
    expect(createEvent.responses).toEqual([
      { agentId: regB.agent.id, agentName: 'Beta', driver: 'claude-code', status: 'pending' },
      { agentId: regA.agent.id, agentName: 'Alpha', driver: 'codex', status: 'pending' },
    ]);

    // 2. Agent B starts processing the createEvent; Agent A responds with a comment
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regB.token}` },
      payload: { eventId: createEvent.id, activityText: '分析中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { text: 'Alpha 已处理完毕' },
    });

    // Human posts a second follow-up mentioning both agents (neither has responded after this event yet)
    const followUp = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '请继续补充', mentions: [regA.agent.id, regB.agent.id] },
      })
    ).json();

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const ev1 = detail.events.find((e: { id: string }) => e.id === createEvent.id);
    const ev2 = detail.events.find((e: { id: string }) => e.id === followUp.id);
    expect(ev1.responses).toEqual([
      { agentId: regB.agent.id, agentName: 'Beta', driver: 'claude-code', status: 'processing' },
      { agentId: regA.agent.id, agentName: 'Alpha', driver: 'codex', status: 'responded' },
    ]);
    // Lease is scoped to ev1, so on ev2 both agents are still pending
    expect(ev2.responses).toEqual([
      { agentId: regA.agent.id, agentName: 'Alpha', driver: 'codex', status: 'pending' },
      { agentId: regB.agent.id, agentName: 'Beta', driver: 'claude-code', status: 'pending' },
    ]);

    // 3. Output preview boundary: exact 64 KiB -> not truncated; > 64 KiB -> truncated to exact 64 KiB
    const exactContent = 'a'.repeat(64 * 1024);
    const largeContent = `${'b'.repeat(64 * 1024)}TAIL_OVERFLOW`;
    writeFileSync(path.join(sandboxDir, 'exact.txt'), exactContent);
    writeFileSync(path.join(sandboxDir, 'large.txt'), largeContent);

    const exactOut = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/outputs`,
        headers: { authorization: `Bearer ${regA.token}` },
        payload: { label: '恰好 64KB', path: 'exact.txt' },
      })
    ).json();
    const largeOut = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/outputs`,
        headers: { authorization: `Bearer ${regA.token}` },
        payload: { label: '超出 64KB', path: 'large.txt' },
      })
    ).json();

    const exactPreview = (
      await app.inject({
        method: 'GET',
        url: `/v1/cards/${card.id}/outputs/${exactOut.output.id}/preview`,
      })
    ).json();
    expect(exactPreview.truncated).toBe(false);
    expect(exactPreview.content.length).toBe(64 * 1024);

    const largePreview = (
      await app.inject({
        method: 'GET',
        url: `/v1/cards/${card.id}/outputs/${largeOut.output.id}/preview`,
      })
    ).json();
    expect(largePreview.truncated).toBe(true);
    expect(largePreview.content).toBe('b'.repeat(64 * 1024));
  });

  it('prevents multi-level parent cycles, preserves metadata on reorder/archive, and enforces card error and project boundaries', async () => {
    const projectA = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '边界项目 A', rootPath: sandboxDir },
      })
    ).json();
    const projectB = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '边界项目 B', rootPath: sandboxDir },
      })
    ).json();

    const defaultAgentA = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'A 默认 Agent', driver: 'codex', projectId: projectA.id },
      })
    ).json();
    const replyAgentA = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'A 协作者', driver: 'claude-code', projectId: projectA.id },
      })
    ).json();
    const scopedAgentB = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'B 专属 Agent', driver: 'antigravity', projectId: projectB.id },
      })
    ).json();
    await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${projectA.id}`,
      payload: { defaultAgentId: defaultAgentA.agent.id },
    });

    // 1. Multi-level parent cycle detection & 404/400 parentId validation
    const cardA = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, title: '卡片 A', skipDefaultAgent: true },
      })
    ).json();
    const cardB = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, parentId: cardA.id, title: '卡片 B', skipDefaultAgent: true },
      })
    ).json();
    const cardC = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, parentId: cardB.id, title: '卡片 C', skipDefaultAgent: true },
      })
    ).json();
    const cardOtherProj = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectB.id, title: '项目 B 卡片', skipDefaultAgent: true },
      })
    ).json();

    // Direct self-cycle (A -> A), 2-hop cycle (A -> B -> A), and 3-hop cycle (A -> C -> B -> A)
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardA.id } })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardB.id } })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardC.id } })).statusCode,
    ).toBe(400);

    // Non-existent parentId returns 404; cross-project parentId returns 400
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/v1/cards/${cardA.id}`,
          payload: { parentId: '00000000-0000-4000-8000-000000000099' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardOtherProj.id } }))
        .statusCode,
    ).toBe(400);

    // Valid reparenting (C -> A) and detaching (C -> null) still succeed
    const reparented = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardC.id}`, payload: { parentId: cardA.id } })
    ).json();
    expect(reparented.parentId).toBe(cardA.id);
    const detached = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardC.id}`, payload: { parentId: null } })
    ).json();
    expect(detached.parentId).toBeNull();

    // 2. Same-status reorder in done column preserves completedAt & version; no-op update/archive are idempotent
    const doneRes = (
      await app.inject({ method: 'POST', url: `/v1/cards/${cardA.id}/status`, payload: { status: 'done' } })
    ).json();
    expect(doneRes.changed).toBe(true);
    const fixedPast = '2026-01-01T00:00:00.000000Z';
    await db.pool.query('UPDATE cards SET completed_at = $2, updated_at = $2 WHERE id = $1', [cardA.id, fixedPast]);

    const reorderDone = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardA.id}/status`,
        payload: { status: 'done', position: 7 },
      })
    ).json();
    expect(reorderDone.changed).toBe(false);
    expect(reorderDone.card.position).toBe(7);
    expect(reorderDone.card.version).toBe(doneRes.card.version);
    expect(reorderDone.card.completedAt).toBe('2026-01-01T00:00:00.000Z');

    // Exact same position reorder & no-op PATCH leave updatedAt untouched
    await db.pool.query('UPDATE cards SET updated_at = $2 WHERE id = $1', [cardA.id, fixedPast]);
    const samePosRes = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardA.id}/status`,
        payload: { status: 'done', position: 7 },
      })
    ).json();
    expect(samePosRes.card.updatedAt).toBe('2026-01-01T00:00:00.000Z');

    const noopPatch = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { title: '卡片 A' } })
    ).json();
    expect(noopPatch.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(noopPatch.version).toBe(doneRes.card.version);

    // Archiving an already-archived card preserves original archivedAt
    await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: true } });
    await db.pool.query('UPDATE cards SET archived_at = $2, updated_at = $2 WHERE id = $1', [cardC.id, fixedPast]);
    await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: true } });
    const archivedDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${cardC.id}` })).json();
    expect(archivedDetail.archivedAt).toBe('2026-01-01T00:00:00.000Z');

    // 3. dismissCardDecision returns 404 when missing and 409 when already dismissed or resolved
    const ask1 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/decisions`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { question: '决策 1' },
      })
    ).json();
    const ask2 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/decisions`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { question: '决策 2' },
      })
    ).json();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${cardB.id}/decisions/00000000-0000-4000-8000-000000000099/dismiss`,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask1.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask1.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${cardB.id}/decisions/${ask2.id}/resolve`,
          payload: { note: '通过', wakeAgent: false },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask2.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(409);

    // 4. Cross-project output preview & stopCardAgent are blocked with 403
    writeFileSync(path.join(sandboxDir, 'secret-a.txt'), 'project A private output');
    const outA = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/outputs`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { label: '项目 A 产物', path: 'secret-a.txt' },
      })
    ).json();

    const crossPreview = await app.inject({
      method: 'GET',
      url: `/v1/cards/${cardB.id}/outputs/${outA.output.id}/preview`,
      headers: { authorization: `Bearer ${scopedAgentB.token}` },
    });
    expect(crossPreview.statusCode).toBe(403);

    const sameProjectPreview = await app.inject({
      method: 'GET',
      url: `/v1/cards/${cardB.id}/outputs/${outA.output.id}/preview`,
      headers: { authorization: `Bearer ${replyAgentA.token}` },
    });
    expect(sameProjectPreview.statusCode).toBe(200);
    expect(sameProjectPreview.json().content).toBe('project A private output');

    const crossStop = await app.inject({
      method: 'POST',
      url: `/v1/cards/${cardB.id}/agents/${scopedAgentB.agent.id}/stop`,
    });
    expect(crossStop.statusCode).toBe(403);

    // 5. Replying to a subsequently disabled agent does not wake it or fall back to defaultAgent
    const agentComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/comments`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { text: '协作者留言' },
      })
    ).json();
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${replyAgentA.agent.id}`,
      payload: { enabled: false },
    });

    const replyToDisabled = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/comments`,
        payload: { text: '回复已停用协作者', replyTo: agentComment.id },
      })
    ).json();
    expect(replyToDisabled.data.targetActorIds).toEqual([]);
    expect(replyToDisabled.data.routingReason).toBe('none');
  });

  it('rejects duplicate checklist item IDs on card creation and update', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '清单校验项目' } })
    ).json();

    const createDupRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '重复清单项建卡',
        checklist: [
          { id: 'c1', text: '步骤一' },
          { id: ' c1 ', text: '步骤二' },
        ],
      },
    });
    expect(createDupRes.statusCode).toBe(400);

    const validCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: {
          projectId: project.id,
          title: '正常清单建卡',
          checklist: [{ id: 'c1', text: '步骤一' }],
        },
      })
    ).json();
    expect(validCard.checklistTotal).toBe(1);

    const updateDupRes = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${validCard.id}`,
      payload: {
        checklist: [
          { id: 'c1', text: '步骤一', done: true },
          { id: 'c1', text: '重复项', done: false },
        ],
      },
    });
    expect(updateDupRes.statusCode).toBe(400);
  });

  it('batch-aggregates comment and pending decision counts across card list, detail children, status changes, and >500 ID chunks', async () => {
    const agent = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'BatchAgent', driver: 'codex' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${agent.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '批量聚合测试项目' } })
    ).json();

    const parentCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '父卡片' },
      })
    ).json();
    const childCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, parentId: parentCard.id, title: '子卡片' },
      })
    ).json();
    const emptyCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '无评论无决策卡片' },
      })
    ).json();

    // Non-comment events should never inflate commentCount.
    await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${emptyCard.id}`,
      payload: { body: '仅更新正文，无评论' },
    });

    // Parent card: 1 human comment + 2 decisions (each appends 1 comment), then resolve 1 decision (+1 comment) => 4 comments, 1 pending decision.
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/comments`,
      payload: { text: '人工说明' },
    });
    const parentDec1 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/decisions`,
        headers: agentHeader,
        payload: {
          question: '选择缓存方案？',
          options: [
            { id: 'mem', label: '内存' },
            { id: 'sqlite', label: 'SQLite' },
          ],
        },
      })
    ).json();
    const parentDec2Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/decisions`,
      headers: agentHeader,
      payload: {
        question: '是否开启限流？',
        options: [
          { id: 'yes', label: '开启' },
          { id: 'no', label: '暂不开启' },
        ],
      },
    });
    expect(parentDec2Res.statusCode).toBe(201);
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/decisions/${parentDec1.id}/resolve`,
      payload: { optionId: 'sqlite', wakeAgent: false },
    });
    expect(resolveRes.statusCode).toBe(200);

    // Child card: 2 open-ended decisions (2 comments), dismiss 1 (0 extra comments) => 2 comments, 1 pending decision.
    const childDec1Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions`,
      headers: agentHeader,
      payload: { question: '子任务决策 1' },
    });
    expect(childDec1Res.statusCode).toBe(201);
    const childDec1 = childDec1Res.json();
    const childDec2Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions`,
      headers: agentHeader,
      payload: { question: '子任务决策 2' },
    });
    expect(childDec2Res.statusCode).toBe(201);
    const dismissRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions/${childDec1.id}/dismiss`,
    });
    expect(dismissRes.statusCode).toBe(200);

    const list = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json() as Array<{
      id: string;
      commentCount: number;
      pendingDecisionCount: number;
    }>;
    const byId = new Map(list.map(c => [c.id, c]));
    expect(byId.get(parentCard.id)).toMatchObject({ commentCount: 4, pendingDecisionCount: 1 });
    expect(byId.get(childCard.id)).toMatchObject({ commentCount: 2, pendingDecisionCount: 1 });
    expect(byId.get(emptyCard.id)).toMatchObject({ commentCount: 0, pendingDecisionCount: 0 });

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${parentCard.id}` })).json();
    expect(detail.commentCount).toBe(4);
    expect(detail.pendingDecisionCount).toBe(1);
    expect(detail.children).toHaveLength(1);
    expect(detail.children[0]).toMatchObject({
      id: childCard.id,
      commentCount: 2,
      pendingDecisionCount: 1,
    });
    expect(detail.children[0].participants).toHaveLength(1);
    expect(detail.children[0].participants[0].agentId).toBe(agent.agent.id);

    const moved = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/status`,
        payload: { status: 'doing' },
      })
    ).json();
    expect(moved.changed).toBe(true);
    expect(moved.card).toMatchObject({ commentCount: 4, pendingDecisionCount: 1 });

    const noop = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/status`,
        payload: { status: 'doing' },
      })
    ).json();
    expect(noop.changed).toBe(false);
    expect(noop.card).toMatchObject({ commentCount: 4, pendingDecisionCount: 1 });

    // Direct helper verification: empty input, duplicate IDs, and chunking beyond 500 IDs.
    expect((await fetchCardCountsByCards(db.pool, [])).size).toBe(0);
    const paddedIds = [
      parentCard.id,
      parentCard.id,
      ...Array.from({ length: 505 }, (_, i) => `missing-card-${i}`),
      childCard.id,
      emptyCard.id,
    ];
    const chunkedCounts = await fetchCardCountsByCards(db.pool, paddedIds);
    expect(chunkedCounts.get(parentCard.id)).toEqual({ commentCount: 4, pendingDecisionCount: 1 });
    expect(chunkedCounts.get(childCard.id)).toEqual({ commentCount: 2, pendingDecisionCount: 1 });
    expect(chunkedCounts.has(emptyCard.id)).toBe(false);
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

  it('avoids UTF-8 replacement garbling on 64 KiB output truncation and expands tilde paths safely', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'UTF-8 预览测试', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '多字节截断测试卡' },
      })
    ).json();

    // 1. Multi-byte UTF-8 boundary cases around 64 KiB
    const cases = [
      {
        file: 'utf8-3b-split1.txt',
        content: `${'a'.repeat(64 * 1024 - 1)}中`,
        expected: 'a'.repeat(64 * 1024 - 1),
        truncated: true,
      },
      {
        file: 'utf8-3b-split2.txt',
        content: `${'a'.repeat(64 * 1024 - 2)}中`,
        expected: 'a'.repeat(64 * 1024 - 2),
        truncated: true,
      },
      {
        file: 'utf8-4b-split3.txt',
        content: `${'a'.repeat(64 * 1024 - 3)}🚀`,
        expected: 'a'.repeat(64 * 1024 - 3),
        truncated: true,
      },
      {
        file: 'utf8-3b-exact.txt',
        content: `${'a'.repeat(64 * 1024 - 3)}中`,
        expected: `${'a'.repeat(64 * 1024 - 3)}中`,
        truncated: false,
      },
      {
        file: 'utf8-3b-exact-plus1.txt',
        content: `${'a'.repeat(64 * 1024 - 3)}中!`,
        expected: `${'a'.repeat(64 * 1024 - 3)}中`,
        truncated: true,
      },
    ];

    for (const tc of cases) {
      writeFileSync(path.join(sandboxDir, tc.file), tc.content, 'utf8');
      const added = (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${card.id}/outputs`,
          payload: { label: tc.file, path: tc.file },
        })
      ).json();
      const preview = (
        await app.inject({
          method: 'GET',
          url: `/v1/cards/${card.id}/outputs/${added.output.id}/preview`,
        })
      ).json();
      expect(preview.truncated).toBe(tc.truncated);
      expect(preview.content).toBe(tc.expected);
      expect(preview.content).not.toContain('\uFFFD');
    }

    // 2. Tilde (~/) expansion for project rootPath and output.path while keeping directory isolation intact
    const fakeHome = mkdtempSync(path.join(tmpdir(), 'wb-v2-home-'));
    const previousHome = process.env.HOME;
    try {
      process.env.HOME = fakeHome;
      const tildeProjectDir = path.join(fakeHome, 'demo-proj');
      mkdirSync(path.join(tildeProjectDir, 'docs'), { recursive: true });
      writeFileSync(path.join(tildeProjectDir, 'docs', 'report.md'), '# 波浪线路径预览\n正常读取', 'utf8');
      writeFileSync(path.join(fakeHome, 'outside-secret.txt'), 'TOP_SECRET', 'utf8');

      const tildeProject = (
        await app.inject({
          method: 'POST',
          url: '/v1/projects',
          payload: { name: '波浪线项目', rootPath: '~/demo-proj' },
        })
      ).json();
      const tildeCard = (
        await app.inject({
          method: 'POST',
          url: '/v1/cards',
          payload: { projectId: tildeProject.id, title: '波浪线预览卡片' },
        })
      ).json();

      const relOut = (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${tildeCard.id}/outputs`,
          payload: { label: '相对路径产出', path: 'docs/report.md' },
        })
      ).json();
      const tildeOut = (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${tildeCard.id}/outputs`,
          payload: { label: '波浪线路径产出', path: '~/demo-proj/docs/report.md' },
        })
      ).json();
      const doubleSlashTildeOut = (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${tildeCard.id}/outputs`,
          payload: { label: '双斜杠波浪线产出', path: '~//demo-proj/docs/report.md' },
        })
      ).json();
      const outsideTildeOut = (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${tildeCard.id}/outputs`,
          payload: { label: '越权波浪线路径', path: '~/outside-secret.txt' },
        })
      ).json();

      const relPreview = await app.inject({
        method: 'GET',
        url: `/v1/cards/${tildeCard.id}/outputs/${relOut.output.id}/preview`,
      });
      expect(relPreview.statusCode).toBe(200);
      expect(relPreview.json().content).toContain('# 波浪线路径预览');

      const tildePreview = await app.inject({
        method: 'GET',
        url: `/v1/cards/${tildeCard.id}/outputs/${tildeOut.output.id}/preview`,
      });
      expect(tildePreview.statusCode).toBe(200);
      expect(tildePreview.json().content).toContain('正常读取');

      const doubleSlashPreview = await app.inject({
        method: 'GET',
        url: `/v1/cards/${tildeCard.id}/outputs/${doubleSlashTildeOut.output.id}/preview`,
      });
      expect(doubleSlashPreview.statusCode).toBe(200);
      expect(doubleSlashPreview.json().content).toContain('正常读取');

      const outsidePreview = await app.inject({
        method: 'GET',
        url: `/v1/cards/${tildeCard.id}/outputs/${outsideTildeOut.output.id}/preview`,
      });
      expect(outsidePreview.statusCode).toBe(403);
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
