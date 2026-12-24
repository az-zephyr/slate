import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SESSION_COOKIE_NAME } from '../src/auth/context.js';
import {
  defaultStartLanProxy,
  detectLanIpv4,
  findCloudflaredInPath,
  RemoteTunnelManager,
} from '../src/domain/remote-tunnel.js';
import { createTestDatabase } from './test-database.js';

it('skips pnpm cloudflared shims and continues searching the system PATH', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'slate-path-'));
  try {
    const shim = path.join(root, 'node_modules', '.bin');
    const system = path.join(root, 'bin');
    for (const dir of [shim, system]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'cloudflared'), '');
    }
    expect(findCloudflaredInPath(shim)).toBeNull();
    expect(findCloudflaredInPath([shim, system].join(path.delimiter))).toBe(path.join(system, 'cloudflared'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('logs the failure stage even when the tunnel manager returns an error status', async () => {
  const log = Fastify().log;
  const error = vi.spyOn(log, 'error');
  const manager = new RemoteTunnelManager({
    log,
    localDir: tmpdir(),
    getTargetUrl: () => 'http://127.0.0.1:3100',
    startTunnel: async () => ({
      url: Promise.reject(new Error('private detail')),
      stop: vi.fn(),
      onExit: vi.fn(),
    }),
  });
  expect((await manager.start()).status).toBe('error');
  expect(error).toHaveBeenCalledWith(
    { stage: 'waiting-for-url', elapsedMs: expect.any(Number), reason: 'unknown' },
    'Remote tunnel failed',
  );
  error.mockRestore();
});

it('detects private LAN IPv4 while skipping loopback, link-local, and TUN Fake-IP ranges', () => {
  expect(
    detectLanIpv4({
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: null }],
      utun4: [{ address: '198.18.0.1', netmask: '255.254.0.0', family: 'IPv4', mac: '', internal: false, cidr: null }],
      awdl0: [{ address: '169.254.1.2', netmask: '255.255.0.0', family: 'IPv4', mac: '', internal: false, cidr: null }],
      en0: [
        { address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: null },
      ],
    }),
  ).toBe('192.168.1.42');
  expect(
    detectLanIpv4({
      utun4: [{ address: '198.18.0.1', netmask: '255.254.0.0', family: 'IPv4', mac: '', internal: false, cidr: null }],
    }),
  ).toBeNull();
});

it('starts LAN direct proxy immediately without probing and proxies requests with remote headers', async () => {
  const upstream = Fastify();
  upstream.get('/v1/auth/status', async req => ({
    forwardedFor: req.headers['x-forwarded-for'],
    forwardedProto: req.headers['x-forwarded-proto'],
  }));
  const upstreamUrl = await upstream.listen({ host: '127.0.0.1', port: 0 });
  const log = Fastify().log;
  const manager = new RemoteTunnelManager({
    log,
    localDir: tmpdir(),
    getTargetUrl: () => upstreamUrl,
    startLanProxy: targetUrl => defaultStartLanProxy(targetUrl, log, '127.0.0.1'),
  });
  try {
    const status = await manager.start('lan');
    expect(status.status).toBe('running');
    expect(status.mode).toBe('lan');
    expect(status.publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(`${status.publicUrl}/v1/auth/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ forwardedProto: 'http' });
  } finally {
    manager.stop();
    await upstream.close();
  }
});

it('retries with a fresh tunnel when the first hostname stays unreachable', async () => {
  const log = Fastify().log;
  const stops = [vi.fn(), vi.fn()];
  let startCount = 0;
  let probeCalls = 0;
  const manager = new RemoteTunnelManager({
    log,
    localDir: tmpdir(),
    getTargetUrl: () => 'http://127.0.0.1:3100',
    probeInitialDelayMs: 0,
    probeTimeoutMs: 15,
    probeIntervalMs: 5,
    maxAttempts: 3,
    startTunnel: async () => {
      const idx = startCount++;
      return {
        url: Promise.resolve(`https://attempt-${idx + 1}.trycloudflare.com`),
        stop: stops[idx]!,
        onExit: vi.fn(),
      };
    },
    probeUrl: async url => {
      probeCalls += 1;
      return url === 'https://attempt-2.trycloudflare.com';
    },
  });

  const status = await manager.start();
  expect(status.status).toBe('running');
  expect(status.publicUrl).toBe('https://attempt-2.trycloudflare.com');
  expect(startCount).toBe(2);
  expect(stops[0]).toHaveBeenCalledTimes(1);
  expect(stops[1]).not.toHaveBeenCalled();
  expect(probeCalls).toBeGreaterThanOrEqual(2);
  manager.stop();
  expect(stops[1]).toHaveBeenCalledTimes(1);
});

it('returns an error when all tunnel attempts fail reachability probing', async () => {
  const log = Fastify().log;
  const error = vi.spyOn(log, 'error');
  const stop = vi.fn();
  const manager = new RemoteTunnelManager({
    log,
    localDir: tmpdir(),
    getTargetUrl: () => 'http://127.0.0.1:3100',
    probeInitialDelayMs: 0,
    probeTimeoutMs: 10,
    probeIntervalMs: 5,
    maxAttempts: 2,
    startTunnel: async () => ({
      url: Promise.resolve('https://dead-host.trycloudflare.com'),
      stop,
      onExit: vi.fn(),
    }),
    probeUrl: async () => false,
  });

  const status = await manager.start();
  expect(status.status).toBe('error');
  expect(status.publicUrl).toBeNull();
  expect(status.error).toContain('2 次');
  expect(stop).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledWith(
    { stage: 'probing', elapsedMs: expect.any(Number), reason: 'unreachable' },
    'Remote tunnel failed',
  );
  error.mockRestore();
});

it('aborts reachability probing immediately when stop() is called', async () => {
  const log = Fastify().log;
  const stop = vi.fn();
  let startCount = 0;
  let probeStarted!: () => void;
  const probeReady = new Promise<void>(resolve => {
    probeStarted = resolve;
  });
  const manager = new RemoteTunnelManager({
    log,
    localDir: tmpdir(),
    getTargetUrl: () => 'http://127.0.0.1:3100',
    probeInitialDelayMs: 0,
    probeTimeoutMs: 5_000,
    probeIntervalMs: 1_000,
    maxAttempts: 3,
    startTunnel: async () => {
      startCount += 1;
      return {
        url: Promise.resolve('https://slow-host.trycloudflare.com'),
        stop,
        onExit: vi.fn(),
      };
    },
    probeUrl: async (_url, signal) => {
      probeStarted();
      await new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      return false;
    },
  });

  const startPromise = manager.start();
  await probeReady;
  const stopped = manager.stop();
  expect(stopped.status).toBe('stopped');
  const finalStatus = await startPromise;
  expect(finalStatus.status).toBe('stopped');
  expect(startCount).toBe(1);
  expect(stop).toHaveBeenCalled();
});

describe('Built-in Quick Tunnel & Remote Access', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let webDir: string;
  const stopTunnelMock = vi.fn();
  const pickDirectory = vi.fn(async () => ({ cancelled: false, path: '/tmp/demo' }));

  beforeEach(async () => {
    stopTunnelMock.mockClear();
    pickDirectory.mockClear();
    db = await createTestDatabase('remote-tunnel');
    webDir = mkdtempSync(path.join(tmpdir(), 'slate-remote-web-'));
    mkdirSync(path.join(webDir, 'assets'), { recursive: true });
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><body>Slate</body></html>');
    app = await createApp({
      pool: db.pool,
      webOrigin: 'http://127.0.0.1:3100',
      webDistDir: webDir,
      pickDirectory,
      startRemoteTunnel: async () => ({
        url: Promise.resolve('https://amber-slate-demo.trycloudflare.com'),
        stop: stopTunnelMock,
        onExit: () => {},
      }),
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(webDir, { recursive: true, force: true });
  });

  it('starts quick tunnel on host, protects remote traffic with auto-generated token cookie, and keeps host & agent tokens working', async () => {
    const initial = await app.inject({
      method: 'GET',
      url: '/v1/remote/tunnel',
      headers: { host: '127.0.0.1:3100' },
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ status: 'stopped', canControl: true, publicUrl: null, accessToken: null });

    const started = await app.inject({
      method: 'POST',
      url: '/v1/remote/tunnel/start',
      headers: { host: '127.0.0.1:3100' },
      payload: {},
    });
    expect(started.statusCode).toBe(200);
    const body = started.json() as {
      status: string;
      publicUrl: string;
      accessToken: string;
      canControl: boolean;
    };
    expect(body.status).toBe('running');
    expect(body.publicUrl).toBe('https://amber-slate-demo.trycloudflare.com');
    expect(body.accessToken.length).toBeGreaterThanOrEqual(12);
    expect(body.canControl).toBe(true);

    // Host loopback remains unblocked without login
    expect(
      (await app.inject({ method: 'GET', url: '/v1/projects', headers: { host: '127.0.0.1:3100' } })).statusCode,
    ).toBe(200);

    // Static SPA and /health stay accessible remotely so the login gate can render
    expect(
      (await app.inject({ method: 'GET', url: '/', headers: { host: 'amber-slate-demo.trycloudflare.com' } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/health', headers: { host: 'amber-slate-demo.trycloudflare.com' } }))
        .statusCode,
    ).toBe(200);

    // Remote API requires login cookie
    const statusBefore = await app.inject({
      method: 'GET',
      url: '/v1/auth/status',
      headers: { host: 'amber-slate-demo.trycloudflare.com', 'x-forwarded-proto': 'https' },
    });
    expect(statusBefore.json()).toEqual({ authRequired: true, authenticated: false });

    const remoteUnauth = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { host: 'amber-slate-demo.trycloudflare.com', 'x-forwarded-proto': 'https' },
    });
    expect(remoteUnauth.statusCode).toBe(401);
    expect(remoteUnauth.json()).toMatchObject({ code: 'AUTH_REQUIRED' });

    const badLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
      },
      payload: { token: 'wrong-token' },
    });
    expect(badLogin.statusCode).toBe(401);

    const remoteLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
      },
      payload: { token: body.accessToken },
    });
    expect(remoteLogin.statusCode).toBe(200);
    const setCookie = String(remoteLogin.headers['set-cookie'] ?? '');
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Secure');
    const cookieHeader = setCookie.split(';')[0]!;

    // Remote client can mutate using active tunnel origin + cookie, while unknown origins are rejected
    const remoteCreate = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
        cookie: cookieHeader,
      },
      payload: { name: 'Tunnel Remote Project' },
    });
    expect(remoteCreate.statusCode).toBe(201);

    const blockedOrigin = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://evil.example.com',
        'x-forwarded-proto': 'https',
        cookie: cookieHeader,
      },
      payload: { name: 'Blocked Origin' },
    });
    expect(blockedOrigin.statusCode).toBe(403);

    // Local Agent Bearer token still works while tunnel is active
    const regAgent = await app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { host: '127.0.0.1:3100' },
      payload: { name: 'Local Codex', driver: 'codex' },
    });
    const agentToken = (regAgent.json() as { token: string }).token;
    expect(
      (await app.inject({ method: 'GET', url: '/v1/projects', headers: { authorization: `Bearer ${agentToken}` } }))
        .statusCode,
    ).toBe(200);

    // Remote status hides accessToken and blocks host-only endpoints (tunnel stop + local desktop helpers)
    const remoteStatus = await app.inject({
      method: 'GET',
      url: '/v1/remote/tunnel',
      headers: { host: 'amber-slate-demo.trycloudflare.com', 'x-forwarded-proto': 'https', cookie: cookieHeader },
    });
    expect(remoteStatus.json()).toMatchObject({
      status: 'running',
      publicUrl: 'https://amber-slate-demo.trycloudflare.com',
      accessToken: null,
      canControl: false,
    });

    const remotePick = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
        cookie: cookieHeader,
      },
      payload: {},
    });
    expect(remotePick.statusCode).toBe(403);
    expect(remotePick.json()).toMatchObject({ code: 'HOST_ONLY' });

    const remoteStop = await app.inject({
      method: 'POST',
      url: '/v1/remote/tunnel/stop',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        origin: 'https://amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
        cookie: cookieHeader,
      },
      payload: {},
    });
    expect(remoteStop.statusCode).toBe(403);
    expect(remoteStop.json()).toMatchObject({ code: 'HOST_ONLY' });

    // Host can still use local desktop helper and stop the tunnel cleanly
    const localPick = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      headers: { host: '127.0.0.1:3100' },
      payload: {},
    });
    expect(localPick.statusCode).toBe(200);
    expect(pickDirectory).toHaveBeenCalledTimes(1);

    const logout = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { host: 'amber-slate-demo.trycloudflare.com', 'x-forwarded-proto': 'https', cookie: cookieHeader },
    });
    expect(logout.statusCode).toBe(200);
    expect(String(logout.headers['set-cookie'] ?? '')).toContain('Max-Age=0');

    const stopped = await app.inject({
      method: 'POST',
      url: '/v1/remote/tunnel/stop',
      headers: { host: '127.0.0.1:3100' },
      payload: {},
    });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json()).toMatchObject({ status: 'stopped', publicUrl: null, accessToken: null });
    expect(stopTunnelMock).toHaveBeenCalledTimes(1);
  });

  it('targets Vite dev server origin when webDistDir is not configured', async () => {
    let capturedTarget = '';
    const devApp = await createApp({
      pool: db.pool,
      webOrigin: 'http://localhost:5173',
      webDistDir: null,
      startRemoteTunnel: async targetUrl => {
        capturedTarget = targetUrl;
        return {
          url: Promise.resolve('https://dev-slate-demo.trycloudflare.com'),
          stop: () => {},
          onExit: () => {},
        };
      },
    });
    try {
      const res = await devApp.inject({
        method: 'POST',
        url: '/v1/remote/tunnel/start',
        headers: { host: 'localhost:5173' },
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(capturedTarget).toBe('http://127.0.0.1:5173');
    } finally {
      await devApp.close();
    }
  });
});
