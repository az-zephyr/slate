import type { AgentLoginProgress, AgentPresenceAck, AgentPresenceReport } from '@slate/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLoginProgressResponse } from '../src/api.js';
import { BoardApiError } from '../src/api.js';
import type { CliDriver } from '../src/drivers/index.js';
import { AgentPresenceReporter } from '../src/presence.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePendingLogin(
  overrides: Partial<NonNullable<AgentPresenceAck['pendingLoginRequest']>> = {},
): NonNullable<AgentPresenceAck['pendingLoginRequest']> {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  return {
    id: 'login-1',
    status: 'pending',
    expiresAt: new Date(now + 60_000).toISOString(),
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

function makeLoginProgressResponse(id: string, body: AgentLoginProgress): AgentLoginProgressResponse {
  const now = new Date().toISOString();
  return {
    id,
    status: body.status,
    expiresAt: body.expiresAt ?? now,
    message: body.message,
    createdAt: now,
    updatedAt: now,
  };
}

function makeDriver(overrides: Partial<CliDriver> = {}): CliDriver {
  return {
    type: 'codex',
    authMode: 'device_flow',
    binaryPath: () => '/usr/local/bin/codex',
    checkAuth: vi.fn(async () => ({ loginState: 'logged_in' as const })),
    run: vi.fn(async () => ({
      driver: 'codex' as const,
      sessionId: null,
      outerExit: 0,
      signal: null,
      completed: true,
      aborted: false,
    })),
    ...overrides,
  };
}

describe('AgentPresenceReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces concurrent heartbeats, reports periodic updates, logs errors, and stops cleanly', async () => {
    const payloads: AgentPresenceReport[] = [];
    const logs: string[] = [];
    const firstPresenceGate = deferred<void>();
    let inFlight = 0;
    let maxConcurrent = 0;
    let callCount = 0;

    const api = {
      presence: vi.fn(async (body: AgentPresenceReport): Promise<AgentPresenceAck> => {
        callCount += 1;
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          if (callCount === 1) await firstPresenceGate.promise;
          if (callCount === 3) throw new Error('temporary 503');
          payloads.push(body);
          return { ok: true, pendingLoginRequest: null };
        } finally {
          inFlight -= 1;
        }
      }),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => makeLoginProgressResponse(id, body)),
    };

    const driver = makeDriver({
      checkAuth: vi.fn(async () => ({ loginState: 'logged_out' as const, loginMessage: '需要登录' })),
    });
    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop, msg => logs.push(msg));

    const startPromise = reporter.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(callCount).toBe(1);

    // Concurrent connectionChanged + command while first report is in-flight must coalesce into a single follow-up
    loop.state.cursor = 'cur-2';
    reporter.connectionChanged(true);
    reporter.command();
    reporter.command();
    expect(callCount).toBe(1);

    firstPresenceGate.resolve();
    await startPromise;
    expect(maxConcurrent).toBe(1);
    expect(payloads).toHaveLength(2);
    expect(payloads[0]).toMatchObject({
      sseConnected: false,
      lastEventCursor: 'cur-1',
      driver: 'codex',
      authMode: 'device_flow',
      loginState: 'logged_out',
      loginMessage: '需要登录',
    });
    expect(payloads[1]).toMatchObject({
      sseConnected: true,
      lastEventCursor: 'cur-2',
    });

    // Periodic 10s heartbeat hits error -> logged without throwing
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logs).toEqual(['心跳上报暂不可用，下一周期重试']);

    // Next 10s heartbeat recovers
    await vi.advanceTimersByTimeAsync(10_000);
    expect(payloads).toHaveLength(3);

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);

    // Post-stop reports are ignored
    await reporter.report();
    expect(payloads).toHaveLength(3);
  });

  it('invokes onCredentialInvalid without retry noise on 401 presence response', async () => {
    const logs: string[] = [];
    let invalidated = 0;
    const api = {
      presence: vi.fn(async () => {
        throw new BoardApiError(401, '看板 API 401: Agent credential is invalid or has been deleted');
      }),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => makeLoginProgressResponse(id, body)),
    };
    const driver = makeDriver();
    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(
      api,
      driver,
      loop,
      msg => logs.push(msg),
      () => {
        invalidated += 1;
      },
    );

    await reporter.report();
    expect(invalidated).toBe(1);
    expect(logs).toEqual([]);
  });

  it('waits for busy loop, streams device login progress, deduplicates request ids, and succeeds', async () => {
    const pendingReq = makePendingLogin({ id: 'login-ok' });
    let activePending: AgentPresenceAck['pendingLoginRequest'] = pendingReq;
    const progressCalls: Array<{ id: string; body: AgentLoginProgress }> = [];
    const deviceLoginStarted = deferred<void>();
    const finishDeviceLogin = deferred<{ code: number | null; signal: NodeJS.Signals | null; output: string }>();

    let authState: 'logged_out' | 'logged_in' = 'logged_out';
    let onIdleCalls = 0;

    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          pendingLoginRequest: activePending,
        }),
      ),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => {
        progressCalls.push({ id, body });
        if (body.status === 'succeeded') activePending = null;
        return makeLoginProgressResponse(id, body);
      }),
    };

    const driver = makeDriver({
      checkAuth: vi.fn(async () => ({ loginState: authState })),
      parseDeviceOutput: vi.fn((text: string) =>
        text.includes('CODE-1234')
          ? { verificationUri: 'https://auth.openai.com/codex/device', userCode: 'CODE-1234' }
          : null,
      ),
      startDeviceLogin: vi.fn(async (_signal, onOutput) => {
        deviceLoginStarted.resolve();
        onOutput('Open https://auth.openai.com/codex/device ');
        onOutput('and enter CODE-1234');
        return finishDeviceLogin.promise;
      }),
    });

    const loop = {
      state: { cursor: 'cur-1' },
      busy: true,
      loginBlocked: false,
      onIdle: () => {
        onIdleCalls += 1;
      },
    };

    const reporter = new AgentPresenceReporter(api, driver, loop);
    await reporter.start();

    expect(loop.loginBlocked).toBe(true);
    expect(progressCalls).toEqual([
      { id: 'login-ok', body: { status: 'starting', message: '等待当前任务结束后启动登录' } },
    ]);
    expect(driver.startDeviceLogin).not.toHaveBeenCalled();

    // Duplicate heartbeat with same pending request must not launch a second flow
    await reporter.report();
    expect(driver.startDeviceLogin).not.toHaveBeenCalled();

    // Once loop becomes idle, device login starts within 250ms and reports waiting_user
    loop.busy = false;
    await vi.advanceTimersByTimeAsync(250);
    await deviceLoginStarted.promise;
    await vi.advanceTimersByTimeAsync(0);

    expect(driver.startDeviceLogin).toHaveBeenCalledTimes(1);
    expect(progressCalls[1]).toMatchObject({
      id: 'login-ok',
      body: {
        status: 'waiting_user',
        verificationUri: 'https://auth.openai.com/codex/device',
        userCode: 'CODE-1234',
      },
    });

    // Complete login successfully
    authState = 'logged_in';
    finishDeviceLogin.resolve({ code: 0, signal: null, output: 'done' });
    await vi.advanceTimersByTimeAsync(0);

    expect(progressCalls[2]).toEqual({
      id: 'login-ok',
      body: { status: 'succeeded', message: '本机已确认登录成功' },
    });
    expect(loop.loginBlocked).toBe(false);
    expect(onIdleCalls).toBe(1);

    // Even if server repeats the already-handled login id, it must not restart
    activePending = pendingReq;
    await reporter.report();
    expect(driver.startDeviceLogin).toHaveBeenCalledTimes(1);

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts active login when server cancels it without calling checkAuth or reporting failed', async () => {
    let activePending: AgentPresenceAck['pendingLoginRequest'] = makePendingLogin({ id: 'login-cancel' });
    const progressCalls: AgentLoginProgress[] = [];
    const started = deferred<void>();
    let loginAborted = false;

    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          pendingLoginRequest: activePending,
        }),
      ),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => {
        progressCalls.push(body);
        return makeLoginProgressResponse(id, body);
      }),
    };

    const checkAuth = vi.fn(async () => ({ loginState: 'logged_out' as const }));
    const driver = makeDriver({
      checkAuth,
      parseDeviceOutput: () => null,
      startDeviceLogin: vi.fn(async signal => {
        started.resolve();
        await new Promise<void>(resolve => {
          signal.addEventListener(
            'abort',
            () => {
              loginAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return { code: null, signal: 'SIGTERM', output: '' };
      }),
    });

    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop);
    await reporter.start();
    await started.promise;

    const checkAuthCallsBeforeCancel = checkAuth.mock.calls.length;
    // Server cancels the login request
    activePending = null;
    await reporter.report();
    await vi.advanceTimersByTimeAsync(0);

    expect(loginAborted).toBe(true);
    expect(loop.loginBlocked).toBe(false);
    expect(progressCalls).toEqual([{ status: 'starting', message: '正在本机启动设备授权登录' }]);
    // +1 from this report(), +1 from post-cancel heartbeat in finally, none from runDeviceLogin itself
    expect(checkAuth.mock.calls.length).toBe(checkAuthCallsBeforeCancel + 2);

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports expired when deadline elapses while waiting for busy loop', async () => {
    let activePending: AgentPresenceAck['pendingLoginRequest'] = makePendingLogin({
      id: 'login-busy-timeout',
      expiresAt: new Date(Date.now() + 500).toISOString(),
    });
    const progressCalls: AgentLoginProgress[] = [];

    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          pendingLoginRequest: activePending,
        }),
      ),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => {
        progressCalls.push(body);
        if (body.status === 'expired') activePending = null;
        return makeLoginProgressResponse(id, body);
      }),
    };

    const driver = makeDriver({
      parseDeviceOutput: () => null,
      startDeviceLogin: vi.fn(async () => ({ code: 0, signal: null, output: '' })),
    });
    const loop = { state: { cursor: 'cur-1' }, busy: true, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop);

    await reporter.start();
    await vi.advanceTimersByTimeAsync(600);

    expect(driver.startDeviceLogin).not.toHaveBeenCalled();
    expect(progressCalls).toEqual([
      { status: 'starting', message: '等待当前任务结束后启动登录' },
      { status: 'expired', message: '设备登录已超时，请重试' },
    ]);
    expect(loop.loginBlocked).toBe(false);

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports failed (not expired) when waiting_user progress update fails and skips onIdle on stop', async () => {
    let activePending: AgentPresenceAck['pendingLoginRequest'] = makePendingLogin({ id: 'login-prog-err' });
    const progressCalls: AgentLoginProgress[] = [];

    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          pendingLoginRequest: activePending,
        }),
      ),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => {
        progressCalls.push(body);
        if (body.status === 'waiting_user') throw new Error('invalid uri');
        if (body.status === 'failed') activePending = null;
        return makeLoginProgressResponse(id, body);
      }),
    };

    const driver = makeDriver({
      parseDeviceOutput: () => ({ verificationUri: 'https://bad.example', userCode: 'ERR-1' }),
      startDeviceLogin: vi.fn(async (signal, onOutput) => {
        onOutput('device code ready');
        await new Promise<void>(resolve => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { code: null, signal: 'SIGTERM', output: '' };
      }),
    });

    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop);

    await reporter.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(progressCalls.map(p => p.status)).toEqual(['starting', 'waiting_user', 'failed']);
    expect(loop.loginBlocked).toBe(false);
    await reporter.stop();

    // Verify stop() during an active login does not call loop.onIdle
    let onIdleCalls = 0;
    const stopLoop = {
      state: { cursor: 'cur-2' },
      busy: false,
      loginBlocked: false,
      onIdle: () => {
        onIdleCalls += 1;
      },
    };
    const started = deferred<void>();
    const stopReporter = new AgentPresenceReporter(
      {
        presence: vi.fn(
          async (): Promise<AgentPresenceAck> => ({
            ok: true,
            pendingLoginRequest: makePendingLogin({ id: 'login-stop' }),
          }),
        ),
        loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => makeLoginProgressResponse(id, body)),
      },
      makeDriver({
        parseDeviceOutput: () => null,
        startDeviceLogin: vi.fn(async signal => {
          started.resolve();
          await new Promise<void>(resolve => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { code: null, signal: 'SIGTERM', output: '' };
        }),
      }),
      stopLoop,
    );

    await stopReporter.start();
    await started.promise;
    await stopReporter.stop();
    expect(stopLoop.loginBlocked).toBe(false);
    expect(onIdleCalls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports expired when deadline elapses mid-login without calling checkAuth', async () => {
    let activePending: AgentPresenceAck['pendingLoginRequest'] = makePendingLogin({
      id: 'login-mid-timeout',
      expiresAt: new Date(Date.now() + 1_000).toISOString(),
    });
    const progressCalls: AgentLoginProgress[] = [];
    const checkAuth = vi.fn(async () => ({ loginState: 'logged_in' as const }));

    const api = {
      presence: vi.fn(
        async (): Promise<AgentPresenceAck> => ({
          ok: true,
          pendingLoginRequest: activePending,
        }),
      ),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => {
        progressCalls.push(body);
        if (body.status === 'expired') activePending = null;
        return makeLoginProgressResponse(id, body);
      }),
    };

    const driver = makeDriver({
      checkAuth,
      parseDeviceOutput: () => ({ verificationUri: 'https://auth.openai.com/codex/device', userCode: 'MID-1' }),
      startDeviceLogin: vi.fn(async (signal, onOutput) => {
        onOutput('ready');
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { code: 0, signal: null, output: '' };
      }),
    });

    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop);

    await reporter.start();
    const checkAuthBeforeTimeout = checkAuth.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(progressCalls.map(p => p.status)).toEqual(['starting', 'waiting_user', 'expired']);
    expect(progressCalls[2]?.message).toBe('设备登录已超时，请重试');
    // Only the post-login follow-up heartbeat calls checkAuth, not runDeviceLogin itself
    expect(checkAuth.mock.calls.length).toBe(checkAuthBeforeTimeout + 1);

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips duplicate connectionChanged states and forwards forceAuthCheck on command/explicit force', async () => {
    const api = {
      presence: vi.fn(async (): Promise<AgentPresenceAck> => ({ ok: true, pendingLoginRequest: null })),
      loginProgress: vi.fn(async (id: string, body: AgentLoginProgress) => makeLoginProgressResponse(id, body)),
    };
    const checkAuth = vi.fn(async (_signal: AbortSignal, _opts?: { force?: boolean }) => ({
      loginState: 'logged_in' as const,
    }));
    const driver = makeDriver({ checkAuth });
    const loop = { state: { cursor: 'cur-1' }, busy: false, loginBlocked: false };
    const reporter = new AgentPresenceReporter(api, driver, loop);

    await reporter.start();
    expect(api.presence).toHaveBeenCalledTimes(1);
    expect(checkAuth).toHaveBeenLastCalledWith(expect.any(AbortSignal), undefined);

    // Initial sseConnected is false -> repeated false must be ignored
    reporter.connectionChanged(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.presence).toHaveBeenCalledTimes(1);

    // Transition false -> true triggers one non-forced heartbeat; repeated true is ignored
    reporter.connectionChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.presence).toHaveBeenCalledTimes(2);
    expect(checkAuth).toHaveBeenLastCalledWith(expect.any(AbortSignal), undefined);

    reporter.connectionChanged(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.presence).toHaveBeenCalledTimes(2);

    // command() forces a fresh auth check
    reporter.command();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.presence).toHaveBeenCalledTimes(3);
    expect(checkAuth).toHaveBeenLastCalledWith(expect.any(AbortSignal), { force: true });

    // report({ forceAuthCheck: true }) also forwards { force: true }
    await reporter.report({ forceAuthCheck: true });
    expect(checkAuth).toHaveBeenLastCalledWith(expect.any(AbortSignal), { force: true });

    await reporter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
