import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardAgentRun, CardRunStepStreamEvent } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { BoardEventStreams } from '../src/http/event-stream.js';
import { createTestDatabase } from './test-database.js';

describe('Card Agent Runs & Execution Step Stream API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('card-runs');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-runs-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-runs-uploads-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('tracks live run lifecycle, appends bounded steps, closes orphaned runs, and finalizes no_write / completed runs', async () => {
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude', driver: 'claude-code' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '执行步骤流测试', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '测试实时步骤流' },
      })
    ).json();
    const triggerComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        payload: { text: '@Codex 开始调研', mentions: [regA.agent.id] },
      })
    ).json();

    const runId1 = randomUUID();
    // 1. Start run via processing heartbeat
    const procRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: {
        runId: runId1,
        eventId: triggerComment.id,
        activityText: '正在读取卡片',
        workDir: sandboxDir,
        branch: 'slate/test/codex',
      },
    });
    expect(procRes.statusCode).toBe(200);

    // 2. Append structured steps
    const stepRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/runs/steps`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: {
        runId: runId1,
        eventId: triggerComment.id,
        steps: [
          { kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' },
          { kind: 'command', title: '执行命令', detail: 'rg "CardDrawer" apps/web' },
        ],
      },
    });
    expect(stepRes.statusCode).toBe(200);
    expect(stepRes.json()).toEqual({ ok: true, runId: runId1, stepCount: 2, truncated: false });

    // 3. Another agent cannot append to runId1
    const forbiddenStep = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/runs/steps`,
      headers: { authorization: `Bearer ${regB.token}` },
      payload: {
        runId: runId1,
        steps: [{ kind: 'tool', title: '越权步骤' }],
      },
    });
    expect(forbiddenStep.statusCode).toBe(403);

    // 4. Cap steps at 80 (append 5 batches of 20 -> total 102, kept last 80, truncated=true)
    for (let batch = 0; batch < 5; batch++) {
      const steps = Array.from({ length: 20 }, (_, idx) => ({
        kind: 'tool' as const,
        title: `步骤 ${batch * 20 + idx + 3}`,
      }));
      const res = await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/runs/steps`,
        headers: { authorization: `Bearer ${regA.token}` },
        payload: { runId: runId1, steps },
      });
      expect(res.statusCode).toBe(200);
    }

    // 5. Finalize without agent write -> resolved to no_write
    const clearRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runId1, eventId: triggerComment.id, outcome: 'completed' },
    });
    expect(clearRes.statusCode).toBe(200);

    // 6. Start a second run, write a comment, leave an orphaned running run and start a third run to verify auto-close
    const runId2 = randomUUID();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runId2, eventId: triggerComment.id, activityText: '第二轮中断' },
    });
    const runId3 = randomUUID();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runId3, eventId: triggerComment.id, activityText: '第三轮执行中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { text: '已完成分析并更新卡片' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runId3, eventId: triggerComment.id, outcome: 'completed' },
    });

    const listRes = await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/runs?limit=10` });
    expect(listRes.statusCode).toBe(200);
    const runs = (listRes.json() as { runs: CardAgentRun[] }).runs;
    expect(runs).toHaveLength(3);

    const byId = new Map(runs.map(r => [r.id, r]));
    const r1 = byId.get(runId1)!;
    expect(r1.status).toBe('no_write');
    expect(r1.stepCount).toBe(102);
    expect(r1.steps).toHaveLength(80);
    expect(r1.truncated).toBe(true);
    expect(r1.steps[0]?.seq).toBe(23);
    expect(r1.steps.at(-1)?.seq).toBe(102);
    expect(r1.finishedAt).toBeTruthy();

    const r2 = byId.get(runId2)!;
    expect(r2.status).toBe('stopped');
    expect(r2.summary).toContain('上次执行未正常上报结束');

    const r3 = byId.get(runId3)!;
    expect(r3.status).toBe('completed');
    expect(r3.finishedAt).toBeTruthy();
  });

  it('closes running card_agent_runs when stopping an agent or moving a card back to todo', async () => {
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude', driver: 'claude-code' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '止停收口测试', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '离线止停测试卡片', status: 'doing' },
      })
    ).json();

    const runA = randomUUID();
    const runB = randomUUID();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runA, activityText: 'Agent A 执行中' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regB.token}` },
      payload: { runId: runB, activityText: 'Agent B 执行中' },
    });

    // Stop Agent A (simulating offline/crashed agent that never calls processing/clear)
    const stopRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/agents/${regA.agent.id}/stop`,
    });
    expect(stopRes.statusCode).toBe(201);

    const afterStopRuns = (
      (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/runs?limit=10` })).json() as {
        runs: CardAgentRun[];
      }
    ).runs;
    const byIdAfterStop = new Map(afterStopRuns.map(r => [r.id, r]));
    expect(byIdAfterStop.get(runA)?.status).toBe('stopped');
    expect(byIdAfterStop.get(runA)?.summary).toBe('已请求停止');
    expect(byIdAfterStop.get(runA)?.finishedAt).toBeTruthy();
    // Agent B's run must remain unaffected
    expect(byIdAfterStop.get(runB)?.status).toBe('running');
    expect(byIdAfterStop.get(runB)?.finishedAt).toBeNull();

    // Moving the card back to todo automatically stops remaining running agent B and closes its run
    const moveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/status`,
      payload: { status: 'todo' },
    });
    expect(moveRes.statusCode).toBe(200);

    const afterMoveRuns = (
      (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/runs?limit=10` })).json() as {
        runs: CardAgentRun[];
      }
    ).runs;
    const runBAfterMove = afterMoveRuns.find(r => r.id === runB);
    expect(runBAfterMove?.status).toBe('stopped');
    expect(runBAfterMove?.summary).toBe('卡片已移回待办，已自动停止');
    expect(runBAfterMove?.finishedAt).toBeTruthy();

    // Subsequent processing/clear from an online agent remains idempotent and updates summary
    const lateClear = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runA, outcome: 'stopped', summary: '已停止本轮执行' },
    });
    expect(lateClear.statusCode).toBe(200);
    const finalRuns = (
      (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/runs?limit=10` })).json() as {
        runs: CardAgentRun[];
      }
    ).runs;
    expect(finalRuns.find(r => r.id === runA)?.summary).toBe('已停止本轮执行');
  });

  it('publishes card_run_step SSE events to human streams only and filters by projectId', () => {
    const streams = new BoardEventStreams();
    const humanFrames: string[] = [];
    const otherProjectFrames: string[] = [];
    const agentFrames: string[] = [];

    const makeMockRes = (sink: string[]) =>
      ({
        destroyed: false,
        on: () => {},
        write: (chunk: string) => {
          sink.push(chunk);
          return true;
        },
        destroy: () => {},
        end: () => {},
      }) as unknown as Parameters<BoardEventStreams['subscribe']>[0];

    streams.subscribe(makeMockRes(humanFrames), { projectId: 'proj-1' });
    streams.subscribe(makeMockRes(otherProjectFrames), { projectId: 'proj-2' });
    streams.subscribe(makeMockRes(agentFrames), { projectId: 'proj-1', agentId: 'agent-1' });

    const event: CardRunStepStreamEvent = {
      type: 'card_run_step',
      projectId: 'proj-1',
      cardId: 'card-1',
      runId: randomUUID(),
      agentId: 'agent-1',
      agentName: 'Codex',
      driver: 'codex',
      status: 'running',
      workDir: '/tmp/work',
      branch: null,
      summary: null,
      stepCount: 1,
      truncated: false,
      steps: [{ seq: 1, kind: 'slate', title: '调用 slate read（读取卡片）', at: '2026-12-05T12:00:00.000Z' }],
      startedAt: '2026-12-05T12:00:00.000Z',
      finishedAt: null,
    };

    streams.publish(event);
    streams.close();

    expect(humanFrames.some(f => f.startsWith('event: card_run_step'))).toBe(true);
    expect(otherProjectFrames.some(f => f.startsWith('event: card_run_step'))).toBe(false);
    expect(agentFrames.some(f => f.startsWith('event: card_run_step'))).toBe(false);
  });

  it('finalizes running runs without runId (even on eventId mismatch) and auto-reconciles expired-lease runs', async () => {
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Claude', driver: 'claude-code' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '恢复与超时收敛测试', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '卡滞运行态收敛测试', status: 'doing' },
      })
    ).json();

    // 1. Clear without runId (simulating AgentLoop recover branch) closes the active run even if eventId differs
    const runRecover = randomUUID();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { runId: runRecover, eventId: randomUUID(), activityText: '执行中' },
    });
    const recoverClear = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing/clear`,
      headers: { authorization: `Bearer ${regA.token}` },
      payload: { eventId: randomUUID(), outcome: 'stopped', summary: '上次执行意外中断，未自动重跑' },
    });
    expect(recoverClear.statusCode).toBe(200);

    // 2. Expired lease on Agent B is automatically closed by GET /v1/cards/:id/runs
    const runExpired = randomUUID();
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${regB.token}` },
      payload: { runId: runExpired, activityText: '即将超时的执行' },
    });
    const staleUpdatedAt = '2026-01-01T00:05:00.000000Z';
    await db.pool.query(
      `UPDATE card_agent_runs SET started_at = '2026-01-01T00:00:00.000000Z', updated_at = $2 WHERE id = $1`,
      [runExpired, staleUpdatedAt],
    );
    await db.pool.query(
      `UPDATE card_participants SET processing_until = '2026-01-01T00:07:00.000000Z' WHERE card_id = $1 AND agent_id = $2`,
      [card.id, regB.agent.id],
    );

    const listRes = await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/runs?limit=10` });
    expect(listRes.statusCode).toBe(200);
    const runs = (listRes.json() as { runs: CardAgentRun[] }).runs;
    const byId = new Map(runs.map(r => [r.id, r]));

    expect(byId.get(runRecover)?.status).toBe('stopped');
    expect(byId.get(runRecover)?.summary).toBe('上次执行意外中断，未自动重跑');
    expect(byId.get(runRecover)?.finishedAt).toBeTruthy();

    expect(byId.get(runExpired)?.status).toBe('stopped');
    expect(byId.get(runExpired)?.summary).toBe('上次执行心跳超时，已自动结束');
    expect(byId.get(runExpired)?.finishedAt).toBe('2026-01-01T00:05:00.000Z');

    const cardDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json() as {
      participants: Array<{
        agentId: string;
        processing: boolean;
        lastOutcome: string | null;
        lastOutcomeSummary: string | null;
      }>;
    };
    const pA = cardDetail.participants.find(p => p.agentId === regA.agent.id);
    const pB = cardDetail.participants.find(p => p.agentId === regB.agent.id);
    expect(pA?.processing).toBe(false);
    expect(pA?.lastOutcome).toBe('stopped');
    expect(pB?.processing).toBe(false);
    expect(pB?.lastOutcome).toBe('stopped');
    expect(pB?.lastOutcomeSummary).toBe('上次执行心跳超时，已自动结束');
  });
});
