import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { AgentLoginProgress, AgentPresenceAck } from '@slate/contracts';
import type { BoardApi } from './api.js';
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
  ) {}

  async start() {
    this.timer = setInterval(() => {
      void this.report();
    }, 10_000);
    await this.report();
  }

  connectionChanged = (sseConnected: boolean) => {
    this.sseConnected = sseConnected;
    void this.report();
  };

  command = () => {
    void this.report();
  };

  report(): Promise<void> {
    if (this.stopping.signal.aborted) return Promise.resolve();
    this.dirty = true;
    if (this.reporting) return this.reporting;
    this.reporting = (async () => {
      while (this.dirty && !this.stopping.signal.aborted) {
        this.dirty = false;
        try {
          const auth = await this.driver.checkAuth(this.stopping.signal);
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
          if (!this.stopping.signal.aborted) this.acceptLogin(ack.pendingLoginRequest);
        } catch {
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
    if (!req || req.status !== 'pending' || this.activeLogin || this.handled.has(req.id)) return;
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
        this.loop.onIdle?.();
        void this.report();
      });
    this.activeLogin = { id: req.id, controller, done };
  }

  private async runDeviceLogin(req: PendingLogin, signal: AbortSignal) {
    const timeout = new AbortController();
    const deadline = Math.min(Date.now() + 16 * 60_000, new Date(req.expiresAt).getTime());
    const timer = setTimeout(() => timeout.abort(), Math.max(0, deadline - Date.now()));
    const stopped = AbortSignal.any([signal, timeout.signal]);
    const progress = (body: AgentLoginProgress) => this.api.loginProgress(req.id, body);
    let output = '';
    let waiting: Promise<unknown> | undefined;
    try {
      await progress({
        status: 'starting',
        message: this.loop.busy ? '等待当前任务结束后启动登录' : '正在本机启动设备授权登录',
      });
      while (this.loop.busy && !stopped.aborted) await delay(250, stopped);
      if (stopped.aborted) return;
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
          }).catch(() => timeout.abort());
        }
      });
      await waiting;
      const auth = await this.driver.checkAuth(this.stopping.signal);
      if (!signal.aborted) {
        const ok = result.code === 0 && auth.loginState === 'logged_in' && Boolean(waiting);
        await progress({
          status: timeout.signal.aborted ? 'expired' : ok ? 'succeeded' : 'failed',
          message: ok ? '本机已确认登录成功' : '设备登录未完成，请重试',
        });
      }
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
