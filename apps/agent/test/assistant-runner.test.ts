import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ClaimedAssistantRunPayload, ProjectAssistantRun } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantRunner } from '../src/assistant.js';
import type { CliDriver } from '../src/drivers/index.js';
import { local } from '../src/local.js';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';

function makePayload(runId: string, prompt: string): ClaimedAssistantRunPayload {
  const now = new Date().toISOString();
  return {
    run: {
      id: runId,
      projectId: PROJECT_ID,
      threadId: '77777777-7777-4777-8777-777777777777',
      agentId: AGENT_ID,
      agentName: 'Codex',
      driver: 'codex',
      kind: 'assistant_chat',
      preset: null,
      prompt,
      attachmentIds: [],
      options: { includeExistingCards: false, readWorkspace: false, allowMultipleCards: false },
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
      id: PROJECT_ID,
      name: 'Slate',
      description: '',
      rootPath: '',
      defaultAgentId: AGENT_ID,
      parallelMode: 'auto',
      createdAt: now,
    },
    cards: [],
    agents: [{ id: AGENT_ID, name: 'Codex', driver: 'codex', online: true, enabled: true }],
    attachments: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('AssistantRunner', () => {
  it('serializes claims and executions when triggered repeatedly during claim and active run', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-serial-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666601', '任务 A');
      const runB = makePayload('66666666-6666-4666-8666-666666666602', '任务 B');
      const queue = [runA, runB];

      const firstClaimGate = deferred<void>();
      const firstRunGate = deferred<void>();
      const allDone = deferred<void>();

      let inFlightClaims = 0;
      let maxConcurrentClaims = 0;
      let inFlightRuns = 0;
      let maxConcurrentRuns = 0;
      let claimCount = 0;
      const completedOrder: string[] = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          inFlightRuns += 1;
          maxConcurrentRuns = Math.max(maxConcurrentRuns, inFlightRuns);
          try {
            if (opts.prompt.includes('任务 A')) {
              await firstRunGate.promise;
            }
            return {
              driver: 'codex',
              sessionId: 'sess-serial',
              outerExit: 0,
              signal: null,
              completed: true,
              aborted: false,
              finalOutput: '完成分析。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
            };
          } finally {
            inFlightRuns -= 1;
          }
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            inFlightClaims += 1;
            maxConcurrentClaims = Math.max(maxConcurrentClaims, inFlightClaims);
            claimCount += 1;
            try {
              if (claimCount === 1) {
                await firstClaimGate.promise;
              }
              const next = queue.shift() ?? null;
              if (!next) allDone.resolve();
              return { claimed: next };
            } finally {
              inFlightClaims -= 1;
            }
          },
          reportAssistantRunProgress: async (runId, body) => {
            if (body.status === 'succeeded') {
              completedOrder.push(runId);
            }
            return runA.run as ProjectAssistantRun;
          },
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
      );

      // Rapid triggers while the first claim is still pending must not overlap claims
      runner.trigger();
      runner.trigger();
      runner.trigger();
      expect(inFlightClaims).toBe(1);

      firstClaimGate.resolve();
      // Wait for run A to enter driver.run, then trigger again while run A is active
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(inFlightRuns).toBe(1);
      runner.trigger();
      runner.trigger();

      firstRunGate.resolve();
      await allDone.promise;
      await runner.stop();

      expect(maxConcurrentClaims).toBe(1);
      expect(maxConcurrentRuns).toBe(1);
      expect(completedOrder).toEqual([runA.run.id, runB.run.id]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('cancels a run claimed right as stop() is called without invoking the driver', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-stop-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666603', '停止前拉取');
      const claimGate = deferred<void>();
      let driverCalls = 0;
      const reported: Array<{ runId: string; status: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async () => {
          driverCalls += 1;
          return {
            driver: 'codex',
            sessionId: null,
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            await claimGate.promise;
            return { claimed: runA };
          },
          reportAssistantRunProgress: async (runId, body) => {
            reported.push({ runId, status: body.status });
            return runA.run as ProjectAssistantRun;
          },
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      const stopPromise = runner.stop();
      claimGate.resolve();
      await stopPromise;

      expect(driverCalls).toBe(0);
      expect(reported).toEqual([{ runId: runA.run.id, status: 'cancelled' }]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('aborts only the matching active run and continues draining queued runs', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-abort-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666604', '需要取消的任务');
      const runB = makePayload('66666666-6666-4666-8666-666666666605', '后续任务');
      const queue = [runA, runB];

      const runAStarted = deferred<void>();
      const drained = deferred<void>();
      const statuses: Array<{ runId: string; status: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          if (opts.prompt.includes('需要取消的任务')) {
            runAStarted.resolve();
            await new Promise<void>(resolve => {
              if (opts.signal.aborted) return resolve();
              opts.signal.addEventListener('abort', () => resolve(), { once: true });
            });
            return {
              driver: 'codex',
              sessionId: null,
              outerExit: null,
              signal: 'SIGTERM',
              completed: false,
              aborted: true,
            };
          }
          return {
            driver: 'codex',
            sessionId: 'sess-b',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '后续完成。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async (runId, body) => {
            if (body.status === 'cancelled' || body.status === 'succeeded') {
              statuses.push({ runId, status: body.status });
            }
            return runA.run as ProjectAssistantRun;
          },
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await runAStarted.promise;

      // Non-matching runId is ignored
      runner.abortRun('00000000-0000-4000-8000-000000000000');
      expect(statuses).toEqual([]);

      runner.abortRun(runA.run.id);
      await drained.promise;
      await runner.stop();

      expect(statuses).toEqual([
        { runId: runA.run.id, status: 'cancelled' },
        { runId: runB.run.id, status: 'succeeded' },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runs driver with skipPermissions and injects read-only slate CLI when credentialFile is configured', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-ro-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666609', '盘点高风险卡片');
      const queue = [runA];
      const drained = deferred<void>();
      const captured: Array<{ skipPermissions?: boolean; binDir: string; prompt: string }> = [];
      const expectedBinDir = path.join(tmp, 'ro-bin');

      const driver: CliDriver = {
        type: 'claude-code',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/claude',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          captured.push({ skipPermissions: opts.skipPermissions, binDir: opts.binDir, prompt: opts.prompt });
          return {
            driver: 'claude-code',
            sessionId: 'sess-ro',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '盘点完成。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async () => runA.run as ProjectAssistantRun,
        },
        driver,
        {
          agentId: AGENT_ID,
          agentName: 'Claude',
          recordsDir: tmp,
          credentialFile: path.join(tmp, 'cred.json'),
          cliPreparer: async () => ({
            binDir: expectedBinDir,
            runtimeConfigFile: path.join(tmp, 'assistant-runtime.json'),
          }),
        },
      );

      runner.trigger();
      await drained.promise;
      await runner.stop();

      expect(captured).toHaveLength(1);
      expect(captured[0]?.skipPermissions).toBe(true);
      expect(captured[0]?.binDir).toBe(expectedBinDir);
      expect(captured[0]?.prompt).toContain('只读 `slate` CLI');
      expect(captured[0]?.prompt).toContain('slate read <cardId>');
      expect(captured[0]?.prompt).toContain('禁止修改任何本地文件');
      expect(captured[0]?.prompt).toContain('执行 git 写操作或写入看板');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('stages attachments under a stable addDirs root across turns and cleans up per-run staging subdir', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-attach-'));
    const uniqueProjectId = '44444444-4444-4444-8444-444444449999';
    const sandboxProjectDir = path.join(local, 'assistant-sandbox', uniqueProjectId);
    try {
      const repoDir = path.join(tmp, 'repo');
      const uploadDir = path.join(tmp, 'uploads');
      mkdirSync(repoDir, { recursive: true });
      mkdirSync(uploadDir, { recursive: true });
      const imagePath = path.join(uploadDir, 'bug-screen.png');
      writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const runWithAttach = makePayload('66666666-6666-4666-8666-666666666610', '根据截图定位报错');
      runWithAttach.run.projectId = uniqueProjectId;
      runWithAttach.run.options.readWorkspace = true;
      runWithAttach.project.id = uniqueProjectId;
      runWithAttach.project.rootPath = repoDir;
      runWithAttach.attachments = [
        {
          id: '99999999-9999-4999-8999-999999999999',
          projectId: uniqueProjectId,
          cardId: null,
          filename: 'bug-screen.png',
          mimeType: 'image/png',
          kind: 'image',
          sizeBytes: 4,
          url: '/v1/attachments/99999999-9999-4999-8999-999999999999/raw',
          localPath: imagePath,
          uploadedByKind: 'human',
          uploadedByName: '我',
          createdAt: new Date().toISOString(),
        },
      ];

      const runFollowUp = makePayload('66666666-6666-4666-8666-666666666619', '再补充排查下日志');
      runFollowUp.run.projectId = uniqueProjectId;
      runFollowUp.run.sessionId = 'sess-att';
      runFollowUp.run.options.readWorkspace = true;
      runFollowUp.project.id = uniqueProjectId;
      runFollowUp.project.rootPath = repoDir;

      const queue = [runWithAttach, runFollowUp];
      const drained = deferred<void>();
      let seenWorkDir = '';
      let seenStagedImgPath = '';
      const seenAddDirs: Array<string[] | undefined> = [];
      let stagedExistedDuringRun = false;

      const driver: CliDriver = {
        type: 'claude-code',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/claude',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          seenWorkDir = opts.workDir;
          seenAddDirs.push(opts.addDirs);
          if (!opts.sessionId) {
            seenStagedImgPath = opts.prompt.match(/->\s*(\S+bug-screen\.png)/)?.[1] ?? '';
            stagedExistedDuringRun = Boolean(seenStagedImgPath && existsSync(seenStagedImgPath));
          }
          return {
            driver: 'claude-code',
            sessionId: 'sess-att',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '完成。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async () => runWithAttach.run as ProjectAssistantRun,
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Claude', recordsDir: tmp },
      );

      runner.trigger();
      await drained.promise;
      await runner.stop();

      const expectedAttachmentsRoot = path.join(sandboxProjectDir, 'attachments');
      const expectedStagedDir = path.join(expectedAttachmentsRoot, runWithAttach.run.id);
      expect(seenWorkDir).toBe(repoDir);
      expect(seenAddDirs).toEqual([[expectedAttachmentsRoot], [expectedAttachmentsRoot]]);
      expect(seenStagedImgPath.startsWith(expectedStagedDir)).toBe(true);
      expect(stagedExistedDuringRun).toBe(true);
      // Per-run staged subdir is cleaned up while stable root stays available and repo stays untouched
      expect(existsSync(expectedStagedDir)).toBe(false);
      expect(existsSync(expectedAttachmentsRoot)).toBe(true);
      expect(readdirSync(repoDir)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(sandboxProjectDir, { recursive: true, force: true });
    }
  });

  it('uses lightweight resume prompt when sessionId exists and restores full card context on resumeUnavailable fallback', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-resume-'));
    try {
      const runPayload = makePayload('66666666-6666-4666-8666-666666666611', '继续分析这张卡');
      runPayload.run.sessionId = 'old-sess-1';
      runPayload.run.options.includeExistingCards = true;
      runPayload.cards = [
        {
          id: '33333333-3333-4333-8333-333333333301',
          projectId: PROJECT_ID,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: '待分析卡片标题',
          bodyPreview: '卡片摘要内容',
          status: 'doing',
          priority: 'high',
          color: null,
          tags: ['后端'],
          checklistTotal: 2,
          checklistDone: 1,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 0,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: null,
          createdAt: runPayload.run.createdAt,
          updatedAt: runPayload.run.updatedAt,
        },
      ];

      const queue = [runPayload];
      const drained = deferred<void>();
      const prompts: Array<{ sessionId?: string; prompt: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          prompts.push({ sessionId: opts.sessionId, prompt: opts.prompt });
          if (opts.sessionId === 'old-sess-1') {
            return {
              driver: 'codex',
              sessionId: null,
              outerExit: 1,
              signal: null,
              completed: false,
              aborted: false,
              resumeUnavailable: true,
            };
          }
          return {
            driver: 'codex',
            sessionId: 'fresh-sess-2',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '恢复完成。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async () => runPayload.run as ProjectAssistantRun,
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await drained.promise;
      await runner.stop();

      expect(prompts).toHaveLength(2);
      expect(prompts[0]?.sessionId).toBe('old-sess-1');
      expect(prompts[0]?.prompt).toContain('这是同一助手会话的续跑');
      expect(prompts[0]?.prompt).not.toContain('待分析卡片标题');

      expect(prompts[1]?.sessionId).toBeUndefined();
      expect(prompts[1]?.prompt).not.toContain('这是同一助手会话的续跑');
      expect(prompts[1]?.prompt).toContain('待分析卡片标题');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('reports failed status when execute throws unexpectedly and continues draining next run', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-throw-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666614', '会抛异常的任务');
      const runB = makePayload('66666666-6666-4666-8666-666666666612', '后续正常任务');
      const queue = [runA, runB];
      const drained = deferred<void>();
      const reported: Array<{ runId: string; status: string; errorMessage?: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          if (opts.prompt.includes('会抛异常的任务')) {
            throw new Error('spawn ENOENT');
          }
          return {
            driver: 'codex',
            sessionId: 'sess-ok',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '恢复完成。\n```slate-json\n{"cardRefs":[],"proposals":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async (runId, body) => {
            if (body.status === 'failed' || body.status === 'succeeded') {
              reported.push({ runId, status: body.status, errorMessage: body.errorMessage });
            }
            return runA.run as ProjectAssistantRun;
          },
        },
        driver,
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await drained.promise;
      await runner.stop();

      expect(reported).toEqual([
        { runId: runA.run.id, status: 'failed', errorMessage: 'spawn ENOENT' },
        { runId: runB.run.id, status: 'succeeded', errorMessage: undefined },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('skips driver execution and reports cancelled when aborted during CLI preparation', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-prep-abort-'));
    try {
      const runA = makePayload('66666666-6666-4666-8666-666666666613', '准备阶段取消');
      const queue = [runA];
      const prepStarted = deferred<void>();
      const prepGate = deferred<void>();
      const drained = deferred<void>();
      let driverCalls = 0;
      const reported: Array<{ runId: string; status: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async () => {
          driverCalls += 1;
          return {
            driver: 'codex',
            sessionId: null,
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: '',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async (runId, body) => {
            reported.push({ runId, status: body.status });
            return runA.run as ProjectAssistantRun;
          },
        },
        driver,
        {
          agentId: AGENT_ID,
          agentName: 'Codex',
          recordsDir: tmp,
          credentialFile: path.join(tmp, 'cred.json'),
          cliPreparer: async () => {
            prepStarted.resolve();
            await prepGate.promise;
            return {
              binDir: path.join(tmp, 'ro-bin'),
              runtimeConfigFile: path.join(tmp, 'assistant-runtime.json'),
            };
          },
        },
      );

      runner.trigger();
      await prepStarted.promise;
      runner.abortRun(runA.run.id);
      prepGate.resolve();
      await drained.promise;
      await runner.stop();

      expect(driverCalls).toBe(0);
      expect(reported).toEqual([{ runId: runA.run.id, status: 'cancelled' }]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails fast on missing readWorkspace rootPath, empty finalOutput, and invalid card_draft', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-empty-'));
    try {
      const missingRoot = path.join(tmp, 'does-not-exist');
      const runMissingRoot = makePayload('66666666-6666-4666-8666-666666666630', '梳理下仓库目前的工作');
      runMissingRoot.run.kind = 'card_draft';
      runMissingRoot.run.options.readWorkspace = true;
      runMissingRoot.project.rootPath = missingRoot;

      const runEmpty = makePayload('66666666-6666-4666-8666-666666666631', '梳理下任务');
      runEmpty.run.kind = 'card_draft';

      const runNoDraft = makePayload('66666666-6666-4666-8666-666666666632', '整理一个发布任务');
      runNoDraft.run.kind = 'card_draft';

      const runClarifyOnly = makePayload('66666666-6666-4666-8666-666666666633', '优化一下');
      runClarifyOnly.run.kind = 'card_draft';

      const queue = [runMissingRoot, runEmpty, runNoDraft, runClarifyOnly];
      const drained = deferred<void>();
      const prompts: string[] = [];
      const reported: Array<{ runId: string; status: string; activityText?: string; errorMessage?: string | null }> =
        [];

      const driver: CliDriver = {
        type: 'antigravity',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/agy',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          prompts.push(opts.prompt);
          const idx = prompts.length;
          return {
            driver: 'antigravity',
            sessionId: null,
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput:
              idx === 1
                ? '   '
                : idx === 2
                  ? '抱歉，当前目录缺少上下文，无法生成草稿。'
                  : '需要你确认下具体范围。\n```slate-json\n{"clarifyQuestion":"你想优化看板加载性能，还是卡片抽屉交互？","drafts":[]}\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            const next = queue.shift() ?? null;
            if (!next) drained.resolve();
            return { claimed: next };
          },
          reportAssistantRunProgress: async (runId, body) => {
            reported.push({
              runId,
              status: body.status,
              activityText: body.activityText,
              errorMessage: body.errorMessage,
            });
            return runEmpty.run as ProjectAssistantRun;
          },
        },
        driver,
        {
          agentId: AGENT_ID,
          agentName: 'Antigravity',
          recordsDir: tmp,
        },
      );

      runner.trigger();
      await drained.promise;
      await runner.stop();

      // Missing rootPath fails fast before invoking the driver
      expect(prompts).toHaveLength(3);
      expect(reported).toEqual([
        {
          runId: runMissingRoot.run.id,
          status: 'failed',
          activityText: '项目目录不可访问',
          errorMessage: expect.stringContaining('项目目录不存在或无法访问'),
        },
        {
          runId: runEmpty.run.id,
          status: 'failed',
          activityText: '未返回有效内容',
          errorMessage: expect.stringContaining('未返回有效输出'),
        },
        {
          runId: runNoDraft.run.id,
          status: 'failed',
          activityText: '未生成有效草稿',
          errorMessage: expect.stringContaining('抱歉，当前目录缺少上下文，无法生成草稿。'),
        },
        {
          runId: runClarifyOnly.run.id,
          status: 'succeeded',
          activityText: '待补充澄清',
          errorMessage: undefined,
        },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
