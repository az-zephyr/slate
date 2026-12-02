import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
import { AgentLoop, isTargetedToAgent } from '../src/loop.js';

describe('V2 Multi-CLI Agent Loop & Drivers', () => {
  it('builds valid headless args for codex, claude-code, and antigravity', () => {
    expect(codexArgs('/tmp/work', 'sess-1')).toContain('resume');
    expect(claudeArgs('sess-2')).toEqual(
      expect.arrayContaining(['-p', '--output-format', 'stream-json', '--resume', 'sess-2']),
    );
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

      const runs: string[] = [];
      const driver: CliDriver = {
        type: 'antigravity',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/agy',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runs.push(opts.prompt);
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

      await loop.init();
      await loop.tick();
      await loop.stop();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toContain('Antigravity');
      expect(runs[0]).toContain('写页面');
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
            title: '重构鉴权模块',
            bodyPreview: '统一 token 校验',
            status: 'doing',
            priority: 'high',
            tags: ['鉴权'],
            checklistTotal: 2,
            checklistDone: 1,
            outputCount: 0,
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
          title: '卡片 A',
          bodyPreview: '',
          status: 'done',
          priority: 'medium',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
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
          title: '卡片 B',
          bodyPreview: '',
          status: 'todo',
          priority: 'low',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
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
});
