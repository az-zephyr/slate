import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { AgentConfig, AgentLoginProgress, AgentPresenceAck } from '@slate/contracts';
import { type BoardApi, isCredentialInvalidError } from './api.js';
import type { CliDriver } from './drivers/index.js';

type PendingLogin = NonNullable<AgentPresenceAck['pendingLoginRequest']>;

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

export class AgentPresenceReporter {
  readonly adapterInstanceId = randomUUID();
  private readonly hostLabel = hostname();
  private sseConnected = false;
  private stopping = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private reporting?: Promise<void>;
  private activeLogin?: { id: string; controller: AbortController; done: Promise<void> };
  private handled = new Set<string>();
  private dirty = false;
  private forceAuthCheck = false;

  constructor(
    private readonly api: Pick<BoardApi, 'presence' | 'loginProgress'>,
    private readonly driver: CliDriver,
    private readonly loop: {
      state: { cursor: string };
      readonly busy: boolean;
      loginBlocked: boolean;
      onIdle?: () => void;
    },
    private readonly log: (msg: string) => void = () => {},
    private readonly onCredentialInvalid?: () => void,
    private readonly onProfileSync?: (profile: { name?: string; config?: AgentConfig }) => void,
  ) {}

  async start() {
    this.timer = setInterval(() => {
      void this.report();
    }, 10_000);
    await this.report();
  }

  connectionChanged = (sseConnected: boolean) => {
    if (this.sseConnected === sseConnected) return;
    this.sseConnected = sseConnected;
    void this.report();
  };

  command = () => {
    void this.report({ forceAuthCheck: true });
  };

  syncProfile = () => {
    void this.report();
  };

  report(options?: { forceAuthCheck?: boolean }): Promise<void> {
    if (this.stopping.signal.aborted) return Promise.resolve();
    if (options?.forceAuthCheck) this.forceAuthCheck = true;
    this.dirty = true;
    if (this.reporting) return this.reporting;
    this.reporting = (async () => {
      while (this.dirty && !this.stopping.signal.aborted) {
        this.dirty = false;
        const force = this.forceAuthCheck;
        this.forceAuthCheck = false;
        try {
          const auth = await this.driver.checkAuth(this.stopping.signal, force ? { force: true } : undefined);
          if (this.stopping.signal.aborted) break;
          const ack = await this.api.presence({
            adapterInstanceId: this.adapterInstanceId,
            hostLabel: this.hostLabel,
            sseConnected: this.sseConnected,
            lastEventCursor: this.loop.state.cursor,
            driver: this.driver.type,
            authMode: this.driver.authMode,
            loginState: auth.loginState,
            ...(auth.loginMessage ? { loginMessage: auth.loginMessage } : {}),
          });
          if (!this.stopping.signal.aborted) {
            if (ack.agentName !== undefined || ack.agentConfig !== undefined) {
              this.onProfileSync?.({
                ...(ack.agentName !== undefined ? { name: ack.agentName } : {}),
                ...(ack.agentConfig !== undefined ? { config: ack.agentConfig } : {}),
              });
            }
            this.acceptLogin(ack.pendingLoginRequest);
          }
        } catch (err) {
          if (isCredentialInvalidError(err)) {
            this.onCredentialInvalid?.();
            break;
          }
          if (!this.stopping.signal.aborted) this.log('心跳上报暂不可用，下一周期重试');
        }
      }
    })().finally(() => {
      this.reporting = undefined;
    });
    return this.reporting;
  }

  private acceptLogin(req: PendingLogin | null) {
    if (
      this.activeLogin &&
      (!req || req.id !== this.activeLogin.id || !['pending', 'starting', 'waiting_user'].includes(req.status))
    ) {
      this.activeLogin.controller.abort();
    }
    if (req?.status !== 'pending' || this.activeLogin || this.handled.has(req.id)) return;
    if (!this.driver.startDeviceLogin || !this.driver.parseDeviceOutput) return;

    const controller = new AbortController();
    this.handled.add(req.id);
    this.loop.loginBlocked = true;
    const done = this.runDeviceLogin(req, AbortSignal.any([controller.signal, this.stopping.signal]))
      .catch(() => {
        if (!this.stopping.signal.aborted) this.log('设备登录未完成');
      })
      .finally(() => {
        this.activeLogin = undefined;
        this.loop.loginBlocked = false;
        if (!this.stopping.signal.aborted) {
          this.loop.onIdle?.();
          void this.report({ forceAuthCheck: true });
        }
      });
    this.activeLogin = { id: req.id, controller, done };
  }

  private async runDeviceLogin(req: PendingLogin, signal: AbortSignal) {
    const timeout = new AbortController();
    const progressError = new AbortController();
    const parsedExpires = new Date(req.expiresAt).getTime();
    const deadline = Number.isFinite(parsedExpires)
      ? Math.min(Date.now() + 16 * 60_000, parsedExpires)
      : Date.now() + 16 * 60_000;
    const timer = setTimeout(() => timeout.abort(), Math.max(0, deadline - Date.now()));
    const stopped = AbortSignal.any([signal, timeout.signal, progressError.signal]);
    const progress = (body: AgentLoginProgress) => this.api.loginProgress(req.id, body);
    let output = '';
    let waiting: Promise<void> | undefined;
    let waitingReported = false;
    try {
      await progress({
        status: 'starting',
        message: this.loop.busy ? '等待当前任务结束后启动登录' : '正在本机启动设备授权登录',
      });
      while (this.loop.busy && !stopped.aborted) await delay(250, stopped);
      if (stopped.aborted) {
        if (timeout.signal.aborted && !signal.aborted) {
          await progress({
            status: 'expired',
            message: '设备登录已超时，请重试',
          });
        }
        return;
      }
      const result = await this.driver.startDeviceLogin!(stopped, chunk => {
        if (waiting || stopped.aborted) return;
        output = (output + chunk).slice(-16_384);
        const parsed = this.driver.parseDeviceOutput!(output);
        if (parsed) {
          output = '';
          waiting = progress({
            status: 'waiting_user',
            ...parsed,
            expiresAt: new Date(Math.min(Date.now() + 15 * 60_000, deadline)).toISOString(),
            message: '请在官方页面输入验证码完成登录',
          })
            .then(() => {
              waitingReported = true;
            })
            .catch(() => {
              progressError.abort();
            });
        }
      });
      await waiting;
      if (signal.aborted) return;
      if (timeout.signal.aborted) {
        await progress({
          status: 'expired',
          message: '设备登录已超时，请重试',
        });
        return;
      }
      if (!waitingReported || result.code !== 0) {
        await progress({
          status: 'failed',
          message: '设备登录未完成，请重试',
        });
        return;
      }
      const auth = await this.driver.checkAuth(this.stopping.signal, { force: true });
      if (signal.aborted) return;
      const ok = auth.loginState === 'logged_in';
      await progress({
        status: ok ? 'succeeded' : 'failed',
        message: ok ? '本机已确认登录成功' : '设备登录未完成，请重试',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async stop() {
    clearInterval(this.timer);
    this.stopping.abort();
    this.activeLogin?.controller.abort();
    await Promise.allSettled([this.reporting, this.activeLogin?.done]);
  }
}
