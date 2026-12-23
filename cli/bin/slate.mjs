#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// When invoked inside an Agent subprocess with SLATE_RUNTIME_FILE set,
// delegate transparently to the card collaboration CLI to avoid name collisions.
if (process.env.SLATE_RUNTIME_FILE) {
  const cliModule = await import(pathToFileURL(path.join(packageRoot, 'scripts/slate-cli.mjs')).href);
  process.exitCode = await cliModule.main(process.env.SLATE_RUNTIME_FILE);
  process.exit(process.exitCode ?? 0);
}

const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const rawArgs = process.argv.slice(2);
const firstArg = rawArgs[0];

if (firstArg === '-v' || firstArg === '--version' || firstArg === 'version') {
  console.log(pkg.version);
  process.exit(0);
}

if (firstArg === '-h' || firstArg === '--help' || firstArg === 'help') {
  printHelp();
  process.exit(0);
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 4)) {
  console.error(`Slate 需要 Node.js >=24.4（推荐使用 Node.js 26 LTS；当前版本：v${process.versions.node}）。`);
  process.exit(1);
}

const subcommand = firstArg && !firstArg.startsWith('-') ? firstArg : 'start';
const commandArgs = firstArg && !firstArg.startsWith('-') ? rawArgs.slice(1) : rawArgs;

if (subcommand !== 'start' && subcommand !== 'agents') {
  console.error(`未知命令：${subcommand}\n`);
  printHelp();
  process.exit(1);
}

function printHelp() {
  console.log(`Slate v${pkg.version} — Local-first human-agent collaborative kanban board

Usage:
  slate [start] [options]   启动 Slate 看板（默认仅绑定 127.0.0.1:3100）并自动探测本地 CLI
  slate agents [options]    单独启动/重连本地 CLI Agent 接入进程

Options:
  --port <port>             监听端口（默认 3100，或使用 API_PORT）
  --home <dir>              本地数据目录（默认 ~/.slate，或使用 SLATE_HOME）
  --remote                  启动后自动开启 Cloudflare 临时公网隧道（零配置 HTTPS + 随机口令）
  --public-url <url>        允许远程访问的反代/隧道地址（可逗号分隔多个，或使用 SLATE_PUBLIC_URL）
  --access-token <token>    可选远程访问口令（至少 8 位，或使用 SLATE_ACCESS_TOKEN）
  --no-agents               仅启动看板服务，不自动探测拉起本地 CLI Agent
  --no-open                 启动后不自动打开浏览器
  --drivers <list>          指定要启动的驱动（如 codex,claude-code,antigravity,pi-agent）
  --max-agents-total <n>    全局最大 Agent 实例数（默认 20，或 SLATE_MAX_AGENTS_TOTAL）
  -v, --version             查看版本号
  -h, --help                查看帮助
`);
}

function resolveHomeDir(homeFlag) {
  const raw = homeFlag || process.env.SLATE_HOME || path.join(homedir(), '.slate');
  if (raw === '~') return homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(homedir(), raw.slice(2));
  return path.resolve(raw);
}

function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.end();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
}

async function fetchOk(url) {
  try {
    const response = await fetch(url, { redirect: 'manual' });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHealth(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fetchOk(url)) return;
    await sleep(250);
  }
  console.error(`Slate 服务在 ${Math.round(timeoutMs / 1000)} 秒内未就绪。`);
  process.exit(1);
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

const { values } = parseArgs({
  args: commandArgs,
  options: {
    port: { type: 'string' },
    home: { type: 'string' },
    remote: { type: 'boolean', default: false },
    'public-url': { type: 'string' },
    'access-token': { type: 'string' },
    'no-agents': { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
    drivers: { type: 'string' },
    'max-agents-total': { type: 'string' },
  },
  strict: true,
});

function parsePublicUrlOption(raw, label) {
  if (!raw || raw.trim() === '') return [];
  const origins = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      console.error(`无效参数 ${label}：${trimmed}（应为完整 http:// 或 https:// 地址）`);
      process.exit(1);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      console.error(`无效参数 ${label}：${trimmed}（仅支持 http:// 或 https:// 协议）`);
      process.exit(1);
    }
    if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
  }
  return origins;
}

function parseAccessTokenOption(raw, label) {
  if (raw === undefined) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length < 8) {
    console.error(`无效参数 ${label}：长度至少为 8 个字符`);
    process.exit(1);
  }
  return trimmed;
}

const publicUrls = parsePublicUrlOption(
  values['public-url'] ?? process.env.SLATE_PUBLIC_URL,
  values['public-url'] !== undefined ? '--public-url' : 'SLATE_PUBLIC_URL',
);
const accessToken = parseAccessTokenOption(
  values['access-token'] ?? process.env.SLATE_ACCESS_TOKEN,
  values['access-token'] !== undefined ? '--access-token' : 'SLATE_ACCESS_TOKEN',
);

function parsePositiveIntOption(raw, label) {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`无效参数 ${label}：${raw}（必须是大于 0 的整数）`);
    process.exit(1);
  }
  return String(parsed);
}

const maxAgentsTotal = parsePositiveIntOption(values['max-agents-total'], '--max-agents-total');

const port = Number(values.port ?? process.env.API_PORT ?? 3100);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`无效端口：${values.port}`);
  process.exit(1);
}

const slateHome = resolveHomeDir(values.home);
mkdirSync(slateHome, { recursive: true });

const apiEntry = path.join(packageRoot, 'dist/api/server.js');
const agentMultiEntry = path.join(packageRoot, 'dist/agent/multi.js');
const webDistDir = path.join(packageRoot, 'dist/web');

if (!existsSync(apiEntry) || !existsSync(agentMultiEntry) || !existsSync(webDistDir)) {
  console.error('未找到 Slate 构建产物。如在源码仓库中运行，请先执行 pnpm build:cli。');
  process.exit(1);
}

const baseUrl = `http://127.0.0.1:${port}`;
const sharedEnv = {
  ...process.env,
  API_PORT: String(port),
  WEB_ORIGIN: baseUrl,
  SLATE_PUBLIC_URL: publicUrls.join(','),
  SLATE_ACCESS_TOKEN: accessToken,
  SLATE_HOME: slateHome,
  SLATE_PACKAGE_ROOT: packageRoot,
  SLATE_WEB_DIST: webDistDir,
  ...(maxAgentsTotal ? { SLATE_MAX_AGENTS_TOTAL: maxAgentsTotal } : {}),
};

const agentArgs = [agentMultiEntry, '--api', `${baseUrl}/v1`];
if (values.drivers) agentArgs.push('--drivers', values.drivers);

if (subcommand === 'agents') {
  const child = spawn(process.execPath, agentArgs, { stdio: 'inherit', env: sharedEnv, windowsHide: true });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      if (!child.killed) child.kill(sig);
    });
  }
  child.on('exit', code => process.exit(code ?? 0));
} else {
  const children = [];
  const startChild = (label, args, { critical = true } = {}) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', env: sharedEnv, windowsHide: true });
    children.push(child);
    child.on('exit', (code, signal) => {
      if (!critical) return;
      if (signal) process.exit(0);
      if ((code ?? 1) !== 0) {
        console.error(`${label} 已退出，状态码 ${code}`);
        process.exit(code ?? 1);
      }
    });
    return child;
  };

  const shutdown = signal => {
    for (const child of children) {
      if (!child.killed) child.kill(signal);
    }
  };
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      shutdown(sig);
      process.exit(0);
    });
  }

  async function startRemoteTunnel(baseUrl, configuredToken) {
    const headers = { 'content-type': 'application/json' };
    if (configuredToken) {
      const loginRes = await fetch(`${baseUrl}/v1/auth/login`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ token: configuredToken }),
      });
      const setCookie = loginRes.headers.get('set-cookie');
      if (setCookie) {
        headers.cookie = setCookie.split(';')[0];
      }
    }
    const response = await fetch(`${baseUrl}/v1/remote/tunnel/start`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    return response.json().catch(() => null);
  }

  const alreadyUp = await fetchOk(`${baseUrl}/health`);
  if (!alreadyUp) {
    if (await portOpen(port)) {
      console.error(`127.0.0.1:${port} 已被其他进程占用，请使用 --port 指定其他端口。`);
      process.exit(1);
    }
    startChild('Slate 服务', [apiEntry]);
    await waitForHealth(`${baseUrl}/health`);
  }

  console.log('');
  console.log(`Slate v${pkg.version} 已就绪（仅绑定 127.0.0.1）`);
  console.log(`  看板地址    ${baseUrl}`);
  if (publicUrls.length > 0) {
    console.log(`  远程入口    ${publicUrls.join(', ')}（经反代/隧道转发至 ${baseUrl}）`);
  }
  if (accessToken) {
    console.log('  访问鉴权    已启用口令登录保护（HttpOnly Cookie）');
  }
  console.log(`  数据目录    ${slateHome}`);
  console.log(
    values['no-agents']
      ? '  CLI Agent   已通过 --no-agents 跳过自动探测'
      : '  CLI Agent   正在自动探测并接入本机已安装的 Codex / Claude Code / Antigravity / Pi Agent',
  );
  console.log('');

  if (values.remote) {
    console.log('正在开启 Cloudflare 临时公网隧道（首次启动会自动准备 cloudflared）…');
    const tunnelInfo = await startRemoteTunnel(baseUrl, accessToken);
    if (tunnelInfo?.status === 'running' && tunnelInfo.publicUrl) {
      console.log(`  临时公网    ${tunnelInfo.publicUrl}`);
      if (tunnelInfo.accessToken) {
        console.log(`  访问口令    ${tunnelInfo.accessToken}`);
        console.log(
          `  一键直达    ${tunnelInfo.publicUrl}/#access-token=${encodeURIComponent(tunnelInfo.accessToken)}`,
        );
      }
    } else {
      console.error(`  临时公网    启动失败：${tunnelInfo?.error ?? '未知错误'}`);
    }
    console.log('');
  }

  if (!values['no-open']) {
    openBrowser(baseUrl);
  }

  if (!values['no-agents']) {
    startChild('CLI Agent', [...agentArgs, '--optional'], { critical: false });
  }

  if (alreadyUp && values['no-agents']) {
    process.exit(0);
  }
}
