import { parseArgs } from 'node:util';
import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { runAgentProcess } from './cli.js';
import { DRIVER_SPECS, detectInstalledDrivers } from './drivers/index.js';
import { discoverValidCredentials, loadCredential } from './local.js';
import { parseMaxConcurrency } from './loop.js';

const rawArgs = process.argv.slice(2);
const cleanArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

const { values } = parseArgs({
  args: cleanArgs,
  options: {
    drivers: { type: 'string' },
    api: { type: 'string' },
    project: { type: 'string' },
    credential: { type: 'string' },
    concurrency: { type: 'string' },
    detect: { type: 'boolean', default: false },
    optional: { type: 'boolean', default: false },
    report: { type: 'boolean', default: false },
  },
  strict: true,
});

function emitReport(payload: Record<string, unknown>, force = false) {
  if (!values.report && !force) return;
  process.stdout.write(`SLATE_REDETECT:${JSON.stringify(payload)}\n`);
}

if (values.detect) {
  emitReport({ event: 'detected', drivers: detectInstalledDrivers() }, true);
  process.exit(0);
}

const maxConcurrency = parseMaxConcurrency(values.concurrency ?? process.env.SLATE_AGENT_CONCURRENCY);
const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => stop.abort());
}

if (values.credential) {
  const cred = await loadCredential(values.credential);
  let settled = false;
  await runAgentProcess({
    driver: cred.driver,
    apiBase: values.api ?? cred.apiBase,
    credentialFile: values.credential,
    maxConcurrency,
    signal: stop.signal,
    onReady: () => {
      if (settled) return;
      settled = true;
      emitReport({ event: 'started', driver: cred.driver });
    },
  }).catch(reason => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    if (msg.includes('已有接入进程在运行')) {
      if (!settled) {
        settled = true;
        emitReport({ event: 'already_running', driver: cred.driver });
      }
      console.log(`[${cred.name}] 已有接入进程在运行，跳过重复启动`);
    } else {
      if (!settled) {
        settled = true;
        emitReport({ event: 'failed', driver: cred.driver, message: msg });
      }
      console.error(`[${cred.name}] 退出异常：${msg}`);
      process.exitCode = 1;
    }
  });
  process.exit(process.exitCode ?? 0);
}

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

const discovered = await discoverValidCredentials({
  apiBase: values.api,
  drivers: requested,
}).catch(() => ({ valid: [], removed: [] }));

const coveredDrivers = new Set<DriverType>(discovered.valid.map(entry => entry.credential.driver));
const missingDrivers = requested.filter(d => !coveredDrivers.has(d));

type LaunchTarget =
  | { kind: 'existing'; driver: DriverType; file: string; label: string }
  | { kind: 'register'; driver: DriverType; label: string };

const targets: LaunchTarget[] = [
  ...discovered.valid.map(entry => ({
    kind: 'existing' as const,
    driver: entry.credential.driver,
    file: entry.file,
    label: entry.credential.name,
  })),
  ...missingDrivers.map(driver => ({
    kind: 'register' as const,
    driver,
    label: driver,
  })),
];

console.log(`已自动探测到本机 CLI（${requested.join(', ')}），正在恢复/接入 ${targets.length} 个 Agent 实例`);

// Aggregate per-driver status so --report emits exactly one settled event per driver.
const driverTotal = new Map<DriverType, number>();
const driverSettled = new Map<DriverType, number>();
const driverStarted = new Set<DriverType>();
const driverAlreadyRunning = new Set<DriverType>();
const driverFailed = new Map<DriverType, string>();

for (const target of targets) {
  driverTotal.set(target.driver, (driverTotal.get(target.driver) ?? 0) + 1);
}

function recordDriverOutcome(driver: DriverType, outcome: 'started' | 'already_running' | 'failed', message?: string) {
  if (outcome === 'started') driverStarted.add(driver);
  else if (outcome === 'already_running') driverAlreadyRunning.add(driver);
  else if (outcome === 'failed' && !driverFailed.has(driver)) driverFailed.set(driver, message ?? '启动失败');

  const count = (driverSettled.get(driver) ?? 0) + 1;
  driverSettled.set(driver, count);
  if (count < (driverTotal.get(driver) ?? 1)) return;

  if (driverStarted.has(driver)) {
    emitReport({ event: 'started', driver });
  } else if (driverAlreadyRunning.has(driver)) {
    emitReport({ event: 'already_running', driver });
  } else {
    emitReport({ event: 'failed', driver, message: driverFailed.get(driver) ?? '启动失败' });
  }
}

await Promise.all(
  targets.map(target => {
    let settled = false;
    return runAgentProcess({
      driver: target.driver,
      apiBase: values.api,
      credentialFile: target.kind === 'existing' ? target.file : undefined,
      projectId: target.kind === 'register' ? values.project : undefined,
      maxConcurrency,
      signal: stop.signal,
      onReady: () => {
        if (settled) return;
        settled = true;
        recordDriverOutcome(target.driver, 'started');
      },
    }).catch(reason => {
      const msg = reason instanceof Error ? reason.message : String(reason);
      if (msg.includes('已有接入进程在运行')) {
        if (!settled) {
          settled = true;
          recordDriverOutcome(target.driver, 'already_running');
        }
        console.log(`[${target.label}] 已有接入进程在运行，跳过重复启动`);
      } else {
        if (!settled) {
          settled = true;
          recordDriverOutcome(target.driver, 'failed', msg);
        }
        console.error(`[${target.label}] 退出异常：${msg}`);
      }
    });
  }),
);
