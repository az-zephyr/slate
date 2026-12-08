import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { config } from '../config.js';
import { createPool, type Pool, transaction } from './pool.js';

export const migrationNames = [
  '001_initial',
  '002_project_assistant',
  '003_card_decisions',
  '004_card_default_agent',
  '005_card_attachments',
  '006_comment_attachments',
  '007_participant_last_outcome',
  '008_output_attachments',
  '009_card_agent_runs',
  '010_card_color',
] as const;

export async function migrate(pool: Pool) {
  const migrations = await Promise.all(
    migrationNames.map(
      async name => [name, await readFile(new URL(`./${name}.sql`, import.meta.url), 'utf8')] as const,
    ),
  );
  await transaction(pool, async client => {
    client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
    ) STRICT`);
    // Seamlessly recognize existing v2 migration record when upgrading db filename.
    await client.query(
      `UPDATE schema_migrations SET name = '001_initial' WHERE name = '001_v2_initial' AND NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = '001_initial')`,
    );
    for (const [name, sql] of migrations) {
      if ((await client.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name])).rowCount) continue;
      client.exec(sql);
      await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(config.databasePath);
  try {
    await migrate(pool);
    console.log('SQLite V2 数据库迁移完成');
  } finally {
    await pool.end();
  }
}
