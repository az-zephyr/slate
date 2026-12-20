import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import {
  type AgyStreamState,
  agyArgs,
  applyAgyStreamLine,
  createAntigravityDriver,
  extractAgyStderrSummary,
} from '../src/drivers/antigravity.js';
import { claudeArgs, createClaudeCodeDriver, parseClaudeAuthStatus } from '../src/drivers/claude-code.js';
import {
  applyCodexStreamLine,
  type CodexStreamState,
  codexArgs,
  createCodexDriver,
  extractCodexStderrSummary,
  parseCodexDeviceOutput,
  parseCodexLoginStatus,
} from '../src/drivers/codex.js';
import {
  baseEnv,
  classifyCommandStep,
  classifyToolStep,
  detectAuthFailure,
  escapeWindowsCmdArg,
  findExecutable,
} from '../src/drivers/types.js';
import { resolveUserPath } from '../src/local.js';
import { buildPrompt } from '../src/prompt.js';

describe('CLI Drivers, Args & Stream Parsing', () => {
  it('builds valid headless args for codex, claude-code, and antigravity', () => {
    const prevCodexModel = process.env.CODEX_MODEL;
    const prevCodexEffort = process.env.CODEX_REASONING_EFFORT;
    delete process.env.CODEX_MODEL;
    delete process.env.CODEX_REASONING_EFFORT;
    try {
      const defaultCodex = codexArgs('/tmp/work', 'sess-1');
      expect(defaultCodex).toEqual(expect.arrayContaining(['--approve-for-me', 'resume', 'sess-1']));
      expect(defaultCodex).not.toContain('--ignore-user-config');
      expect(defaultCodex).not.toContain('-m');
      expect(defaultCodex.some(arg => arg.startsWith('model_reasoning_effort='))).toBe(false);

      process.env.CODEX_MODEL = 'gpt-5-codex';
      process.env.CODEX_REASONING_EFFORT = 'high';
      expect(codexArgs('/tmp/work')).toEqual(
        expect.arrayContaining(['-m', 'gpt-5-codex', '-c', 'model_reasoning_effort="high"']),
      );
    } finally {
      if (prevCodexModel === undefined) delete process.env.CODEX_MODEL;
      else process.env.CODEX_MODEL = prevCodexModel;
      if (prevCodexEffort === undefined) delete process.env.CODEX_REASONING_EFFORT;
      else process.env.CODEX_REASONING_EFFORT = prevCodexEffort;
    }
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
    expect(resolveUserPath('~/workspace/demo')).toBe(path.resolve(homedir(), 'workspace/demo'));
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

  it('resolves Windows .exe/.cmd shims, preserves Windows env vars, and escapes cmd args safely', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-win-exec-'));
    try {
      const npmShim = path.join(tmp, 'codex');
      const cmdShim = path.join(tmp, 'codex.cmd');
      writeFileSync(npmShim, '#!/bin/sh\nnode codex.js\n');
      writeFileSync(cmdShim, '@ECHO OFF\r\nnode codex.js %*\r\n');

      // On Windows, extensionless Unix shims must be ignored in favor of .cmd / .exe
      expect(findExecutable([npmShim], [], { platform: 'win32', pathEnv: '' })).toBe(cmdShim);
      expect(findExecutable([], ['codex'], { platform: 'win32', pathEnv: `"${tmp}";C:\\nonexistent` })).toBe(cmdShim);

      const exeBin = path.join(tmp, 'codex.exe');
      writeFileSync(exeBin, 'MZ');
      expect(findExecutable([], ['codex'], { platform: 'win32', pathEnv: tmp })).toBe(exeBin);

      const winEnv = baseEnv(
        'C:\\slate\\bin',
        ['CODEX_HOME'],
        {
          Path: 'C:\\Windows\\System32',
          USERPROFILE: 'C:\\Users\\Admin',
          APPDATA: 'C:\\Users\\Admin\\AppData\\Roaming',
          LOCALAPPDATA: 'C:\\Users\\Admin\\AppData\\Local',
          SYSTEMROOT: 'C:\\Windows',
          COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
          TEMP: 'C:\\Temp',
          PATHEXT: '.COM;.EXE;.BAT;.CMD',
          CODEX_HOME: 'C:\\Users\\Admin\\.codex',
          SLATE_SECRET: 'must-not-leak',
        },
        'win32',
      );
      expect(winEnv.PATH).toBe('C:\\slate\\bin;C:\\Windows\\System32');
      expect(winEnv.USERPROFILE).toBe('C:\\Users\\Admin');
      expect(winEnv.APPDATA).toBe('C:\\Users\\Admin\\AppData\\Roaming');
      expect(winEnv.LOCALAPPDATA).toBe('C:\\Users\\Admin\\AppData\\Local');
      expect(winEnv.SystemRoot).toBe('C:\\Windows');
      expect(winEnv.ComSpec).toBe('C:\\Windows\\System32\\cmd.exe');
      expect(winEnv.TEMP).toBe('C:\\Temp');
      expect(winEnv.PATHEXT).toBe('.COM;.EXE;.BAT;.CMD');
      expect(winEnv.CODEX_HOME).toBe('C:\\Users\\Admin\\.codex');
      expect(winEnv.SLATE_SECRET).toBeUndefined();

      expect(escapeWindowsCmdArg('model_reasoning_effort="xhigh"')).toBe(
        '^^^"model_reasoning_effort=\\^^^"xhigh\\^^^"^^^"',
      );
      expect(escapeWindowsCmdArg('a & b | c')).toBe('^^^"a ^^^& b ^^^| c^^^"');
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

  it('passes skipPermissions and deduplicated addDirs across CLI drivers and slims initial buildPrompt payload', () => {
    // 1. Codex skipPermissions uses --dangerously-bypass-approvals-and-sandbox
    const codexSkip = codexArgs('/tmp/repo', 'sess-ro', { skipPermissions: true });
    expect(codexSkip).toEqual(
      expect.arrayContaining(['--dangerously-bypass-approvals-and-sandbox', 'resume', 'sess-ro']),
    );
    expect(codexSkip).not.toContain('--approve-for-me');

    // 2. Claude Code skipPermissions + deduplicated addDirs + streamPartial
    const claudeSkip = claudeArgs('sess-ro', {
      skipPermissions: true,
      streamPartial: true,
      addDirs: ['/tmp/att-a', ' /tmp/att-a ', '/tmp/att-b', ''],
    });
    expect(claudeSkip).toEqual(
      expect.arrayContaining([
        '--dangerously-skip-permissions',
        '--add-dir',
        '/tmp/att-a',
        '/tmp/att-b',
        '--include-partial-messages',
      ]),
    );
    expect(claudeSkip.filter(a => a === '--add-dir')).toHaveLength(2);
    expect(claudeSkip).not.toContain('--permission-mode');

    // 3. Antigravity skipPermissions uses --dangerously-skip-permissions + deduplicated addDirs
    const prevAgyMode = process.env.AGY_MODE;
    process.env.AGY_MODE = 'plan';
    try {
      const agySkip = agyArgs('analyze board', 'conv-ro', {
        skipPermissions: true,
        addDirs: ['/tmp/att-a', '/tmp/att-a'],
      });
      expect(agySkip).toEqual([
        '--output-format',
        'stream-json',
        '--dangerously-skip-permissions',
        '--add-dir',
        '/tmp/att-a',
        '--resume',
        'conv-ro',
        '-p=analyze board',
      ]);
      expect(agySkip).not.toContain('--mode');
      expect(agySkip).not.toContain('--sandbox');
      expect(agySkip).not.toContain('--settings');
    } finally {
      if (prevAgyMode === undefined) delete process.env.AGY_MODE;
      else process.env.AGY_MODE = prevAgyMode;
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
      status: 'open',
      priority: 'high',
      color: null,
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
    expect(prompt).toContain('审计历史 revisions 默认省略');
    expect(prompt).toContain('共 35 条，仅展示最近 30 条');
    expect(prompt).toContain('历史评论 #1');
    expect(prompt).toContain('历史评论 #35');
    expect(prompt).not.toContain('历史评论 #2\n');
  });

  it('classifies slate commands, shell commands, and tool calls into structured execution steps without duplicates', () => {
    expect(classifyCommandStep('slate update <<\'JSON\' {"body":"hi"} JSON')).toEqual({
      kind: 'slate',
      title: '调用 slate update（更新卡片内容）',
      detail: 'slate update <<\'JSON\' {"body":"hi"} JSON',
    });
    expect(classifyCommandStep('slate worktree')).toEqual({
      kind: 'slate',
      title: '调用 slate worktree（申请独立 Git 分支）',
      detail: 'slate worktree',
    });
    expect(classifyCommandStep('pnpm --filter @slate/api test')).toEqual({
      kind: 'command',
      title: '执行命令',
      detail: 'pnpm --filter @slate/api test',
    });
    expect(classifyToolStep('Bash', { command: 'slate comment' })).toEqual({
      kind: 'slate',
      title: '调用 slate comment（发表卡片评论）',
      detail: 'slate comment',
    });
    expect(classifyToolStep('Read', { file_path: 'apps/web/src/CardDrawer.tsx' })).toEqual({
      kind: 'tool',
      title: '读取文件',
      detail: 'apps/web/src/CardDrawer.tsx',
    });
    expect(classifyToolStep('Edit', { path: 'apps/agent/src/loop.ts' })).toEqual({
      kind: 'tool',
      title: '编辑文件',
      detail: 'apps/agent/src/loop.ts',
    });

    const state: AgyStreamState = { sessionId: null, completed: false };
    const steps: Array<{ kind: string; title: string; detail?: string }> = [];
    const callbacks = { onStep: (s: { kind: string; title: string; detail?: string }) => steps.push(s) };

    // Duplicate RUNNING + DONE updates for the same tool step_index should emit only once
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index: 1, step_type: 'run_command', state: 'RUNNING', command: 'slate read' },
      }),
      state,
      callbacks,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index: 1, step_type: 'run_command', state: 'DONE', command: 'slate read' },
      }),
      state,
      callbacks,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index: 2, step_type: 'agent_response', text_delta: '已完成排查并更新文档' },
      }),
      state,
      callbacks,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index: 2, step_type: 'agent_response', state: 'DONE' },
      }),
      state,
      callbacks,
    );

    expect(steps).toEqual([
      { kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' },
      { kind: 'message', title: '阶段回复', detail: '已完成排查并更新文档' },
    ]);

    // Extract tool details from nested tool_info.parameters and defer detail-less PENDING updates
    const nestedState: AgyStreamState = { sessionId: null, completed: false };
    const nestedSteps: Array<{ kind: string; title: string; detail?: string }> = [];
    const nestedCallbacks = { onStep: (s: { kind: string; title: string; detail?: string }) => nestedSteps.push(s) };
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index: 3, step_type: 'read_file', state: 'PENDING' },
      }),
      nestedState,
      nestedCallbacks,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 3,
          step_type: 'read_file',
          state: 'ACTIVE',
          tool_info: { tool_name: 'read_file', parameters: { Path: 'apps/web/src/style.css' } },
        },
      }),
      nestedState,
      nestedCallbacks,
    );
    applyAgyStreamLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 4,
          step_type: 'run_command',
          state: 'ACTIVE',
          run_command: { CommandLine: 'pnpm check' },
        },
      }),
      nestedState,
      nestedCallbacks,
    );
    expect(nestedSteps).toEqual([
      { kind: 'tool', title: '读取文件', detail: 'apps/web/src/style.css' },
      { kind: 'command', title: '执行命令', detail: 'pnpm check' },
    ]);
  });

  it('parses Codex stream-json errors, transient recovery, steps, and stderr summaries', () => {
    const state: CodexStreamState = { sessionId: null, completed: false, sawTurn: false, streamedText: '' };
    const steps: Array<{ kind: string; title: string; detail?: string }> = [];
    const cbs = { onStep: (s: { kind: string; title: string; detail?: string }) => steps.push(s) };

    applyCodexStreamLine(JSON.stringify({ type: 'thread.started', thread_id: 'thr-1' }), state, cbs);
    applyCodexStreamLine(JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5' }), state, cbs);
    expect(state.errorMessage).toBe('Reconnecting... 1/5');

    // Duplicate command_execution updates for the same item id emit once
    applyCodexStreamLine(
      JSON.stringify({
        type: 'item.started',
        item: { id: 'cmd-1', type: 'command_execution', command: 'slate read' },
      }),
      state,
      cbs,
    );
    applyCodexStreamLine(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'cmd-1', type: 'command_execution', command: 'slate read' },
      }),
      state,
      cbs,
    );
    applyCodexStreamLine(JSON.stringify({ type: 'turn.completed' }), state, cbs);

    expect(state.sessionId).toBe('thr-1');
    expect(state.completed).toBe(true);
    expect(state.errorMessage).toBeUndefined();
    expect(steps).toEqual([{ kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' }]);

    applyCodexStreamLine(
      JSON.stringify({ type: 'turn.failed', error: { message: 'rate limit exceeded' } }),
      state,
      cbs,
    );
    expect(state.completed).toBe(false);
    expect(state.errorMessage).toBe('rate limit exceeded');

    expect(extractCodexStderrSummary('warning: deprecated flag\nError: model not found\ndetail')).toBe(
      'Error: model not found',
    );
    expect(extractCodexStderrSummary('warning: only a warning')).toBeUndefined();
  });

  it('avoids false auth failures on completed runs and extracts Codex runtime auth/stderr errors', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'slate-driver-run-'));
    const binDir = path.join(tmp, 'bin');
    mkdirSync(binDir, { recursive: true });
    const writeFakeBin = (name: string, body: string) => {
      const p = path.join(tmp, name);
      writeFileSync(p, `#!/bin/sh\n${body}\n`);
      chmodSync(p, 0o755);
      return p;
    };

    const prevClaude = process.env.CLAUDE_BIN;
    const prevAgy = process.env.AGY_BIN;
    const prevCodex = process.env.CODEX_BIN;
    try {
      // 1. Claude Code successful run mentioning auth error strings must NOT trigger false authFailure
      process.env.CLAUDE_BIN = writeFakeBin(
        'fake-claude-ok',
        `cat >/dev/null
printf '%s\\n' '{"type":"assistant","session_id":"c-1","message":{"content":[{"type":"text","text":"Fixed API Error: 401 OAuth access token has expired handling"}]}}'
printf '%s\\n' '{"type":"result","session_id":"c-1","is_error":false,"result":"Fixed API Error: 401 OAuth access token has expired handling"}'`,
      );
      const claudeOk = await createClaudeCodeDriver().run({
        prompt: 'fix auth test',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: path.join(tmp, 'claude-ok.json'),
        onSessionStarted: async () => {},
      });
      expect(claudeOk.completed).toBe(true);
      expect(claudeOk.authFailure).toBeUndefined();

      // 2. Claude Code error result preserves errorMessage without misclassifying as auth failure
      process.env.CLAUDE_BIN = writeFakeBin(
        'fake-claude-err',
        `cat >/dev/null
printf '%s\\n' '{"type":"result","session_id":"c-2","is_error":true,"result":"Credit balance is too low"}'
exit 1`,
      );
      const claudeErr = await createClaudeCodeDriver().run({
        prompt: 'run task',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: path.join(tmp, 'claude-err.json'),
        onSessionStarted: async () => {},
      });
      expect(claudeErr.completed).toBe(false);
      expect(claudeErr.authFailure).toBeUndefined();
      expect(claudeErr.errorMessage).toBe('Credit balance is too low');

      // 3. Antigravity successful run mentioning login-required text must NOT trigger false authFailure
      process.env.AGY_BIN = writeFakeBin(
        'fake-agy-ok',
        `printf '%s\\n' '{"event":"init","conversation_id":"a-1"}'
printf '%s\\n' '{"event":"result","result":{"conversation_id":"a-1","status":"SUCCESS","response":"Updated not logged in banner and login required copy"}}'`,
      );
      const agyOk = await createAntigravityDriver().run({
        prompt: 'fix banner',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: path.join(tmp, 'agy-ok.json'),
        onSessionStarted: async () => {},
      });
      expect(agyOk.completed).toBe(true);
      expect(agyOk.authFailure).toBeUndefined();

      // 4. Codex failed run with 401/token_expired sets authFailure + friendly errorMessage
      process.env.CODEX_BIN = writeFakeBin(
        'fake-codex-auth',
        `cat >/dev/null
printf '%s\\n' '{"type":"turn.failed","error":{"message":"401 Unauthorized: token_expired"}}'
echo 'stderr: 401 unauthorized' >&2
exit 1`,
      );
      const codexAuthRecord = path.join(tmp, 'codex-auth.json');
      const codexAuth = await createCodexDriver().run({
        prompt: 'do work',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: codexAuthRecord,
        onSessionStarted: async () => {},
      });
      expect(codexAuth.completed).toBe(false);
      expect(codexAuth.authFailure?.loginState).toBe('expired');
      expect(codexAuth.errorMessage).toContain('Codex 令牌已过期');
      expect(JSON.parse(readFileSync(codexAuthRecord, 'utf8')).stderrTail).toContain('401 unauthorized');

      // 5. Codex non-auth failure extracts stderr summary and persists stderrTail
      process.env.CODEX_BIN = writeFakeBin(
        'fake-codex-stderr',
        `cat >/dev/null
echo 'warning: ignoring config' >&2
echo 'Error: model not found' >&2
exit 1`,
      );
      const codexErrRecord = path.join(tmp, 'codex-err.json');
      const codexErr = await createCodexDriver().run({
        prompt: 'do work',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: codexErrRecord,
        onSessionStarted: async () => {},
      });
      expect(codexErr.completed).toBe(false);
      expect(codexErr.authFailure).toBeUndefined();
      expect(codexErr.errorMessage).toBe('Error: model not found');
      expect(JSON.parse(readFileSync(codexErrRecord, 'utf8')).stderrTail).toContain('Error: model not found');

      // 6. Claude Code exit 0 without any result event must NOT silently report completed=true
      process.env.CLAUDE_BIN = writeFakeBin(
        'fake-claude-silent-exit',
        `cat >/dev/null
echo 'permission denied in dontAsk mode' >&2
exit 0`,
      );
      const claudeSilentRecord = path.join(tmp, 'claude-silent.json');
      const claudeSilent = await createClaudeCodeDriver().run({
        prompt: 'run task',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: claudeSilentRecord,
        onSessionStarted: async () => {},
      });
      expect(claudeSilent.completed).toBe(false);
      expect(claudeSilent.errorMessage).toContain('permission denied in dontAsk mode');
      expect(JSON.parse(readFileSync(claudeSilentRecord, 'utf8')).stderrTail).toContain(
        'permission denied in dontAsk mode',
      );

      // 7. Antigravity preserves stderrTail even when status=SUCCESS yields empty finalOutput
      process.env.AGY_BIN = writeFakeBin(
        'fake-agy-empty',
        `echo 'plan approval required' >&2
printf '%s\\n' '{"event":"init","conversation_id":"a-empty"}'
printf '%s\\n' '{"event":"result","result":{"conversation_id":"a-empty","status":"SUCCESS"}}'`,
      );
      const agyEmptyRecord = path.join(tmp, 'agy-empty.json');
      const agyEmpty = await createAntigravityDriver().run({
        prompt: 'draft card',
        workDir: tmp,
        binDir,
        signal: new AbortController().signal,
        recordFile: agyEmptyRecord,
        onSessionStarted: async () => {},
      });
      expect(agyEmpty.finalOutput).toBeUndefined();
      expect(JSON.parse(readFileSync(agyEmptyRecord, 'utf8')).stderrTail).toContain('plan approval required');
    } finally {
      if (prevClaude === undefined) delete process.env.CLAUDE_BIN;
      else process.env.CLAUDE_BIN = prevClaude;
      if (prevAgy === undefined) delete process.env.AGY_BIN;
      else process.env.AGY_BIN = prevAgy;
      if (prevCodex === undefined) delete process.env.CODEX_BIN;
      else process.env.CODEX_BIN = prevCodex;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('caches codex checkAuth until credential file changes or force is requested', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-codex-auth-cache-'));
    const prevCodex = process.env.CODEX_BIN;
    const prevCodexHome = process.env.CODEX_HOME;
    try {
      const codexHome = path.join(tmp, 'codex-home');
      mkdirSync(codexHome, { recursive: true });
      const authFile = path.join(codexHome, 'auth.json');
      writeFileSync(authFile, '{"token":"v1"}');
      const countFile = path.join(tmp, 'spawn-count.txt');
      const fakeBin = path.join(tmp, 'fake-codex-auth');
      writeFileSync(
        fakeBin,
        `#!/bin/sh
echo x >> ${JSON.stringify(countFile)}
if grep -q '"v2"' ${JSON.stringify(authFile)}; then
  echo 'Logged in as v2'
else
  echo 'Not logged in'
fi
`,
      );
      chmodSync(fakeBin, 0o755);

      process.env.CODEX_BIN = fakeBin;
      process.env.CODEX_HOME = codexHome;

      const driver = createCodexDriver();
      const signal = new AbortController().signal;

      const r1 = await driver.checkAuth(signal);
      expect(r1.loginState).toBe('logged_out');
      const r2 = await driver.checkAuth(signal);
      expect(r2.loginState).toBe('logged_out');
      expect(readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(1);

      // Force bypasses cache even when credential file is unchanged
      const r3 = await driver.checkAuth(signal, { force: true });
      expect(r3.loginState).toBe('logged_out');
      expect(readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(2);

      // Updating auth.json invalidates cache automatically
      writeFileSync(authFile, '{"token":"v2","extra":true}');
      const r4 = await driver.checkAuth(signal);
      expect(r4.loginState).toBe('logged_in');
      expect(readFileSync(countFile, 'utf8').trim().split('\n')).toHaveLength(3);
    } finally {
      if (prevCodex === undefined) delete process.env.CODEX_BIN;
      else process.env.CODEX_BIN = prevCodex;
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
