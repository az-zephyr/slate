import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentConfig, AgentDriverModelOption, CardRunStepInput } from '@slate/contracts';
import { atomicJson } from '../local.js';
import { sessionIdSchema } from '../sessions.js';
import {
  type AuthCheckResult,
  baseEnv,
  type CliDriver,
  classifyCommandStep,
  classifyToolStep,
  type DriverRunOptions,
  type DriverRunResult,
  detectAuthFailure,
  findExecutable,
  killProcessTree,
  spawnCli,
  stripAnsi,
} from './types.js';

export function codexArgs(
  workDir: string,
  sessionId?: string,
  opts?: { skipPermissions?: boolean; config?: AgentConfig },
) {
  const permissionArgs = opts?.skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--approve-for-me'];
  const args = ['exec'];
  const model = opts?.config?.model ?? process.env.CODEX_MODEL;
  if (model) {
    args.push('-m', model);
  }
  const effort = opts?.config?.effort ?? process.env.CODEX_REASONING_EFFORT;
  if (effort) {
    args.push('-c', `model_reasoning_effort="${effort}"`);
  }
  args.push(
    ...permissionArgs,
    '--skip-git-repo-check',
    '--cd',
    workDir,
    '--json',
    '-c',
    'shell_environment_policy.inherit="all"',
  );
  if (sessionId !== undefined) {
    args.push('resume', sessionIdSchema.parse(sessionId));
  }
  return [...args, '-'];
}

export function parseCodexModelsCache(raw: string): AgentDriverModelOption[] {
  try {
    const parsed = JSON.parse(raw) as {
      models?: Array<{
        slug?: unknown;
        display_name?: unknown;
        visibility?: unknown;
        priority?: unknown;
      }>;
    };
    if (!Array.isArray(parsed.models)) return [];
    const visible = parsed.models
      .filter(m => m && typeof m.slug === 'string' && m.slug.trim() && m.visibility !== 'hide')
      .map((m, index) => ({
        id: (m.slug as string).trim(),
        label: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : undefined,
        priority: typeof m.priority === 'number' && Number.isFinite(m.priority) ? m.priority : index,
        index,
      }))
      .sort((a, b) => a.priority - b.priority || a.index - b.index);
    const seen = new Set<string>();
    const options: AgentDriverModelOption[] = [];
    for (const item of visible) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      options.push(item.label ? { id: item.id, label: item.label } : { id: item.id });
    }
    return options;
  } catch {
    return [];
  }
}

export function parseCodexLoginStatus(output: string, code: number | null): AuthCheckResult {
  if (code !== 0) return { loginState: 'error', loginMessage: '无法检查 Codex 登录状态' };
  if (/expired|过期/i.test(output)) return { loginState: 'expired', loginMessage: 'Codex 登录已过期' };
  if (/not logged in|logged out|未登录/i.test(output))
    return { loginState: 'logged_out', loginMessage: 'Codex 尚未登录' };
  if (/logged in/i.test(output)) return { loginState: 'logged_in' };
  return { loginState: 'error', loginMessage: '无法识别 Codex 登录状态' };
}

export function parseCodexDeviceOutput(output: string): { verificationUri: string; userCode: string } | null {
  const text = stripAnsi(output);
  const verificationUri = text.match(/https:\/\/[^\s<>"']+/g)?.find(value => {
    try {
      const u = new URL(value);
      return !u.username && !u.password && u.pathname.endsWith('/codex/device');
    } catch {
      return false;
    }
  });
  const userCode = text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{5}\b/)?.[0];
  return verificationUri && userCode ? { verificationUri, userCode } : null;
}

export interface CodexStreamState {
  sessionId: string | null;
  completed: boolean;
  sawTurn: boolean;
  streamedText: string;
  finalOutput?: string;
  errorMessage?: string;
  emittedItemIds?: Set<string>;
}

function extractCodexErrorText(ev: Record<string, unknown>): string | undefined {
  if (typeof ev.message === 'string' && ev.message.trim()) return ev.message.trim().slice(0, 300);
  if (typeof ev.error === 'string' && ev.error.trim()) return ev.error.trim().slice(0, 300);
  if (ev.error && typeof ev.error === 'object') {
    const errObj = ev.error as Record<string, unknown>;
    if (typeof errObj.message === 'string' && errObj.message.trim()) return errObj.message.trim().slice(0, 300);
  }
  return undefined;
}

export function extractCodexStderrSummary(stderr: string): string | undefined {
  const lines = stripAnsi(stderr)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !/^warning:/i.test(l));
  if (lines.length === 0) return undefined;
  const errorLine = lines.find(l => /^(error|failed|fatal|unauthorized|forbidden|401\b)/i.test(l)) ?? lines[0];
  return errorLine?.slice(0, 300);
}

export function applyCodexStreamLine(
  line: string,
  state: CodexStreamState,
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

  const emittedItemIds = state.emittedItemIds ?? new Set<string>();
  state.emittedItemIds = emittedItemIds;

  const type = typeof ev.type === 'string' ? ev.type : '';
  if (type.startsWith('turn.') || type.startsWith('item.')) state.sawTurn = true;
  if (type === 'thread.started' && !state.sessionId && typeof ev.thread_id === 'string') {
    state.sessionId = ev.thread_id;
    callbacks?.onSessionId?.(ev.thread_id);
  }
  if (type === 'turn.completed') {
    state.completed = true;
    state.errorMessage = undefined;
  }
  if (type === 'turn.failed' || type === 'error') {
    state.completed = false;
    const errText = extractCodexErrorText(ev);
    if (errText) state.errorMessage = errText;
  }
  if (type.endsWith('.delta') && typeof ev.delta === 'string') {
    state.streamedText += ev.delta;
    if (state.streamedText.trim()) {
      state.finalOutput = state.streamedText;
      callbacks?.onDelta?.(state.streamedText);
    }
  }
  if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
    const item = ev.item as Record<string, unknown> | undefined;
    const itemId = typeof item?.id === 'string' ? item.id : undefined;
    if (item?.type === 'command_execution' && typeof item.command === 'string') {
      callbacks?.onActivity?.(`执行命令：${item.command.slice(0, 80)}`);
      const key = itemId ? `cmd:${itemId}` : `cmd:${item.command}`;
      if (!emittedItemIds.has(key)) {
        emittedItemIds.add(key);
        callbacks?.onStep?.(classifyCommandStep(item.command));
      }
    } else if (item?.type === 'mcp_tool_call') {
      const toolName =
        (typeof item.tool === 'string' && item.tool) || (typeof item.name === 'string' && item.name) || 'mcp_tool';
      callbacks?.onActivity?.(`调用工具：${toolName.slice(0, 80)}`);
      const key = itemId ? `tool:${itemId}` : `tool:${toolName}`;
      if (!emittedItemIds.has(key)) {
        emittedItemIds.add(key);
        const args =
          item.arguments && typeof item.arguments === 'object'
            ? (item.arguments as Record<string, unknown>)
            : undefined;
        callbacks?.onStep?.(classifyToolStep(toolName, args));
      }
    } else if (item?.type === 'file_change' && type === 'item.completed') {
      const key = itemId ? `file:${itemId}` : undefined;
      if (!key || !emittedItemIds.has(key)) {
        if (key) emittedItemIds.add(key);
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const paths = changes
          .map(c =>
            c && typeof c === 'object' && typeof (c as { path?: unknown }).path === 'string'
              ? (c as { path: string }).path
              : '',
          )
          .filter(Boolean)
          .slice(0, 4);
        callbacks?.onStep?.({
          kind: 'tool',
          title: '修改文件',
          ...(paths.length > 0 ? { detail: paths.join(', ').slice(0, 240) } : {}),
        });
      }
    } else if (item?.type === 'web_search') {
      const query = typeof item.query === 'string' ? item.query : undefined;
      const key = itemId ? `web:${itemId}` : `web:${query ?? ''}`;
      if (!emittedItemIds.has(key)) {
        emittedItemIds.add(key);
        callbacks?.onStep?.({
          kind: 'tool',
          title: '查阅外部资料',
          ...(query ? { detail: query.slice(0, 240) } : {}),
        });
      }
    } else if (item?.type === 'agent_message' && typeof item.text === 'string') {
      if (item.text.trim()) {
        state.streamedText = item.text;
        state.finalOutput = item.text;
        callbacks?.onDelta?.(item.text);
        if (type === 'item.completed') {
          const key = itemId ? `msg:${itemId}` : undefined;
          if (!key || !emittedItemIds.has(key)) {
            if (key) emittedItemIds.add(key);
            callbacks?.onStep?.({
              kind: 'message',
              title: '阶段回复',
              detail: item.text.replace(/\s+/g, ' ').trim().slice(0, 240),
            });
          }
        }
      }
      callbacks?.onActivity?.(item.text.replace(/\s+/g, ' ').slice(0, 120));
    }
  }
}

export function createCodexDriver(): CliDriver {
  let cachedAuth: { result: AuthCheckResult; fingerprint: string } | null = null;

  const authFingerprint = (bin: string) => {
    const codexHome = process.env.CODEX_HOME?.trim()
      ? path.resolve(process.env.CODEX_HOME.trim())
      : path.join(homedir(), '.codex');
    const parts = [bin, process.env.OPENAI_API_KEY ? '1' : '0'];
    for (const p of [path.join(codexHome, 'auth.json'), path.join(codexHome, 'config.toml')]) {
      try {
        const st = statSync(p);
        parts.push(`${st.mtimeMs}:${st.size}`);
      } catch {
        parts.push('0');
      }
    }
    return parts.join('|');
  };

  const resolveBin = () =>
    findExecutable(
      [
        process.env.CODEX_BIN,
        path.join(path.dirname(process.execPath), 'codex'),
        path.join(homedir(), '.local/bin/codex'),
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', 'codex')] : []),
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
      ],
      ['codex'],
    );

  function spawnLoginCmd(args: string[], signal: AbortSignal, onOutput: (chunk: string) => void) {
    const bin = resolveBin();
    if (!bin) return Promise.resolve({ code: null });
    return new Promise<{ code: number | null }>(resolve => {
      if (signal.aborted) {
        resolve({ code: null });
        return;
      }
      const env = baseEnv(undefined, ['CODEX_HOME', 'OPENAI_API_KEY']);
      const child = spawnCli(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let clearKill: (() => void) | undefined;
      const stop = () => {
        clearKill = killProcessTree(child);
      };
      signal.addEventListener('abort', stop, { once: true });
      for (const s of [child.stdout, child.stderr]) {
        s.setEncoding('utf8');
        s.on('data', onOutput);
      }
      const finish = (code: number | null) => {
        clearKill?.();
        signal.removeEventListener('abort', stop);
        resolve({ code });
      };
      child.on('error', () => finish(null));
      child.on('close', finish);
    });
  }

  return {
    type: 'codex',
    authMode: 'device_flow',
    binaryPath: resolveBin,

    async checkAuth(signal, options) {
      const bin = resolveBin();
      if (!bin) {
        cachedAuth = null;
        return { loginState: 'error', loginMessage: '本机未找到 codex 可执行文件' };
      }
      const fingerprint = authFingerprint(bin);
      if (!options?.force && cachedAuth && cachedAuth.fingerprint === fingerprint) {
        return cachedAuth.result;
      }
      let output = '';
      const res = await spawnLoginCmd(
        ['login', 'status'],
        AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        chunk => {
          output = (output + chunk).slice(-16_384);
        },
      );
      const parsed = parseCodexLoginStatus(stripAnsi(output), res.code);
      if (!signal.aborted) {
        cachedAuth = { result: parsed, fingerprint };
      }
      return parsed;
    },

    startDeviceLogin(signal, onOutput) {
      return spawnLoginCmd(['login', '--device-auth'], signal, onOutput);
    },

    async listModels(_signal: AbortSignal): Promise<AgentDriverModelOption[]> {
      const codexHome = process.env.CODEX_HOME?.trim() || path.join(homedir(), '.codex');
      try {
        const raw = await readFile(path.join(codexHome, 'models_cache.json'), 'utf8');
        return parseCodexModelsCache(raw);
      } catch {
        return [];
      }
    },

    parseDeviceOutput: parseCodexDeviceOutput,

    async run(options: DriverRunOptions): Promise<DriverRunResult> {
      const bin = resolveBin();
      const result: DriverRunResult = {
        driver: 'codex',
        sessionId: null,
        outerExit: null,
        signal: null,
        completed: false,
        aborted: false,
      };
      if (!bin) {
        result.errorMessage = '本机未找到 codex 可执行文件';
        return result;
      }

      const args = codexArgs(options.workDir, options.sessionId, {
        skipPermissions: options.skipPermissions,
        config: options.config,
      });
      const env = baseEnv(options.binDir, ['CODEX_HOME', 'OPENAI_API_KEY']);
      const startedAt = new Date().toISOString();
      let sessionSave: Promise<void> | undefined;
      let stderrTail = '';

      await atomicJson(options.recordFile, { ...result, args, startedAt });
      if (options.signal.aborted) {
        result.aborted = true;
        return result;
      }

      await new Promise<void>(resolve => {
        const child = spawnCli(bin, args, { cwd: options.workDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = '';
        let stderr = '';
        let closed = false;
        let spawnFailed = false;
        let clearKill: (() => void) | undefined;
        const streamState: CodexStreamState = { sessionId: null, completed: false, sawTurn: false, streamedText: '' };

        const stop = () => {
          if (closed || result.aborted) return;
          result.aborted = true;
          clearKill = killProcessTree(child);
        };

        const handleLine = (line: string) => {
          applyCodexStreamLine(line, streamState, {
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
          result.errorMessage = streamState.errorMessage;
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
          if (
            options.sessionId &&
            !result.sessionId &&
            !streamState.sawTurn &&
            !result.aborted &&
            !sig &&
            !spawnFailed &&
            code !== null &&
            code > 0 &&
            /thread\/resume/i.test(stderr)
          ) {
            result.resumeUnavailable = true;
          }
          const runFailed = !result.aborted && (code !== 0 || !result.completed);
          if (runFailed) {
            const authErr = detectAuthFailure(
              `${stderr}\n${result.errorMessage ?? ''}`,
              'Codex',
              '请在看板 Agent 面板点击设备登录，或在本机运行 codex login',
            );
            if (authErr) {
              cachedAuth = null;
              result.authFailure = authErr;
              result.completed = false;
              result.errorMessage = authErr.loginMessage;
            } else if (!result.errorMessage) {
              result.errorMessage = extractCodexStderrSummary(stderr);
            }
          } else if (result.completed && code === 0 && cachedAuth?.result.loginState !== 'logged_in') {
            cachedAuth = null;
          }
          clearKill?.();
          options.signal.removeEventListener('abort', stop);
          resolve();
        });
        if (options.signal.aborted) stop();
        child.stdin.on('error', () => {});
        child.stdin.end(options.prompt);
      });

      try {
        await sessionSave;
      } finally {
        await atomicJson(options.recordFile, {
          ...result,
          args,
          ...(stderrTail && (!result.completed || result.outerExit !== 0) ? { stderrTail } : {}),
          startedAt,
          finishedAt: new Date().toISOString(),
        });
      }
      return result;
    },
  };
}
