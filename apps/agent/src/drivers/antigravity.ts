import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CardRunStepInput } from '@slate/contracts';
import { atomicJson } from '../local.js';
import { sessionIdSchema } from '../sessions.js';
import {
  type AuthCheckResult,
  baseEnv,
  type CliDriver,
  classifyToolStep,
  type DriverRunOptions,
  type DriverRunResult,
  detectAuthFailure,
  findExecutable,
  killProcessTree,
  spawnCli,
  stripAnsi,
} from './types.js';

export function agyArgs(
  prompt: string,
  sessionId?: string,
  options?: { skipPermissions?: boolean; addDirs?: string[] },
) {
  const args = ['--output-format', 'stream-json'];
  const skipPermissions =
    options?.skipPermissions ??
    (process.env.AGY_SKIP_PERMISSIONS === '1' || process.env.AGY_SKIP_PERMISSIONS === 'true');
  if (skipPermissions) {
    args.push('--dangerously-skip-permissions');
  } else if (process.env.AGY_MODE) {
    args.push('--mode', process.env.AGY_MODE);
  }
  const addDirs = [...new Set((options?.addDirs ?? []).map(d => d.trim()).filter(Boolean))];
  for (const dir of addDirs) {
    args.push('--add-dir', dir);
  }
  if (process.env.AGY_MODEL) args.push('--model', process.env.AGY_MODEL);
  if (process.env.AGY_EFFORT) args.push('--effort', process.env.AGY_EFFORT);
  if (sessionId) args.push('--resume', sessionIdSchema.parse(sessionId));
  args.push(`-p=${prompt}`);
  return args;
}

export interface AgyRecentEvent {
  event: string;
  stepType?: string;
  state?: string;
  status?: string;
}

export interface AgyStreamState {
  sessionId: string | null;
  completed: boolean;
  sawResultEvent?: boolean;
  finalOutput?: string;
  errorMessage?: string;
  activeStepIndex?: number;
  activeStepText?: string;
  recentEvents?: AgyRecentEvent[];
  emittedStepKeys?: Set<string>;
}

function recordRecentEvent(state: AgyStreamState, entry: AgyRecentEvent) {
  const list = state.recentEvents ?? [];
  list.push(entry);
  if (list.length > 12) list.splice(0, list.length - 12);
  state.recentEvents = list;
}

export function extractAgyStderrSummary(stderr: string): string | undefined {
  const lines = stripAnsi(stderr)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !/^warning:/i.test(l));
  if (lines.length === 0) return undefined;
  const errorLine = lines.find(l => /^(error|failed|flag needs)/i.test(l)) ?? lines[0];
  return errorLine?.slice(0, 300);
}

function asObjectRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        /* ignore non-json string */
      }
    }
  }
  return undefined;
}

function extractAgyToolArgs(
  stepUpdate: Record<string, unknown>,
  stepType: string,
  toolInfo?: Record<string, unknown>,
): Record<string, unknown> {
  const sources = [
    stepUpdate,
    toolInfo,
    asObjectRecord(stepUpdate[stepType]),
    asObjectRecord(stepUpdate.tool_args),
    asObjectRecord(stepUpdate.tool_input),
    asObjectRecord(stepUpdate.arguments),
    asObjectRecord(stepUpdate.parameters),
    asObjectRecord(stepUpdate.input),
    asObjectRecord(stepUpdate.args),
    asObjectRecord(toolInfo?.arguments),
    asObjectRecord(toolInfo?.parameters),
    asObjectRecord(toolInfo?.input),
    asObjectRecord(toolInfo?.args),
  ];
  const merged: Record<string, unknown> = {};
  for (const src of sources) {
    if (src) Object.assign(merged, src);
  }
  return merged;
}

export function applyAgyStreamLine(
  line: string,
  state: AgyStreamState,
  callbacks?: {
    onSessionId?: (sid: string) => void;
    onActivity?: (text: string) => void;
    onStep?: (step: CardRunStepInput) => void;
    onDelta?: (text: string) => void;
  },
) {
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  const stepUpdate =
    ev.step_update && typeof ev.step_update === 'object' ? (ev.step_update as Record<string, unknown>) : undefined;
  const resultObj = ev.result && typeof ev.result === 'object' ? (ev.result as Record<string, unknown>) : undefined;

  const sid =
    (typeof ev.conversation_id === 'string' && ev.conversation_id) ||
    (typeof ev.session_id === 'string' && ev.session_id) ||
    (typeof ev.conversationId === 'string' && ev.conversationId) ||
    (typeof stepUpdate?.conversation_id === 'string' && stepUpdate.conversation_id) ||
    (typeof resultObj?.conversation_id === 'string' && resultObj.conversation_id) ||
    undefined;
  if (sid && !state.sessionId) {
    state.sessionId = sid;
    callbacks?.onSessionId?.(sid);
  }

  // Current agy CLI stream-json schema: { event: "init" | "step_update" | "result" | "error", ... }
  if (ev.event === 'init') {
    const initObj = ev.init && typeof ev.init === 'object' ? (ev.init as Record<string, unknown>) : undefined;
    recordRecentEvent(state, {
      event: 'init',
      ...(typeof initObj?.permission_mode === 'string' ? { state: initObj.permission_mode } : {}),
    });
    return;
  }

  if (ev.event === 'step_update' && stepUpdate) {
    const stepType = typeof stepUpdate.step_type === 'string' ? stepUpdate.step_type : '';
    const stepState = typeof stepUpdate.state === 'string' ? stepUpdate.state : undefined;
    const stepIndex = typeof stepUpdate.step_index === 'number' ? stepUpdate.step_index : undefined;
    if (stepType && stepType !== 'agent_response') {
      recordRecentEvent(state, { event: 'step_update', stepType, ...(stepState ? { state: stepState } : {}) });
    } else if (stepType === 'agent_response' && stepState === 'DONE') {
      recordRecentEvent(state, { event: 'step_update', stepType, state: stepState });
    }
    if (stepType === 'agent_response') {
      const fullStepText =
        typeof stepUpdate.text === 'string'
          ? stepUpdate.text
          : typeof stepUpdate.content === 'string'
            ? stepUpdate.content
            : typeof stepUpdate.response === 'string'
              ? stepUpdate.response
              : undefined;
      if (typeof stepUpdate.text_delta === 'string') {
        if (stepIndex !== undefined && stepIndex !== state.activeStepIndex) {
          state.activeStepIndex = stepIndex;
          state.activeStepText = '';
        }
        state.activeStepText = (state.activeStepText ?? '') + stepUpdate.text_delta;
        if (state.activeStepText.trim()) {
          state.finalOutput = state.activeStepText;
          callbacks?.onDelta?.(state.activeStepText);
          callbacks?.onActivity?.(state.activeStepText.replace(/\s+/g, ' ').slice(0, 120));
        }
      } else if (fullStepText?.trim()) {
        if (stepIndex !== undefined) state.activeStepIndex = stepIndex;
        state.activeStepText = fullStepText;
        state.finalOutput = fullStepText;
        callbacks?.onDelta?.(fullStepText);
        callbacks?.onActivity?.(fullStepText.replace(/\s+/g, ' ').slice(0, 120));
      }
      if (stepState === 'DONE' && state.activeStepText?.trim()) {
        const key = `msg:${stepIndex ?? 'final'}`;
        const emitted = state.emittedStepKeys ?? new Set<string>();
        state.emittedStepKeys = emitted;
        if (!emitted.has(key)) {
          emitted.add(key);
          callbacks?.onStep?.({
            kind: 'message',
            title: '阶段回复',
            detail: state.activeStepText.replace(/\s+/g, ' ').trim().slice(0, 240),
          });
        }
      }
    } else if (stepType && stepType !== 'user_input' && stepType !== 'system_message') {
      const toolInfo = asObjectRecord(stepUpdate.tool_info) ?? asObjectRecord(stepUpdate.tool_call);
      const toolName =
        (typeof stepUpdate.tool_name === 'string' && stepUpdate.tool_name) ||
        (typeof toolInfo?.tool_name === 'string' && toolInfo.tool_name) ||
        (typeof toolInfo?.name === 'string' && toolInfo.name) ||
        (typeof stepUpdate.name === 'string' && stepUpdate.name) ||
        stepType;
      const args = extractAgyToolArgs(stepUpdate, stepType, toolInfo);
      const classified = classifyToolStep(toolName, args);
      callbacks?.onActivity?.(
        classified.detail ? `${classified.title}：${classified.detail.slice(0, 80)}` : classified.title,
      );
      if (stepState === 'PENDING' && !classified.detail) {
        return;
      }
      const key = stepIndex !== undefined ? `tool:${stepIndex}:${toolName}` : `tool:${toolName}`;
      const emitted = state.emittedStepKeys ?? new Set<string>();
      state.emittedStepKeys = emitted;
      if (!emitted.has(key)) {
        emitted.add(key);
        callbacks?.onStep?.(classified);
      }
    }
    return;
  }

  if (ev.event === 'result' && resultObj) {
    state.sawResultEvent = true;
    const status = typeof resultObj.status === 'string' ? resultObj.status.toUpperCase() : '';
    recordRecentEvent(state, { event: 'result', ...(status ? { status } : {}) });
    state.completed = status === 'SUCCESS' || (status === '' && resultObj.is_error !== true);
    const resultText =
      (typeof resultObj.response === 'string' && resultObj.response.trim() && resultObj.response) ||
      (typeof resultObj.text === 'string' && resultObj.text.trim() && resultObj.text) ||
      (typeof resultObj.output === 'string' && resultObj.output.trim() && resultObj.output) ||
      (typeof resultObj.content === 'string' && resultObj.content.trim() && resultObj.content) ||
      undefined;
    if (resultText) {
      state.finalOutput = resultText;
    }
    if (!state.completed) {
      const errText =
        (typeof resultObj.error === 'string' && resultObj.error.trim()) ||
        (typeof resultObj.message === 'string' && resultObj.message.trim()) ||
        (typeof resultObj.response === 'string' && resultObj.response.trim()) ||
        undefined;
      if (errText) state.errorMessage = errText.slice(0, 300);
    }
    return;
  }

  if (ev.event === 'error' || ev.type === 'error') {
    state.sawResultEvent = true;
    state.completed = false;
    recordRecentEvent(state, { event: 'error' });
    const errText =
      (typeof ev.error === 'string' && ev.error.trim()) ||
      (typeof ev.message === 'string' && ev.message.trim()) ||
      undefined;
    if (errText) state.errorMessage = errText.slice(0, 300);
    return;
  }

  // Fallback compatibility for legacy / alternative stream-json shapes
  if (ev.type === 'result' || ev.type === 'turn.completed' || ev.type === 'done') {
    state.sawResultEvent = true;
    state.completed = ev.is_error !== true;
    recordRecentEvent(state, { event: String(ev.type) });
    if (typeof ev.result === 'string' && ev.result.trim()) {
      state.finalOutput = ev.result;
    }
  }
  if (typeof ev.text === 'string' && ev.text.trim()) {
    state.finalOutput = ev.text;
    callbacks?.onDelta?.(ev.text);
    callbacks?.onActivity?.(ev.text.replace(/\s+/g, ' ').slice(0, 120));
  } else if (ev.type === 'assistant') {
    const msg = ev.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
    const texts = msg?.content
      ?.filter(c => c.type === 'text' && typeof c.text === 'string')
      .map(c => c.text!)
      .join('\n')
      .trim();
    if (texts) {
      state.finalOutput = texts;
      callbacks?.onDelta?.(texts);
      callbacks?.onActivity?.(texts.replace(/\s+/g, ' ').slice(0, 120));
    }
  } else if (ev.type === 'tool_use' && typeof ev.name === 'string') {
    callbacks?.onActivity?.(`调用工具：${ev.name}`);
    const input = ev.input && typeof ev.input === 'object' ? (ev.input as Record<string, unknown>) : undefined;
    callbacks?.onStep?.(classifyToolStep(ev.name, input));
  }
}

export function createAntigravityDriver(): CliDriver {
  let runtimeAuthFailure: { failure: AuthCheckResult; detectedAtMs: number } | null = null;
  const latestLocalMtime = () => {
    let max = 0;
    for (const p of [
      path.join(homedir(), '.gemini/antigravity'),
      path.join(homedir(), '.gemini/antigravity/user_config.json'),
      path.join(homedir(), '.gemini/config'),
    ]) {
      try {
        max = Math.max(max, statSync(p).mtimeMs);
      } catch {
        /* ignore */
      }
    }
    return max;
  };
  const resolveBin = () =>
    findExecutable(
      [
        process.env.AGY_BIN,
        path.join(homedir(), '.local/bin/agy'),
        ...(process.env.LOCALAPPDATA
          ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin', 'agy')]
          : []),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ],
      ['agy'],
    );

  return {
    type: 'antigravity',
    authMode: 'local_session',
    binaryPath: resolveBin,

    async checkAuth(_signal): Promise<AuthCheckResult> {
      const bin = resolveBin();
      if (!bin) return { loginState: 'error', loginMessage: '本机未安装 Antigravity CLI（未找到 agy）' };
      if (runtimeAuthFailure) {
        if (latestLocalMtime() > runtimeAuthFailure.detectedAtMs) {
          runtimeAuthFailure = null;
        } else {
          return runtimeAuthFailure.failure;
        }
      }
      const hasLocalDir = existsSync(path.join(homedir(), '.gemini/antigravity'));
      return hasLocalDir
        ? { loginState: 'logged_in' }
        : { loginState: 'logged_out', loginMessage: '未检测到本机 Antigravity 目录，请先运行 agy 完成登录' };
    },

    async run(options: DriverRunOptions): Promise<DriverRunResult> {
      const bin = resolveBin();
      const result: DriverRunResult = {
        driver: 'antigravity',
        sessionId: null,
        outerExit: null,
        signal: null,
        completed: false,
        aborted: false,
      };
      if (!bin) {
        result.errorMessage = '本机未找到 agy 可执行文件';
        return result;
      }

      const args = agyArgs(options.prompt, options.sessionId, {
        skipPermissions: options.skipPermissions,
        addDirs: options.addDirs,
      });
      const recordedArgs = args.map(a => (a.startsWith('-p=') ? `-p=<prompt:${options.prompt.length} chars>` : a));
      const env = baseEnv(options.binDir, ['AGY_ACCOUNT']);
      const startedAt = new Date().toISOString();
      let sessionSave: Promise<void> | undefined;
      let stderrTail = '';
      let recentEvents: AgyRecentEvent[] = [];

      await atomicJson(options.recordFile, { ...result, args: recordedArgs, startedAt });
      if (options.signal.aborted) {
        result.aborted = true;
        return result;
      }

      await new Promise<void>(resolve => {
        const child = spawnCli(bin, args, { cwd: options.workDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = '';
        let stderr = '';
        let stdoutTail = '';
        let closed = false;
        let spawnFailed = false;
        let clearKill: (() => void) | undefined;
        const streamState: AgyStreamState = { sessionId: null, completed: false, sawResultEvent: false };

        const stop = () => {
          if (closed || result.aborted) return;
          result.aborted = true;
          clearKill = killProcessTree(child);
        };

        const handleLine = (line: string) => {
          stdoutTail = `${stdoutTail}\n${line}`.slice(-8192);
          applyAgyStreamLine(line, streamState, {
            onSessionId: sid => {
              result.sessionId = sid;
              sessionSave = options.onSessionStarted(sid);
              void sessionSave.catch(stop);
            },
            onActivity: options.onActivity,
            onStep: options.onStep,
            onDelta: options.onDelta,
          });
          result.completed = streamState.completed;
          if (streamState.finalOutput !== undefined) result.finalOutput = streamState.finalOutput;
          if (streamState.errorMessage !== undefined) result.errorMessage = streamState.errorMessage;
        };

        options.signal.addEventListener('abort', stop, { once: true });
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          buf += chunk;
          for (let idx = buf.indexOf('\n'); idx >= 0; idx = buf.indexOf('\n')) {
            handleLine(buf.slice(0, idx));
            buf = buf.slice(idx + 1);
          }
          if (buf.length > 1024 * 1024) buf = buf.slice(-65536);
        });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
          stderr = (stderr + chunk).slice(-8192);
        });
        child.once('error', () => {
          spawnFailed = true;
        });
        child.once('close', (code, sig) => {
          if (buf.trim()) handleLine(buf);
          closed = true;
          result.outerExit = spawnFailed ? -1 : code;
          result.signal = sig;
          stderrTail = stripAnsi(stderr).trim().slice(-2000);
          recentEvents = streamState.recentEvents ?? [];
          const runFailed = !result.aborted && (code !== 0 || !result.completed);
          const authErr = runFailed
            ? detectAuthFailure(
                `${stderr}\n${stdoutTail}\n${result.errorMessage ?? ''}`,
                'Antigravity',
                '请在本机重新登录 Antigravity',
              )
            : null;
          if (authErr) {
            result.authFailure = authErr;
            result.completed = false;
            result.errorMessage = authErr.loginMessage;
            runtimeAuthFailure = { failure: authErr, detectedAtMs: Date.now() };
          } else {
            if (result.completed && code === 0) runtimeAuthFailure = null;
            if (runFailed && !result.errorMessage) {
              result.errorMessage =
                extractAgyStderrSummary(stderr) ??
                (code === 0 && !streamState.sawResultEvent
                  ? 'Antigravity CLI 未返回完成事件即退出（可能被权限审批或内部异常中断）'
                  : undefined);
            }
          }
          if (
            options.sessionId &&
            !result.completed &&
            !result.authFailure &&
            /conversation|resume|not found/i.test(`${stderr}\n${result.errorMessage ?? ''}`)
          ) {
            result.resumeUnavailable = true;
          }
          clearKill?.();
          options.signal.removeEventListener('abort', stop);
          resolve();
        });
        if (options.signal.aborted) stop();
        child.stdin.on('error', () => {});
        child.stdin.end();
      });

      try {
        await sessionSave;
      } finally {
        await atomicJson(options.recordFile, {
          ...result,
          args: recordedArgs,
          ...(recentEvents.length > 0 ? { recentEvents } : {}),
          ...(stderrTail && (!result.completed || result.outerExit !== 0 || !result.finalOutput?.trim())
            ? { stderrTail }
            : {}),
          startedAt,
          finishedAt: new Date().toISOString(),
        });
      }
      return result;
    },
  };
}
