import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate, migrationNames } from '../src/db/migrate.js';
import { createPool, transaction } from '../src/db/pool.js';

describe('SQLite migrations', () => {
  it('rebuilds card_events in 011 without losing comment attachments or foreign keys', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slate-mig-011-'));
    const file = path.join(dir, 'test.sqlite');
    const pool = createPool(file);
    try {
      // Apply 001..010 first to simulate an existing user database
      await transaction(pool, async client => {
        client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
        ) STRICT`);
        for (const name of migrationNames.filter(
          n =>
            n !== '011_card_clarify_event' &&
            n !== '012_decision_created_event' &&
            n !== '013_decision_resolved_event' &&
            n !== '014_drop_participant_state',
        )) {
          const sql = await readFile(new URL(`../src/db/${name}.sql`, import.meta.url), 'utf8');
          client.exec(sql);
          await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        }
      });

      const [projectId, cardId, eventId, attId, agentId] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ] as const;
      await pool.query(`INSERT INTO projects(id, name) VALUES($1, '迁移验证')`, [projectId]);
      await pool.query(
        `INSERT INTO agents(id, name, driver, auth_mode, token_hash) VALUES($1, 'Codex', 'codex', 'device_flow', 'hash-1')`,
        [agentId],
      );
      await pool.query(
        `INSERT INTO cards(id, project_id, title, created_by_kind, created_by_id, created_by_name)
         VALUES($1, $2, '带附件评论卡', 'human', 'human', '我')`,
        [cardId, projectId],
      );
      await pool.query(
        `INSERT INTO card_participants(card_id, agent_id, state, work_dir, branch, last_outcome, last_outcome_summary)
         VALUES($1, $2, 'paused', '/tmp/wt', 'slate/123/codex', 'stopped', '已请求停止')`,
        [cardId, agentId],
      );
      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(1, $1, $2, $3, 'comment', 'human', 'human', '我', '{"text":"带图"}')`,
        [eventId, projectId, cardId],
      );
      await pool.query(
        `INSERT INTO card_attachments(id, project_id, card_id, event_id, kind, filename, mime_type, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name)
         VALUES($1, $2, $3, $4, 'image', 'a.png', 'image/png', 10, 'a.png', 'human', '我')`,
        [attId, projectId, cardId, eventId],
      );

      // Run full migrate() -> executes 011..014
      await migrate(pool);

      const attRows = await pool.query<{ id: string; event_id: string }>(
        'SELECT id, event_id FROM card_attachments WHERE id = $1',
        [attId],
      );
      expect(attRows.rows).toEqual([{ id: attId, event_id: eventId }]);

      // Verify 014 dropped card_participants.state while preserving participant data and active index
      const participantCols = (await pool.query<{ name: string }>('PRAGMA table_info(card_participants)')).rows.map(
        r => r.name,
      );
      expect(participantCols).not.toContain('state');
      const participantIndexes = (await pool.query<{ name: string }>('PRAGMA index_list(card_participants)')).rows.map(
        r => r.name,
      );
      expect(participantIndexes).toContain('card_participants_active');
      const participantRows = (
        await pool.query<{
          work_dir: string | null;
          branch: string | null;
          last_outcome: string | null;
          last_outcome_summary: string | null;
        }>('SELECT work_dir, branch, last_outcome, last_outcome_summary FROM card_participants WHERE card_id = $1', [
          cardId,
        ])
      ).rows;
      expect(participantRows).toEqual([
        { work_dir: '/tmp/wt', branch: 'slate/123/codex', last_outcome: 'stopped', last_outcome_summary: '已请求停止' },
      ]);

      // Verify card_clarify_requested is now accepted and foreign keys remain ON
      const fk = await pool.query<{ foreign_keys: number }>('PRAGMA foreign_keys');
      expect(fk.rows[0]?.foreign_keys).toBe(1);

      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(2, $1, $2, $3, 'card_clarify_requested', 'human', 'human', '我', '{}')`,
        [randomUUID(), projectId, cardId],
      );
      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(3, $1, $2, $3, 'decision_created', 'agent', 'agent-1', 'Codex', '{"question":"Q"}')`,
        [randomUUID(), projectId, cardId],
      );
      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(4, $1, $2, $3, 'decision_resolved', 'human', 'human', '我', '{"question":"Q","selectedOptionLabel":"A"}')`,
        [randomUUID(), projectId, cardId],
      );
    } finally {
      await pool.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
