import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import type { AuthMode, DriverType, LoginState } from '@slate/contracts';

export interface AuthCheckResult {
  loginState: LoginState;
  loginMessage?: string;
}

export interface DriverRunOptions {
  prompt: string;
  workDir: string;
  binDir: string;
  signal: AbortSignal;
  recordFile: string;
  sessionId?: string;
  imagePaths?: string[];
  streamPartial?: boolean;
  skipPermissions?: boolean;
  readOnly?: boolean;
  onSessionStarted: (sessionId: string) => Promise<void>;
  onActivity?: (text: string) => void;
  onDelta?: (text: string) => void;
}

export interface DriverRunResult {
  driver: DriverType;
  sessionId: string | null;
  outerExit: number | null;
  signal: string | null;
  completed: boolean;
  aborted: boolean;
  resumeUnavailable?: boolean;
  finalOutput?: string;
  errorMessage?: string;
  authFailure?: AuthCheckResult;
}

export function detectAuthFailure(text: string, driverLabel: string, loginHint: string): AuthCheckResult | null {
  const clean = stripAnsi(text);
  if (
    /oauth access token has expired|token has expired|token_expired|please run \/login|re-authenticate to continue|authentication_error|invalid_grant/i.test(
      clean,
    ) ||
    (/\b401\b/.test(clean) && /oauth|token|unauthori[sz]ed|auth|login|expired|credential/i.test(clean))
  ) {
    return { loginState: 'expired', loginMessage: `${driverLabel} 令牌已过期，${loginHint}` };
  }
  if (/not logged in|please log ?in|login required|unauthenticated/i.test(clean)) {
    return { loginState: 'logged_out', loginMessage: `${driverLabel} 尚未登录，${loginHint}` };
  }
  return null;
}

export interface CliDriver {
  readonly type: DriverType;
  readonly authMode: AuthMode;
  binaryPath(): string | null;
  checkAuth(signal: AbortSignal): Promise<AuthCheckResult>;
  startDeviceLogin?(signal: AbortSignal, onOutput: (chunk: string) => void): Promise<{ code: number | null }>;
  parseDeviceOutput?(output: string): { verificationUri: string; userCode: string } | null;
  run(options: DriverRunOptions): Promise<DriverRunResult>;
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutable(candidates: (string | undefined)[], pathNames: string[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (isExecutableFile(candidate)) return candidate;
  }
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of pathNames) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}

export function baseEnv(binDir: string, extraKeys: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const keys = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'SHELL', 'LANG', 'TERM', ...extraKeys];
  for (const k of keys) {
    if (process.env[k]) env[k] = process.env[k];
  }
  env.PATH = binDir + path.delimiter + (env.PATH ?? '');
  return env;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape sequences from CLI output
export const stripAnsi = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
