import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AgentConfig, AgentDriverModelOption } from '@slate/contracts';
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

export function claudeArgs(
  sessionId?: string,
  opts?: { streamPartial?: boolean; skipPermissions?: boolean; addDirs?: string[]; config?: AgentConfig },
) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (opts?.skipPermissions) {
    args.push('--dangerously-skip-permissions');
  } else {
    args.push('--permission-mode', 'acceptEdits');
  }
  const addDirs = [...new Set((opts?.addDirs ?? []).map(d => d.trim()).filter(Boolean))];
  for (const dir of addDirs) {
    args.push('--add-dir', dir);
  }
  if (opts?.streamPartial) args.push('--include-partial-messages');
  const model = opts?.config?.model ?? process.env.CLAUDE_MODEL;
  if (model) args.push('--model', model);
  const effort = opts?.config?.effort ?? process.env.CLAUDE_EFFORT;
  if (effort) args.push('--effort', effort);
  if (sessionId) args.push('--resume', sessionIdSchema.parse(sessionId));
  return args;
}

const DEFAULT_CLAUDE_MODEL_ALIASES = ['sonnet', 'opus', 'haiku'] as const;

export function parseClaudeHelpModelAliases(helpOutput: string): AgentDriverModelOption[] {
  const cleaned = stripAnsi(helpOutput);
  const blockMatch = cleaned.match(/--model\s+<model>[\s\S]{0,400}/i);
  const block = blockMatch?.[0] ?? '';
  const discovered: string[] = [];
  for (const match of block.matchAll(/'([a-z0-9][a-z0-9._-]{1,40})'/gi)) {
    const token = match[1]?.trim();
    if (token) discovered.push(token);
  }
  const ordered = [...discovered, ...DEFAULT_CLAUDE_MODEL_ALIASES];
  const seen = new Set<string>();
  const options: AgentDriverModelOption[] = [];
  for (const id of ordered) {
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const label = /^[a-z]+$/i.test(id) ? id.charAt(0).toUpperCase() + id.slice(1) : id;
    options.push({ id, label });
  }
  return options;
}

export function parseClaudeAuthStatus(output: string, code: number | null): AuthCheckResult {
  const cleaned = stripAnsi(output);
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
        loggedIn?: boolean;
        authMethod?: string;
        subscriptionType?: string;
      };
      if (parsed.loggedIn === true) {
        const meta = [parsed.authMethod, parsed.subscriptionType].filter(Boolean).join(' · ');
        return {
          loginState: 'logged_in',
          ...(meta ? { loginMessage: `已通过 claude auth status 确认（${meta}）` } : {}),
        };
      }
      if (parsed.loggedIn === false) {
        return { loginState: 'logged_out', loginMessage: 'Claude Code 尚未登录，请在终端运行 claude auth login' };
      }
    } catch {
      /* fall through */
    }
  }
  if (code !== 0) return { loginState: 'error', loginMessage: '无法检查 Claude Code 登录状态' };
  return { loginState: 'unknown', loginMessage: '无法解析 claude auth status 输出' };
}

export function createClaudeCodeDriver(): CliDriver {
  let runtimeAuthFailure: { failure: AuthCheckResult; detectedAtMs: number } | null = null;
  let cachedAuth: { result: AuthCheckResult; fingerprint: string } | null = null;

  const authFingerprint = (bin: string) => {
    const parts = [bin];
    for (const p of [path.join(homedir(), '.claude.json'), path.join(homedir(), '.claude', '.credentials.json')]) {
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
    for (const p of [
      path.join(homedir(), '.claude.json'),
      path.join(homedir(), '.claude', '.credentials.json'),
      path.join(homedir(), '.claude'),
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
        process.env.CLAUDE_BIN,
        path.join(homedir(), '.local/bin/claude'),
        path.join(homedir(), '.claude/local/claude'),
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', 'claude')] : []),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
      ],
      ['claude'],
    );

  return {
    type: 'claude-code',
    authMode: process.env.ANTHROPIC_API_KEY ? 'api_key' : 'local_session',
    binaryPath: resolveBin,

    async checkAuth(signal, options): Promise<AuthCheckResult> {
      const bin = resolveBin();
      if (!bin) {
        cachedAuth = null;
        return { loginState: 'error', loginMessage: '本机未安装 Claude Code CLI（未找到 claude）' };
      }
      if (process.env.ANTHROPIC_API_KEY) return { loginState: 'logged_in', loginMessage: '已检测到 ANTHROPIC_API_KEY' };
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
        const env = baseEnv();
        const child = spawnCli(bin, ['auth', 'status'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
      const parsed = parseClaudeAuthStatus(output, code);
      if (!signal.aborted) {
        cachedAuth = { result: parsed, fingerprint };
      }
      return parsed;
    },

    async listModels(signal: AbortSignal): Promise<AgentDriverModelOption[]> {
      const bin = resolveBin();
      if (!bin) return [];
      const combined = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      let output = '';
      await new Promise<void>(resolve => {
        if (combined.aborted) {
          resolve();
          return;
        }
        const env = baseEnv();
        const child = spawnCli(bin, ['--help'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let clearKill: (() => void) | undefined;
        const stop = () => {
          clearKill = killProcessTree(child);
        };
        combined.addEventListener('abort', stop, { once: true });
        for (const s of [child.stdout, child.stderr]) {
          s.setEncoding('utf8');
          s.on('data', (chunk: string) => {
            output = (output + chunk).slice(-32_768);
          });
        }
        const finish = () => {
          clearKill?.();
          combined.removeEventListener('abort', stop);
          resolve();
        };
        child.on('error', finish);
        child.on('close', finish);
      });
      return parseClaudeHelpModelAliases(output);
    },

    async run(options: DriverRunOptions): Promise<DriverRunResult> {
      const bin = resolveBin();
      const result: DriverRunResult = {
        driver: 'claude-code',
        sessionId: null,
        outerExit: null,
        signal: null,
        completed: false,
        aborted: false,
      };
      if (!bin) {
        result.errorMessage = '本机未找到 claude 可执行文件';
        return result;
      }

      const args = claudeArgs(options.sessionId, {
        streamPartial: options.streamPartial,
        skipPermissions: options.skipPermissions,
        addDirs: options.addDirs,
        config: options.config,
      });
      const env = baseEnv(options.binDir, ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']);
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
        let streamedText = '';
        let sawResultEvent = false;
        let closed = false;
        let spawnFailed = false;
        let clearKill: (() => void) | undefined;
        const emittedToolIds = new Set<string>();

        const stop = () => {
          if (closed || result.aborted) return;
          result.aborted = true;
          clearKill = killProcessTree(child);
        };

        const handleLine = (line: string) => {
          stdoutTail = `${stdoutTail}\n${line}`.slice(-8192);
          try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            const sid = typeof ev.session_id === 'string' ? ev.session_id : undefined;
            if (sid && !result.sessionId) {
              result.sessionId = sid;
              sessionSave = options.onSessionStarted(sid);
              void sessionSave.catch(stop);
            }
            if (ev.type === 'stream_event') {
              const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
              if (
                inner?.type === 'content_block_delta' &&
                inner.delta?.type === 'text_delta' &&
                typeof inner.delta.text === 'string'
              ) {
                streamedText += inner.delta.text;
                if (streamedText.trim()) {
                  result.finalOutput = streamedText;
                  options.onDelta?.(streamedText);
                }
              }
            }
            if (ev.type === 'result') {
              sawResultEvent = true;
              result.completed = ev.is_error !== true;
              if (typeof ev.result === 'string' && ev.result.trim()) {
                result.finalOutput = ev.result;
                options.onDelta?.(ev.result);
              }
              if (ev.is_error === true && typeof ev.result === 'string' && ev.result.trim()) {
                result.errorMessage = ev.result.trim().slice(0, 300);
                const authErr = detectAuthFailure(ev.result, 'Claude Code', '请在本机终端运行 claude 后执行 /login');
                if (authErr) result.authFailure = authErr;
              }
            }
            if (ev.type === 'assistant') {
              const msg = ev.message as
                | {
                    content?: Array<{
                      id?: string;
                      type?: string;
                      text?: string;
                      name?: string;
                      input?: Record<string, unknown>;
                    }>;
                  }
                | undefined;
              const texts = msg?.content
                ?.filter(c => c.type === 'text' && typeof c.text === 'string')
                .map(c => c.text!)
                .join('\n')
                .trim();
              if (texts) {
                streamedText = texts;
                result.finalOutput = texts;
                options.onDelta?.(texts);
                options.onStep?.({
                  kind: 'message',
                  title: '阶段回复',
                  detail: texts.replace(/\s+/g, ' ').slice(0, 240),
                });
              }
              for (const block of msg?.content ?? []) {
                if (block.type !== 'tool_use' || !block.name) continue;
                if (block.id && emittedToolIds.has(block.id)) continue;
                if (block.id) emittedToolIds.add(block.id);
                options.onStep?.(classifyToolStep(block.name, block.input));
              }
              const first = msg?.content?.find(c => c.type === 'text' || c.type === 'tool_use');
              if (first?.type === 'tool_use' && first.name) options.onActivity?.(`调用工具：${first.name}`);
              else if (first?.type === 'text' && first.text)
                options.onActivity?.(first.text.replace(/\s+/g, ' ').slice(0, 120));
            }
          } catch {
            /* ignore non-json */
          }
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
          if (runFailed && !result.authFailure) {
            const authErr = detectAuthFailure(
              `${stderr}\n${stdoutTail}`,
              'Claude Code',
              '请在本机终端运行 claude 后执行 /login',
            );
            if (authErr) result.authFailure = authErr;
          }
          if (result.authFailure) {
            cachedAuth = null;
            result.completed = false;
            result.errorMessage = result.authFailure.loginMessage;
            runtimeAuthFailure = { failure: result.authFailure, detectedAtMs: Date.now() };
          } else {
            if (result.completed && code === 0) {
              runtimeAuthFailure = null;
              if (cachedAuth?.result.loginState !== 'logged_in') cachedAuth = null;
            }
            if (runFailed && !result.errorMessage) {
              const stderrLine = stderrTail
                .split(/\r?\n/)
                .map(l => l.trim())
                .filter(l => l && !/^warning:/i.test(l))[0];
              result.errorMessage =
                stderrLine?.slice(0, 300) ??
                (code === 0 && !sawResultEvent
                  ? 'Claude Code CLI 未返回完成事件即退出（可能被权限限制或内部异常中断）'
                  : undefined);
            }
          }
          if (
            options.sessionId &&
            !result.completed &&
            !result.authFailure &&
            /session|resume|not found/i.test(stderr)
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
