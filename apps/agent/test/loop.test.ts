import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardEvent } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { BoardApiError } from '../src/api.js';
import { AgentLoop, CARD_FETCH_EVENT_LIMIT, isTargetedToAgent } from '../src/loop.js';
import { buildPrompt } from '../src/prompt.js';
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
      const evDecisionResolved: CardEvent = {
        ...evForMe,
        id: '55555555-5555-4555-8555-555555555553',
        serverSeq: '3',
        type: 'decision_resolved',
        data: {
          decisionId: 'd-1',
          question: '采用哪种方案？',
          selectedOptionId: 'a',
          selectedOptionLabel: '方案 A',
          targetActorIds: [TEST_AGENT_ID],
        },
      };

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
            if (eventsCall === 2)
              return { events: [evForOther, evForMe, evDecisionResolved], nextCursor: '3', hasMore: false };
            return { events: [], nextCursor: '3', hasMore: false };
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
      expect(runs[0]?.prompt).toContain('用户已拍板决策「采用哪种方案？」：');
      expect(runs[0]?.prompt).toContain('- 选择方案：方案 A');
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
            isFullContext: opts.prompt.includes('## 卡片信息'),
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
      expect(prompts[0]).toContain('用户将卡片状态从 todo 调整为 doing');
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

  it('deduplicates initial prompt payloads, passes eventLimit to card fetch, and handles resume delta edge cases', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-prompt-p2-'));
    try {
      const olderEv = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555101',
        serverSeq: '1',
        text: '早期历史评论',
        targetActorIds: [TEST_AGENT_ID],
      });
      olderEv.responses = [{ agentId: TEST_AGENT_ID, agentName: 'Codex', status: 'responded' }];

      const triggerEv = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555102',
        serverSeq: '2',
        text: '本次触发指令',
        targetActorIds: [TEST_AGENT_ID],
      });

      const att1 = {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa101',
        projectId: TEST_PROJECT_ID,
        cardId: TEST_CARD_ID,
        filename: 'spec.md',
        mimeType: 'text/markdown',
        kind: 'file' as const,
        sizeBytes: 120,
        url: '/v1/attachments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa101/content',
        localPath: path.join(tmp, 'spec.md'),
        uploadedByKind: 'human' as const,
        uploadedByName: '我',
        createdAt: new Date().toISOString(),
      };

      const children = Array.from({ length: 22 }, (_, i) => ({
        id: `33333333-3333-4333-8333-${String(i + 1).padStart(12, '0')}`,
        projectId: TEST_PROJECT_ID,
        projectName: '测试项目',
        parentId: TEST_CARD_ID,
        defaultAgentId: null,
        title: `子卡-${i + 1}`,
        bodyPreview: '预览',
        status: 'todo' as const,
        priority: 'medium' as const,
        color: null,
        tags: [],
        checklistTotal: 2,
        checklistDone: 1,
        outputCount: 0,
        attachmentCount: 0,
        commentCount: 0,
        pendingDecisionCount: 0,
        position: i,
        version: 1,
        participants: [],
        archivedAt: null,
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));

      const card = makeTestCard({
        body: '这是一段很长的任务正文_MARKER',
        attachments: [att1],
        attachmentCount: 1,
        decisions: [
          {
            id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
            cardId: TEST_CARD_ID,
            agentId: TEST_AGENT_ID,
            agentName: 'Codex',
            driver: 'codex',
            question: '待确认问题',
            context: null,
            options: [],
            status: 'pending',
            selectedOptionId: null,
            selectedOptionLabel: null,
            responseNote: null,
            createdAt: new Date().toISOString(),
            resolvedAt: null,
          },
          {
            id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
            cardId: TEST_CARD_ID,
            agentId: TEST_AGENT_ID,
            agentName: 'Codex',
            driver: 'codex',
            question: '已结束历史问题',
            context: null,
            options: [],
            status: 'resolved',
            selectedOptionId: null,
            selectedOptionLabel: '方案A',
            responseNote: null,
            createdAt: new Date().toISOString(),
            resolvedAt: new Date().toISOString(),
          },
        ],
        children,
        events: [olderEv, triggerEv],
        version: 3,
      });

      const workspace = {
        workDir: tmp,
        branch: null,
        binDir: tmp,
        skillPath: path.join(tmp, 'SKILL.md'),
        runtimeConfigFile: path.join(tmp, 'runtime.json'),
      };

      // 1. Fresh prompt puts user comment first in natural Markdown, drops resolved decisions & revisions, caps children
      const fresh = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card,
        event: triggerEv,
        workspace,
        agentId: TEST_AGENT_ID,
      });
      expect(fresh.startsWith('本次触发指令\n')).toBe(true);
      expect(fresh).toContain('## 卡片信息');
      expect(fresh).toContain('## 任务正文\n这是一段很长的任务正文_MARKER');
      expect(fresh.match(/本次触发指令/g)?.length).toBe(1);
      expect(fresh).toContain('- 用户：早期历史评论');
      expect(fresh).toContain(`[#${olderEv.serverSeq}]`);
      expect(fresh).toContain('面向用户引用评论或提交时需带出要点，避免只写编号');
      expect(fresh).toContain(`- 触发评论：#${triggerEv.serverSeq}`);
      expect(fresh).not.toContain('我：');
      expect(fresh).toContain('待确认问题');
      expect(fresh).not.toContain('已结束历史问题');
      expect(fresh).not.toContain('"responses"');
      expect(fresh).not.toContain('"bodyPreview"');
      expect(fresh).toContain('共 22 张，仅展示前 20 张');
      expect(fresh).not.toContain('子卡-22');

      // 2. Pure event-driven resume starts with user comment + compact status + timeline delta
      const humanEditEv: CardEvent = {
        id: '55555555-5555-4555-8555-555555555103',
        serverSeq: '3',
        projectId: TEST_PROJECT_ID,
        cardId: TEST_CARD_ID,
        type: 'card_updated',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { summary: '更新了任务正文', changedFields: ['body'], version: 4 },
        createdAt: new Date().toISOString(),
      };
      const followUpEv = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555104',
        serverSeq: '4',
        text: '顺便把标题微调下',
      });
      const binding = {
        sessionId: 'sess-1',
        lastEventId: triggerEv.id,
        lastEventSeq: '2',
        workDir: tmp,
        updatedAt: new Date().toISOString(),
      };

      const resumePure = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card: { ...card, version: 4, events: [olderEv, triggerEv, humanEditEv, followUpEv] },
        event: followUpEv,
        workspace,
        binding,
        agentId: TEST_AGENT_ID,
      });
      expect(resumePure.startsWith('顺便把标题微调下\n')).toBe(true);
      expect(resumePure).toContain('卡片状态：doing · v4');
      expect(resumePure).toContain('面向用户引用评论或提交时需带出要点，避免只写编号');
      expect(resumePure).toContain(`触发评论=#${followUpEv.serverSeq}`);
      expect(resumePure).toContain('slate read --events 0');
      expect(resumePure).toContain('- 用户 更新了任务正文（body · v4）');
      expect(resumePure).not.toContain('我：');
      expect(resumePure).not.toContain('这是一段很长的任务正文_MARKER');
      expect(resumePure).not.toContain('spec.md');
      expect(resumePure).not.toContain('## 卡片信息');

      // 3. Resume links newly added card attachment path directly inline inside the timeline item
      const att2 = {
        ...att1,
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa102',
        filename: 'new-guide.pdf',
        localPath: path.join(tmp, 'new-guide.pdf'),
      };
      const attAddedEv: CardEvent = {
        id: '55555555-5555-4555-8555-555555555105',
        serverSeq: '3',
        projectId: TEST_PROJECT_ID,
        cardId: TEST_CARD_ID,
        type: 'card_updated',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: {
          summary: '上传了附件「new-guide.pdf」',
          changedFields: ['attachments'],
          attachmentAction: 'added',
          attachmentId: att2.id,
          filename: att2.filename,
          kind: 'file',
        },
        createdAt: new Date().toISOString(),
      };
      const resumeNewAttachment = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card: { ...card, version: 3, attachments: [att1, att2], events: [olderEv, triggerEv, attAddedEv, followUpEv] },
        event: followUpEv,
        workspace,
        binding,
        agentId: TEST_AGENT_ID,
      });
      expect(resumeNewAttachment).toContain(`- 用户 上传了附件「new-guide.pdf」 -> ${att2.localPath}`);
      expect(resumeNewAttachment).not.toContain('spec.md');
      expect(resumeNewAttachment).not.toContain('这是一段很长的任务正文_MARKER');

      // 4. Resume with truncated event gap shows slate events backfill hint
      const resumeGap = buildPrompt({
        agentName: 'Codex',
        driver: 'codex',
        card: {
          ...card,
          version: 3,
          events: [{ ...followUpEv, serverSeq: '60' }],
          eventsTruncated: true,
          totalEventCount: 60,
        },
        event: { ...followUpEv, serverSeq: '60' },
        workspace,
        binding,
        agentId: TEST_AGENT_ID,
      });
      expect(resumeGap).toContain('slate events 2 50');
      expect(resumeGap).not.toContain('这是一段很长的任务正文_MARKER');

      // 5. AgentLoop passes eventLimit to api.card()
      const cardFetchOpts: Array<{ includeRevisions?: boolean; eventLimit?: number } | undefined> = [];
      let polled = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            polled += 1;
            return polled === 1
              ? { events: [triggerEv], nextCursor: '2', hasMore: false }
              : { events: [], nextCursor: '2', hasMore: false };
          },
          card: async (_id, opts) => {
            cardFetchOpts.push(opts);
            return card;
          },
          project: async () => makeTestProject(tmp),
          comment: async () => triggerEv,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        makeTestDriver(async opts => {
          await opts.onSessionStarted('sess-fetch-1');
          return makeSuccessResult('codex', 'sess-fetch-1');
        }),
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );
      const done = new Promise<void>(resolve => {
        loop.onIdle = () => resolve();
      });
      await loop.init();
      await loop.tick();
      await done;
      await loop.stop();
      expect(cardFetchOpts).toEqual([{ includeRevisions: false, eventLimit: CARD_FETCH_EVENT_LIMIT }]);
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

  it('drops card jobs without looping into recover when the card is deleted (HTTP 404)', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-loop-404-test-'));
    try {
      const evQueued = makeCommentEvent({
        id: '55555555-5555-4555-8555-555555555404',
        serverSeq: '1',
        text: '@Codex 处理已删卡片',
      });

      let cardFetches = 0;
      let driverCalls = 0;
      let poll = 0;
      const loop = new AgentLoop(
        {
          events: async () => {
            poll += 1;
            return poll === 1
              ? { events: [evQueued], nextCursor: '1', hasMore: false }
              : { events: [], nextCursor: '1', hasMore: false };
          },
          card: async () => {
            cardFetches += 1;
            throw new BoardApiError(404, '看板 API 404: 卡片不存在');
          },
          project: async () => makeTestProject(tmp),
          comment: async () => evQueued,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        makeTestDriver(async () => {
          driverCalls += 1;
          return makeSuccessResult('codex', 'unused');
        }),
        makeLoopOptions(tmp, { cardId: TEST_CARD_ID }),
      );

      let idleCount = 0;
      const settled = new Promise<void>(resolve => {
        loop.onIdle = () => {
          idleCount += 1;
          // Mirror watchEvents: re-tick on idle; if 404 had left a recover job this would loop infinitely.
          void loop.tick().then(() => {
            if (!loop.busy) resolve();
          });
        };
      });

      await loop.init();
      await loop.tick();
      await settled;
      await loop.stop();

      expect(cardFetches).toBe(1);
      expect(driverCalls).toBe(0);
      expect(idleCount).toBe(1);
      expect(loop.state.jobs).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
