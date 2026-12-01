import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { atomicJson } from '../local.js';
import { sessionIdSchema } from '../sessions.js';
import {
  type AuthCheckResult,
  baseEnv,
  type CliDriver,
  type DriverRunOptions,
  type DriverRunResult,
  detectAuthFailure,
  findExecutable,
} from './types.js';

export function agyArgs(sessionId?: string) {
  const args = ['-p', '--output-format', 'stream-json', '--mode', 'auto'];
  if (process.env.AGY_MODEL) args.push('--model', process.env.AGY_MODEL);
  if (process.env.AGY_EFFORT) args.push('--effort', process.env.AGY_EFFORT);
  if (sessionId) args.push('--resume', sessionIdSchema.parse(sessionId));
  return args;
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
      [process.env.AGY_BIN, path.join(homedir(), '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'],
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

      const args = agyArgs(options.sessionId);
      const env = baseEnv(options.binDir, ['AGY_ACCOUNT']);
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
        let closed = false;
        let spawnFailed = false;
        let killTimer: NodeJS.Timeout | undefined;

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
            const sid =
              (typeof ev.session_id === 'string' && ev.session_id) ||
              (typeof ev.conversation_id === 'string' && ev.conversation_id) ||
              (typeof ev.conversationId === 'string' && ev.conversationId) ||
              undefined;
            if (sid && !result.sessionId) {
              result.sessionId = sid;
              sessionSave = options.onSessionStarted(sid);
              void sessionSave.catch(stop);
            }
            if (ev.type === 'result' || ev.type === 'turn.completed' || ev.type === 'done') {
              result.completed = ev.is_error !== true;
              if (typeof ev.result === 'string' && ev.result.trim()) {
                result.finalOutput = ev.result;
              }
            }
            if (typeof ev.text === 'string' && ev.text.trim()) {
              result.finalOutput = ev.text;
              options.onActivity?.(ev.text.replace(/\s+/g, ' ').slice(0, 120));
            } else if (ev.type === 'assistant') {
              const msg = ev.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
              const texts = msg?.content
                ?.filter(c => c.type === 'text' && typeof c.text === 'string')
                .map(c => c.text!)
                .join('\n')
                .trim();
              if (texts) {
                result.finalOutput = texts;
                options.onActivity?.(texts.replace(/\s+/g, ' ').slice(0, 120));
              }
            } else if (ev.type === 'tool_use' && typeof ev.name === 'string') {
              options.onActivity?.(`调用工具：${ev.name}`);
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
          const authErr = detectAuthFailure(stderr, 'Antigravity', '请在本机重新登录 Antigravity');
          if (authErr) {
            result.authFailure = authErr;
            result.completed = false;
            result.errorMessage = authErr.loginMessage;
            runtimeAuthFailure = { failure: authErr, detectedAtMs: Date.now() };
          } else {
            if (!result.completed && code === 0 && !result.aborted) result.completed = true;
            if (result.completed && code === 0) runtimeAuthFailure = null;
          }
          if (
            options.sessionId &&
            !result.completed &&
            !result.authFailure &&
            /conversation|resume|not found/i.test(stderr)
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
