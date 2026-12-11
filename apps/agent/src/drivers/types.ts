import { type ChildProcess, type ChildProcessByStdio, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { AuthMode, CardRunStepInput, DriverType, LoginState } from '@slate/contracts';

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
  /** Extra directories to expose read-only via CLI `--add-dir` (e.g. staged assistant attachments). */
  addDirs?: string[];
  streamPartial?: boolean;
  skipPermissions?: boolean;
  onSessionStarted: (sessionId: string) => Promise<void>;
  onActivity?: (text: string) => void;
  onStep?: (step: CardRunStepInput) => void;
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

const WIN_EXECUTABLE_EXTS = ['.exe', '.cmd', '.bat', '.com'] as const;

const BASE_ENV_KEYS = [
  // POSIX
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'TMPDIR',
  'SHELL',
  'LANG',
  'TERM',
  // Windows
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERNAME',
  'OS',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
] as const;

function readEnvValue(source: NodeJS.ProcessEnv, key: string): string | undefined {
  if (source[key] !== undefined) return source[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(source)) {
    if (k.toLowerCase() === lower && v !== undefined) return v;
  }
  return undefined;
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (platform === 'win32') {
      const ext = path.extname(filePath).toLowerCase();
      return (WIN_EXECUTABLE_EXTS as readonly string[]).includes(ext);
    }
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function expandWindowsCandidates(target: string): string[] {
  const ext = path.extname(target).toLowerCase();
  if ((WIN_EXECUTABLE_EXTS as readonly string[]).includes(ext)) return [target];
  return WIN_EXECUTABLE_EXTS.map(suffix => `${target}${suffix}`);
}

export function findExecutable(
  candidates: (string | undefined)[],
  pathNames: string[],
  options?: { platform?: NodeJS.Platform; pathEnv?: string },
): string | null {
  const platform = options?.platform ?? process.platform;
  const delimiter = platform === 'win32' ? ';' : ':';
  const expand = (target: string) => (platform === 'win32' ? expandWindowsCandidates(target) : [target]);

  for (const candidate of candidates) {
    if (!candidate) continue;
    for (const expanded of expand(candidate)) {
      if (isExecutableFile(expanded, platform)) return expanded;
    }
  }
  const rawPath = options?.pathEnv ?? readEnvValue(process.env, 'PATH') ?? '';
  const dirs = rawPath
    .split(delimiter)
    .map(dir => (platform === 'win32' ? dir.trim().replace(/^"+|"+$/g, '') : dir))
    .filter(Boolean);
  for (const dir of dirs) {
    for (const name of pathNames) {
      const full = path.join(dir, name);
      for (const expanded of expand(full)) {
        if (isExecutableFile(expanded, platform)) return expanded;
      }
    }
  }
  return null;
}

export function baseEnv(
  binDir?: string,
  extraKeys: string[] = [],
  sourceEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [...BASE_ENV_KEYS, ...extraKeys]) {
    const val = readEnvValue(sourceEnv, k);
    if (val) env[k] = val;
  }
  if (binDir) {
    const delimiter = platform === 'win32' ? ';' : ':';
    env.PATH = binDir + delimiter + (env.PATH ?? '');
  }
  return env;
}

const WIN_CMD_META_RE = /[()!^"<>&|]/g;

/**
 * Escapes an argument for two-pass cmd.exe parsing when invoking `.cmd`/`.bat` shims
 * via `cmd.exe /d /s /c` with `windowsVerbatimArguments: true` (matches cross-spawn semantics).
 */
export function escapeWindowsCmdArg(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  const once = quoted.replace(WIN_CMD_META_RE, '^$&');
  return once.replace(WIN_CMD_META_RE, '^$&');
}

export function spawnCli(
  bin: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'] },
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnCli(
  bin: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'pipe'] },
): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnCli(
  bin: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; stdio: ['ignore' | 'pipe', 'pipe', 'pipe'] },
): ChildProcess {
  const isWin = process.platform === 'win32';
  if (isWin && /\.(cmd|bat)$/i.test(bin)) {
    const cmdExe = readEnvValue(options.env, 'ComSpec') ?? process.env.ComSpec ?? 'cmd.exe';
    const quotedBin = `"${bin.replace(/"/g, '')}"`;
    const commandLine = `"${[quotedBin, ...args.map(escapeWindowsCmdArg)].join(' ')}"`;
    return spawn(cmdExe, ['/d', '/s', '/c', commandLine], {
      cwd: options.cwd,
      env: options.env,
      stdio: options.stdio,
      windowsVerbatimArguments: true,
      windowsHide: true,
    });
  }
  return spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
    detached: !isWin,
    windowsHide: true,
  });
}

export function killProcessTree(child: ChildProcess): () => void {
  const pid = child.pid;
  if (!pid) return () => {};
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {}
      });
    } catch {
      try {
        child.kill();
      } catch {}
    }
    return () => {};
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {}
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
  }, 3_000);
  return () => clearTimeout(timer);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape sequences from CLI output
export const stripAnsi = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

const SLATE_SUBCOMMAND_LABELS: Record<string, string> = {
  read: '读取卡片',
  show: '读取卡片',
  list: '检索卡片列表',
  events: '拉取卡片事件',
  agents: '查看项目协作者',
  create: '新建或拆分子卡',
  update: '更新卡片内容',
  status: '切换卡片状态',
  comment: '发表卡片评论',
  ask: '发起待确认决策',
  output: '挂载任务产出',
  upload: '上传托管附件',
  worktree: '申请独立 Git 分支',
};

function compactOneLine(text: string, max = 240): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function classifyCommandStep(command: string): CardRunStepInput {
  const compact = compactOneLine(command, 260);
  const slateMatch = compact.match(
    /(?:^|[\s;&|(])slate(?:\.cmd)?\s+(read|show|list|events|agents|create|update|status|comment|ask|output|upload|worktree)\b/,
  );
  if (slateMatch?.[1]) {
    const subcmd = slateMatch[1];
    const label = SLATE_SUBCOMMAND_LABELS[subcmd] ?? subcmd;
    return {
      kind: 'slate',
      title: `调用 slate ${subcmd}（${label}）`,
      ...(compact ? { detail: compact } : {}),
    };
  }
  return {
    kind: 'command',
    title: '执行命令',
    ...(compact ? { detail: compact } : {}),
  };
}

function firstStringField(input: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export function classifyToolStep(toolName: string, input?: Record<string, unknown>): CardRunStepInput {
  const normalized = toolName.trim().toLowerCase();
  if (
    normalized === 'bash' ||
    normalized === 'run_command' ||
    normalized === 'command_execution' ||
    normalized === 'shell'
  ) {
    const cmd = firstStringField(input, ['command', 'CommandLine', 'command_line', 'cmd']);
    if (cmd) return classifyCommandStep(cmd);
    const fallback = firstStringField(input, ['toolSummary', 'tool_summary', 'summary', 'description']);
    return {
      kind: 'command',
      title: '执行命令',
      ...(fallback ? { detail: compactOneLine(fallback, 240) } : {}),
    };
  }
  if (normalized === 'read' || normalized === 'read_file' || normalized === 'view_file') {
    const target = firstStringField(input, [
      'file_path',
      'filePath',
      'path',
      'Path',
      'AbsolutePath',
      'absolute_path',
      'target_file',
      'TargetFile',
      'uri',
      'summary',
      'description',
    ]);
    return {
      kind: 'tool',
      title: '读取文件',
      ...(target ? { detail: compactOneLine(target, 240) } : {}),
    };
  }
  if (
    normalized === 'edit' ||
    normalized === 'multiedit' ||
    normalized === 'write' ||
    normalized === 'edit_file' ||
    normalized === 'write_file' ||
    normalized === 'replace_file_content' ||
    normalized === 'multi_replace_file_content' ||
    normalized === 'write_to_file'
  ) {
    const target = firstStringField(input, [
      'file_path',
      'filePath',
      'path',
      'Path',
      'TargetFile',
      'target_file',
      'AbsolutePath',
      'absolute_path',
      'uri',
      'summary',
      'description',
    ]);
    return {
      kind: 'tool',
      title: normalized.includes('write') ? '写入文件' : '编辑文件',
      ...(target ? { detail: compactOneLine(target, 240) } : {}),
    };
  }
  if (normalized === 'grep' || normalized === 'glob' || normalized === 'grep_search' || normalized === 'find_by_name') {
    const query = firstStringField(input, [
      'pattern',
      'Query',
      'query',
      'Pattern',
      'path',
      'SearchPath',
      'search_path',
      'SearchDirectory',
      'summary',
      'description',
    ]);
    return {
      kind: 'tool',
      title: '检索工作区',
      ...(query ? { detail: compactOneLine(query, 240) } : {}),
    };
  }
  if (
    normalized === 'websearch' ||
    normalized === 'search_web' ||
    normalized === 'webfetch' ||
    normalized === 'read_url_content'
  ) {
    const query = firstStringField(input, ['query', 'Query', 'url', 'Url', 'summary', 'description']);
    return {
      kind: 'tool',
      title: '查阅外部资料',
      ...(query ? { detail: compactOneLine(query, 240) } : {}),
    };
  }
  const detail = firstStringField(input, [
    'command',
    'CommandLine',
    'command_line',
    'file_path',
    'filePath',
    'path',
    'Path',
    'focus',
    'query',
    'url',
    'toolSummary',
    'tool_summary',
    'summary',
    'description',
    'title',
  ]);
  return {
    kind: 'tool',
    title: `调用工具：${toolName.slice(0, 120)}`,
    ...(detail ? { detail: compactOneLine(detail, 240) } : {}),
  };
}
