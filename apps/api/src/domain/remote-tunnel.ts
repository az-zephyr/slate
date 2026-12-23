import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { install as installCloudflared, Tunnel, use as useCloudflaredBin } from 'cloudflared';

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

const START_TIMEOUT_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';

function defaultBinaryPath(localDir: string): string {
  const filename = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  return join(localDir, 'bin', filename);
}

function findInPath(name: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const candidates = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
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

async function downloadWithCurl(targetBin: string): Promise<boolean> {
  const asset = resolveReleaseAsset();
  if (!asset) return false;
  const dir = dirname(targetBin);
  mkdirSync(dir, { recursive: true });
  const tmpFile = join(dir, `.cloudflared-${randomBytes(4).toString('hex')}${asset.isTgz ? '.tgz' : '.tmp'}`);
  try {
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
  } catch {
    return false;
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

async function ensureCloudflaredBinary(localDir: string): Promise<string> {
  const configured = process.env.CLOUDFLARED_BIN?.trim();
  if (configured && existsSync(configured)) return configured;

  const fromPath = findInPath('cloudflared');
  if (fromPath) return fromPath;

  const targetBin = configured || defaultBinaryPath(localDir);
  if (existsSync(targetBin)) return targetBin;

  if (await downloadWithCurl(targetBin)) {
    return targetBin;
  }

  try {
    mkdirSync(dirname(targetBin), { recursive: true });
    await installCloudflared(targetBin);
    return targetBin;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `无法自动下载 cloudflared 组件（${detail}）。请检查网络/代理连接，或手动安装 cloudflared（macOS 可执行 brew install cloudflared）后重试。`,
    );
  }
}

async function defaultStartQuickTunnel(targetUrl: string, localDir: string): Promise<TunnelHandle> {
  const targetBin = await ensureCloudflaredBinary(localDir);
  useCloudflaredBin(targetBin);

  const tunnel = Tunnel.quick(targetUrl);
  const url = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      tunnel.stop();
      reject(new Error('Cloudflare 临时隧道启动超时，请检查网络连接后重试'));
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

  constructor(
    private readonly options: {
      getTargetUrl: () => string;
      localDir: string;
      startTunnel?: TunnelStarter;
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

    const run = (async () => {
      try {
        const targetUrl = this.options.getTargetUrl();
        const starter =
          this.options.startTunnel ?? ((url: string) => defaultStartQuickTunnel(url, this.options.localDir));
        const handle = await starter(targetUrl);
        this.activeHandle = handle;

        const resolvedUrl = await handle.url;
        if (this.activeHandle !== handle) {
          handle.stop();
          return this.getStatus();
        }

        this.publicUrl = resolvedUrl;
        this.generatedToken = randomBytes(12).toString('base64url');
        this.status = 'running';
        this.startedAt = new Date().toISOString();
        this.error = null;

        handle.onExit(() => {
          if (this.activeHandle !== handle) return;
          this.activeHandle = null;
          this.status = 'stopped';
          this.publicUrl = null;
          this.generatedToken = null;
          this.startedAt = null;
        });

        return this.getStatus();
      } catch (err) {
        this.activeHandle?.stop();
        this.activeHandle = null;
        this.status = 'error';
        this.publicUrl = null;
        this.generatedToken = null;
        this.startedAt = null;
        this.error = err instanceof Error ? err.message : '启动临时隧道失败';
        return this.getStatus();
      } finally {
        this.startPromise = null;
      }
    })();

    this.startPromise = run;
    return run;
  }

  stop(): RemoteTunnelStatus {
    const handle = this.activeHandle;
    this.activeHandle = null;
    this.status = 'stopped';
    this.publicUrl = null;
    this.generatedToken = null;
    this.error = null;
    this.startedAt = null;
    try {
      handle?.stop();
    } catch {
      /* ignore stop errors */
    }
    return this.getStatus();
  }
}
