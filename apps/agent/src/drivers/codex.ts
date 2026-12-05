import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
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
  findExecutable,
  stripAnsi,
} from './types.js';

const DEFAULT_MODEL = process.env.CODEX_MODEL ?? 'gpt-6.1-sol';
const DEFAULT_EFFORT = process.env.CODEX_REASONING_EFFORT ?? 'xhigh';

export function codexArgs(
  workDir: string,
  sessionId?: string,
  opts?: { skipPermissions?: boolean; readOnly?: boolean; imagePaths?: string[] },
) {
  const images = [...new Set((opts?.imagePaths ?? []).map(p => p.trim()).filter(Boolean))];
  const permissionArgs = opts?.readOnly
    ? ['--sandbox', 'read-only']
    : opts?.skipPermissions
      ? ['--dangerously-bypass-approvals-and-sandbox']
      : ['--approve-for-me'];
  const args = [
    'exec',
    '--ignore-user-config',
    '-m',
    DEFAULT_MODEL,
    '-c',
    `model_reasoning_effort="${DEFAULT_EFFORT}"`,
    ...permissionArgs,
    '--skip-git-repo-check',
  ];
  if (sessionId === undefined) {
    for (const img of images) args.push('-i', img);
  }
  args.push('--cd', workDir, '--json', '-c', 'shell_environment_policy.inherit="all"');
  if (sessionId !== undefined) {
    args.push('resume');
    for (const img of images) args.push('-i', img);
    args.push(sessionIdSchema.parse(sessionId));
  }
  return [...args, '-'];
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

export function createCodexDriver(): CliDriver {
  const resolveBin = () =>
    findExecutable(
      [
        process.env.CODEX_BIN,
        path.join(path.dirname(process.execPath), 'codex'),
        path.join(homedir(), '.local/bin/codex'),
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
      const env: NodeJS.ProcessEnv = {};
      for (const k of ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'SHELL', 'LANG', 'TERM', 'CODEX_HOME']) {
        if (process.env[k]) env[k] = process.env[k];
      }
      const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let killTimer: NodeJS.Timeout | undefined;
      const stop = () => {
        if (!child.pid) return;
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {}
        killTimer = setTimeout(() => {
          try {
            process.kill(-child.pid!, 'SIGKILL');
          } catch {}
        }, 3_000);
      };
      signal.addEventListener('abort', stop, { once: true });
      for (const s of [child.stdout, child.stderr]) {
        s.setEncoding('utf8');
        s.on('data', onOutput);
      }
      const finish = (code: number | null) => {
        clearTimeout(killTimer);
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

    async checkAuth(signal) {
      const bin = resolveBin();
      if (!bin) return { loginState: 'error', loginMessage: '本机未找到 codex 可执行文件' };
      let output = '';
      const res = await spawnLoginCmd(
        ['login', 'status'],
        AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        chunk => {
          output = (output + chunk).slice(-16_384);
        },
      );
      return parseCodexLoginStatus(stripAnsi(output), res.code);
    },

    startDeviceLogin(signal, onOutput) {
      return spawnLoginCmd(['login', '--device-auth'], signal, onOutput);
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
        readOnly: options.readOnly,
        imagePaths: options.imagePaths,
      });
      const env = baseEnv(options.binDir, ['CODEX_HOME', 'OPENAI_API_KEY']);
      const startedAt = new Date().toISOString();
      let sessionSave: Promise<void> | undefined;

      await atomicJson(options.recordFile, { ...result, args, startedAt });
      if (options.signal.aborted) {
        result.aborted = true;
        return result;
      }

      await new Promise<void>(resolve => {
        const child = spawn(bin, args, { cwd: options.workDir, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
        let buf = '';
        let stderr = '';
        let streamedText = '';
        let sawTurn = false;
        let closed = false;
        let spawnFailed = false;
        let killTimer: NodeJS.Timeout | undefined;
        const emittedItemIds = new Set<string>();

        const stop = () => {
          if (closed || result.aborted) return;
          result.aborted = true;
          if (!child.pid) return;
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {}
          killTimer = setTimeout(() => {
            try {
              process.kill(-child.pid!, 'SIGKILL');
            } catch {}
          }, 3_000);
        };

        const handleLine = (line: string) => {
          try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            const type = typeof ev.type === 'string' ? ev.type : '';
            if (type.startsWith('turn.') || type.startsWith('item.')) sawTurn = true;
            if (type === 'thread.started' && !result.sessionId && typeof ev.thread_id === 'string') {
              result.sessionId = ev.thread_id;
              sessionSave = options.onSessionStarted(ev.thread_id);
              void sessionSave.catch(stop);
            }
            if (type === 'turn.completed') result.completed = true;
            if (type === 'turn.failed' || type === 'error') result.completed = false;
            if (type.endsWith('.delta') && typeof ev.delta === 'string') {
              streamedText += ev.delta;
              if (streamedText.trim()) {
                result.finalOutput = streamedText;
                options.onDelta?.(streamedText);
              }
            }
            if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
              const item = ev.item as Record<string, unknown> | undefined;
              const itemId = typeof item?.id === 'string' ? item.id : undefined;
              if (item?.type === 'command_execution' && typeof item.command === 'string') {
                options.onActivity?.(`执行命令：${item.command.slice(0, 80)}`);
                const key = itemId ? `cmd:${itemId}` : `cmd:${item.command}`;
                if (!emittedItemIds.has(key)) {
                  emittedItemIds.add(key);
                  options.onStep?.(classifyCommandStep(item.command));
                }
              } else if (item?.type === 'mcp_tool_call') {
                const toolName =
                  (typeof item.tool === 'string' && item.tool) ||
                  (typeof item.name === 'string' && item.name) ||
                  'mcp_tool';
                options.onActivity?.(`调用工具：${toolName.slice(0, 80)}`);
                const key = itemId ? `tool:${itemId}` : `tool:${toolName}`;
                if (!emittedItemIds.has(key)) {
                  emittedItemIds.add(key);
                  const args =
                    item.arguments && typeof item.arguments === 'object'
                      ? (item.arguments as Record<string, unknown>)
                      : undefined;
                  options.onStep?.(classifyToolStep(toolName, args));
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
                  options.onStep?.({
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
                  options.onStep?.({
                    kind: 'tool',
                    title: '查阅外部资料',
                    ...(query ? { detail: query.slice(0, 240) } : {}),
                  });
                }
              } else if (item?.type === 'agent_message' && typeof item.text === 'string') {
                if (item.text.trim()) {
                  streamedText = item.text;
                  result.finalOutput = item.text;
                  options.onDelta?.(item.text);
                  if (type === 'item.completed') {
                    const key = itemId ? `msg:${itemId}` : undefined;
                    if (!key || !emittedItemIds.has(key)) {
                      if (key) emittedItemIds.add(key);
                      options.onStep?.({
                        kind: 'message',
                        title: '阶段回复',
                        detail: item.text.replace(/\s+/g, ' ').trim().slice(0, 240),
                      });
                    }
                  }
                }
                options.onActivity?.(item.text.replace(/\s+/g, ' ').slice(0, 120));
              }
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
          if (
            options.sessionId &&
            !result.sessionId &&
            !sawTurn &&
            !result.aborted &&
            !sig &&
            !spawnFailed &&
            code !== null &&
            code > 0 &&
            /thread\/resume/i.test(stderr)
          ) {
            result.resumeUnavailable = true;
          }
          clearTimeout(killTimer);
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
        await atomicJson(options.recordFile, { ...result, args, startedAt, finishedAt: new Date().toISOString() });
      }
      return result;
    },
  };
}
