import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const API_PORT = 3100;
const WEB_PORT = 5173;
const rawArgs = process.argv.slice(2);
const cleanArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const { values: cliArgs } = parseArgs({
  args: cleanArgs,
  options: {
    'no-agents': { type: 'boolean', default: false },
    'max-agents-per-driver': { type: 'string' },
    'max-agents-total': { type: 'string' },
  },
  strict: true,
});

function applyPositiveIntArg(raw, flagName, envName) {
  if (raw === undefined) return;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`无效参数 ${flagName}：${raw}（必须是大于 0 的整数）`);
    process.exit(1);
  }
  process.env[envName] = String(parsed);
}

applyPositiveIntArg(cliArgs['max-agents-per-driver'], '--max-agents-per-driver', 'SLATE_MAX_AGENTS_PER_DRIVER');
applyPositiveIntArg(cliArgs['max-agents-total'], '--max-agents-total', 'SLATE_MAX_AGENTS_TOTAL');

const noAgents = cliArgs['no-agents'];
const children = [];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, windowsHide: true, ...options });
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1);
  }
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
    return response.ok || (response.status >= 200 && response.status < 500);
  } catch {
    return false;
  }
}

async function waitFor(label, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(400);
  }
  console.error(`${label} 在 ${Math.round(timeoutMs / 1000)} 秒内未就绪。`);
  process.exit(1);
}

function printBanner() {
  console.log('');
  console.log('Slate 本机人机协同看板已就绪（仅绑定 127.0.0.1）');
  console.log('  Web         http://localhost:5173');
  console.log('  API         http://127.0.0.1:3100');
  console.log('  SQLite      .local/slate.sqlite（默认路径）');
  console.log(
    noAgents
      ? '  CLI Agent   已通过 --no-agents 跳过自动探测'
      : '  CLI Agent   正在自动探测并接入本机已安装的 Codex / Claude Code / Antigravity / Pi Agent',
  );
  console.log('');
}

function start(label, command, args, { critical = true } = {}) {
  const child = spawn(command, args, { stdio: 'inherit', cwd: root, env: process.env, windowsHide: true });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (!critical) return;
    if (signal) process.exit(1);
    if ((code ?? 1) !== 0) {
      console.error(`${label} 已退出，状态码 ${code}`);
      process.exit(code ?? 1);
    }
  });
  return child;
}

function shutdown(signal) {
  for (const child of children) {
    if (!child.killed) child.kill(signal);
  }
}

if (!existsSync(path.join(root, '.env'))) {
  copyFileSync(path.join(root, '.env.example'), path.join(root, '.env'));
  console.log('已从 .env.example 创建 .env（未覆盖已有文件）。');
}

if (!existsSync(path.join(root, 'node_modules'))) {
  console.log('未检测到依赖，正在执行 pnpm install --frozen-lockfile…');
  run('pnpm', ['install', '--frozen-lockfile']);
}

run(process.execPath, [path.join(root, 'scripts/db-up.mjs')]);

const apiUp = await fetchOk('http://127.0.0.1:3100/health');
const webUp = (await portOpen(WEB_PORT)) && (await fetchOk('http://127.0.0.1:5173'));

if (apiUp) {
  try {
    const health = await (await fetch('http://127.0.0.1:3100/health', { redirect: 'manual' })).json();
    if (health?.version !== 'v2') {
      console.error('检测到 127.0.0.1:3100 上运行的仍是旧版 V1 API，请先停止旧进程后再重新运行 pnpm start:local。');
      process.exit(1);
    }
  } catch {
    /* ignore */
  }
}

if ((await portOpen(API_PORT)) && !apiUp) {
  console.error('127.0.0.1:3100 已被占用，但 /health 未就绪，请先检查现有进程后再启动。');
  process.exit(1);
}
if ((await portOpen(WEB_PORT)) && !webUp) {
  console.error('127.0.0.1:5173 已被占用，但页面未就绪，请先检查现有进程后再启动。');
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdown(signal);
  });
}

if (apiUp && webUp) {
  console.log('API 与 Web 已在运行，直接补拉本机 CLI Agent 探测…');
} else if (!apiUp && !webUp) {
  start('dev', 'pnpm', ['dev']);
} else if (!apiUp) {
  console.log('Web 已在运行，正在启动 API…');
  start('api', 'pnpm', ['--filter', '@slate/api', 'dev']);
} else {
  console.log('API 已在运行，正在启动 Web…');
  start('web', 'pnpm', ['--filter', '@slate/web', 'dev']);
}

await waitFor('API', () => fetchOk('http://127.0.0.1:3100/health'));
await waitFor('Web', async () => (await portOpen(WEB_PORT)) && (await fetchOk('http://127.0.0.1:5173')));
printBanner();

if (!noAgents) {
  start('agents', 'pnpm', ['--filter', '@slate/agent', 'start:multi', '--optional'], { critical: false });
} else if (apiUp && webUp) {
  process.exit(0);
}
