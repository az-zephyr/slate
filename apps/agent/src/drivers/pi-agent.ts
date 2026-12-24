import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentConfig, AgentDriverModelOption, CardRunStepInput } from '@slate/contracts';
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

const PI_API_KEY_ENVS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'CEREBRAS_API_KEY',
  'XAI_API_KEY',
  'FIREWORKS_API_KEY',
  'OPENROUTER_API_KEY',
  'AI_GATEWAY_API_KEY',
  'ZAI_API_KEY',
  'MISTRAL_API_KEY',
  'MINIMAX_API_KEY',
  'MINIMAX_CN_API_KEY',
  'MOONSHOT_API_KEY',
  'OPENCODE_API_KEY',
  'KIMI_API_KEY',
  'HF_TOKEN',
  'CLOUDFLARE_API_KEY',
  'XIAOMI_API_KEY',
  'XIAOMI_TOKEN_PLAN_CN_API_KEY',
  'XIAOMI_TOKEN_PLAN_AMS_API_KEY',
  'XIAOMI_TOKEN_PLAN_SGP_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_PROFILE',
] as const;

const PI_PASSTHROUGH_ENV_KEYS = [
  ...PI_API_KEY_ENVS,
  'PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_SESSION_DIR',
  'PI_PACKAGE_DIR',
  'PI_OFFLINE',
  'PI_TELEMETRY',
  'AZURE_OPENAI_BASE_URL',
  'AZURE_OPENAI_RESOURCE_NAME',
  'AZURE_OPENAI_API_VERSION',
  'AZURE_OPENAI_DEPLOYMENT_NAME_MAP',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_GATEWAY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_REGION',
];

export function piArgs(sessionId?: string, opts?: { skipPermissions?: boolean; config?: AgentConfig }): string[] {
  const args = ['--mode', 'json', '-p'];
  if (opts?.skipPermissions) args.push('--approve');
  const model = opts?.config?.model ?? process.env.PI_MODEL;
  const provider = opts?.config?.provider ?? process.env.PI_PROVIDER;
  if (model) {
    if (provider) args.push('--provider', provider);
    args.push('--model', model);
  }
  const thinking = opts?.config?.effort ?? process.env.PI_THINKING;
  if (thinking) args.push('--thinking', thinking);
  if (sessionId !== undefined) args.push('--session', sessionIdSchema.parse(sessionId));
  return args;
}

export function parsePiModelOptions(output: string): AgentDriverModelOption[] {
  const cleaned = stripAnsi(output);
  const lines = cleaned
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/^warning:/i.test(l));
  const headerIdx = lines.findIndex(l => /^provider\s+model\b/i.test(l));
  if (headerIdx < 0) return [];
  const seen = new Set<string>();
  const options: AgentDriverModelOption[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    const cols = line.split(/\s+/);
    const provider = cols[0]?.trim();
    const id = cols[1]?.trim();
    if (!provider || !id) continue;
    const key = `${provider}\0${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ id, provider, label: `${provider}/${id}` });
  }
  return options;
}

export function parsePiModelsOutput(output: string, code: number | null): AuthCheckResult {
  const cleaned = stripAnsi(output);
  if (/no models available/i.test(cleaned)) {
    return {
      loginState: 'logged_out',
      loginMessage: 'Pi Agent 尚未配置登录或 API Key，请在本机终端运行 pi 后执行 /login',
    };
  }
  if (code !== 0) {
    return { loginState: 'error', loginMessage: '无法检查 Pi Agent 登录状态' };
  }
  const lines = cleaned
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/^warning:/i.test(l));
  const headerIdx = lines.findIndex(l => /^provider\s+model\b/i.test(l));
  if (headerIdx >= 0 && lines.length > headerIdx + 1) {
    return { loginState: 'logged_in' };
  }
  return { loginState: 'unknown', loginMessage: '无法识别 Pi Agent 可用模型输出' };
}

export function detectPiAuthFailure(text: string): AuthCheckResult | null {
  const shared = detectAuthFailure(text, 'Pi Agent', '请在本机终端运行 pi 后执行 /login，或配置对应厂商 API Key');
  if (shared) return shared;
  const clean = stripAnsi(text);
  if (/no api key found|use \/login to log into|no models available/i.test(clean)) {
    return {
      loginState: 'logged_out',
      loginMessage: 'Pi Agent 尚未登录或未配置 API Key，请在本机终端运行 pi 后执行 /login',
    };
  }
  return null;
}

export function extractPiStderrSummary(stderr: string): string | undefined {
  const lines = stripAnsi(stderr)
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !/^warning:/i.test(l));
  if (lines.length === 0) return undefined;
  const errorLine =
    lines.find(l => /^(error|failed|fatal|no api key|no session|unauthorized|401\b)/i.test(l)) ?? lines[0];
  return errorLine?.slice(0, 300);
}

export interface PiStreamState {
  sessionId: string | null;
  completed: boolean;
  sawAgentEnd?: boolean;
  errored?: boolean;
  streamedText: string;
  finalOutput?: string;
  errorMessage?: string;
  messageCount?: number;
  emittedStepKeys?: Set<string>;
}

function extractMessageText(message: Record<string, unknown> | undefined): string {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content
    .filter((block): block is { type: string; text: string } =>
      Boolean(
        block &&
          typeof block === 'object' &&
          (block as { type?: unknown }).type === 'text' &&
          typeof (block as { text?: unknown }).text === 'string',
      ),
    )
    .map(block => block.text)
    .join('\n')
    .trim();
}

export function applyPiStreamLine(
  line: string,
  state: PiStreamState,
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

  const emitted = state.emittedStepKeys ?? new Set<string>();
  state.emittedStepKeys = emitted;

  const type = typeof ev.type === 'string' ? ev.type : '';
  if (type === 'session' && !state.sessionId && typeof ev.id === 'string' && ev.id.trim()) {
    state.sessionId = ev.id.trim();
    callbacks?.onSessionId?.(state.sessionId);
    return;
  }

  if (type === 'message_start') {
    const msg = ev.message && typeof ev.message === 'object' ? (ev.message as Record<string, unknown>) : undefined;
    if (msg?.role === 'assistant') {
      state.streamedText = '';
    }
    return;
  }

  if (type === 'message_update') {
    const inner =
      ev.assistantMessageEvent && typeof ev.assistantMessageEvent === 'object'
        ? (ev.assistantMessageEvent as Record<string, unknown>)
        : undefined;
    if (inner?.type === 'text_delta' && typeof inner.delta === 'string') {
      state.streamedText += inner.delta;
      if (state.streamedText.trim()) {
        state.finalOutput = state.streamedText;
        callbacks?.onDelta?.(state.streamedText);
        callbacks?.onActivity?.(state.streamedText.replace(/\s+/g, ' ').slice(0, 120));
      }
    }
    return;
  }

  if (type === 'message_end') {
    const msg = ev.message && typeof ev.message === 'object' ? (ev.message as Record<string, unknown>) : undefined;
    if (msg?.role !== 'assistant') return;
    const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : '';
    if (stopReason === 'error' || stopReason === 'aborted') {
      state.errored = true;
      state.completed = false;
      const errText =
        typeof msg.errorMessage === 'string' && msg.errorMessage.trim() ? msg.errorMessage.trim() : undefined;
      if (errText) state.errorMessage = errText.slice(0, 300);
      return;
    }
    const text = extractMessageText(msg);
    if (text) {
      state.streamedText = text;
      state.finalOutput = text;
      callbacks?.onDelta?.(text);
      callbacks?.onActivity?.(text.replace(/\s+/g, ' ').slice(0, 120));
      const idx = (state.messageCount ?? 0) + 1;
      state.messageCount = idx;
      const key = `msg:${idx}`;
      if (!emitted.has(key)) {
        emitted.add(key);
        callbacks?.onStep?.({
          kind: 'message',
          title: '阶段回复',
          detail: text.replace(/\s+/g, ' ').slice(0, 240),
        });
      }
    }
    return;
  }

  if (type === 'tool_execution_start' && typeof ev.toolName === 'string' && ev.toolName.trim()) {
    const toolName = ev.toolName.trim();
    const args =
      ev.args && typeof ev.args === 'object' && !Array.isArray(ev.args)
        ? (ev.args as Record<string, unknown>)
        : undefined;
    const classified = classifyToolStep(toolName, args);
    callbacks?.onActivity?.(
      classified.detail ? `${classified.title}：${classified.detail.slice(0, 80)}` : classified.title,
    );
    const toolCallId = typeof ev.toolCallId === 'string' && ev.toolCallId ? ev.toolCallId : undefined;
    const key = toolCallId ? `tool:${toolCallId}` : `tool:${toolName}:${classified.detail ?? ''}`;
    if (!emitted.has(key)) {
      emitted.add(key);
      callbacks?.onStep?.(classified);
    }
    return;
  }

  if (type === 'agent_end') {
    state.sawAgentEnd = true;
    const messages = Array.isArray(ev.messages) ? ev.messages : [];
    const lastAssistant = [...messages]
      .reverse()
      .find((m): m is Record<string, unknown> =>
        Boolean(m && typeof m === 'object' && (m as { role?: unknown }).role === 'assistant'),
      );
    const stopReason = typeof lastAssistant?.stopReason === 'string' ? lastAssistant.stopReason : '';
    if (stopReason === 'error' || stopReason === 'aborted') {
      state.errored = true;
      state.completed = false;
      const errText =
        typeof lastAssistant?.errorMessage === 'string' && lastAssistant.errorMessage.trim()
          ? lastAssistant.errorMessage.trim()
          : undefined;
      if (errText) state.errorMessage = errText.slice(0, 300);
      return;
    }
    const finalText = extractMessageText(lastAssistant);
    if (finalText) {
      state.finalOutput = finalText;
      callbacks?.onDelta?.(finalText);
    }
    state.completed = !state.errored;
  }
}

export function createPiAgentDriver(): CliDriver {
  let runtimeAuthFailure: { failure: AuthCheckResult; detectedAtMs: number } | null = null;
  let cachedAuth: { result: AuthCheckResult; fingerprint: string } | null = null;

  const piAgentDir = () =>
    process.env.PI_CODING_AGENT_DIR?.trim()
      ? path.resolve(process.env.PI_CODING_AGENT_DIR.trim())
      : path.join(homedir(), '.pi', 'agent');

  const watchedCredPaths = () => {
    const dir = piAgentDir();
    return [path.join(dir, 'auth.json'), path.join(dir, 'models.json'), path.join(dir, 'settings.json')];
  };

  const authFingerprint = (bin: string) => {
    const parts = [bin, PI_API_KEY_ENVS.map(k => (process.env[k] ? '1' : '0')).join('')];
    for (const p of watchedCredPaths()) {
      try {
        const st = statSync(p);
        parts.push(`${st.mtimeMs}:${st.size}`);
      } catch {
        parts.push('0');
      }
    }
    return parts.join('|');
  };

  const latestCredMtime = () => {
    let max = 0;
    for (const p of [...watchedCredPaths(), piAgentDir()]) {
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
        process.env.PI_BIN,
        path.join(path.dirname(process.execPath), 'pi'),
        path.join(homedir(), '.local/bin/pi'),
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', 'pi')] : []),
        '/opt/homebrew/bin/pi',
        '/usr/local/bin/pi',
      ],
      ['pi'],
    );

  return {
    type: 'pi-agent',
    authMode: PI_API_KEY_ENVS.some(k => Boolean(process.env[k])) ? 'api_key' : 'local_session',
    binaryPath: resolveBin,

    async checkAuth(signal, options): Promise<AuthCheckResult> {
      const bin = resolveBin();
      if (!bin) {
        cachedAuth = null;
        return { loginState: 'error', loginMessage: '本机未安装 Pi Agent CLI（未找到 pi）' };
      }
      if (runtimeAuthFailure) {
        if (latestCredMtime() > runtimeAuthFailure.detectedAtMs) {
          runtimeAuthFailure = null;
          cachedAuth = null;
        } else {
          return runtimeAuthFailure.failure;
        }
      }
      const fingerprint = authFingerprint(bin);
      if (!options?.force && cachedAuth && cachedAuth.fingerprint === fingerprint) {
        return cachedAuth.result;
      }

      const combined = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      let output = '';
      const code = await new Promise<number | null>(resolve => {
        if (combined.aborted) {
          resolve(null);
          return;
        }
        const env = baseEnv(undefined, PI_PASSTHROUGH_ENV_KEYS);
        const child = spawnCli(bin, ['--offline', '--list-models'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let clearKill: (() => void) | undefined;
        const stop = () => {
          clearKill = killProcessTree(child);
        };
        combined.addEventListener('abort', stop, { once: true });
        for (const s of [child.stdout, child.stderr]) {
          s.setEncoding('utf8');
          s.on('data', (chunk: string) => {
            output = (output + chunk).slice(-16_384);
          });
        }
        const finish = (c: number | null) => {
          clearKill?.();
          combined.removeEventListener('abort', stop);
          resolve(c);
        };
        child.on('error', () => finish(null));
        child.on('close', finish);
      });
      const parsed = parsePiModelsOutput(output, code);
      if (!signal.aborted) {
        cachedAuth = { result: parsed, fingerprint };
      }
      return parsed;
    },

    async listModels(signal: AbortSignal): Promise<AgentDriverModelOption[]> {
      const bin = resolveBin();
      if (!bin) return [];
      const combined = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      let output = '';
      const code = await new Promise<number | null>(resolve => {
        if (combined.aborted) {
          resolve(null);
          return;
        }
        const env = baseEnv(undefined, PI_PASSTHROUGH_ENV_KEYS);
        const child = spawnCli(bin, ['--list-models'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let clearKill: (() => void) | undefined;
        const stop = () => {
          clearKill = killProcessTree(child);
        };
        combined.addEventListener('abort', stop, { once: true });
        for (const s of [child.stdout, child.stderr]) {
          s.setEncoding('utf8');
          s.on('data', (chunk: string) => {
            output = (output + chunk).slice(-65_536);
          });
        }
        const finish = (c: number | null) => {
          clearKill?.();
          combined.removeEventListener('abort', stop);
          resolve(c);
        };
        child.on('error', () => finish(null));
        child.on('close', finish);
      });
      if (code !== 0) {
        throw new Error(extractPiStderrSummary(output) ?? 'Failed to fetch Pi Agent models');
      }
      return parsePiModelOptions(output);
    },

    async run(options: DriverRunOptions): Promise<DriverRunResult> {
      const bin = resolveBin();
      const result: DriverRunResult = {
        driver: 'pi-agent',
        sessionId: null,
        outerExit: null,
        signal: null,
        completed: false,
        aborted: false,
      };
      if (!bin) {
        result.errorMessage = '本机未找到 pi 可执行文件';
        return result;
      }

      const args = piArgs(options.sessionId, {
        skipPermissions: options.skipPermissions,
        config: options.config,
      });
      const env = baseEnv(options.binDir, PI_PASSTHROUGH_ENV_KEYS);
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
        let stdoutTail = '';
        let stderr = '';
        let closed = false;
        let spawnFailed = false;
        let clearKill: (() => void) | undefined;
        const streamState: PiStreamState = { sessionId: null, completed: false, streamedText: '' };

        const stop = () => {
          if (closed || result.aborted) return;
          result.aborted = true;
          clearKill = killProcessTree(child);
        };

        const handleLine = (line: string) => {
          stdoutTail = `${stdoutTail}\n${line}`.slice(-8192);
          applyPiStreamLine(line, streamState, {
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
          const runFailed = !result.aborted && (code !== 0 || !result.completed);
          if (runFailed) {
            const authErr = detectPiAuthFailure(`${stderr}\n${result.errorMessage ?? ''}\n${stdoutTail}`);
            if (authErr) {
              cachedAuth = null;
              result.authFailure = authErr;
              result.completed = false;
              result.errorMessage = authErr.loginMessage;
              runtimeAuthFailure = { failure: authErr, detectedAtMs: Date.now() };
            } else if (!result.errorMessage) {
              result.errorMessage =
                extractPiStderrSummary(stderr) ??
                (code === 0 && !streamState.sawAgentEnd
                  ? 'Pi Agent CLI 未返回完成事件即退出（可能发生内部异常中断）'
                  : undefined);
            }
          } else if (result.completed && code === 0) {
            runtimeAuthFailure = null;
            if (cachedAuth?.result.loginState !== 'logged_in') cachedAuth = null;
          }
          if (
            options.sessionId &&
            !result.completed &&
            !result.authFailure &&
            /no session found matching|session|not found/i.test(`${stderr}\n${result.errorMessage ?? ''}`)
          ) {
            result.resumeUnavailable = true;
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
