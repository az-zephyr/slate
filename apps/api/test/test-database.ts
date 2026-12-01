import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { repositoryRoot } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';

export function e2eDatabase() {
  const path = process.env.SLATE_E2E_DATABASE_PATH;
  if (!path) throw new Error('SLATE_E2E_DATABASE_PATH 未设置');
  return resolve(path);
}

export async function createTestDatabase(prefix: string) {
  const dir = resolve(repositoryRoot, '.local/test-dbs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = resolve(dir, `${prefix}-${randomUUID()}.sqlite`);
  const pool = createPool(file);
  await migrate(pool);
  return {
    pool,
    file,
    async cleanup() {
      await pool.end();
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${file}${suffix}`, { force: true });
    },
  };
}
