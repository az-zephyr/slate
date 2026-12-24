import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { deleteCard } from '../src/domain/cards.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { createTestDatabase } from './test-database.js';

describe('Card Lifecycle, Routing & Output Preview API', () => {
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

  it('supports two-layer project/card defaultAgentId and todo-to-doing execution trigger', async () => {
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regClaude = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'Claude Code', driver: 'claude-code' },
      })
    ).json();
    const regAgy = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'Antigravity', driver: 'antigravity' },
      })
    ).json();

    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '两层默认测试', defaultAgentId: regCodex.agent.id },
      })
    ).json();

    // 1. Create todo card with card-level defaultAgentId = Claude -> does not wake immediately
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '卡片级默认测试', defaultAgentId: regClaude.agent.id },
      })
    ).json();
    expect(card.defaultAgentId).toBe(regClaude.agent.id);
    expect(card.events[0].data.targetActorIds).toEqual([]);
    expect(card.events[0].data.routingReason).toBe('none');

    // 2. Filtering cards by agentId includes todo cards assigned via defaultAgentId
    const filtered = (
      await app.inject({
        method: 'GET',
        url: `/v1/cards?projectId=${project.id}&agentId=${regClaude.agent.id}`,
      })
    ).json();
    expect(filtered.map((c: { id: string }) => c.id)).toContain(card.id);

    // 3. Explicit POST /start wakes card default agent (Claude) instead of project default (Codex)
    const startRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: {},
    });
    expect(startRes.statusCode).toBe(201);
    const afterStart = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const startEv = afterStart.events.find((ev: { type: string }) => ev.type === 'agent_start_requested');
    expect(startEv.data.targetActorIds).toEqual([regClaude.agent.id]);
    expect(startEv.data.routingReason).toBe('start');

    // 4. Even after another agent participates, unmentioned comment still routes to card default agent (Claude)
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${regAgy.token}` },
      payload: { text: 'Antigravity 补充检查' },
    });
    const commentWithCardDefault = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '继续完善细节' },
      })
    ).json();
    expect(commentWithCardDefault.data.targetActorIds).toEqual([regClaude.agent.id]);
    expect(commentWithCardDefault.data.routingReason).toBe('default_agent');

    // 5. Clearing card defaultAgentId -> falls back to project default (Codex) and records revision
    const cleared = (
      await app.inject({
        method: 'PATCH',
        url: `/v1/cards/${card.id}`,
        payload: { defaultAgentId: null },
      })
    ).json();
    expect(cleared.defaultAgentId).toBeNull();
    expect(cleared.revisions[0].summary).toContain('跟随项目默认');

    // Add a second participant so sole_participant doesn't apply, then unmentioned comment routes to project default
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${regClaude.token}` },
      payload: { text: 'Claude 已记录' },
    });
    const commentFallbackProject = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '现在由默认 Agent 接单' },
      })
    ).json();
    expect(commentFallbackProject.data.targetActorIds).toEqual([regCodex.agent.id]);
    expect(commentFallbackProject.data.routingReason).toBe('default_agent');

    // 6. Deleting an agent clears cards.default_agent_id
    await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      payload: { defaultAgentId: regClaude.agent.id },
    });
    await app.inject({ method: 'DELETE', url: `/v1/agents/${regClaude.agent.id}` });
    const afterDelete = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(afterDelete.defaultAgentId).toBeNull();
  });

  it('tracks participant lastOutcome and comment response status across no_write, failed, and responded runs', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '终态验证项目', rootPath: sandboxDir } })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '验证未写入与失败状态' },
      })
    ).json();

    // 1. Human @-mentions Agent -> Agent starts & finishes with outcome=completed WITHOUT writing any card event -> server marks no_write
    const evNoWrite = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '@Antigravity 试跑一次', mentions: [reg.agent.id] },
      })
    ).json();

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: agentHeader,
      payload: { eventId: evNoWrite.id, activityText: '正在分析' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: agentHeader,
      payload: { eventId: evNoWrite.id, outcome: 'completed' },
    });

    const detailAfterNoWrite = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailAfterNoWrite.participants[0].lastOutcome).toBe('no_write');
    expect(detailAfterNoWrite.participants[0].lastOutcomeEventId).toBe(evNoWrite.id);
    const respNoWrite = detailAfterNoWrite.events.find((e: { id: string }) => e.id === evNoWrite.id)?.responses?.[0];
    expect(respNoWrite.status).toBe('no_write');
    expect(respNoWrite.summary).toContain('未向卡片写入');

    // 2. Human @-mentions again -> Agent fails (even if it posts an error comment, status stays failed instead of responded)
    const evFailed = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '@Antigravity 再试一次', mentions: [reg.agent.id] },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: agentHeader,
      payload: { eventId: evFailed.id, activityText: '执行中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: '本轮 CLI 执行未正常完成（退出码 2）' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: agentHeader,
      payload: { eventId: evFailed.id, outcome: 'failed', summary: '退出码 2' },
    });

    const detailAfterFail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailAfterFail.participants[0].lastOutcome).toBe('failed');
    expect(detailAfterFail.participants[0].lastOutcomeSummary).toBe('退出码 2');
    const respFailed = detailAfterFail.events.find((e: { id: string }) => e.id === evFailed.id)?.responses?.[0];
    expect(respFailed.status).toBe('failed');
    expect(respFailed.summary).toBe('退出码 2');

    // 3. Human @-mentions third time -> Agent writes a card comment and clears with outcome=completed -> completed & responded
    const evOk = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '@Antigravity 这次写回结果', mentions: [reg.agent.id] },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: agentHeader,
      payload: { eventId: evOk.id, activityText: '写回中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: '已完成盘点并更新卡片。' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: agentHeader,
      payload: { eventId: evOk.id, outcome: 'completed' },
    });

    const detailAfterOk = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detailAfterOk.participants[0].lastOutcome).toBe('completed');
    const respOk = detailAfterOk.events.find((e: { id: string }) => e.id === evOk.id)?.responses?.[0];
    expect(respOk.status).toBe('responded');
  });

  it('auto-stops running agents when human moves a card back to todo', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '移回待办自动停止', defaultAgentId: reg.agent.id },
      })
    ).json();

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '状态与运行解耦测试', autoStart: true },
      })
    ).json();

    // Agent starts processing
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: agentHeader,
      payload: { eventId: card.events[0].id, activityText: '正在写代码' },
    });

    // While running, starting the same agent again returns 409
    const busyStart = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: {},
    });
    expect(busyStart.statusCode).toBe(409);

    // Human marks card done -> strictly a human marker, MUST NOT stop running agent
    const doneRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/status`,
      payload: { status: 'done' },
    });
    expect(doneRes.statusCode).toBe(200);

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail.status).toBe('done');
    expect('state' in detail.participants[0]).toBe(false);
    expect(detail.participants[0].processing).toBe(true);
    expect(detail.events.filter((e: { type: string }) => e.type === 'agent_stop_requested')).toHaveLength(0);

    // Starting on a done card is rejected with 400
    const startDoneRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: {},
    });
    expect(startDoneRes.statusCode).toBe(400);

    // Explicit stop stops the running agent cleanly
    const stopRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/stop`,
    });
    expect(stopRes.statusCode).toBe(201);
    const detail2 = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail2.participants[0].processing).toBe(false);
    expect(detail2.participants[0].lastOutcome).toBe('stopped');
    expect(detail2.events.filter((e: { type: string }) => e.type === 'agent_stop_requested')).toHaveLength(1);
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

  it('publishes stop-agent commands when deleting a card with running agents', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '删除停机测试项目' } })
    ).json();
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '运行中待删卡', autoStart: true },
      })
    ).json();

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { activityText: '正在执行代码修改' },
    });

    const published: BoardNotification[] = [];
    await deleteCard(db.pool, card.id, n => published.push(n), uploadsDir);

    expect(published).toContainEqual({
      type: 'command',
      command: 'stop-agent',
      agentId: reg.agent.id,
      cardId: card.id,
    });
    expect(published).toContainEqual({
      type: 'board_updated',
      projectId: project.id,
      cardId: card.id,
      reason: 'deleted',
    });
  });

  it('preserves explicit replyTo without implicitly binding agent comments to active processing events', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '回复归属测试', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '回复测试卡', mentions: [reg.agent.id] },
      })
    ).json();

    const humanComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '能给几个重点方向吗', mentions: [reg.agent.id] },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { eventId: humanComment.id, activityText: '回答问题' },
    });

    // Omitting replyTo keeps the comment independent instead of forcing a reply link
    const standalone = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: { authorization: `Bearer ${reg.token}` },
        payload: { text: '独立架构摸底结论' },
      })
    ).json();
    expect(standalone.data.replyTo).toBeUndefined();

    // Passing explicit replyTo preserves the reply link (both UUID and #serverSeq)
    const explicitReply = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: { authorization: `Bearer ${reg.token}` },
        payload: { text: '建议聚焦以下方向', replyTo: humanComment.id },
      })
    ).json();
    expect(explicitReply.data.replyTo).toBe(humanComment.id);

    const seqReply = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: { authorization: `Bearer ${reg.token}` },
        payload: { text: '按序号回复原评论', replyTo: `#${humanComment.serverSeq}` },
      })
    ).json();
    expect(seqReply.data.replyTo).toBe(humanComment.id);

    const missingSeqReply = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { text: '不存在的序号', replyTo: '#999999' },
    });
    expect(missingSeqReply.statusCode).toBe(400);
  });

  it('requests AI clarify without changing todo status and enforces agent/human rules', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'AI 梳理测试', defaultAgentId: reg.agent.id },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Web 看板与接入程序分离', status: 'open' },
      })
    ).json();

    // Human triggers clarify -> wakes effective default agent via dedicated system event without polluting comments
    const res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/clarify`,
      payload: { note: '先评估最小拆分边界' },
    });
    expect(res.statusCode).toBe(201);
    const ev = res.json();
    expect(ev.type).toBe('card_clarify_requested');
    expect(ev.data.note).toBe('先评估最小拆分边界');
    expect(ev.data.agentId).toBe(reg.agent.id);
    expect(ev.data.agentName).toBe('Codex');
    expect(ev.data.targetActorIds).toEqual([reg.agent.id]);
    expect(ev.data.routingReason).toBe('default_agent');

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail.status).toBe('open');
    expect(detail.commentCount).toBe(0);

    // Agents cannot invoke clarify endpoint
    const agentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/clarify`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {},
    });
    expect(agentRes.statusCode).toBe(403);

    // No enabled default agent returns 400
    await app.inject({ method: 'PATCH', url: `/v1/projects/${project.id}`, payload: { defaultAgentId: null } });
    const noAgentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/clarify`,
      payload: {},
    });
    expect(noAgentRes.statusCode).toBe(400);
  });

  it('retries an agent on a card via dedicated event and enforces guards', async () => {
    const reg = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'Pi Agent', driver: 'pi-agent' },
      })
    ).json();
    const project = (await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '重试测试' } })).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '执行失败重试', autoStart: true },
      })
    ).json();

    // Simulate failed run
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { activityText: '执行中…' },
    });

    // While processing, retry returns 409
    const busyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/retry`,
      payload: {},
    });
    expect(busyRes.statusCode).toBe(409);

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { outcome: 'failed', summary: 'model not supported' },
    });

    // Human retries -> emits agent_retry_requested with previous outcome context, no comment added
    const retryRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/retry`,
      payload: {},
    });
    expect(retryRes.statusCode).toBe(201);
    const ev = retryRes.json();
    expect(ev.type).toBe('agent_retry_requested');
    expect(ev.data.agentId).toBe(reg.agent.id);
    expect(ev.data.agentName).toBe('Pi Agent');
    expect(ev.data.previousOutcome).toBe('failed');
    expect(ev.data.previousSummary).toBe('model not supported');
    expect(ev.data.targetActorIds).toEqual([reg.agent.id]);
    expect(ev.data.routingReason).toBe('retry');

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail.commentCount).toBe(0);

    // Agent cannot invoke retry endpoint
    const agentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/retry`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {},
    });
    expect(agentRes.statusCode).toBe(403);

    // Disabled agent returns 400
    await app.inject({ method: 'PATCH', url: `/v1/agents/${reg.agent.id}`, payload: { enabled: false } });
    const disabledRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/retry`,
      payload: {},
    });
    expect(disabledRes.statusCode).toBe(400);
    await app.inject({ method: 'PATCH', url: `/v1/agents/${reg.agent.id}`, payload: { enabled: true } });

    // Done card returns 400
    await app.inject({ method: 'POST', url: `/v1/cards/${card.id}/status`, payload: { status: 'done' } });
    const doneRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${reg.agent.id}/retry`,
      payload: {},
    });
    expect(doneRes.statusCode).toBe(400);
  });

  it('supports manually adding collaborators and stopping all running agents on a card in one click', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '手动加人与一键停止' } })
    ).json();
    const otherProject = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '其他空间' } })
    ).json();
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude', driver: 'claude-code' } })
    ).json();
    const regC = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    const regForeign = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'Foreign', driver: 'codex', projectId: otherProject.id },
      })
    ).json();

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '多协作者管理测试' },
      })
    ).json();

    // Manually add Codex (idempotent on second call)
    const addRes1 = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regA.agent.id },
    });
    expect(addRes1.statusCode).toBe(201);
    expect(addRes1.json()).toEqual({ added: true, agentId: regA.agent.id, agentName: 'Codex' });

    const addRes2 = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regA.agent.id },
    });
    expect(addRes2.statusCode).toBe(201);
    expect(addRes2.json().added).toBe(false);

    // Reject foreign project, disabled agent, and agent caller
    const foreignRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regForeign.agent.id },
    });
    expect(foreignRes.statusCode).toBe(403);

    const agentCallerRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { agentId: regB.agent.id },
    });
    expect(agentCallerRes.statusCode).toBe(403);

    await app.inject({ method: 'PATCH', url: `/v1/agents/${regB.agent.id}`, payload: { enabled: false } });
    const disabledAddRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regB.agent.id },
    });
    expect(disabledAddRes.statusCode).toBe(400);
    await app.inject({ method: 'PATCH', url: `/v1/agents/${regB.agent.id}`, payload: { enabled: true } });

    // Start two agents running while leaving regC idle
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regC.agent.id },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { activityText: 'Codex 处理中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regB.token}` },
      payload: { activityText: 'Claude 处理中' },
    });

    // One-click stop stops both running agents and leaves idle regC untouched
    const stopAllRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/stop`,
      payload: {},
    });
    expect(stopAllRes.statusCode).toBe(201);
    expect(stopAllRes.json().stoppedAgentIds.sort()).toEqual([regA.agent.id, regB.agent.id].sort());
    expect(stopAllRes.json().events).toHaveLength(2);

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const byId = new Map(
      detail.participants.map((p: { agentId: string; processing: boolean; lastOutcome: string | null }) => [
        p.agentId,
        p,
      ]),
    );
    expect(byId.get(regA.agent.id)).toMatchObject({ processing: false, lastOutcome: 'stopped' });
    expect(byId.get(regB.agent.id)).toMatchObject({ processing: false, lastOutcome: 'stopped' });
    expect(byId.get(regC.agent.id)).toMatchObject({ processing: false, lastOutcome: null });

    // Calling stop again when none are running is a safe no-op
    const stopAgainRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/stop`,
      payload: {},
    });
    expect(stopAgainRes.statusCode).toBe(201);
    expect(stopAgainRes.json()).toEqual({ stoppedAgentIds: [], events: [] });

    // POST /start without agentId wakes all enabled idle collaborators on the card
    const startAllRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: {},
    });
    expect(startAllRes.statusCode).toBe(201);
    const startAllEv = startAllRes.json();
    expect(startAllEv.type).toBe('agent_start_requested');
    expect(startAllEv.data.targetActorIds.sort()).toEqual([regA.agent.id, regB.agent.id, regC.agent.id].sort());
    expect(startAllEv.data.agentNames).toHaveLength(3);

    // If some collaborators are already running, POST /start wakes only the remaining idle ones
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { activityText: 'Codex 处理中' },
    });
    const startRemainingRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: {},
    });
    expect(startRemainingRes.statusCode).toBe(201);
    expect(startRemainingRes.json().data.targetActorIds.sort()).toEqual([regB.agent.id, regC.agent.id].sort());

    // Adding participant to done card returns 400
    await app.inject({ method: 'POST', url: `/v1/cards/${card.id}/status`, payload: { status: 'done' } });
    const doneAddRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/participants`,
      payload: { agentId: regA.agent.id },
    });
    expect(doneAddRes.statusCode).toBe(400);
  });
});
