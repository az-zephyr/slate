import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import {
  type AgyStreamState,
  agyArgs,
  applyAgyStreamLine,
  extractAgyStderrSummary,
} from '../src/drivers/antigravity.js';
import { claudeArgs, parseClaudeAuthStatus } from '../src/drivers/claude-code.js';
import { codexArgs, parseCodexDeviceOutput, parseCodexLoginStatus } from '../src/drivers/codex.js';
import { classifyCommandStep, classifyToolStep, detectAuthFailure, findExecutable } from '../src/drivers/types.js';
import { resolveUserPath } from '../src/local.js';
import { buildPrompt } from '../src/loop.js';

describe('CLI Drivers, Args & Stream Parsing', () => {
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

  it('enforces true read-only sandbox flags across all CLI drivers and slims initial buildPrompt payload', () => {
    // 1. Codex readOnly overrides skipPermissions and uses --sandbox read-only
    const codexRo = codexArgs('/tmp/repo', 'sess-ro', { readOnly: true, skipPermissions: true });
    expect(codexRo).toEqual(expect.arrayContaining(['--sandbox', 'read-only', 'resume', 'sess-ro']));
    expect(codexRo).not.toContain('--approve-for-me');
    expect(codexRo).not.toContain('--dangerously-bypass-approvals-and-sandbox');

    // 2. Claude Code readOnly enforces dontAsk + read-only allowlist + write disallowlist
    const claudeRo = claudeArgs('sess-ro', {
      readOnly: true,
      skipPermissions: true,
      streamPartial: true,
      addDirs: ['/tmp/att-a', ' /tmp/att-a ', '/tmp/att-b', ''],
    });
    expect(claudeRo).toEqual(
      expect.arrayContaining([
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        'Read,Grep,Glob,LS,Bash(slate *)',
        '--disallowedTools',
        'Edit,Write,NotebookEdit',
        '--add-dir',
        '/tmp/att-a',
        '/tmp/att-b',
        '--include-partial-messages',
      ]),
    );
    expect(claudeRo.filter(a => a === '--add-dir')).toHaveLength(2);
    expect(claudeRo).not.toContain('acceptEdits');
    expect(claudeRo).not.toContain('--dangerously-skip-permissions');

    // 3. Antigravity readOnly enforces --mode plan --sandbox even when AGY_SKIP_PERMISSIONS=1
    const prevAgySkip = process.env.AGY_SKIP_PERMISSIONS;
    process.env.AGY_SKIP_PERMISSIONS = '1';
    try {
      const agyRo = agyArgs('analyze board', 'conv-ro', {
        readOnly: true,
        skipPermissions: true,
        addDirs: ['/tmp/att-a', '/tmp/att-a'],
      });
      expect(agyRo).toEqual([
        '--output-format',
        'stream-json',
        '--mode',
        'plan',
        '--sandbox',
        '--add-dir',
        '/tmp/att-a',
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
    expect(classifyToolStep('Bash', { command: 'slate status review' })).toEqual({
      kind: 'slate',
      title: '调用 slate status（切换卡片状态）',
      detail: 'slate status review',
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
  });
});
