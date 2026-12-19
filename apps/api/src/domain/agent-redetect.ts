import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AgentRedetectFailure,
  type AgentRedetectResult,
  type DriverType,
  driverTypeSchema,
} from '@slate/contracts';
import { z } from 'zod';
import { repositoryRoot } from '../config.js';
import { HttpError } from '../http/errors.js';

export const REDETECT_REPORT_PREFIX = 'SLATE_REDETECT:';
const DEFAULT_REDETECT_TIMEOUT_MS = 12_000;

export interface AgentMultiLauncher {
  command: string;
  args: string[];
  cwd: string;
}

const redetectEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('detected'), drivers: z.array(driverTypeSchema) }),
  z.object({ event: z.literal('started'), driver: driverTypeSchema }),
  z.object({ event: z.literal('already_running'), driver: driverTypeSchema }),
  z.object({ event: z.literal('failed'), driver: driverTypeSchema, message: z.string() }),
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
  let inFlight: Promise<AgentRedetectResult> | null = null;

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
      let detected: DriverType[] = [];
      const started: DriverType[] = [];
      const alreadyRunning: DriverType[] = [];
      const failed: AgentRedetectFailure[] = [];
      const resolvedDrivers = new Set<DriverType>();
      let stdoutBuffer = '';

      const buildResult = (): AgentRedetectResult => ({
        detected: [...detected],
        started: [...started],
        alreadyRunning: [...alreadyRunning],
        pending: detected.filter(d => !resolvedDrivers.has(d)),
        failed: [...failed],
      });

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
        } else if (evt.event === 'started' && !resolvedDrivers.has(evt.driver)) {
          resolvedDrivers.add(evt.driver);
          started.push(evt.driver);
        } else if (evt.event === 'already_running' && !resolvedDrivers.has(evt.driver)) {
          resolvedDrivers.add(evt.driver);
          alreadyRunning.push(evt.driver);
        } else if (evt.event === 'failed' && !resolvedDrivers.has(evt.driver)) {
          resolvedDrivers.add(evt.driver);
          failed.push({ driver: evt.driver, message: evt.message });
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

  return {
    async detectDrivers(): Promise<DriverType[]> {
      const launcher = resolveAgentMultiLauncher();
      if (!launcher) {
        throw new HttpError(500, 'Local agent launcher not found.');
      }
      const timeoutMs = Math.min(options.timeoutMs ?? DEFAULT_REDETECT_TIMEOUT_MS, 8_000);
      const child = spawn(launcher.command, [...launcher.args, '--detect'], {
        cwd: launcher.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      return new Promise<DriverType[]>((resolve, reject) => {
        let settled = false;
        let stdoutBuffer = '';
        let detected: DriverType[] | null = null;

        const finish = (drivers: DriverType[]) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(drivers);
        };

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!child.killed) child.kill('SIGTERM');
          reject(err);
        };

        const handleLine = (rawLine: string) => {
          const evt = parseRedetectEventLine(rawLine.replace(/\r$/, ''));
          if (evt?.event === 'detected') {
            detected = evt.drivers;
          }
        };

        child.stdout.on('data', (chunk: Buffer | string) => {
          stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          let newlineIdx = stdoutBuffer.indexOf('\n');
          while (newlineIdx >= 0) {
            handleLine(stdoutBuffer.slice(0, newlineIdx));
            stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
            newlineIdx = stdoutBuffer.indexOf('\n');
          }
        });

        child.once('error', () => fail(new HttpError(500, 'Failed to launch local driver detector')));
        child.once('close', code => {
          if (stdoutBuffer) {
            handleLine(stdoutBuffer);
            stdoutBuffer = '';
          }
          if (detected !== null) {
            finish(detected);
            return;
          }
          if ((code ?? 1) !== 0) {
            fail(new HttpError(500, 'Failed to detect installed local CLI drivers'));
            return;
          }
          finish([]);
        });

        const timer = setTimeout(() => {
          fail(new HttpError(500, 'Timed out detecting installed local CLI drivers'));
        }, timeoutMs);
      });
    },
    async launchCredential(credentialFile: string): Promise<{ started: boolean; message?: string }> {
      const launcher = resolveAgentMultiLauncher();
      if (!launcher) {
        return {
          started: false,
          message: 'Local agent launcher not found. Run `pnpm start:agents` in your terminal to connect.',
        };
      }
      const apiBase = options.getApiBase();
      const timeoutMs = options.timeoutMs ?? DEFAULT_REDETECT_TIMEOUT_MS;
      const child = spawn(
        launcher.command,
        [...launcher.args, '--api', apiBase, '--credential', credentialFile, '--report'],
        {
          cwd: launcher.cwd,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      children.add(child);
      child.once('exit', () => {
        children.delete(child);
      });

      return new Promise<{ started: boolean; message?: string }>(resolve => {
        let settled = false;
        let stdoutBuffer = '';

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

        const finish = (result: { started: boolean; message?: string }) => {
          if (settled) return;
          settled = true;
          detachAndDrain();
          resolve(result);
        };

        const handleLine = (rawLine: string) => {
          const line = rawLine.replace(/\r$/, '');
          const evt = parseRedetectEventLine(line);
          if (!evt) {
            process.stdout.write(`${rawLine}\n`);
            return;
          }
          if (evt.event === 'started' || evt.event === 'already_running') {
            finish({ started: true });
          } else if (evt.event === 'failed') {
            finish({ started: false, message: evt.message });
          }
        };

        const onStdout = (chunk: Buffer | string) => {
          stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          let newlineIdx = stdoutBuffer.indexOf('\n');
          while (newlineIdx >= 0 && !settled) {
            handleLine(stdoutBuffer.slice(0, newlineIdx));
            stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
            newlineIdx = stdoutBuffer.indexOf('\n');
          }
        };

        const onError = () => {
          finish({ started: false, message: 'Failed to launch local agent connector process' });
        };

        const onClose = () => {
          if (stdoutBuffer) {
            const trailing = stdoutBuffer;
            stdoutBuffer = '';
            handleLine(trailing);
            if (settled) return;
          }
          finish({ started: false, message: 'Agent process exited before connecting' });
        };

        const timer = setTimeout(() => {
          finish({ started: false, message: 'Agent process is still starting in the background' });
        }, timeoutMs);

        child.stderr.pipe(process.stderr);
        child.stdout.on('data', onStdout);
        child.once('error', onError);
        child.once('close', onClose);
      });
    },
    redetect(): Promise<AgentRedetectResult> {
      if (!inFlight) {
        inFlight = runRedetect().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
    close() {
      for (const child of children) {
        if (!child.killed) child.kill('SIGTERM');
      }
      children.clear();
    },
  };
}
