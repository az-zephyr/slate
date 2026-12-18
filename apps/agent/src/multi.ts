import { parseArgs } from 'node:util';
import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { runAgentProcess } from './cli.js';
import { DRIVER_SPECS, detectInstalledDrivers } from './drivers/index.js';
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
    report: { type: 'boolean', default: false },
  },
  strict: true,
});

function emitReport(payload: Record<string, unknown>) {
  if (!values.report) return;
  process.stdout.write(`SLATE_REDETECT:${JSON.stringify(payload)}\n`);
}

const maxConcurrency = parseMaxConcurrency(values.concurrency ?? process.env.SLATE_AGENT_CONCURRENCY);

const requested: DriverType[] = values.drivers
  ? values.drivers
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => driverTypeSchema.parse(s))
  : detectInstalledDrivers();

emitReport({ event: 'detected', drivers: requested });

if (!requested.length) {
  const cliNames = Object.values(DRIVER_SPECS)
    .map(spec => spec.cliCommand)
    .join(' / ');
  const msg = `本机暂未检测到已安装的 ${cliNames} CLI，已跳过自动接入（后续安装后重启或运行 pnpm start:agents 即可）。`;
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

await Promise.all(
  requested.map(driver => {
    let settled = false;
    return runAgentProcess({
      driver,
      apiBase: values.api,
      projectId: values.project,
      maxConcurrency,
      signal: stop.signal,
      onReady: () => {
        if (settled) return;
        settled = true;
        emitReport({ event: 'started', driver });
      },
    }).catch(reason => {
      const msg = reason instanceof Error ? reason.message : String(reason);
      if (msg.includes('已有接入进程在运行')) {
        if (!settled) {
          settled = true;
          emitReport({ event: 'already_running', driver });
        }
        console.log(`[${driver}] 已有接入进程在运行，跳过重复启动`);
      } else {
        if (!settled) {
          settled = true;
          emitReport({ event: 'failed', driver, message: msg });
        }
        console.error(`[${driver}] 退出异常：${msg}`);
      }
    });
  }),
);
