import { pathToFileURL } from 'node:url';
import { migrate } from '../../apps/api/src/db/migrate';
import { createPool, transaction } from '../../apps/api/src/db/pool';
import { seed } from '../../apps/api/src/db/seed';
import { e2eDatabase } from '../../apps/api/test/test-database';

export default async function resetTestDatabase() {
  // This path is only accepted within the dedicated temp directory created
  // by pnpm test:e2e. Never reset the configured or default development file.
  const pool = createPool(e2eDatabase());
  try {
    // Suspend FKs briefly while resetting the isolated E2E SQLite schema.
    await pool.query('PRAGMA foreign_keys=OFF');
    await transaction(pool, async db => {
      const { rows } = await db.query<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      );
      for (const { name } of rows) db.exec('DROP TABLE "' + name.replaceAll('"', '""') + '"');
    });
    await pool.query('PRAGMA foreign_keys=ON');
    await migrate(pool);
    await seed(pool);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await resetTestDatabase();
