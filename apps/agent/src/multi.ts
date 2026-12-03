import { parseArgs } from 'node:util';
import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { runAgentProcess } from './cli.js';
import { detectInstalledDrivers } from './drivers/index.js';
import { parseMaxConcurrency } from './loop.js';

const rawArgs = process.argv.slice(2);
const cleanArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

const { values } = parseArgs({
  args: cleanArgs,
  options: {
    drivers: { type: 'string' },
    api: { type: 'string' },
    project: { type: 'string' },
    concurrency: { type: 'string' },
    optional: { type: 'boolean', default: false },
  },
  strict: true,
});

const maxConcurrency = parseMaxConcurrency(values.concurrency ?? process.env.SLATE_AGENT_CONCURRENCY);

const requested: DriverType[] = values.drivers
  ? values.drivers
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => driverTypeSchema.parse(s))
  : detectInstalledDrivers();

if (!requested.length) {
  const msg =
    '本机暂未检测到已安装的 codex / claude / agy CLI，已跳过自动接入（后续安装后重启或运行 pnpm start:agents 即可）。';
  if (values.optional) {
    console.log(msg);
    process.exit(0);
  }
  console.error(msg);
  process.exit(1);
}

console.log(`已自动探测到本机 CLI，正在接入看板：${requested.join(', ')}`);
const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => stop.abort());
}

const results = await Promise.allSettled(
  requested.map(driver =>
    runAgentProcess({
      driver,
      apiBase: values.api,
      projectId: values.project,
      maxConcurrency,
      signal: stop.signal,
    }),
  ),
);

for (const [idx, res] of results.entries()) {
  if (res.status === 'rejected') {
    const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
    if (msg.includes('已有接入进程在运行')) {
      console.log(`[${requested[idx]}] 已有接入进程在运行，跳过重复启动`);
    } else {
      console.error(`[${requested[idx]}] 退出异常：${msg}`);
    }
  }
}
