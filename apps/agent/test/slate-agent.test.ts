import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  assistantRunResultSchema,
  type CardDetail,
  type CardEvent,
  type ClaimedAssistantRunPayload,
  type Project,
  type ProjectAssistantRun,
} from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import {
  AssistantRunner,
  buildAssistantPrompt,
  extractVisibleStreamState,
  parseAssistantOutput,
} from '../src/assistant.js';
import {
  type AgyStreamState,
  agyArgs,
  applyAgyStreamLine,
  extractAgyStderrSummary,
} from '../src/drivers/antigravity.js';
import { claudeArgs, parseClaudeAuthStatus } from '../src/drivers/claude-code.js';
import { codexArgs, parseCodexDeviceOutput, parseCodexLoginStatus } from '../src/drivers/codex.js';
import type { CliDriver } from '../src/drivers/index.js';
import { detectAuthFailure, findExecutable } from '../src/drivers/types.js';
import { resolveUserPath } from '../src/local.js';
import { AgentLoop, buildPrompt, isTargetedToAgent, parseMaxConcurrency } from '../src/loop.js';

describe('V2 Multi-CLI Agent Loop & Drivers', () => {
  it('builds valid headless args for codex, claude-code, and antigravity', () => {
    expect(codexArgs('/tmp/work', 'sess-1')).toEqual(expect.arrayContaining(['--approve-for-me', 'resume', 'sess-1']));
    expect(codexArgs('/tmp/work', 'sess-1', { skipPermissions: true })).toContain(
      '--dangerously-bypass-approvals-and-sandbox',
    );
    expect(codexArgs('/tmp/work', 'sess-1', { skipPermissions: true })).not.toContain('--approve-for-me');
    expect(claudeArgs('sess-2')).toEqual(
      expect.arrayContaining([
        '-p',
        '--output-format',
        'stream-json',
        '--permission-mode',
        'acceptEdits',
        '--resume',
        'sess-2',
      ]),
    );
    expect(claudeArgs('sess-2', { skipPermissions: true })).toContain('--dangerously-skip-permissions');
    expect(claudeArgs('sess-2', { skipPermissions: true })).not.toContain('--permission-mode');
    expect(claudeArgs('sess-2', { streamPartial: true })).toContain('--include-partial-messages');
    expect(agyArgs('summarize project', 'conv-3')).toEqual([
      '--output-format',
      'stream-json',
      '--resume',
      'conv-3',
      '-p=summarize project',
    ]);
    expect(agyArgs('- bullet prompt', undefined, { skipPermissions: true })).toEqual([
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '-p=- bullet prompt',
    ]);
    expect(resolveUserPath('~')).toBe(homedir());
    expect(resolveUserPath('~/vscode_workspace/lorelei')).toBe(path.resolve(homedir(), 'vscode_workspace/lorelei'));
    expect(parseCodexLoginStatus('Logged in as user', 0).loginState).toBe('logged_in');
    expect(parseCodexDeviceOutput('Open https://auth.openai.com/codex/device and enter ABCD-12345')).toEqual({
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-12345',
    });
    expect(
      parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}\n', 0).loginState,
    ).toBe('logged_in');
    expect(parseClaudeAuthStatus('{"loggedIn":false}\n', 0).loginState).toBe('logged_out');
    expect(
      detectAuthFailure(
        'Please run /login · API Error: 401 OAuth access token has expired. Re-authenticate to continue.',
        'Claude Code',
        '请运行 /login',
      )?.loginState,
    ).toBe('expired');
  });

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

  it('builds single-card-first assistant prompts and sanitizes structured JSON output', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-test-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const existingCardId = '33333333-3333-4333-8333-333333333333';
      const runId = '66666666-6666-4666-8666-666666666666';

      const payload: ClaimedAssistantRunPayload = {
        run: {
          id: runId,
          projectId,
          threadId: '77777777-7777-4777-8777-777777777777',
          agentId,
          agentName: 'Codex',
          driver: 'codex',
          kind: 'card_draft',
          preset: null,
          prompt: '补齐登录弹窗与 401 拦截单测',
          options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
          attachmentIds: [],
          status: 'running',
          activityText: '',
          sessionId: null,
          result: null,
          appliedActionIds: [],
          errorMessage: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        project: {
          id: projectId,
          name: 'Slate',
          description: '',
          rootPath: '',
          defaultAgentId: agentId,
          parallelMode: 'auto',
          createdAt: new Date().toISOString(),
        },
        cards: [
          {
            id: existingCardId,
            projectId,
            projectName: 'Slate',
            parentId: null,
            defaultAgentId: null,
            title: '重构鉴权模块',
            bodyPreview: '统一 token 校验',
            status: 'doing',
            priority: 'high',
            tags: ['鉴权'],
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
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
        attachments: [],
      };

      const prompt = buildAssistantPrompt(payload, 'Codex', 'codex');
      expect(prompt).toContain('单卡优先原则');
      expect(prompt).toContain('严禁 body 与 checklist 重复');
      expect(prompt).toContain('绝对不要修改任何本地文件');
      expect(prompt).toContain('```slate-json');

      // Verify stream visibility extraction hides fences & raw JSON cleanly
      expect(extractVisibleStreamState('正在梳理需求，建议合并为一张卡。\n```sl')).toEqual({
        text: '正在梳理需求，建议合并为一张卡。',
        stage: 'streaming',
      });
      expect(extractVisibleStreamState('先输出中文说明。\n```slate-json\n{"drafts":[')).toEqual({
        text: '先输出中文说明。',
        stage: 'structuring',
      });
      expect(extractVisibleStreamState('{"drafts":[]}')).toEqual({
        text: '',
        stage: 'structuring',
      });

      const parsed = parseAssistantOutput(
        '已为你整理为 1 张带清单的卡片草稿。\n```slate-json\n' +
          JSON.stringify({
            drafts: [
              {
                title: '登录过期弹窗统一与 401 拦截',
                body: '收敛登录过期提示并补齐测试。',
                priority: 'high',
                tags: ['前端', '鉴权'],
                checklist: ['统一 401 拦截', '补齐单测'],
                suggestedAgentIds: ['@Codex', 'non-existent-id'],
                duplicateOfCardId: existingCardId,
                duplicateReason: '都涉及鉴权拦截',
              },
            ],
          }) +
          '\n```',
        payload,
      );
      expect(parsed.reply).toBe('已为你整理为 1 张带清单的卡片草稿。');
      expect(parsed.drafts).toHaveLength(1);
      expect(parsed.drafts[0]!.checklist).toEqual(['统一 401 拦截', '补齐单测']);
      expect(parsed.drafts[0]!.suggestedAgentIds).toEqual([agentId]);
      expect(parsed.drafts[0]!.duplicateOfCardId).toBe(existingCardId);

      // Verify AssistantRunner streams prose deltas & reports succeeded run
      let claimedOnce = false;
      const reported: Array<{ status: string; hasResult: boolean }> = [];
      const streamed: Array<{ text: string; stage: string }> = [];
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          expect(opts.streamPartial).toBe(true);
          await opts.onSessionStarted('sess-1');
          opts.onDelta?.('正在整理为 1 张单卡');
          opts.onDelta?.('正在整理为 1 张单卡。\n```slate-json\n{"drafts":[');
          return {
            driver: 'codex',
            sessionId: 'sess-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput:
              '正在整理为 1 张单卡。\n```slate-json\n' +
              JSON.stringify({
                drafts: [{ title: '单卡草稿', body: '正文', checklist: ['步骤 1'] }],
              }) +
              '\n```',
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            if (claimedOnce) return { claimed: null };
            claimedOnce = true;
            return { claimed: payload };
          },
          reportAssistantRunProgress: async (_id, body) => {
            reported.push({ status: body.status, hasResult: Boolean(body.result) });
            return payload.run as ProjectAssistantRun;
          },
          streamAssistantRun: async (_id, body) => {
            streamed.push({ text: body.text, stage: body.stage });
            return { ok: true as const };
          },
        },
        driver,
        { agentId, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await new Promise(resolve => setTimeout(resolve, 60));
      await runner.stop();
      expect(streamed.some(s => s.stage === 'streaming' && s.text.includes('正在整理为 1 张单卡'))).toBe(true);
      expect(streamed.some(s => s.stage === 'structuring' && !s.text.includes('slate-json'))).toBe(true);
      expect(reported.some(r => r.status === 'succeeded' && r.hasResult)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('skips directories and non-executable files in findExecutable while resolving executable files and symlinks', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-exec-test-'));
    try {
      const dirCandidate = path.join(tmp, 'fake-cli-dir');
      mkdirSync(dirCandidate);

      const nonExecFile = path.join(tmp, 'not-exec');
      writeFileSync(nonExecFile, '#!/bin/sh\necho hi\n');
      chmodSync(nonExecFile, 0o644);

      const realBin = path.join(tmp, 'real-cli');
      writeFileSync(realBin, '#!/bin/sh\necho ok\n');
      chmodSync(realBin, 0o755);

      const symlinkBin = path.join(tmp, 'link-cli');
      symlinkSync(realBin, symlinkBin);

      expect(findExecutable([dirCandidate, nonExecFile], [])).toBeNull();
      expect(findExecutable([dirCandidate, nonExecFile, realBin], [])).toBe(realBin);
      expect(findExecutable([dirCandidate, symlinkBin], [])).toBe(symlinkBin);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses Antigravity stream-json events and filters warning lines from stderr summary', () => {
    const state: AgyStreamState = { sessionId: null, completed: false };
    const seenSessions: string[] = [];
    const activities: string[] = [];
    const cbs = {
      onSessionId: (sid: string) => seenSessions.push(sid),
      onActivity: (text: string) => activities.push(text),
    };

    applyAgyStreamLine(
      JSON.stringify({ event: 'init', conversation_id: 'conv-123', init: { permission_mode: 'request-review' } }),
      state,
      cbs,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-123',
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: '{"reply":"你好',
        },
      }),
      state,
      cbs,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-123',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '"}',
        },
      }),
      state,
      cbs,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'result',
        result: { conversation_id: 'conv-123', status: 'SUCCESS', response: '{"reply":"你好"}\n' },
      }),
      state,
      cbs,
    );

    expect(seenSessions).toEqual(['conv-123']);
    expect(state.sessionId).toBe('conv-123');
    expect(state.completed).toBe(true);
    expect(state.sawResultEvent).toBe(true);
    expect(state.recentEvents?.map(e => e.event)).toEqual(['init', 'step_update', 'result']);
    expect(state.finalOutput).toBe('{"reply":"你好"}\n');
    expect(activities[activities.length - 1]).toBe('{"reply":"你好"}');

    const failedState: AgyStreamState = { sessionId: null, completed: false };
    applyAgyStreamLine(
      JSON.stringify({
        event: 'result',
        result: { conversation_id: 'conv-err', status: 'ERROR', error: 'quota exceeded' },
      }),
      failedState,
    );
    expect(failedState.completed).toBe(false);
    expect(failedState.errorMessage).toBe('quota exceeded');

    expect(
      extractAgyStderrSummary(
        'warning: --mode auto is not available for this account\nError: invalid flag\nextra detail',
      ),
    ).toBe('Error: invalid flag');
    expect(extractAgyStderrSummary('warning: only a warning')).toBeUndefined();
  });

  it('deduplicates colliding and max-length LLM proposal IDs to satisfy assistantRunResultSchema', () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const projectId = '44444444-4444-4444-8444-444444444444';
    const cardA = '33333333-3333-4333-8333-333333333333';
    const cardB = '33333333-3333-4333-8333-333333333334';
    const longId = 'x'.repeat(64);
    const now = new Date().toISOString();

    const payload: ClaimedAssistantRunPayload = {
      run: {
        id: '66666666-6666-4666-8666-666666666666',
        projectId,
        threadId: '77777777-7777-4777-8777-777777777777',
        agentId,
        agentName: 'Codex',
        driver: 'codex',
        kind: 'assistant_chat',
        preset: 'cleanup',
        prompt: '清理看板',
        options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
        attachmentIds: [],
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
        name: 'Slate',
        description: '',
        rootPath: '',
        defaultAgentId: agentId,
        parallelMode: 'auto',
        createdAt: now,
      },
      cards: [
        {
          id: cardA,
          projectId,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: '卡片 A',
          bodyPreview: '',
          status: 'done',
          priority: 'medium',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 0,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: cardB,
          projectId,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: '卡片 B',
          bodyPreview: '',
          status: 'todo',
          priority: 'low',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 1,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
      attachments: [],
    };

    const raw = [
      '发现若干待整理项。',
      '```slate-json',
      JSON.stringify({
        cardRefs: [
          { cardId: cardA, title: '卡片 A', status: 'done' },
          { cardId: cardA, title: '卡片 A 重复', status: 'done' },
        ],
        proposals: [
          {
            id: 'p-1',
            type: 'archive_card',
            cardId: '00000000-0000-4000-8000-000000000099',
            summary: '无效项应被丢弃',
          },
          { id: 'p-1', type: 'archive_card', cardId: cardA, summary: '归档卡片 A' },
          { type: 'update_card', cardId: cardB, summary: '提高卡片 B 优先级', patch: { priority: 'high' } },
          { id: 'p-1', type: 'create_card', summary: '新建跟进任务', draft: { title: '跟进任务' } },
          { id: longId, type: 'create_card', summary: '超长 ID 1', draft: { title: '超长 ID 任务 1' } },
          { id: longId, type: 'create_card', summary: '超长 ID 2', draft: { title: '超长 ID 任务 2' } },
        ],
      }),
      '```',
    ].join('\n');

    const result = parseAssistantOutput(raw, payload);
    expect(result.cardRefs).toHaveLength(1);
    expect(result.proposals.map(p => p.id)).toEqual(['p-1', 'p-2', 'p-1-2', longId, `${'x'.repeat(62)}-2`]);
    expect(result.proposals.every(p => p.id.length <= 64)).toBe(true);
    expect(assistantRunResultSchema.safeParse(result).success).toBe(true);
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

  it('coalesces multiple queued events for the same card into one execution round and cancels queued jobs on stop', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-coalesce-test-'));
    try {
      const imgFile = path.join(tmp, 'queued-shot.png');
      writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const agentId = '11111111-1111-4111-8111-111111111111';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const now = new Date().toISOString();

      const imgAtt = {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
        projectId,
        cardId,
        filename: 'queued-shot.png',
        mimeType: 'image/png',
        kind: 'image' as const,
        sizeBytes: 4,
        url: '/v1/attachments/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1/content',
        localPath: imgFile,
        uploadedByKind: 'human' as const,
        uploadedByName: '我',
        createdAt: now,
      };

      const ev1: CardEvent = {
        id: '99999999-9999-4999-8999-999999999991',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '第一轮任务', targetActorIds: [agentId] },
        createdAt: now,
      };
      const ev2: CardEvent = {
        id: '99999999-9999-4999-8999-999999999992',
        serverSeq: '2',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '补充截图要求', targetActorIds: [agentId] },
        attachments: [imgAtt],
        createdAt: now,
      };
      const ev3: CardEvent = {
        id: '99999999-9999-4999-8999-999999999993',
        serverSeq: '3',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '顺便把按钮间距再调小一点', targetActorIds: [agentId] },
        createdAt: now,
      };

      let releaseFirstRun!: () => void;
      const firstRunGate = new Promise<void>(resolve => {
        releaseFirstRun = resolve;
      });
      const runs: Array<{ prompt: string; imagePaths?: string[]; sessionId?: string }> = [];

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runs.push({ prompt: opts.prompt, imagePaths: opts.imagePaths, sessionId: opts.sessionId });
          await opts.onSessionStarted('sess-coalesce-1');
          if (runs.length === 1) {
            await firstRunGate;
          }
          return {
            driver: 'codex',
            sessionId: 'sess-coalesce-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      const project: Project = {
        id: projectId,
        name: '合并测试项目',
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
        title: '连续评论合并测试',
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
        commentCount: 3,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [ev1],
        revisions: [],
        archivedAt: null,
        completedAt: null,
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        createdAt: now,
        updatedAt: now,
      };

      const pages: CardEvent[][] = [[ev1], [ev2, ev3]];
      let pageIdx = 0;

      const loop = new AgentLoop(
        {
          events: async cursor => {
            const batch = pages[pageIdx++] ?? [];
            const nextCursor = batch.at(-1)?.serverSeq ?? cursor;
            return { events: batch, nextCursor, hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => ev1,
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

      let idleResolve!: () => void;
      const secondRoundDone = new Promise<void>(resolve => {
        idleResolve = resolve;
      });
      loop.onIdle = () => {
        if (runs.length === 1) {
          void loop.tick();
        } else if (runs.length >= 2) {
          idleResolve();
        }
      };

      await loop.init();
      // Start run 1 (blocked on firstRunGate)
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(runs).toHaveLength(1);

      // While run 1 is busy, ev2 & ev3 arrive on the same card
      card.events = [ev1, ev2, ev3];
      await loop.tick();
      expect(loop.state.jobs.filter(j => j.phase === 'queued')).toHaveLength(2);

      // Finish run 1 -> ev2 & ev3 should coalesce into ONE single resumed round
      releaseFirstRun();
      await secondRoundDone;
      await new Promise(resolve => setTimeout(resolve, 25));

      expect(runs).toHaveLength(2);
      expect(runs[1]?.sessionId).toBe('sess-coalesce-1');
      expect(runs[1]?.prompt).toContain('已自动合并到本轮一次性处理');
      expect(runs[1]?.prompt).toContain('补充截图要求');
      expect(runs[1]?.prompt).toContain('顺便把按钮间距再调小一点');
      expect(runs[1]?.imagePaths).toEqual([imgFile]);

      // Verify abortCard cancels queued events for that card
      const ev4: CardEvent = {
        ...ev3,
        id: '99999999-9999-4999-8999-999999999994',
        serverSeq: '4',
        data: { text: '会被停止取消的排队评论', targetActorIds: [agentId] },
      };
      loop.state.jobs.push({ event: ev4, phase: 'queued' });
      loop.abortCard(cardId, '5');
      expect(loop.state.jobs.filter(j => j.phase === 'queued')).toHaveLength(0);

      await loop.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates maxConcurrency bounds cleanly', () => {
    expect(parseMaxConcurrency(undefined)).toBe(3);
    expect(parseMaxConcurrency('')).toBe(3);
    expect(parseMaxConcurrency(' 4 ')).toBe(4);
    expect(parseMaxConcurrency(1)).toBe(1);
    expect(parseMaxConcurrency(16)).toBe(16);
    expect(() => parseMaxConcurrency(0)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(-2)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(17)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency(2.5)).toThrow(/1～16/);
    expect(() => parseMaxConcurrency('abc')).toThrow(/1～16/);
  });

  it('runs distinct cards in parallel up to maxConcurrency while keeping same-card runs serial and aborting per card', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-concurrency-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const cardA = '33333333-3333-4333-8333-333333333301';
      const cardB = '33333333-3333-4333-8333-333333333302';
      const cardC = '33333333-3333-4333-8333-333333333303';
      const now = new Date().toISOString();

      const makeEvent = (id: string, seq: string, cardId: string, text: string): CardEvent => ({
        id,
        serverSeq: seq,
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text, targetActorIds: [agentId] },
        createdAt: now,
      });

      const evA1 = makeEvent('55555555-5555-4555-8555-555555555501', '1', cardA, '任务 A 第 1 轮');
      const evB1 = makeEvent('55555555-5555-4555-8555-555555555502', '2', cardB, '任务 B 第 1 轮');
      const evC1 = makeEvent('55555555-5555-4555-8555-555555555503', '3', cardC, '任务 C 第 1 轮');
      const evA2 = makeEvent('55555555-5555-4555-8555-555555555504', '4', cardA, '任务 A 追问');

      const project: Project = {
        id: projectId,
        name: '并发测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: agentId,
        parallelMode: 'isolated_dir',
        createdAt: now,
      };

      const makeCard = (id: string, title: string, events: CardEvent[]): CardDetail => ({
        id,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title,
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
        commentCount: events.length,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events,
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const cards = new Map<string, CardDetail>([
        [cardA, makeCard(cardA, '卡片 A', [evA1])],
        [cardB, makeCard(cardB, '卡片 B', [evB1])],
        [cardC, makeCard(cardC, '卡片 C', [evC1])],
      ]);

      const activeDirs = new Set<string>();
      let maxObservedParallel = 0;
      const startedOrder: string[] = [];
      const gates = new Map<string, () => void>();
      const waitForStart = new Map<string, () => void>();
      const startPromises = new Map<string, Promise<void>>();
      const ensureStartPromise = (key: string) => {
        let p = startPromises.get(key);
        if (!p) {
          p = new Promise<void>(resolve => {
            waitForStart.set(key, resolve);
          });
          startPromises.set(key, p);
        }
        return p;
      };

      let aRunCount = 0;
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          const cardTag = path.basename(opts.workDir);
          const runKey = cardTag === cardA ? `${cardA}#${++aRunCount}` : cardTag;
          startedOrder.push(runKey);
          activeDirs.add(opts.workDir);
          maxObservedParallel = Math.max(maxObservedParallel, activeDirs.size);
          await opts.onSessionStarted(`sess-${cardTag}`);
          waitForStart.get(runKey)?.();

          await new Promise<void>(resolve => {
            if (opts.signal.aborted) {
              resolve();
              return;
            }
            const onAbort = () => resolve();
            opts.signal.addEventListener('abort', onAbort, { once: true });
            gates.set(runKey, () => {
              opts.signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });

          activeDirs.delete(opts.workDir);
          return {
            driver: 'codex',
            sessionId: `sess-${cardTag}`,
            outerExit: opts.signal.aborted ? null : 0,
            signal: opts.signal.aborted ? 'SIGTERM' : null,
            completed: !opts.signal.aborted,
            aborted: opts.signal.aborted,
          };
        },
      };

      const pages: CardEvent[][] = [[], [evA1, evB1, evC1], [evA2]];
      let pageIdx = 0;
      const comments: Array<{ cardId: string; text: string }> = [];

      const loop = new AgentLoop(
        {
          events: async cursor => {
            const batch = pages[pageIdx++] ?? [];
            const nextCursor = batch.at(-1)?.serverSeq ?? cursor;
            return { events: batch, nextCursor, hasMore: false };
          },
          card: async id => cards.get(id)!,
          project: async () => project,
          comment: async (cid, text) => {
            comments.push({ cardId: cid, text });
            return evA1;
          },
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
          maxConcurrency: 2,
          workspacePreparer: async ({ cardId }) => ({
            workDir: path.join(tmp, cardId),
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, `${cardId}.json`),
          }),
        },
      );

      loop.onIdle = () => {
        void loop.tick();
      };

      await loop.init();
      const a1Started = ensureStartPromise(`${cardA}#1`);
      const bStarted = ensureStartPromise(cardB);
      const cStarted = ensureStartPromise(cardC);
      const a2Started = ensureStartPromise(`${cardA}#2`);

      // Dispatch first page: A and B start concurrently; C waits for a slot
      await loop.tick();
      await Promise.all([a1Started, bStarted]);
      expect(loop.activeCount).toBe(2);
      expect(loop.busy).toBe(true);
      expect(maxObservedParallel).toBe(2);
      expect(startedOrder).toEqual([`${cardA}#1`, cardB]);

      // Follow-up comment on A arrives while A is busy -> must NOT run concurrently on cardA
      cards.get(cardA)!.events = [evA1, evA2];
      await loop.tick();
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(startedOrder).toEqual([`${cardA}#1`, cardB]);

      // Abort cardB only -> cardA stays running, freed slot picks up cardC
      loop.abortCard(cardB);
      await cStarted;
      expect(loop.activeCount).toBe(2);
      expect(comments.some(c => c.cardId === cardB && c.text.includes('已停止本轮执行'))).toBe(true);

      // Finish cardA#1 -> now cardA#2 starts sequentially on cardA while cardC is still running
      gates.get(`${cardA}#1`)?.();
      await a2Started;
      expect(loop.activeCount).toBe(2);

      // Finish cardC and cardA#2
      gates.get(cardC)?.();
      gates.get(`${cardA}#2`)?.();
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(loop.activeCount).toBe(0);
      expect(loop.busy).toBe(false);
      expect(maxObservedParallel).toBe(2);

      await loop.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serializes cards sharing the same workDir without blocking cards in other workDirs, and stop() aborts all active cards', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-shared-dir-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const cardA = '33333333-3333-4333-8333-333333333311';
      const cardB = '33333333-3333-4333-8333-333333333312';
      const cardC = '33333333-3333-4333-8333-333333333313';
      const now = new Date().toISOString();
      const sharedDir = path.join(tmp, 'shared-repo');
      const otherDir = path.join(tmp, 'other-repo');

      const makeEvent = (id: string, seq: string, cardId: string): CardEvent => ({
        id,
        serverSeq: seq,
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: `执行 ${cardId}`, targetActorIds: [agentId] },
        createdAt: now,
      });

      const evA = makeEvent('55555555-5555-4555-8555-555555555601', '1', cardA);
      const evB = makeEvent('55555555-5555-4555-8555-555555555602', '2', cardB);
      const evC = makeEvent('55555555-5555-4555-8555-555555555603', '3', cardC);

      const project: Project = {
        id: projectId,
        name: '共享目录测试',
        description: '',
        rootPath: sharedDir,
        defaultAgentId: agentId,
        parallelMode: 'shared',
        createdAt: now,
      };

      const makeCard = (id: string, ev: CardEvent): CardDetail => ({
        id,
        projectId,
        projectName: project.name,
        parentId: null,
        defaultAgentId: null,
        title: id,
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
      });

      const cards = new Map<string, CardDetail>([
        [cardA, makeCard(cardA, evA)],
        [cardB, makeCard(cardB, evB)],
        [cardC, makeCard(cardC, evC)],
      ]);

      const activeInShared = new Set<string>();
      let sharedOverlap = false;
      const startedCards: string[] = [];
      const gates = new Map<string, () => void>();
      const startResolvers = new Map<string, () => void>();
      const waitStarted = (cid: string) =>
        new Promise<void>(resolve => {
          startResolvers.set(cid, resolve);
        });

      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          const cid = opts.prompt.includes(cardA) ? cardA : opts.prompt.includes(cardB) ? cardB : cardC;
          startedCards.push(cid);
          if (opts.workDir === sharedDir) {
            if (activeInShared.size > 0) sharedOverlap = true;
            activeInShared.add(cid);
          }
          await opts.onSessionStarted(`sess-${cid}`);
          startResolvers.get(cid)?.();

          await new Promise<void>(resolve => {
            if (opts.signal.aborted) {
              resolve();
              return;
            }
            const onAbort = () => resolve();
            opts.signal.addEventListener('abort', onAbort, { once: true });
            gates.set(cid, () => {
              opts.signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });

          activeInShared.delete(cid);
          return {
            driver: 'codex',
            sessionId: `sess-${cid}`,
            outerExit: opts.signal.aborted ? null : 0,
            signal: opts.signal.aborted ? 'SIGTERM' : null,
            completed: !opts.signal.aborted,
            aborted: opts.signal.aborted,
          };
        },
      };

      let pollCount = 0;
      const loop = new AgentLoop(
        {
          events: async cursor => {
            pollCount += 1;
            if (pollCount === 1) {
              return { events: [], nextCursor: '0', hasMore: false };
            }
            if (pollCount === 2) {
              return { events: [evA, evB, evC], nextCursor: '3', hasMore: false };
            }
            return { events: [], nextCursor: cursor, hasMore: false };
          },
          card: async id => cards.get(id)!,
          project: async () => project,
          comment: async () => evA,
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
          maxConcurrency: 2,
          workspacePreparer: async ({ cardId }) => ({
            workDir: cardId === cardC ? otherDir : sharedDir,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, `${cardId}.json`),
          }),
        },
      );

      loop.onIdle = () => {
        void loop.tick();
      };

      await loop.init();
      const aStarted = waitStarted(cardA);
      const bStarted = waitStarted(cardB);
      const cStarted = waitStarted(cardC);

      // A and B share `sharedDir`; B must defer and yield its slot so C (otherDir) runs alongside A
      await loop.tick();
      await Promise.all([aStarted, cStarted]);
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(startedCards).toEqual([cardA, cardC]);
      expect(sharedOverlap).toBe(false);
      expect(loop.activeCount).toBe(2);

      // Finish A -> releases sharedDir and immediately unblocks B while C is still running
      gates.get(cardA)?.();
      await bStarted;
      expect(sharedOverlap).toBe(false);
      expect(loop.activeCount).toBe(2);

      // stop() should abort BOTH currently active cards (B and C) and mark them for recover
      await loop.stop();
      expect(loop.activeCount).toBe(0);
      expect(loop.state.jobs.find(j => j.event.id === evB.id)?.phase).toBe('recover');
      expect(loop.state.jobs.find(j => j.event.id === evC.id)?.phase).toBe('recover');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('enforces true read-only sandbox flags across all CLI drivers and slims initial buildPrompt payload', () => {
    // 1. Codex readOnly overrides skipPermissions and uses --sandbox read-only
    const codexRo = codexArgs('/tmp/repo', 'sess-ro', { readOnly: true, skipPermissions: true });
    expect(codexRo).toEqual(expect.arrayContaining(['--sandbox', 'read-only', 'resume', 'sess-ro']));
    expect(codexRo).not.toContain('--approve-for-me');
    expect(codexRo).not.toContain('--dangerously-bypass-approvals-and-sandbox');

    // 2. Claude Code readOnly enforces dontAsk + read-only allowlist + write disallowlist
    const claudeRo = claudeArgs('sess-ro', { readOnly: true, skipPermissions: true, streamPartial: true });
    expect(claudeRo).toEqual(
      expect.arrayContaining([
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        'Read,Grep,Glob,LS,Bash(slate *)',
        '--disallowedTools',
        'Edit,Write,NotebookEdit',
        '--include-partial-messages',
      ]),
    );
    expect(claudeRo).not.toContain('acceptEdits');
    expect(claudeRo).not.toContain('--dangerously-skip-permissions');

    // 3. Antigravity readOnly enforces --mode plan --sandbox even when AGY_SKIP_PERMISSIONS=1
    const prevAgySkip = process.env.AGY_SKIP_PERMISSIONS;
    process.env.AGY_SKIP_PERMISSIONS = '1';
    try {
      const agyRo = agyArgs('analyze board', 'conv-ro', { readOnly: true, skipPermissions: true });
      expect(agyRo).toEqual([
        '--output-format',
        'stream-json',
        '--mode',
        'plan',
        '--sandbox',
        '--resume',
        'conv-ro',
        '-p=analyze board',
      ]);
      expect(agyRo).not.toContain('--dangerously-skip-permissions');
    } finally {
      if (prevAgySkip === undefined) delete process.env.AGY_SKIP_PERMISSIONS;
      else process.env.AGY_SKIP_PERMISSIONS = prevAgySkip;
    }

    // 4. buildPrompt omits bulky revisions snapshots and trims >30 initial events while keeping trigger event
    const now = new Date().toISOString();
    const projectId = '44444444-4444-4444-8444-444444444444';
    const cardId = '33333333-3333-4333-8333-333333333333';
    const events: CardEvent[] = Array.from({ length: 35 }, (_, idx) => ({
      id: `55555555-5555-4555-8555-${String(idx + 1).padStart(12, '0')}`,
      serverSeq: String(idx + 1),
      projectId,
      cardId,
      type: 'comment',
      actorKind: 'human',
      actorId: 'local-user',
      actorName: '我',
      data: { text: `历史评论 #${idx + 1}` },
      createdAt: now,
    }));
    const card: CardDetail = {
      id: cardId,
      projectId,
      projectName: 'Slate',
      parentId: null,
      defaultAgentId: null,
      title: '长程任务卡',
      body: '背景说明',
      bodyPreview: '背景说明',
      status: 'doing',
      priority: 'high',
      tags: [],
      checklist: [],
      checklistTotal: 0,
      checklistDone: 0,
      outputs: [],
      outputCount: 0,
      attachments: [],
      attachmentCount: 0,
      commentCount: 35,
      pendingDecisionCount: 0,
      decisions: [],
      position: 0,
      version: 5,
      participants: [],
      children: [],
      events,
      revisions: [
        {
          id: 'rev-1',
          cardId,
          version: 2,
          actorKind: 'human',
          actorId: 'local-user',
          actorName: '我',
          summary: '历史修改',
          beforeSnapshot: { body: 'MEGA_SNAPSHOT_BEFORE_SHOULD_NOT_LEAK' },
          afterSnapshot: { body: 'MEGA_SNAPSHOT_AFTER_SHOULD_NOT_LEAK' },
          createdAt: now,
        },
      ],
      createdByKind: 'human',
      createdById: 'local-user',
      createdByName: '我',
      archivedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const prompt = buildPrompt({
      agentName: 'Codex',
      driver: 'codex',
      card,
      event: events[0]!, // Earliest event as trigger -> must still be retained!
      workspace: {
        workDir: '/tmp/work',
        branch: null,
        binDir: '/tmp/bin',
        skillPath: '/tmp/SKILL.md',
        runtimeConfigFile: '/tmp/runtime.json',
      },
    });

    expect(prompt).not.toContain('MEGA_SNAPSHOT_BEFORE_SHOULD_NOT_LEAK');
    expect(prompt).toContain('"revisionsOmitted":true');
    expect(prompt).toContain('"eventsTruncated":true');
    expect(prompt).toContain('"totalEventCount":35');
    expect(prompt).toContain('历史评论 #1');
    expect(prompt).toContain('历史评论 #35');
    expect(prompt).not.toContain('历史评论 #2"');
  });
});
