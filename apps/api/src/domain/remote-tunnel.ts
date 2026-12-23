import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, delimiter, dirname, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { install as installCloudflared, Tunnel, use as useCloudflaredBin } from 'cloudflared';
import type { FastifyBaseLogger } from 'fastify';

const execFileAsync = promisify(execFile);

export type RemoteTunnelState = 'stopped' | 'starting' | 'running' | 'error';

export interface RemoteTunnelStatus {
  status: RemoteTunnelState;
  publicUrl: string | null;
  accessToken: string | null;
  error: string | null;
  startedAt: string | null;
}

export interface TunnelHandle {
  url: Promise<string>;
  stop: () => void;
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
}

export type TunnelStarter = (targetUrl: string) => Promise<TunnelHandle>;
export type TunnelProber = (publicUrl: string, signal: AbortSignal) => Promise<boolean>;

const START_TIMEOUT_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 20_000;
const PROBE_INTERVAL_MS = 2_000;
const PROBE_REQUEST_TIMEOUT_MS = 5_000;
const MAX_TUNNEL_ATTEMPTS = 3;
const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function defaultProbeTunnelUrl(publicUrl: string, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(`${publicUrl}/v1/auth/status`, {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_REQUEST_TIMEOUT_MS)]),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForTunnelReachable(
  publicUrl: string,
  probeUrl: TunnelProber,
  timeoutMs: number,
  intervalMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!signal.aborted) {
    if (await probeUrl(publicUrl, signal)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal.aborted) return false;
    await sleep(Math.min(intervalMs, remaining), signal);
  }
  return false;
}

function defaultBinaryPath(localDir: string): string {
  const filename = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  return join(localDir, 'bin', filename);
}

export function findCloudflaredInPath(pathEnv: string): string | null {
  const name = 'cloudflared';
  const candidates = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    // pnpm injects the package shim, which downloads on first run inside the 45s URL timeout.
    const directory = normalize(dir);
    if (basename(directory) === '.bin' && basename(dirname(directory)) === 'node_modules') continue;
    for (const candidate of candidates) {
      const full = join(dir, candidate);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function resolveReleaseAsset(): { url: string; isTgz: boolean } | null {
  if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null;
    if (!arch) return null;
    return { url: `${RELEASE_BASE}/cloudflared-darwin-${arch}.tgz`, isTgz: true };
  }
  if (process.platform === 'linux') {
    const archMap: Record<string, string> = { arm64: 'arm64', x64: 'amd64', arm: 'arm', ia32: '386' };
    const arch = archMap[process.arch];
    if (!arch) return null;
    return { url: `${RELEASE_BASE}/cloudflared-linux-${arch}`, isTgz: false };
  }
  if (process.platform === 'win32') {
    const arch = process.arch === 'x64' || process.arch === 'arm64' ? 'amd64' : process.arch === 'ia32' ? '386' : null;
    if (!arch) return null;
    return { url: `${RELEASE_BASE}/cloudflared-windows-${arch}.exe`, isTgz: false };
  }
  return null;
}

async function downloadWithCurl(targetBin: string, log: FastifyBaseLogger): Promise<boolean> {
  const asset = resolveReleaseAsset();
  if (!asset) return false;
  const dir = dirname(targetBin);
  mkdirSync(dir, { recursive: true });
  const tmpFile = join(dir, `.cloudflared-${randomBytes(4).toString('hex')}${asset.isTgz ? '.tgz' : '.tmp'}`);
  try {
    log.info('Downloading cloudflared via curl');
    await execFileAsync('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '15', '-o', tmpFile, asset.url], {
      timeout: DOWNLOAD_TIMEOUT_MS,
      windowsHide: true,
    });
    if (asset.isTgz) {
      await execFileAsync('tar', ['-xzf', tmpFile, '-C', dir, 'cloudflared'], {
        timeout: 30_000,
        windowsHide: true,
      });
    } else {
      renameSync(tmpFile, targetBin);
    }
    if (process.platform !== 'win32') {
      chmodSync(targetBin, 0o755);
    }
    return existsSync(targetBin);
  } catch (err) {
    log.warn({ code: (err as NodeJS.ErrnoException).code }, 'cloudflared download or extraction failed');
    return false;
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

async function ensureCloudflaredBinary(localDir: string, log: FastifyBaseLogger): Promise<string> {
  const configured = process.env.CLOUDFLARED_BIN?.trim();
  if (configured && existsSync(configured)) return configured;

  const fromPath = findCloudflaredInPath(process.env.PATH ?? '');
  if (fromPath) return fromPath;

  const targetBin = configured || defaultBinaryPath(localDir);
  if (existsSync(targetBin)) return targetBin;

  if (await downloadWithCurl(targetBin, log)) {
    return targetBin;
  }

  try {
    mkdirSync(dirname(targetBin), { recursive: true });
    log.info('Downloading cloudflared via package installer');
    await installCloudflared(targetBin);
    return targetBin;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `无法自动下载 cloudflared 组件（${detail}）。请检查网络/代理连接，或手动安装 cloudflared（macOS 可执行 brew install cloudflared）后重试。`,
    );
  }
}

async function defaultStartQuickTunnel(
  targetUrl: string,
  localDir: string,
  log: FastifyBaseLogger,
): Promise<TunnelHandle> {
  const targetBin = await ensureCloudflaredBinary(localDir, log);
  useCloudflaredBin(targetBin);

  log.info({ binary: targetBin }, 'Starting cloudflared and waiting for a public URL');
  const tunnel = Tunnel.quick(targetUrl);
  // Only report known diagnostics. Raw output can contain credentials and public URLs.
  tunnel.on('stderr', output => {
    const reason = output.match(
      /i\/o timeout|no such host|connection refused|TLS handshake timeout|context deadline exceeded|network is unreachable/i,
    );
    if (reason) log.warn({ reason: reason[0] }, 'cloudflared network error');
  });
  const url = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('cloudflared 已启动，但 45 秒内未收到 Cloudflare 临时地址，请检查网络连接后重试'));
    }, START_TIMEOUT_MS);

    tunnel.once('url', resolvedUrl => {
      clearTimeout(timer);
      resolve(resolvedUrl.trim().replace(/\/+$/, ''));
    });
    tunnel.once('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    tunnel.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`cloudflared 意外退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`));
    });
  });

  return {
    url,
    stop: () => {
      tunnel.stop();
    },
    onExit: listener => {
      tunnel.once('exit', listener);
    },
  };
}

export class RemoteTunnelManager {
  private status: RemoteTunnelState = 'stopped';
  private publicUrl: string | null = null;
  private generatedToken: string | null = null;
  private error: string | null = null;
  private startedAt: string | null = null;
  private activeHandle: TunnelHandle | null = null;
  private startPromise: Promise<RemoteTunnelStatus> | null = null;
  private startAbort: AbortController | null = null;

  constructor(
    private readonly options: {
      getTargetUrl: () => string;
      localDir: string;
      log: FastifyBaseLogger;
      startTunnel?: TunnelStarter;
      probeUrl?: TunnelProber;
      probeTimeoutMs?: number;
      probeIntervalMs?: number;
      maxAttempts?: number;
    },
  ) {}

  getStatus(): RemoteTunnelStatus {
    return {
      status: this.status,
      publicUrl: this.publicUrl,
      accessToken: this.status === 'running' ? this.generatedToken : null,
      error: this.error,
      startedAt: this.startedAt,
    };
  }

  getAuthOverlay(): { publicOrigin: string | null; accessToken: string | null } {
    if (this.status !== 'running' || !this.publicUrl) {
      return { publicOrigin: null, accessToken: null };
    }
    try {
      return {
        publicOrigin: new URL(this.publicUrl).origin,
        accessToken: this.generatedToken,
      };
    } catch {
      return { publicOrigin: null, accessToken: this.generatedToken };
    }
  }

  async start(): Promise<RemoteTunnelStatus> {
    if (this.status === 'running') return this.getStatus();
    if (this.startPromise) return this.startPromise;

    this.status = 'starting';
    this.error = null;
    this.publicUrl = null;
    this.startedAt = null;

    const { log } = this.options;
    const startTime = Date.now();
    const abortController = new AbortController();
    this.startAbort = abortController;
    log.info('Preparing remote tunnel');

    let stage: 'preparing' | 'waiting-for-url' | 'probing' = 'preparing';
    const run = (async () => {
      try {
        const targetUrl = this.options.getTargetUrl();
        const starter =
          this.options.startTunnel ?? ((url: string) => defaultStartQuickTunnel(url, this.options.localDir, log));
        const probeUrl: TunnelProber =
          this.options.probeUrl ?? (this.options.startTunnel ? async () => true : defaultProbeTunnelUrl);
        const probeTimeoutMs = this.options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
        const probeIntervalMs = this.options.probeIntervalMs ?? PROBE_INTERVAL_MS;
        const maxAttempts = Math.max(1, this.options.maxAttempts ?? MAX_TUNNEL_ATTEMPTS);

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (abortController.signal.aborted) return this.getStatus();

          stage = 'preparing';
          const handle = await starter(targetUrl);
          if (abortController.signal.aborted) {
            handle.stop();
            return this.getStatus();
          }
          this.activeHandle = handle;

          let exitedDuringStart = false;
          const attemptAbort = new AbortController();
          const onStartAbort = () => attemptAbort.abort();
          abortController.signal.addEventListener('abort', onStartAbort, { once: true });
          handle.onExit((code, signal) => {
            exitedDuringStart = true;
            attemptAbort.abort();
            if (this.activeHandle !== handle || this.status !== 'running') return;
            log.warn({ code, signal }, 'Remote tunnel exited unexpectedly');
            this.activeHandle = null;
            this.status = 'stopped';
            this.publicUrl = null;
            this.generatedToken = null;
            this.startedAt = null;
          });

          try {
            stage = 'waiting-for-url';
            const resolvedUrl = await handle.url;
            if (abortController.signal.aborted || this.activeHandle !== handle) {
              handle.stop();
              return this.getStatus();
            }

            stage = 'probing';
            log.info({ attempt, maxAttempts }, 'Probing remote tunnel reachability');
            const reachable = await waitForTunnelReachable(
              resolvedUrl,
              probeUrl,
              probeTimeoutMs,
              probeIntervalMs,
              attemptAbort.signal,
            );
            if (abortController.signal.aborted || this.activeHandle !== handle) {
              handle.stop();
              return this.getStatus();
            }

            if (reachable) {
              this.publicUrl = resolvedUrl;
              this.generatedToken = randomBytes(12).toString('base64url');
              this.status = 'running';
              this.startedAt = new Date().toISOString();
              this.error = null;
              log.info({ elapsedMs: Date.now() - startTime, attempt }, 'Remote tunnel ready');
              return this.getStatus();
            }
          } finally {
            abortController.signal.removeEventListener('abort', onStartAbort);
          }

          handle.stop();
          if (this.activeHandle === handle) {
            this.activeHandle = null;
          }
          if (attempt < maxAttempts) {
            log.warn(
              { attempt, maxAttempts, exited: exitedDuringStart, elapsedMs: Date.now() - startTime },
              'Remote tunnel unreachable; retrying with a fresh tunnel',
            );
          }
        }

        throw new Error(
          `Cloudflare 临时域名连续 ${maxAttempts} 次均无法从公网访问（DNS 未生效或网络受限），请检查网络/代理后重试`,
        );
      } catch (err) {
        log.error(
          {
            stage,
            elapsedMs: Date.now() - startTime,
            reason:
              err instanceof Error && err.message.startsWith('cloudflared ')
                ? err.message
                : stage === 'probing'
                  ? 'unreachable'
                  : ((err as NodeJS.ErrnoException | null)?.code ?? 'unknown'),
          },
          'Remote tunnel failed',
        );
        this.activeHandle?.stop();
        this.activeHandle = null;
        this.status = 'error';
        this.publicUrl = null;
        this.generatedToken = null;
        this.startedAt = null;
        this.error = err instanceof Error ? err.message : '启动临时隧道失败';
        return this.getStatus();
      } finally {
        if (this.startAbort === abortController) {
          this.startAbort = null;
        }
        this.startPromise = null;
      }
    })();

    this.startPromise = run;
    return run;
  }

  stop(): RemoteTunnelStatus {
    this.startAbort?.abort();
    this.startAbort = null;
    const handle = this.activeHandle;
    this.activeHandle = null;
    this.status = 'stopped';
    this.publicUrl = null;
    this.generatedToken = null;
    this.error = null;
    this.startedAt = null;
    try {
      if (handle) this.options.log.info('Stopping remote tunnel');
      handle?.stop();
    } catch {
      /* ignore stop errors */
    }
    return this.getStatus();
  }
}
