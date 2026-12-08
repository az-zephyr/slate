import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardEvent } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { AgentLoop, isTargetedToAgent } from '../src/loop.js';
import {
  makeCommentEvent,
  makeLoopOptions,
  makeSuccessResult,
  makeTestCard,
  makeTestDriver,
  makeTestProject,
  TEST_AGENT_ID,
  TEST_CARD_ID,
  TEST_OTHER_AGENT_ID,
  TEST_PROJECT_ID,
} from './loop-fixtures.js';

describe('AgentLoop Routing, Sessions & Execution Steps', () => {
  it('routes events strictly by targetActorIds and executes targeted cards', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-test-'));
    try {
      const evForOther = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555551',
        serverSeq: '1',
        text: '@Claude 做一下',
        targetActorIds: [TEST_OTHER_AGENT_ID],
      });
      const evForMe = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555552',
        serverSeq: '2',
        text: '@Antigravity 写页面',
        targetActorIds: [TEST_AGENT_ID],
      });

      expect(isTargetedToAgent(evForOther, TEST_AGENT_ID)).toBe(false);
      expect(isTargetedToAgent(evForMe, TEST_AGENT_ID)).toBe(true);

      const runs: Array<{ prompt: string; skipPermissions?: boolean }> = [];
      const driver = makeTestDriver(
        async opts => {
          runs.push({ prompt: opts.prompt, skipPermissions: opts.skipPermissions });
          await opts.onSessionStarted('conv-abc');
          return makeSuccessResult('antigravity', 'conv-abc');
        },
        { type: 'antigravity' },
      );

      const project = makeTestProject(tmp);
      const card = makeTestCard({
        title: '登录页重构',
        body: '初稿',
        status: 'todo',
        events: [evForMe],
      });

      let eventsCall = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            eventsCall++;
            if (eventsCall === 1) return { events: [], nextCursor: '0', hasMore: false };
            if (eventsCall === 2) return { events: [evForOther, evForMe], nextCursor: '2', hasMore: false };
            return { events: [], nextCursor: '2', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => evForMe,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        makeLoopOptions(tmp, { agentName: 'Antigravity', recordsDir: path.join(tmp, 'runs') }),
      );

      const done = new Promise<void>(resolve => {
        loop.onIdle = () => resolve();
      });
      await loop.init();
      await loop.tick();
      await done;
      await loop.stop();

      expect(runs).toHaveLength(1);
      expect(runs[0]?.prompt).toContain('Antigravity');
      expect(runs[0]?.prompt).toContain('写页面');
      expect(runs[0]?.skipPermissions).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('starts a fresh CLI session when card workDir changes instead of resuming a stale session', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-workdir-session-test-'));
    try {
      const workDirA = path.join(tmp, 'work-a');
      const workDirB = path.join(tmp, 'work-b');
      mkdirSync(workDirA);
      mkdirSync(workDirB);

      const ev1 = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555501',
        serverSeq: '1',
        text: '@Antigravity 第一次',
      });
      const ev2 = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555502',
        serverSeq: '2',
        text: '@Antigravity 同目录继续',
      });
      const ev3 = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555503',
        serverSeq: '3',
        text: '@Antigravity 换目录继续',
      });

      let currentWorkDir = workDirA;
      let runIdx = 0;
      const calls: Array<{ sessionId?: string; workDir: string; isFullContext: boolean }> = [];
      const driver = makeTestDriver(
        async opts => {
          runIdx++;
          calls.push({
            sessionId: opts.sessionId,
            workDir: opts.workDir,
            isFullContext: opts.prompt.includes('当前完整卡片数据（JSON）'),
          });
          const nextSid = opts.sessionId ?? `conv-${runIdx}`;
          await opts.onSessionStarted(nextSid);
          return makeSuccessResult('antigravity', nextSid);
        },
        { type: 'antigravity' },
      );

      const project = makeTestProject(tmp);
      const card = makeTestCard({ title: '路径切换测试卡', events: [ev1] });

      let pollCount = 0;
      const clearedOutcomes: Array<{ eventId?: string; outcome?: string }> = [];
      const loop = new AgentLoop(
        {
          events: async () => {
            pollCount++;
            if (pollCount === 1) return { events: [], nextCursor: '0', hasMore: false };
            if (pollCount === 2) return { events: [ev1], nextCursor: '1', hasMore: false };
            if (pollCount === 3) return { events: [ev2], nextCursor: '2', hasMore: false };
            if (pollCount === 4) return { events: [ev3], nextCursor: '3', hasMore: false };
            return { events: [], nextCursor: '3', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => ev1,
          processing: async () => ({ ok: true }),
          processingClear: async (_cardId, body) => {
            clearedOutcomes.push({ eventId: body?.eventId, outcome: body?.outcome });
            return { ok: true };
          },
        },
        driver,
        makeLoopOptions(tmp, {
          agentName: 'Antigravity',
          recordsDir: path.join(tmp, 'runs'),
          workDir: () => currentWorkDir,
        }),
      );

      await loop.init();

      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));

      card.events = [ev1, ev2];
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));

      currentWorkDir = workDirB;
      card.events = [ev1, ev2, ev3];
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));

      await loop.stop();

      expect(calls).toEqual([
        { sessionId: undefined, workDir: workDirA, isFullContext: true },
        { sessionId: 'conv-1', workDir: workDirA, isFullContext: false },
        { sessionId: undefined, workDir: workDirB, isFullContext: true },
      ]);
      expect(clearedOutcomes).toEqual([
        { eventId: ev1.id, outcome: 'completed' },
        { eventId: ev2.id, outcome: 'completed' },
        { eventId: ev3.id, outcome: 'completed' },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('executes targeted status_changed events when human moves todo card to doing', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-start-test-'));
    try {
      const startEvent: CardEvent = {
        id: '77777777-7777-4777-8777-777777777771',
        serverSeq: '1',
        projectId: TEST_PROJECT_ID,
        cardId: TEST_CARD_ID,
        type: 'status_changed',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: {
          fromStatus: 'todo',
          toStatus: 'doing',
          targetActorIds: [TEST_AGENT_ID],
          routingReason: 'default_agent',
        },
        createdAt: new Date().toISOString(),
      };

      const prompts: string[] = [];
      const driver = makeTestDriver(async opts => {
        prompts.push(opts.prompt);
        await opts.onSessionStarted('sess-start-1');
        return makeSuccessResult('codex', 'sess-start-1');
      });

      const project = makeTestProject(tmp, { name: '启动测试项目', defaultAgentId: TEST_AGENT_ID });
      const card = makeTestCard({
        projectName: project.name,
        defaultAgentId: TEST_AGENT_ID,
        title: '开始执行测试卡',
        body: '完成任务正文',
        commentCount: 0,
        version: 2,
        events: [startEvent],
      });

      let eventsCall = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            eventsCall += 1;
            return eventsCall === 1
              ? { events: [startEvent], nextCursor: '1', hasMore: false }
              : { events: [], nextCursor: '1', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => startEvent,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );

      await loop.init();
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      await loop.stop();

      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('用户已将此任务移入「进行中」并指派给你开始执行');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('correlates processing/clear with runId and flushes deduplicated execution steps before clearing', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-loop-steps-'));
    try {
      const ev = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555599',
        serverSeq: '1',
        text: '@Codex 检查步骤上报',
      });
      const project = makeTestProject(tmp, { name: '步骤测试项目', defaultAgentId: TEST_AGENT_ID });
      const card = makeTestCard({
        projectName: project.name,
        title: '验证步骤上报',
        body: '',
        events: [ev],
      });

      const callOrder: string[] = [];
      const processingRunIds: string[] = [];
      const clearedRunIds: string[] = [];
      const appendedBatches: Array<{ runId: string; titles: string[] }> = [];

      const driver = makeTestDriver(async opts => {
        await opts.onSessionStarted('sess-steps-1');
        opts.onStep?.({ kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' });
        // Immediate consecutive duplicate should be deduplicated
        opts.onStep?.({ kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' });
        opts.onStep?.({ kind: 'command', title: '执行命令', detail: 'pnpm test' });
        return makeSuccessResult('codex', 'sess-steps-1');
      });

      let poll = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            poll += 1;
            return poll === 1
              ? { events: [ev], nextCursor: '1', hasMore: false }
              : { events: [], nextCursor: '1', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => ev,
          processing: async (_cid, body) => {
            callOrder.push('processing');
            if (body.runId) processingRunIds.push(body.runId);
            return { ok: true };
          },
          appendRunSteps: async (_cid, body) => {
            callOrder.push('appendRunSteps');
            appendedBatches.push({ runId: body.runId, titles: body.steps.map(s => s.title) });
            return { ok: true, runId: body.runId, stepCount: body.steps.length, truncated: false };
          },
          processingClear: async (_cid, body) => {
            callOrder.push('processingClear');
            if (body?.runId) clearedRunIds.push(body.runId);
            return { ok: true };
          },
        },
        driver,
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );

      const done = new Promise<void>(resolve => {
        loop.onIdle = () => resolve();
      });
      await loop.init();
      await loop.tick();
      await done;
      await loop.stop();

      expect(processingRunIds).toHaveLength(1);
      expect(clearedRunIds).toEqual(processingRunIds);
      expect(appendedBatches).toHaveLength(1);
      expect(appendedBatches[0]?.runId).toBe(processingRunIds[0]);
      expect(appendedBatches[0]?.titles).toEqual(['开始执行本轮任务', '调用 slate read（读取卡片）', '执行命令']);
      expect(callOrder.indexOf('appendRunSteps')).toBeLessThan(callOrder.indexOf('processingClear'));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prunes completed jobs at or below cursor when persisting loop state while retaining active and future jobs', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-loop-prune-'));
    try {
      const cursorFile = path.join(tmp, 'cursor.json');
      const oldDone = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555601',
        serverSeq: '1',
        text: '@Codex 旧已完成事件',
      });
      const recovered = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555602',
        serverSeq: '2',
        text: '@Codex 中断恢复事件',
      });
      const futureDone = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555603',
        serverSeq: '9',
        text: '@Codex 游标之后已取消事件',
      });
      writeFileSync(
        cursorFile,
        JSON.stringify({
          version: 2,
          agentId: TEST_AGENT_ID,
          cursor: '5',
          jobs: [
            { event: oldDone, phase: 'done' },
            { event: recovered, phase: 'running' },
            { event: futureDone, phase: 'done' },
          ],
        }),
      );

      const evNext = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555604',
        serverSeq: '6',
        text: '@Codex 新任务',
      });
      const project = makeTestProject(tmp);
      const card = makeTestCard({ events: [evNext] });
      const driver = makeTestDriver(async opts => {
        await opts.onSessionStarted('sess-prune-1');
        return makeSuccessResult('codex', 'sess-prune-1');
      });

      let poll = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            poll += 1;
            return poll === 1
              ? { events: [evNext], nextCursor: '6', hasMore: false }
              : { events: [], nextCursor: '6', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => evNext,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID, cursorFile }),
      );

      await loop.init();
      // init() should immediately prune oldDone (seq 1 <= cursor 5), convert running -> recover, and keep futureDone (seq 9 > 5)
      expect(loop.state.jobs.map(j => [j.event.id, j.phase])).toEqual([
        [recovered.id, 'recover'],
        [futureDone.id, 'done'],
      ]);

      let idleCount = 0;
      const allSettled = new Promise<void>(resolve => {
        loop.onIdle = () => {
          idleCount += 1;
          if (idleCount >= 2) resolve();
          else void loop.tick();
        };
      });
      await loop.tick();
      await allSettled;
      await loop.stop();

      const persisted = JSON.parse(readFileSync(cursorFile, 'utf8')) as {
        cursor: string;
        jobs: Array<{ event: { id: string }; phase: string }>;
      };
      expect(persisted.cursor).toBe('6');
      expect(persisted.jobs.map(j => [j.event.id, j.phase])).toEqual([[futureDone.id, 'done']]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
