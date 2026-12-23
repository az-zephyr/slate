import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { buildAllowedOrigins, parseAccessToken, parseOriginList, SESSION_COOKIE_NAME } from '../src/auth/context.js';
import { createTestDatabase } from './test-database.js';

describe('Remote Access Helpers', () => {
  it('normalizes comma-separated public origins and rejects invalid URLs', () => {
    expect(parseOriginList(undefined)).toEqual([]);
    expect(
      parseOriginList('https://slate.tailnet.ts.net/, https://board.example.com/app , https://slate.tailnet.ts.net'),
    ).toEqual(['https://slate.tailnet.ts.net', 'https://board.example.com']);
    expect(() => parseOriginList('ftp://slate.example.com')).toThrow(/http:\/\/ 或 https:\/\//);
    expect(() => parseOriginList('not-a-url')).toThrow(/无效 URL/);
  });

  it('validates optional access token length', () => {
    expect(parseAccessToken(undefined)).toBeNull();
    expect(parseAccessToken('   ')).toBeNull();
    expect(() => parseAccessToken('short')).toThrow(/至少为 8/);
    expect(parseAccessToken('  super-secret-token  ')).toBe('super-secret-token');
  });

  it('builds allowed origins combining loopback alias and configured public origins', () => {
    const origins = buildAllowedOrigins('http://127.0.0.1:3100', ['https://slate.tailnet.ts.net/']);
    expect(origins.has('http://127.0.0.1:3100')).toBe(true);
    expect(origins.has('http://localhost:3100')).toBe(true);
    expect(origins.has('https://slate.tailnet.ts.net')).toBe(true);
    expect(origins.has('https://evil.example.com')).toBe(false);
  });
});

describe('Remote Access & Reverse Proxy Adaptation', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let webDir: string;
  const revealFile = vi.fn(async () => {});
  const pickDirectory = vi.fn(async () => ({ cancelled: false, path: '/tmp/demo' }));

  beforeEach(async () => {
    revealFile.mockClear();
    pickDirectory.mockClear();
    db = await createTestDatabase('remote-access');
    webDir = mkdtempSync(path.join(tmpdir(), 'slate-remote-web-'));
    mkdirSync(path.join(webDir, 'assets'), { recursive: true });
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><body>Slate</body></html>');
    app = await createApp({
      pool: db.pool,
      webOrigin: 'http://127.0.0.1:3100',
      publicOrigins: ['https://slate.tailnet.ts.net', 'https://slate.example.com'],
      accessToken: 'my-remote-secret',
      webDistDir: webDir,
      revealFile,
      pickDirectory,
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(webDir, { recursive: true, force: true });
  });

  it('allows configured public origins alongside loopback and rejects unknown origins', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'https://slate.tailnet.ts.net', 'x-forwarded-proto': 'https' },
      payload: { token: 'my-remote-secret' },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = String(login.headers['set-cookie'] ?? '');
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Secure');
    const cookieHeader = setCookie.split(';')[0]!;

    const fromRemote = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { origin: 'https://slate.tailnet.ts.net', cookie: cookieHeader },
      payload: { name: 'Remote Project' },
    });
    expect(fromRemote.statusCode).toBe(201);

    const fromLocal = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { origin: 'http://localhost:3100', cookie: cookieHeader },
      payload: { name: 'Local Project' },
    });
    expect(fromLocal.statusCode).toBe(201);

    const fromUnknown = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { origin: 'https://evil.example.com', cookie: cookieHeader },
      payload: { name: 'Blocked Project' },
    });
    expect(fromUnknown.statusCode).toBe(403);
  });

  it('protects /v1 APIs with optional access token while keeping static SPA, /health, auth routes, and agent tokens working', async () => {
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);

    const statusBefore = await app.inject({ method: 'GET', url: '/v1/auth/status' });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json()).toEqual({ authRequired: true, authenticated: false });

    const unauthApi = await app.inject({ method: 'GET', url: '/v1/projects' });
    expect(unauthApi.statusCode).toBe(401);
    expect(unauthApi.json()).toMatchObject({ code: 'AUTH_REQUIRED' });

    const badLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { token: 'wrong-token' },
    });
    expect(badLogin.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { token: 'my-remote-secret' },
    });
    expect(login.statusCode).toBe(200);
    const cookieHeader = String(login.headers['set-cookie'] ?? '').split(';')[0]!;

    const statusAfter = await app.inject({
      method: 'GET',
      url: '/v1/auth/status',
      headers: { cookie: cookieHeader },
    });
    expect(statusAfter.json()).toEqual({ authRequired: true, authenticated: true });

    const regAgent = await app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { cookie: cookieHeader },
      payload: { name: 'Local Codex', driver: 'codex' },
    });
    expect(regAgent.statusCode).toBe(201);
    const agentToken = (regAgent.json() as { token: string }).token;

    // Agent Bearer token bypasses human session cookie requirement
    const agentRes = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(agentRes.statusCode).toBe(200);

    const logout = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { cookie: cookieHeader },
    });
    expect(logout.statusCode).toBe(200);
    expect(String(logout.headers['set-cookie'] ?? '')).toContain('Max-Age=0');
  });

  it('blocks host-only desktop helpers for proxied or remote requests while allowing direct loopback', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { token: 'my-remote-secret' },
    });
    const cookieHeader = String(login.headers['set-cookie'] ?? '').split(';')[0]!;

    const localPick = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      headers: { host: '127.0.0.1:3100', cookie: cookieHeader },
      payload: {},
    });
    expect(localPick.statusCode).toBe(200);
    expect(pickDirectory).toHaveBeenCalledTimes(1);

    const proxiedCases = [
      { host: 'slate.tailnet.ts.net', cookie: cookieHeader },
      { host: '127.0.0.1:3100', 'x-forwarded-for': '100.64.0.2', cookie: cookieHeader },
      { host: '127.0.0.1:3100', origin: 'https://slate.tailnet.ts.net', cookie: cookieHeader },
    ];
    for (const headers of proxiedCases) {
      const blocked = await app.inject({
        method: 'POST',
        url: '/v1/local/pick-directory',
        headers,
        payload: {},
      });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json()).toMatchObject({ code: 'HOST_ONLY' });
    }
    expect(pickDirectory).toHaveBeenCalledTimes(1);
  });
});

describe('Built-in Quick Tunnel & Zero-Config HTTPS Proxy', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  const stopTunnelMock = vi.fn();

  beforeEach(async () => {
    stopTunnelMock.mockClear();
    db = await createTestDatabase('remote-tunnel');
    app = await createApp({
      pool: db.pool,
      webOrigin: 'http://127.0.0.1:3100',
      accessToken: null,
      publicOrigins: [],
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
  });

  it('allows zero-config HTTPS same-origin reverse proxies while blocking cross-origin requests', async () => {
    const sameOriginHttps = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        origin: 'https://my-mac.tailnet.ts.net',
        'x-forwarded-host': 'my-mac.tailnet.ts.net',
        'x-forwarded-proto': 'https',
      },
      payload: { name: 'Tailscale Zero-Config' },
    });
    expect(sameOriginHttps.statusCode).toBe(201);

    const crossOrigin = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: {
        origin: 'https://evil.example.com',
        'x-forwarded-host': 'my-mac.tailnet.ts.net',
        'x-forwarded-proto': 'https',
      },
      payload: { name: 'Blocked Cross Origin' },
    });
    expect(crossOrigin.statusCode).toBe(403);
  });

  it('starts quick tunnel on host, protects remote traffic with auto-generated token, and restricts control to host', async () => {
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
      tokenSource: string;
      canControl: boolean;
    };
    expect(body.status).toBe('running');
    expect(body.publicUrl).toBe('https://amber-slate-demo.trycloudflare.com');
    expect(body.tokenSource).toBe('generated');
    expect(body.accessToken.length).toBeGreaterThanOrEqual(12);
    expect(body.canControl).toBe(true);

    // Host loopback remains unblocked
    const hostProjects = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { host: '127.0.0.1:3100' },
    });
    expect(hostProjects.statusCode).toBe(200);

    // Remote tunnel traffic requires the auto-generated access token
    const remoteUnauth = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
      },
    });
    expect(remoteUnauth.statusCode).toBe(401);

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
    const cookieHeader = String(remoteLogin.headers['set-cookie'] ?? '').split(';')[0]!;

    // Remote client can mutate using tunnel origin + cookie, sees masked token and canControl=false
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

    const remoteStatus = await app.inject({
      method: 'GET',
      url: '/v1/remote/tunnel',
      headers: {
        host: 'amber-slate-demo.trycloudflare.com',
        'x-forwarded-proto': 'https',
        cookie: cookieHeader,
      },
    });
    expect(remoteStatus.statusCode).toBe(200);
    expect(remoteStatus.json()).toMatchObject({
      status: 'running',
      publicUrl: 'https://amber-slate-demo.trycloudflare.com',
      accessToken: null,
      canControl: false,
    });

    // Remote client cannot stop host tunnel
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

    // Host stops the tunnel cleanly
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
});
