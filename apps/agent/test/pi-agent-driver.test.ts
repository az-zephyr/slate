import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardRunStepInput } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { createDriver, DRIVER_SPECS } from '../src/drivers/index.js';
import {
  applyPiStreamLine,
  createPiAgentDriver,
  detectPiAuthFailure,
  extractPiStderrSummary,
  type PiStreamState,
  parsePiModelsOutput,
  piArgs,
} from '../src/drivers/pi-agent.js';

describe('Pi Agent Driver & Explicit Registry', () => {
  it('registers pi-agent in DRIVER_SPECS and builds valid headless args', () => {
    expect(DRIVER_SPECS['pi-agent']).toMatchObject({
      cliCommand: 'pi',
      skillDir: '.pi/skills/slate-card',
      guideFile: 'AGENTS.md',
    });
    expect(createDriver('pi-agent').type).toBe('pi-agent');

    const prevProvider = process.env.PI_PROVIDER;
    const prevModel = process.env.PI_MODEL;
    const prevThinking = process.env.PI_THINKING;
    delete process.env.PI_PROVIDER;
    delete process.env.PI_MODEL;
    delete process.env.PI_THINKING;
    try {
      expect(piArgs()).toEqual(['--mode', 'json', '-p']);
      expect(piArgs('sess-pi-1', { skipPermissions: true })).toEqual([
        '--mode',
        'json',
        '-p',
        '--approve',
        '--session',
        'sess-pi-1',
      ]);

      process.env.PI_PROVIDER = 'openai-codex';
      // --provider requires --model in pi v1.10+
      expect(piArgs()).toEqual(['--mode', 'json', '-p']);

      process.env.PI_MODEL = 'gpt-5.6-luna';
      process.env.PI_THINKING = 'medium';
      expect(piArgs('sess-pi-2', { skipPermissions: true })).toEqual([
        '--mode',
        'json',
        '-p',
        '--approve',
        '--provider',
        'openai-codex',
        '--model',
        'gpt-5.6-luna',
        '--thinking',
        'medium',
        '--session',
        'sess-pi-2',
      ]);
    } finally {
      if (prevProvider === undefined) delete process.env.PI_PROVIDER;
      else process.env.PI_PROVIDER = prevProvider;
      if (prevModel === undefined) delete process.env.PI_MODEL;
      else process.env.PI_MODEL = prevModel;
      if (prevThinking === undefined) delete process.env.PI_THINKING;
      else process.env.PI_THINKING = prevThinking;
    }
  });

  it('parses pi --list-models output, auth failures, and stderr summaries', () => {
    expect(
      parsePiModelsOutput('No models available. Use /login to log into a provider via OAuth or API key.', 0),
    ).toMatchObject({ loginState: 'logged_out' });
    expect(
      parsePiModelsOutput(
        'provider  model       context  max-out  thinking  images\nopenai    gpt-4.1     1.0M     32.8K    no        yes\n',
        0,
      ),
    ).toEqual({ loginState: 'logged_in' });
    expect(parsePiModelsOutput('boom', 1).loginState).toBe('error');

    expect(detectPiAuthFailure('No API key found for the selected model.\nUse /login to log into')?.loginState).toBe(
      'logged_out',
    );
    expect(detectPiAuthFailure('API Error: 401 OAuth access token has expired')?.loginState).toBe('expired');
    expect(extractPiStderrSummary('Warning: deprecation\nNo session found matching abc\n')).toBe(
      'No session found matching abc',
    );
  });

  it('parses pi --mode json stream lines including deltas, tool steps, and assistant stopReason errors', () => {
    const state: PiStreamState = { sessionId: null, completed: false, streamedText: '' };
    const sessions: string[] = [];
    const steps: CardRunStepInput[] = [];
    const deltas: string[] = [];
    const cbs = {
      onSessionId: (sid: string) => sessions.push(sid),
      onStep: (step: CardRunStepInput) => steps.push(step),
      onDelta: (text: string) => deltas.push(text),
    };

    applyPiStreamLine(JSON.stringify({ type: 'session', version: 3, id: 'pi-sess-1', cwd: '/tmp/work' }), state, cbs);
    applyPiStreamLine(
      JSON.stringify({
        type: 'tool_execution_start',
        toolCallId: 'tc-1',
        toolName: 'bash',
        args: { command: 'slate read --events 0' },
      }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({ type: 'tool_execution_start', toolCallId: 'tc-2', toolName: 'find', args: { pattern: '*.ts' } }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({
        type: 'tool_execution_start',
        toolCallId: 'tc-3',
        toolName: 'ls',
        args: { path: 'apps/agent' },
      }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '已完成' },
      }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '验证' },
      }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '已完成验证' }] },
      }),
      state,
      cbs,
    );
    applyPiStreamLine(
      JSON.stringify({
        type: 'agent_end',
        messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '已完成验证' }] }],
      }),
      state,
      cbs,
    );

    expect(sessions).toEqual(['pi-sess-1']);
    expect(state.completed).toBe(true);
    expect(state.finalOutput).toBe('已完成验证');
    expect(deltas).toContain('已完成');
    expect(deltas).toContain('已完成验证');
    expect(steps.map(s => [s.kind, s.title])).toEqual([
      ['slate', '调用 slate read（读取卡片）'],
      ['tool', '检索工作区'],
      ['tool', '查看目录'],
      ['message', '阶段回复'],
    ]);

    // stopReason=error in agent_end must mark run failed even if CLI exits 0
    const errState: PiStreamState = { sessionId: null, completed: false, streamedText: '' };
    applyPiStreamLine(
      JSON.stringify({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            stopReason: 'error',
            errorMessage: '401 Unauthorized: token has expired',
            content: [],
          },
        ],
      }),
      errState,
    );
    expect(errState.completed).toBe(false);
    expect(errState.errorMessage).toContain('401 Unauthorized');
  });

  it('executes mock pi CLI over stdin, captures auth failure on stopReason error, and flags resumeUnavailable', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'slate-pi-driver-'));
    const mockPi = path.join(tmp, 'mock-pi.mjs');
    writeFileSync(
      mockPi,
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--list-models')) {
  console.log('provider  model    context  max-out  thinking  images');
  console.log('openai    gpt-4.1  1.0M     32.8K    no        yes');
  process.exit(0);
}
const sessionIdx = args.indexOf('--session');
if (sessionIdx >= 0 && args[sessionIdx + 1] === 'missing-session') {
  console.error("No session found matching 'missing-session'");
  process.exit(1);
}
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { stdin += chunk; });
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'session', version: 3, id: 'pi-live-1', cwd: process.cwd() }));
  if (stdin.includes('TRIGGER_AUTH_ERR')) {
    console.log(JSON.stringify({
      type: 'agent_end',
      messages: [{ role: 'assistant', stopReason: 'error', errorMessage: '401 OAuth access token has expired', content: [] }],
    }));
    process.exit(0);
  }
  console.log(JSON.stringify({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'README.md' } }));
  console.log(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '收到：' + stdin.trim() } }));
  console.log(JSON.stringify({
    type: 'agent_end',
    messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '收到：' + stdin.trim() }] }],
  }));
});
`,
      { mode: 0o755 },
    );
    chmodSync(mockPi, 0o755);

    const prevBin = process.env.PI_BIN;
    process.env.PI_BIN = mockPi;
    try {
      const driver = createPiAgentDriver();
      expect(driver.binaryPath()).toBe(mockPi);
      expect(await driver.checkAuth(new AbortController().signal)).toEqual({ loginState: 'logged_in' });

      const seenSessions: string[] = [];
      const steps: CardRunStepInput[] = [];
      const recordOk = path.join(tmp, 'run-ok.json');
      const ok = await driver.run({
        prompt: 'hello pi',
        workDir: tmp,
        binDir: tmp,
        signal: new AbortController().signal,
        recordFile: recordOk,
        onSessionStarted: async sid => {
          seenSessions.push(sid);
        },
        onStep: step => steps.push(step),
      });
      expect(ok).toMatchObject({
        driver: 'pi-agent',
        sessionId: 'pi-live-1',
        outerExit: 0,
        completed: true,
        aborted: false,
        finalOutput: '收到：hello pi',
      });
      expect(seenSessions).toEqual(['pi-live-1']);
      expect(steps.some(s => s.title === '读取文件')).toBe(true);
      expect(JSON.parse(readFileSync(recordOk, 'utf8'))).toMatchObject({ completed: true, sessionId: 'pi-live-1' });

      // Missing session -> resumeUnavailable
      const missing = await driver.run({
        prompt: 'resume me',
        sessionId: 'missing-session',
        workDir: tmp,
        binDir: tmp,
        signal: new AbortController().signal,
        recordFile: path.join(tmp, 'run-missing.json'),
        onSessionStarted: async () => {},
      });
      expect(missing.completed).toBe(false);
      expect(missing.resumeUnavailable).toBe(true);

      // stopReason=error with 401 and exit 0 -> authFailure + cached by checkAuth
      const authFailed = await driver.run({
        prompt: 'TRIGGER_AUTH_ERR',
        workDir: tmp,
        binDir: tmp,
        signal: new AbortController().signal,
        recordFile: path.join(tmp, 'run-auth.json'),
        onSessionStarted: async () => {},
      });
      expect(authFailed.completed).toBe(false);
      expect(authFailed.authFailure?.loginState).toBe('expired');
      expect((await driver.checkAuth(new AbortController().signal)).loginState).toBe('expired');
    } finally {
      if (prevBin === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prevBin;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
