import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { install as installCloudflared, Tunnel, use as useCloudflaredBin } from 'cloudflared';

export type RemoteTunnelState = 'stopped' | 'starting' | 'running' | 'error';

export interface RemoteTunnelStatus {
  status: RemoteTunnelState;
  publicUrl: string | null;
  accessToken: string | null;
  tokenSource: 'configured' | 'generated' | null;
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

function defaultBinaryPath(localDir: string): string {
  const filename = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  return join(localDir, 'bin', filename);
}

async function defaultStartQuickTunnel(targetUrl: string, localDir: string): Promise<TunnelHandle> {
  const targetBin = process.env.CLOUDFLARED_BIN?.trim() || defaultBinaryPath(localDir);
  if (!existsSync(targetBin)) {
    mkdirSync(dirname(targetBin), { recursive: true });
    await installCloudflared(targetBin);
  }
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
      configuredAccessToken: string | null;
      startTunnel?: TunnelStarter;
    },
  ) {}

  getStatus(): RemoteTunnelStatus {
    const activeToken = this.status === 'running' ? (this.options.configuredAccessToken ?? this.generatedToken) : null;
    const tokenSource =
      this.status === 'running' ? (this.options.configuredAccessToken ? 'configured' : 'generated') : null;
    return {
      status: this.status,
      publicUrl: this.publicUrl,
      accessToken: activeToken,
      tokenSource,
      error: this.error,
      startedAt: this.startedAt,
    };
  }

  getAuthOverlay(): { publicOrigin: string | null; generatedAccessToken: string | null } {
    if (this.status !== 'running' || !this.publicUrl) {
      return { publicOrigin: null, generatedAccessToken: null };
    }
    try {
      return {
        publicOrigin: new URL(this.publicUrl).origin,
        generatedAccessToken: this.generatedToken,
      };
    } catch {
      return { publicOrigin: null, generatedAccessToken: this.generatedToken };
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
        // Guard against stop() called while starting
        if (this.activeHandle !== handle) {
          handle.stop();
          return this.getStatus();
        }

        this.publicUrl = resolvedUrl;
        this.generatedToken = this.options.configuredAccessToken ? null : randomBytes(12).toString('base64url');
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
