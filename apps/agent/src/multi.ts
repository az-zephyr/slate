import { parseArgs } from 'node:util';
import { type DriverType, driverTypeSchema } from '@slate/contracts';
import { runAgentProcess } from './cli.js';
import { createDriver, DRIVER_SPECS, detectInstalledDrivers } from './drivers/index.js';
import { discoverValidCredentials, loadCredential } from './local.js';

const rawArgs = process.argv.slice(2);
const cleanArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

const { values } = parseArgs({
  args: cleanArgs,
  options: {
    drivers: { type: 'string' },
    api: { type: 'string' },
    project: { type: 'string' },
    credential: { type: 'string' },
    detect: { type: 'boolean', default: false },
    'list-models': { type: 'string' },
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

if (values['list-models']) {
  const driverType = driverTypeSchema.parse(values['list-models']);
  const driver = createDriver(driverType);
  if (!driver.listModels) {
    process.stdout.write(`SLATE_MODELS:${JSON.stringify({ driver: driverType, supported: false, models: [] })}\n`);
    process.exit(0);
  }
  const ac = new AbortController();
  try {
    const models = await driver.listModels(ac.signal);
    process.stdout.write(`SLATE_MODELS:${JSON.stringify({ driver: driverType, supported: true, models })}\n`);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    process.stdout.write(
      `SLATE_MODELS:${JSON.stringify({ driver: driverType, supported: true, models: [], error })}\n`,
    );
  }
  process.exit(0);
}

const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => stop.abort());
}

if (values.credential) {
  const cred = await loadCredential(values.credential);
  await runAgentProcess({
    driver: cred.driver,
    apiBase: values.api ?? cred.apiBase,
    credentialFile: values.credential,
    signal: stop.signal,
  }).catch(reason => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    if (msg.includes('已有接入进程在运行')) {
      console.log(`[${cred.name}] 已有接入进程在运行，跳过重复启动`);
    } else {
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

const reportedDrivers = new Set<DriverType>();
const reportOnce = (driver: DriverType, payload: Record<string, unknown>) => {
  if (reportedDrivers.has(driver)) return;
  reportedDrivers.add(driver);
  emitReport({ ...payload, driver });
};

await Promise.all(
  targets.map(target =>
    runAgentProcess({
      driver: target.driver,
      apiBase: values.api,
      credentialFile: target.kind === 'existing' ? target.file : undefined,
      projectId: target.kind === 'register' ? values.project : undefined,
      signal: stop.signal,
      onReady: () => reportOnce(target.driver, { event: 'started' }),
    }).catch(reason => {
      const msg = reason instanceof Error ? reason.message : String(reason);
      if (msg.includes('已有接入进程在运行')) {
        reportOnce(target.driver, { event: 'already_running' });
        console.log(`[${target.label}] 已有接入进程在运行，跳过重复启动`);
      } else {
        reportOnce(target.driver, { event: 'failed', message: msg });
        console.error(`[${target.label}] 退出异常：${msg}`);
      }
    }),
  ),
);
