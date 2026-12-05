import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent, ClaimedAssistantRunPayload, Project } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantRunner } from '../src/assistant.js';
import { codexArgs } from '../src/drivers/codex.js';
import type { CliDriver } from '../src/drivers/index.js';
import { AgentLoop, isTargetedToAgent } from '../src/loop.js';

describe('AgentLoop Routing, Sessions & Attachments', () => {
  it('routes events strictly by targetActorIds and executes targeted cards', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-test-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const otherAgentId = '22222222-2222-4222-8222-222222222222';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';

      const evForOther: CardEvent = {
        id: '55555555-5555-4555-8555-555555555551',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Claude 做一下', targetActorIds: [otherAgentId] },
        createdAt: new Date().toISOString(),
      };
      const evForMe: CardEvent = {
        id: '55555555-5555-4555-8555-555555555552',
        serverSeq: '2',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Antigravity 写页面', targetActorIds: [agentId] },
        createdAt: new Date().toISOString(),
      };

      expect(isTargetedToAgent(evForOther, agentId)).toBe(false);
      expect(isTargetedToAgent(evForMe, agentId)).toBe(true);

      const runs: Array<{ prompt: string; skipPermissions?: boolean }> = [];
      const driver: CliDriver = {
        type: 'antigravity',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/agy',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runs.push({ prompt: opts.prompt, skipPermissions: opts.skipPermissions });
          await opts.onSessionStarted('conv-abc');
          return {
            driver: 'antigravity',
            sessionId: 'conv-abc',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      let eventsCall = 0;
      const project: Project = {
        id: projectId,
        name: '测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: null,
        parallelMode: 'isolated_dir',
        createdAt: new Date().toISOString(),
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title: '登录页重构',
        body: '初稿',
        bodyPreview: '初稿',
        status: 'todo',
        priority: 'medium',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [evForMe],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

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
        {
          agentId,
          agentName: 'Antigravity',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'runs'),
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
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

      const agentId = '11111111-1111-4111-8111-111111111111';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const now = new Date().toISOString();

      const makeEvent = (id: string, serverSeq: string, text: string): CardEvent => ({
        id,
        serverSeq,
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text, targetActorIds: [agentId] },
        createdAt: now,
      });

      const ev1 = makeEvent('55555555-5555-4555-8555-555555555501', '1', '@Antigravity 第一次');
      const ev2 = makeEvent('55555555-5555-4555-8555-555555555502', '2', '@Antigravity 同目录继续');
      const ev3 = makeEvent('55555555-5555-4555-8555-555555555503', '3', '@Antigravity 换目录继续');

      let currentWorkDir = workDirA;
      let runIdx = 0;
      const calls: Array<{ sessionId?: string; workDir: string; isFullContext: boolean }> = [];
      const driver: CliDriver = {
        type: 'antigravity',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/agy',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runIdx++;
          calls.push({
            sessionId: opts.sessionId,
            workDir: opts.workDir,
            isFullContext: opts.prompt.includes('当前完整卡片数据（JSON）'),
          });
          const nextSid = opts.sessionId ?? `conv-${runIdx}`;
          await opts.onSessionStarted(nextSid);
          return {
            driver: 'antigravity',
            sessionId: nextSid,
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      const project: Project = {
        id: projectId,
        name: '测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: null,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title: '路径切换测试卡',
        body: '正文',
        bodyPreview: '正文',
        status: 'doing',
        priority: 'medium',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev1],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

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
        {
          agentId,
          agentName: 'Antigravity',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'runs'),
          workspacePreparer: async () => ({
            workDir: currentWorkDir,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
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
      const agentId = '11111111-1111-4111-8111-111111111111';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const now = new Date().toISOString();

      const startEvent: CardEvent = {
        id: '77777777-7777-4777-8777-777777777771',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'status_changed',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { fromStatus: 'todo', toStatus: 'doing', targetActorIds: [agentId], routingReason: 'default_agent' },
        createdAt: now,
      };

      const prompts: string[] = [];
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          prompts.push(opts.prompt);
          await opts.onSessionStarted('sess-start-1');
          return {
            driver: 'codex',
            sessionId: 'sess-start-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      const project: Project = {
        id: projectId,
        name: '启动测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: agentId,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: agentId,
        title: '开始执行测试卡',
        body: '完成任务正文',
        bodyPreview: '完成任务正文',
        status: 'doing',
        priority: 'medium',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 0,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 2,
        participants: [],
        children: [],
        events: [startEvent],
        revisions: [],
        archivedAt: null,
        completedAt: null,
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        createdAt: now,
        updatedAt: now,
      };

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
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          cardId,
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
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

  it('passes image attachments via codex -i flags and injects attachment paths into card and assistant prompts', async () => {
    // 1. Verify codexArgs -i placement for fresh and resumed runs
    const freshArgs = codexArgs('/tmp/work', undefined, {
      skipPermissions: true,
      imagePaths: ['/tmp/a.png', '/tmp/a.png', '/tmp/b.webp'],
    });
    expect(freshArgs.indexOf('-i')).toBeGreaterThan(0);
    expect(freshArgs.indexOf('-i')).toBeLessThan(freshArgs.indexOf('--cd'));
    expect(freshArgs.filter(a => a === '-i')).toHaveLength(2);
    expect(freshArgs).toContain('/tmp/a.png');
    expect(freshArgs).toContain('/tmp/b.webp');

    const resumeArgs = codexArgs('/tmp/work', 'sess-img', {
      skipPermissions: true,
      imagePaths: ['/tmp/a.png'],
    });
    const resumeIdx = resumeArgs.indexOf('resume');
    const imgIdx = resumeArgs.indexOf('-i');
    const sessIdx = resumeArgs.indexOf('sess-img');
    expect(resumeIdx).toBeGreaterThan(0);
    expect(imgIdx).toBeGreaterThan(resumeIdx);
    expect(sessIdx).toBeGreaterThan(imgIdx);

    // 2. Verify AgentLoop & AssistantRunner pass local imagePaths and prompt paths
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-attach-test-'));
    try {
      const imgFile = path.join(tmp, 'mockup.png');
      const logFile = path.join(tmp, 'crash.log');
      writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      writeFileSync(logFile, 'stacktrace line 1\n');

      const agentId = '11111111-1111-4111-8111-111111111111';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const now = new Date().toISOString();

      const attachments = [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          projectId,
          cardId,
          filename: 'mockup.png',
          mimeType: 'image/png',
          kind: 'image' as const,
          sizeBytes: 4,
          url: '/v1/attachments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/content',
          localPath: imgFile,
          uploadedByKind: 'human' as const,
          uploadedByName: '我',
          createdAt: now,
        },
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
          projectId,
          cardId,
          filename: 'crash.log',
          mimeType: 'text/plain',
          kind: 'file' as const,
          sizeBytes: 18,
          url: '/v1/attachments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/content',
          localPath: logFile,
          uploadedByKind: 'human' as const,
          uploadedByName: '我',
          createdAt: now,
        },
      ];

      const cardRuns: Array<{ prompt: string; imagePaths?: string[] }> = [];
      const cardDriver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          cardRuns.push({ prompt: opts.prompt, imagePaths: opts.imagePaths });
          await opts.onSessionStarted('sess-att-1');
          return {
            driver: 'codex',
            sessionId: 'sess-att-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      const ev: CardEvent = {
        id: '88888888-8888-4888-8888-888888888881',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '按截图和日志修复', targetActorIds: [agentId] },
        createdAt: now,
      };

      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: '附件测试项目',
        parentId: null,
        defaultAgentId: null,
        title: '带附件的任务',
        body: '见附件',
        bodyPreview: '见附件',
        status: 'doing',
        priority: 'high',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments,
        attachmentCount: 2,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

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
          project: async () => ({
            id: projectId,
            name: '附件测试项目',
            description: '',
            rootPath: tmp,
            defaultAgentId: null,
            parallelMode: 'isolated_dir',
            createdAt: now,
          }),
          comment: async () => ev,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        cardDriver,
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          cardId,
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
      );

      await loop.init();
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      await loop.stop();

      expect(cardRuns).toHaveLength(1);
      expect(cardRuns[0]?.imagePaths).toEqual([imgFile]);
      expect(cardRuns[0]?.prompt).toContain('mockup.png');
      expect(cardRuns[0]?.prompt).toContain(imgFile);
      expect(cardRuns[0]?.prompt).toContain(logFile);

      // 2b. Verify resumed session receiving a bug screenshot comment passes ONLY the new comment's imagePath
      const bugImgFile = path.join(tmp, 'bug-review.png');
      writeFileSync(bugImgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]));
      const bugEv: CardEvent = {
        id: '88888888-8888-4888-8888-888888888882',
        serverSeq: '2',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Codex 验收发现这里有 Bug，见截图', targetActorIds: [agentId] },
        attachments: [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
            projectId,
            cardId,
            eventId: '88888888-8888-4888-8888-888888888882',
            filename: 'bug-review.png',
            mimeType: 'image/png',
            kind: 'image',
            sizeBytes: 5,
            url: '/v1/attachments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3/content',
            localPath: bugImgFile,
            uploadedByKind: 'human',
            uploadedByName: '我',
            createdAt: now,
          },
        ],
        createdAt: now,
      };
      card.events = [ev, bugEv];

      let poll2 = 0;
      const resumedLoop = new AgentLoop(
        {
          events: async () => {
            poll2 += 1;
            return poll2 === 1
              ? { events: [bugEv], nextCursor: '2', hasMore: false }
              : { events: [], nextCursor: '2', hasMore: false };
          },
          card: async () => card,
          project: async () => ({
            id: projectId,
            name: '附件测试项目',
            description: '',
            rootPath: tmp,
            defaultAgentId: null,
            parallelMode: 'isolated_dir',
            createdAt: now,
          }),
          comment: async () => bugEv,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        cardDriver,
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          cardId,
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
      );

      await resumedLoop.init();
      await resumedLoop.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      await resumedLoop.stop();

      expect(cardRuns).toHaveLength(2);
      expect(cardRuns[1]?.imagePaths).toEqual([bugImgFile]);
      expect(cardRuns[1]?.prompt).toContain('本次触发评论附带以下 1 个新附件');
      expect(cardRuns[1]?.prompt).toContain(bugImgFile);

      // 3. AssistantRunner stages read-only copies inside isolated sandbox, passes staged imagePath, and cleans up
      let stagedImgPath = '';
      let stagedExistedDuringRun = false;
      const assistantRuns: Array<{ prompt: string; imagePaths?: string[] }> = [];
      const assistantDriver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          assistantRuns.push({ prompt: opts.prompt, imagePaths: opts.imagePaths });
          stagedImgPath = opts.imagePaths?.[0] ?? '';
          stagedExistedDuringRun = Boolean(stagedImgPath && existsSync(stagedImgPath));
          return {
            driver: 'codex',
            sessionId: 'sess-asst-att',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '已看图整理。\n```slate-json\n{"drafts":[{"title":"按截图修复样式","body":"见截图"}]}\n```',
          };
        },
      };

      const runPayload: ClaimedAssistantRunPayload = {
        run: {
          id: '99999999-9999-4999-8999-999999999999',
          projectId,
          threadId: '77777777-7777-4777-8777-777777777777',
          agentId,
          agentName: 'Codex',
          driver: 'codex',
          kind: 'card_draft',
          preset: null,
          prompt: '按截图建卡',
          options: { includeExistingCards: false, readWorkspace: false, allowMultipleCards: false },
          attachmentIds: attachments.map(a => a.id),
          status: 'running',
          activityText: '',
          sessionId: null,
          result: null,
          appliedActionIds: [],
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        },
        project: {
          id: projectId,
          name: '附件测试项目',
          description: '',
          rootPath: '',
          defaultAgentId: agentId,
          parallelMode: 'auto',
          createdAt: now,
        },
        cards: [],
        agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
        attachments,
      };

      let claimedOnce = false;
      const reported: Array<{ status: string }> = [];
      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            if (claimedOnce) return { claimed: null };
            claimedOnce = true;
            return { claimed: runPayload };
          },
          reportAssistantRunProgress: async (_id, body) => {
            reported.push({ status: body.status });
            return runPayload.run;
          },
        },
        assistantDriver,
        {
          agentId,
          agentName: 'Codex',
          recordsDir: path.join(tmp, 'assistant-records'),
        },
      );

      runner.trigger();
      await new Promise(resolve => setTimeout(resolve, 60));
      await runner.stop();

      expect(assistantRuns).toHaveLength(1);
      expect(stagedExistedDuringRun).toBe(true);
      expect(stagedImgPath).toContain('assistant-sandbox');
      expect(existsSync(stagedImgPath)).toBe(false); // cleaned up in finally
      expect(assistantRuns[0]?.prompt).toContain('mockup.png');
      expect(assistantRuns[0]?.prompt).toContain('crash.log');
      expect(reported.some(r => r.status === 'succeeded')).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('correlates processing/clear with runId and flushes deduplicated execution steps before clearing', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-loop-steps-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const now = new Date().toISOString();

      const ev: CardEvent = {
        id: '55555555-5555-4555-8555-555555555599',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Codex 检查步骤上报', targetActorIds: [agentId] },
        createdAt: now,
      };
      const project: Project = {
        id: projectId,
        name: '步骤测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: agentId,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title: '验证步骤上报',
        body: '',
        bodyPreview: '',
        status: 'doing',
        priority: 'medium',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        attachments: [],
        attachmentCount: 0,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      const callOrder: string[] = [];
      const processingRunIds: string[] = [];
      const clearedRunIds: string[] = [];
      const appendedBatches: Array<{ runId: string; titles: string[] }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          await opts.onSessionStarted('sess-steps-1');
          opts.onStep?.({ kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' });
          // Immediate consecutive duplicate should be deduplicated
          opts.onStep?.({ kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' });
          opts.onStep?.({ kind: 'command', title: '执行命令', detail: 'pnpm test' });
          return {
            driver: 'codex',
            sessionId: 'sess-steps-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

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
        {
          agentId,
          agentName: 'Codex',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'records'),
          cardId,
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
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
});
