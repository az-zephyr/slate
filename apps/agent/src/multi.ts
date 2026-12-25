import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { type DriverType, driverLabels, driverTypeSchema } from '@slate/contracts';
import { runAgentProcess } from './cli.js';
import { createDriver, DRIVER_SPECS, detectInstalledDrivers } from './drivers/index.js';
import { type Credential, discoverValidCredentials, loadCredential } from './local.js';

export type MultiLaunchTarget =
  | { kind: 'existing'; key: string; agentId: string; driver: DriverType; file: string; label: string }
  | { kind: 'register'; key: string; driver: DriverType; label: string };

/**
 * Plan which agent instances to launch for a given set of installed/requested drivers:
 * - When the user already has at least one valid agent instance registered locally,
 *   only reconnect existing instances matching `requestedDrivers` (never silently
 *   re-create instances for drivers the user deleted or hasn't instantiated yet).
 * - Only on first-time bootstrap (globally 0 valid instances) auto-register one
 *   initial instance per requested driver.
 */
export function planMultiLaunchTargets(options: {
  requestedDrivers: readonly DriverType[];
  allValidCredentials: ReadonlyArray<{ file: string; credential: Credential }>;
}): MultiLaunchTarget[] {
  const requestedSet = new Set<DriverType>(options.requestedDrivers);
  if (options.allValidCredentials.length === 0) {
    return options.requestedDrivers.map(driver => ({
      kind: 'register',
      key: `register:${driver}`,
      driver,
      label: driverLabels[driver],
    }));
  }

  return options.allValidCredentials
    .filter(entry => requestedSet.has(entry.credential.driver))
    .map(entry => ({
      kind: 'existing',
      key: `existing:${entry.credential.agentId}`,
      agentId: entry.credential.agentId,
      driver: entry.credential.driver,
      file: entry.file,
      label: entry.credential.name,
    }));
}

async function main() {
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
  }).catch(() => ({ valid: [], removed: [] }));

  const targets = planMultiLaunchTargets({
    requestedDrivers: requested,
    allValidCredentials: discovered.valid,
  });

  emitReport({
    event: 'targets',
    targets: targets.map(t => ({
      key: t.key,
      kind: t.kind,
      driver: t.driver,
      name: t.label,
      ...(t.kind === 'existing' ? { agentId: t.agentId } : {}),
    })),
  });

  if (targets.length === 0) {
    console.log(`已自动探测到本机 CLI（${requested.join(', ')}），当前无待重连的已有实例`);
    process.exit(0);
  }

  console.log(`已自动探测到本机 CLI（${requested.join(', ')}），正在恢复/接入 ${targets.length} 个 Agent 实例`);

  const reportedKeys = new Set<string>();
  const reportOnce = (target: MultiLaunchTarget, payload: Record<string, unknown>) => {
    if (reportedKeys.has(target.key)) return;
    reportedKeys.add(target.key);
    emitReport({
      ...payload,
      key: target.key,
      kind: target.kind,
      driver: target.driver,
      name: target.label,
      ...(target.kind === 'existing' ? { agentId: target.agentId } : {}),
    });
  };

  await Promise.all(
    targets.map(target =>
      runAgentProcess({
        driver: target.driver,
        apiBase: values.api,
        credentialFile: target.kind === 'existing' ? target.file : undefined,
        projectId: target.kind === 'register' ? values.project : undefined,
        signal: stop.signal,
        onReady: () => reportOnce(target, { event: 'started' }),
      }).catch(reason => {
        const msg = reason instanceof Error ? reason.message : String(reason);
        if (msg.includes('已有接入进程在运行')) {
          reportOnce(target, { event: 'already_running' });
          console.log(`[${target.label}] 已有接入进程在运行，跳过重复启动`);
        } else {
          reportOnce(target, { event: 'failed', message: msg });
          console.error(`[${target.label}] 退出异常：${msg}`);
        }
      }),
    ),
  );
}

const isEntrypoint = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isEntrypoint) {
  await main();
}
