import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  type AgentDriverModelOption,
  type AgentDriverModelsResponse,
  type AgentRedetectFailure,
  type AgentRedetectInstanceFailure,
  type AgentRedetectInstanceRef,
  type AgentRedetectResult,
  type DriverType,
  driverLabels,
  driverTypeSchema,
} from '@slate/contracts';
import { z } from 'zod';
import { repositoryRoot } from '../config.js';
import { HttpError } from '../http/errors.js';

const execFileAsync = promisify(execFile);
export const REDETECT_REPORT_PREFIX = 'SLATE_REDETECT:';
export const MODEL_LIST_REPORT_PREFIX = 'SLATE_MODELS:';
const DEFAULT_REDETECT_TIMEOUT_MS = 12_000;

const driverModelsEventSchema = z.object({
  driver: driverTypeSchema,
  supported: z.boolean(),
  models: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().optional(),
      provider: z.string().optional(),
    }),
  ),
  error: z.string().optional(),
});

export function parseDriverModelsLine(line: string): AgentDriverModelsResponse | null {
  if (!line.startsWith(MODEL_LIST_REPORT_PREFIX)) return null;
  try {
    const parsed = JSON.parse(line.slice(MODEL_LIST_REPORT_PREFIX.length));
    const result = driverModelsEventSchema.safeParse(parsed);
    if (!result.success) return null;
    const models: AgentDriverModelOption[] = result.data.models.map(m => ({
      id: m.id,
      ...(m.label ? { label: m.label } : {}),
      ...(m.provider ? { provider: m.provider } : {}),
    }));
    return {
      driver: result.data.driver,
      supported: result.data.supported,
      models,
      ...(result.data.error ? { error: result.data.error } : {}),
    };
  } catch {
    return null;
  }
}

export interface AgentMultiLauncher {
  command: string;
  args: string[];
  cwd: string;
}

const redetectTargetSchema = z.object({
  key: z.string().min(1),
  kind: z.enum(['existing', 'register']),
  driver: driverTypeSchema,
  name: z.string().min(1),
  agentId: z.string().uuid().optional(),
});

const optionalInstanceFields = {
  key: z.string().min(1).optional(),
  kind: z.enum(['existing', 'register']).optional(),
  name: z.string().min(1).optional(),
  agentId: z.string().uuid().optional(),
};

const redetectEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('detected'), drivers: z.array(driverTypeSchema) }),
  z.object({ event: z.literal('targets'), targets: z.array(redetectTargetSchema) }),
  z.object({ event: z.literal('started'), driver: driverTypeSchema, ...optionalInstanceFields }),
  z.object({ event: z.literal('already_running'), driver: driverTypeSchema, ...optionalInstanceFields }),
  z.object({ event: z.literal('failed'), driver: driverTypeSchema, message: z.string(), ...optionalInstanceFields }),
]);

export type RedetectEvent = z.infer<typeof redetectEventSchema>;

export function parseRedetectEventLine(line: string): RedetectEvent | null {
  if (!line.startsWith(REDETECT_REPORT_PREFIX)) return null;
  try {
    const parsed = JSON.parse(line.slice(REDETECT_REPORT_PREFIX.length));
    const result = redetectEventSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function resolveAgentMultiLauncher(options?: {
  packageRoot?: string;
  repoRoot?: string;
}): AgentMultiLauncher | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const explicitRoots = [options?.packageRoot ?? process.env.SLATE_PACKAGE_ROOT, options?.repoRoot].filter(
    (v): v is string => Boolean(v?.trim()),
  );
  const candidateRoots = [
    ...new Set([
      ...explicitRoots.map(r => path.resolve(r)),
      ...(options?.packageRoot || options?.repoRoot
        ? []
        : [path.resolve(repositoryRoot), path.resolve(currentDir, '../..'), path.resolve(currentDir, '../../..')]),
    ]),
  ];

  for (const root of candidateRoots) {
    const packagedMulti = path.join(root, 'dist/agent/multi.js');
    if (existsSync(packagedMulti)) {
      return { command: process.execPath, args: [packagedMulti], cwd: root };
    }
    const devMulti = path.join(root, 'apps/agent/src/multi.ts');
    const devTsxCli = path.join(root, 'apps/agent/node_modules/tsx/dist/cli.mjs');
    if (existsSync(devMulti) && existsSync(devTsxCli)) {
      return {
        command: process.execPath,
        args: [devTsxCli, devMulti],
        cwd: path.join(root, 'apps/agent'),
      };
    }
    const builtMulti = path.join(root, 'apps/agent/dist/multi.js');
    if (existsSync(builtMulti)) {
      return { command: process.execPath, args: [builtMulti], cwd: root };
    }
  }

  return null;
}

export function createAgentRedetector(options: { getApiBase: () => string; timeoutMs?: number }) {
  const children = new Set<ChildProcess>();
  let closed = false;
  let inFlight: Promise<AgentRedetectResult> | null = null;
  let cachedDrivers: DriverType[] | null = null;
  let driversInFlight: Promise<DriverType[]> | null = null;
  const modelsCache = new Map<DriverType, AgentDriverModelsResponse>();
  const modelsInFlight = new Map<DriverType, Promise<AgentDriverModelsResponse>>();

  async function runRedetect(): Promise<AgentRedetectResult> {
    const launcher = resolveAgentMultiLauncher();
    if (!launcher) {
      throw new HttpError(
        500,
        'Local agent launcher not found. Run `pnpm start:agents` or `slate agents` in your terminal.',
      );
    }

    const apiBase = options.getApiBase();
    const timeoutMs = options.timeoutMs ?? DEFAULT_REDETECT_TIMEOUT_MS;
    const child = spawn(launcher.command, [...launcher.args, '--api', apiBase, '--optional', '--report'], {
      cwd: launcher.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    children.add(child);
    child.once('exit', () => {
      children.delete(child);
    });

    return new Promise<AgentRedetectResult>((resolve, reject) => {
      let settled = false;
      let sawDetected = false;
      let sawTargets = false;
      let detected: DriverType[] = [];
      const expectedTargets = new Map<
        string,
        { key: string; kind: 'existing' | 'register'; driver: DriverType; name: string; agentId?: string }
      >();
      const resolvedKeys = new Set<string>();
      const reconnected: AgentRedetectInstanceRef[] = [];
      const created: AgentRedetectInstanceRef[] = [];
      const alreadyRunningInstances: AgentRedetectInstanceRef[] = [];
      const failedInstances: AgentRedetectInstanceFailure[] = [];

      const startedDrivers: DriverType[] = [];
      const alreadyRunningDrivers: DriverType[] = [];
      const failedDrivers: AgentRedetectFailure[] = [];
      const resolvedDrivers = new Set<DriverType>();
      let stdoutBuffer = '';

      const pushUniqueDriver = (list: DriverType[], driver: DriverType) => {
        if (!list.includes(driver)) list.push(driver);
      };

      const toInstanceRef = (evt: {
        driver: DriverType;
        name?: string;
        agentId?: string;
      }): AgentRedetectInstanceRef => ({
        driver: evt.driver,
        name: evt.name ?? driverLabels[evt.driver],
        ...(evt.agentId ? { agentId: evt.agentId } : {}),
      });

      const buildResult = (): AgentRedetectResult => {
        const pendingInstances: AgentRedetectInstanceRef[] = [];
        for (const [key, target] of expectedTargets) {
          if (!resolvedKeys.has(key)) {
            pendingInstances.push({
              driver: target.driver,
              name: target.name,
              ...(target.agentId ? { agentId: target.agentId } : {}),
            });
          }
        }
        const pendingDrivers = sawTargets
          ? [...new Set(pendingInstances.map(p => p.driver))]
          : detected.filter(d => !resolvedDrivers.has(d));

        return {
          detected: [...detected],
          started: [...startedDrivers],
          alreadyRunning: [...alreadyRunningDrivers],
          pending: pendingDrivers,
          failed: [...failedDrivers],
          instances: {
            reconnected: [...reconnected],
            created: [...created],
            alreadyRunning: [...alreadyRunningInstances],
            pending: pendingInstances,
            failed: [...failedInstances],
          },
        };
      };

      const detachAndDrain = () => {
        clearTimeout(timer);
        child.stdout.off('data', onStdout);
        child.off('error', onError);
        child.off('close', onClose);
        if (stdoutBuffer && !stdoutBuffer.startsWith(REDETECT_REPORT_PREFIX)) {
          process.stdout.write(stdoutBuffer);
        }
        stdoutBuffer = '';
        child.stdout.pipe(process.stdout);
      };

      const finish = (result: AgentRedetectResult) => {
        if (settled) return;
        settled = true;
        detachAndDrain();
        resolve(result);
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        detachAndDrain();
        reject(err);
      };

      const maybeFinish = () => {
        if (!sawDetected) return;
        if (sawTargets) {
          if (expectedTargets.size === 0 || [...expectedTargets.keys()].every(k => resolvedKeys.has(k))) {
            finish(buildResult());
          }
          return;
        }
        if (detected.every(d => resolvedDrivers.has(d))) {
          finish(buildResult());
        }
      };

      const handleLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        const evt = parseRedetectEventLine(line);
        if (!evt) {
          process.stdout.write(`${rawLine}\n`);
          return;
        }
        if (evt.event === 'detected') {
          sawDetected = true;
          detected = evt.drivers;
        } else if (evt.event === 'targets') {
          sawTargets = true;
          expectedTargets.clear();
          for (const t of evt.targets) {
            expectedTargets.set(t.key, t);
          }
        } else if (evt.event === 'started') {
          const key = evt.key ?? `driver:${evt.driver}`;
          if (!resolvedKeys.has(key)) {
            resolvedKeys.add(key);
            resolvedDrivers.add(evt.driver);
            pushUniqueDriver(startedDrivers, evt.driver);
            const ref = toInstanceRef(evt);
            if (evt.kind === 'register') {
              created.push(ref);
            } else {
              reconnected.push(ref);
            }
          }
        } else if (evt.event === 'already_running') {
          const key = evt.key ?? `driver:${evt.driver}`;
          if (!resolvedKeys.has(key)) {
            resolvedKeys.add(key);
            resolvedDrivers.add(evt.driver);
            pushUniqueDriver(alreadyRunningDrivers, evt.driver);
            alreadyRunningInstances.push(toInstanceRef(evt));
          }
        } else if (evt.event === 'failed') {
          const key = evt.key ?? `driver:${evt.driver}`;
          if (!resolvedKeys.has(key)) {
            resolvedKeys.add(key);
            resolvedDrivers.add(evt.driver);
            if (!failedDrivers.some(f => f.driver === evt.driver && f.message === evt.message)) {
              failedDrivers.push({ driver: evt.driver, message: evt.message });
            }
            failedInstances.push({ ...toInstanceRef(evt), message: evt.message });
          }
        }
        maybeFinish();
      };

      const onStdout = (chunk: Buffer | string) => {
        stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        let newlineIdx = stdoutBuffer.indexOf('\n');
        while (newlineIdx >= 0 && !settled) {
          const line = stdoutBuffer.slice(0, newlineIdx);
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          handleLine(line);
          newlineIdx = stdoutBuffer.indexOf('\n');
        }
      };

      const onError = () => {
        fail(new HttpError(500, 'Failed to launch local agent detector process'));
      };

      const onClose = (code: number | null) => {
        if (stdoutBuffer) {
          const trailing = stdoutBuffer;
          stdoutBuffer = '';
          handleLine(trailing);
          if (settled) return;
        }
        if (sawDetected) {
          finish(buildResult());
          return;
        }
        if ((code ?? 1) !== 0) {
          fail(new HttpError(500, 'Failed to redetect local agents. Check terminal logs for details.'));
          return;
        }
        finish(buildResult());
      };

      const timer = setTimeout(() => {
        finish(buildResult());
      }, timeoutMs);

      child.stderr.pipe(process.stderr);
      child.stdout.on('data', onStdout);
      child.once('error', onError);
      child.once('close', onClose);
    });
  }

  async function probeInstalledDrivers(): Promise<DriverType[]> {
    const launcher = resolveAgentMultiLauncher();
    if (!launcher) {
      throw new HttpError(500, 'Local agent launcher not found.');
    }
    try {
      const { stdout } = await execFileAsync(launcher.command, [...launcher.args, '--detect'], {
        cwd: launcher.cwd,
        env: process.env,
        timeout: Math.min(options.timeoutMs ?? DEFAULT_REDETECT_TIMEOUT_MS, 8_000),
        windowsHide: true,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const evt = parseRedetectEventLine(line);
        if (evt?.event === 'detected') {
          cachedDrivers = [...evt.drivers];
          return [...evt.drivers];
        }
      }
      cachedDrivers = [];
      return [];
    } catch {
      throw new HttpError(500, 'Failed to detect installed local CLI drivers');
    }
  }

  async function detectDrivers(opts?: { refresh?: boolean }): Promise<DriverType[]> {
    if (!opts?.refresh && cachedDrivers !== null) {
      return [...cachedDrivers];
    }
    if (!driversInFlight) {
      driversInFlight = probeInstalledDrivers().finally(() => {
        driversInFlight = null;
      });
    }
    return driversInFlight;
  }

  async function probeDriverModels(driver: DriverType): Promise<AgentDriverModelsResponse> {
    const launcher = resolveAgentMultiLauncher();
    if (!launcher) {
      return {
        driver,
        supported: false,
        models: [],
        error: 'Local agent launcher not found.',
      };
    }
    try {
      const { stdout } = await execFileAsync(launcher.command, [...launcher.args, '--list-models', driver], {
        cwd: launcher.cwd,
        env: process.env,
        timeout: Math.min(options.timeoutMs ?? DEFAULT_REDETECT_TIMEOUT_MS, 10_000),
        windowsHide: true,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const parsed = parseDriverModelsLine(line);
        if (parsed) {
          if (!parsed.error) {
            modelsCache.set(driver, parsed);
          }
          return parsed;
        }
      }
      const fallback: AgentDriverModelsResponse = { driver, supported: false, models: [] };
      modelsCache.set(driver, fallback);
      return fallback;
    } catch {
      return {
        driver,
        supported: true,
        models: [],
        error: 'Failed to probe available models from local CLI',
      };
    }
  }

  async function listDriverModels(
    driver: DriverType,
    opts?: { refresh?: boolean },
  ): Promise<AgentDriverModelsResponse> {
    if (!opts?.refresh) {
      const cached = modelsCache.get(driver);
      if (cached) return cached;
      const pending = modelsInFlight.get(driver);
      if (pending) return pending;
    }
    const promise = probeDriverModels(driver).finally(() => {
      if (modelsInFlight.get(driver) === promise) {
        modelsInFlight.delete(driver);
      }
    });
    modelsInFlight.set(driver, promise);
    return promise;
  }

  function warmDriverModels(drivers: readonly DriverType[]) {
    if (closed) return;
    for (const driver of drivers) {
      if (!modelsCache.has(driver) && !modelsInFlight.has(driver)) {
        void listDriverModels(driver).catch(() => {});
      }
    }
  }

  return {
    detectDrivers,
    listDriverModels,
    warmup() {
      if (closed) return;
      void detectDrivers()
        .then(drivers => {
          warmDriverModels(drivers);
        })
        .catch(() => {});
    },
    async launchCredential(credentialFile: string): Promise<{ started: boolean; message?: string }> {
      const launcher = resolveAgentMultiLauncher();
      if (!launcher) {
        return {
          started: false,
          message: 'Local agent launcher not found. Run `pnpm start:agents` in your terminal to connect.',
        };
      }
      const child = spawn(
        launcher.command,
        [...launcher.args, '--api', options.getApiBase(), '--credential', credentialFile],
        {
          cwd: launcher.cwd,
          env: process.env,
          stdio: 'inherit',
          windowsHide: true,
        },
      );
      children.add(child);
      child.once('exit', () => children.delete(child));
      child.once('error', () => children.delete(child));
      return { started: true };
    },
    redetect(): Promise<AgentRedetectResult> {
      if (!inFlight) {
        inFlight = runRedetect()
          .then(result => {
            cachedDrivers = [...result.detected];
            warmDriverModels(result.detected);
            return result;
          })
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },
    close() {
      closed = true;
      for (const child of children) {
        if (!child.killed) child.kill('SIGTERM');
      }
      children.clear();
    },
  };
}
