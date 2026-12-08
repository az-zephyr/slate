import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LocalDirectoryPickResult } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizePickedDirectoryPath, resolveInitialDirectory } from '../src/domain/local-directory.js';
import { createTestDatabase } from './test-database.js';

describe('local directory helpers', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'slate-pick-dir-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('normalizes trailing slashes while preserving root paths', () => {
    expect(normalizePickedDirectoryPath('/Users/demo/workspace/\n')).toBe('/Users/demo/workspace');
    expect(normalizePickedDirectoryPath('/')).toBe('/');
    expect(normalizePickedDirectoryPath('C:\\')).toBe('C:\\');
    expect(normalizePickedDirectoryPath('   ')).toBe('');
  });

  it('resolves existing directory, falls back to parent for file, and ignores missing paths', async () => {
    const filePath = path.join(tempDir, 'README.md');
    writeFileSync(filePath, '# hi\n');

    expect(await resolveInitialDirectory(tempDir)).toBe(tempDir);
    expect(await resolveInitialDirectory(filePath)).toBe(tempDir);
    expect(await resolveInitialDirectory(path.join(tempDir, 'does-not-exist'))).toBeUndefined();
    expect(await resolveInitialDirectory('   ')).toBeUndefined();
  });
});

describe('POST /v1/local/pick-directory', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let pickedCalls: Array<string | undefined>;
  let nextResult: LocalDirectoryPickResult;

  beforeEach(async () => {
    db = await createTestDatabase('pick-dir');
    pickedCalls = [];
    nextResult = { path: '/tmp/picked-workspace', cancelled: false };
    app = await createApp({
      pool: db.pool,
      pickDirectory: async initialPath => {
        pickedCalls.push(initialPath);
        return nextResult;
      },
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
  });

  it('allows human to pick or cancel a local directory and blocks agent tokens', async () => {
    const okRes = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      payload: { initialPath: '  ~/Documents/project  ' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({ path: '/tmp/picked-workspace', cancelled: false });
    expect(pickedCalls).toEqual(['~/Documents/project']);

    nextResult = { path: null, cancelled: true };
    const cancelRes = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      payload: {},
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json()).toEqual({ path: null, cancelled: true });

    const badRes = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      payload: { unknownKey: true },
    });
    expect(badRes.statusCode).toBe(400);

    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const agentRes = await app.inject({
      method: 'POST',
      url: '/v1/local/pick-directory',
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {},
    });
    expect(agentRes.statusCode).toBe(403);
  });
});
