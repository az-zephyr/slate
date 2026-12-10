import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

describe('Static Web & Loopback Origin', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let webDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('static-web');
    webDir = mkdtempSync(path.join(tmpdir(), 'slate-web-dist-'));
    mkdirSync(path.join(webDir, 'assets'), { recursive: true });
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><body>Slate</body></html>');
    writeFileSync(path.join(webDir, 'assets/app.js'), 'console.log("ok");');
    app = await createApp({
      pool: db.pool,
      webOrigin: 'http://127.0.0.1:3100',
      webDistDir: webDir,
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(webDir, { recursive: true, force: true });
  });

  it('serves built SPA assets, falls back to index.html, blocks traversal, and keeps /v1 404 JSON', async () => {
    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-type']).toContain('text/html');
    expect(home.body).toContain('Slate');

    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');

    const spaRoute = await app.inject({ method: 'GET', url: '/cards/abc' });
    expect(spaRoute.statusCode).toBe(200);
    expect(spaRoute.body).toContain('Slate');

    const traversal = await app.inject({ method: 'GET', url: '/..%2Fpackage.json' });
    expect(traversal.statusCode).toBe(404);

    const apiMissing = await app.inject({ method: 'GET', url: '/v1/nonexistent' });
    expect(apiMissing.statusCode).toBe(404);
    expect(apiMissing.json()).toEqual({ message: 'API endpoint not found' });
  });

  it('allows matching loopback alias origin and rejects cross-origin mutations', async () => {
    const allowed = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { origin: 'http://localhost:3100' },
      payload: { name: 'Loopback Alias' },
    });
    expect(allowed.statusCode).toBe(201);

    const blocked = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { origin: 'http://evil.example:3100' },
      payload: { name: 'Blocked' },
    });
    expect(blocked.statusCode).toBe(403);
  });
});
