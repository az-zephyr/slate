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
        for (const name of migrationNames.slice(0, migrationNames.indexOf('011_card_clarify_event'))) {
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

      // Run full migrate() -> executes 011..015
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

  it('relaxes driver CHECK in 015 while preserving all agent foreign-key tables and enforcing slug safety', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slate-mig-015-'));
    const file = path.join(dir, 'test.sqlite');
    const pool = createPool(file);
    try {
      // Apply 001..014 first to simulate a pre-015 database
      await transaction(pool, async client => {
        client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
        ) STRICT`);
        for (const name of migrationNames.slice(0, migrationNames.indexOf('015_relax_driver_check'))) {
          const sql = await readFile(new URL(`../src/db/${name}.sql`, import.meta.url), 'utf8');
          client.exec(sql);
          await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        }
      });

      const [projectId, cardId, agentId, runId, decId, asstRunId, loginReqId] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ] as const;
      await pool.query(`INSERT INTO projects(id, name) VALUES($1, '015迁移验证')`, [projectId]);
      await pool.query(
        `INSERT INTO agents(id, project_id, name, driver, token_hash) VALUES($1, $2, 'Codex', 'codex', 'hash-codex')`,
        [agentId, projectId],
      );
      await pool.query(
        `INSERT INTO cards(id, project_id, title, created_by_kind, created_by_id, created_by_name)
         VALUES($1, $2, '存量卡片', 'human', 'human', '我')`,
        [cardId, projectId],
      );
      await pool.query(
        `INSERT INTO agent_login_requests(id, agent_id, status, expires_at)
         VALUES($1, $2, 'expired', '2026-01-01T00:00:00.000Z')`,
        [loginReqId, agentId],
      );
      await pool.query(`INSERT INTO card_participants(card_id, agent_id) VALUES($1, $2)`, [cardId, agentId]);
      await pool.query(
        `INSERT INTO card_agent_runs(id, project_id, card_id, agent_id, agent_name, driver, status)
         VALUES($1, $2, $3, $4, 'Codex', 'codex', 'completed')`,
        [runId, projectId, cardId, agentId],
      );
      await pool.query(
        `INSERT INTO card_decisions(id, project_id, card_id, agent_id, question)
         VALUES($1, $2, $3, $4, '保留决策？')`,
        [decId, projectId, cardId, agentId],
      );
      await pool.query(
        `INSERT INTO project_assistant_runs(id, project_id, thread_id, agent_id, kind, prompt, status)
         VALUES($1, $2, $3, $4, 'assistant_chat', 'hi', 'succeeded')`,
        [asstRunId, projectId, randomUUID(), agentId],
      );

      // Before 015, pi-agent is rejected by strict enum CHECK
      await expect(
        pool.query(
          `INSERT INTO agents(id, project_id, name, driver, token_hash) VALUES($1, $2, 'Pi Agent', 'pi-agent', 'hash-pre')`,
          [randomUUID(), projectId],
        ),
      ).rejects.toThrow();

      await migrate(pool);

      const fk = await pool.query<{ foreign_keys: number }>('PRAGMA foreign_keys');
      expect(fk.rows[0]?.foreign_keys).toBe(1);

      // Verify all 5 FK-dependent tables retained their rows
      expect((await pool.query('SELECT id FROM agent_login_requests WHERE id = $1', [loginReqId])).rowCount).toBe(1);
      expect((await pool.query('SELECT card_id FROM card_participants WHERE card_id = $1', [cardId])).rowCount).toBe(1);
      expect((await pool.query('SELECT id FROM card_agent_runs WHERE id = $1', [runId])).rowCount).toBe(1);
      expect((await pool.query('SELECT id FROM card_decisions WHERE id = $1', [decId])).rowCount).toBe(1);
      expect((await pool.query('SELECT id FROM project_assistant_runs WHERE id = $1', [asstRunId])).rowCount).toBe(1);

      // Verify pi-agent and future slug drivers succeed while unsafe slugs fail
      const piAgentId = randomUUID();
      await pool.query(
        `INSERT INTO agents(id, project_id, name, driver, token_hash) VALUES($1, $2, 'Pi Agent', 'pi-agent', 'hash-pi')`,
        [piAgentId, projectId],
      );
      await pool.query(
        `INSERT INTO card_agent_runs(id, project_id, card_id, agent_id, agent_name, driver, status)
         VALUES($1, $2, $3, $4, 'Pi Agent', 'pi-agent', 'completed')`,
        [randomUUID(), projectId, cardId, piAgentId],
      );
      for (const badDriver of ['', 'Pi Agent', 'bad/driver', '-leading']) {
        await expect(
          pool.query(`INSERT INTO agents(id, project_id, name, driver, token_hash) VALUES($1, $2, 'Bad', $3, $4)`, [
            randomUUID(),
            projectId,
            badDriver,
            `hash-${randomUUID()}`,
          ]),
        ).rejects.toThrow();
      }
    } finally {
      await pool.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates legacy 4-state cards into open/done and accepts agent_start_requested in 017', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slate-mig-017-'));
    const file = path.join(dir, 'test.sqlite');
    const pool = createPool(file);
    try {
      await transaction(pool, async client => {
        client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
        ) STRICT`);
        for (const name of migrationNames.slice(0, migrationNames.indexOf('017_simplify_card_status'))) {
          const sql = await readFile(new URL(`../src/db/${name}.sql`, import.meta.url), 'utf8');
          client.exec(sql);
          await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        }
      });

      const projectId = randomUUID();
      await pool.query(`INSERT INTO projects(id, name) VALUES($1, '017迁移验证')`, [projectId]);
      const statuses = ['todo', 'doing', 'review', 'done'] as const;
      const ids = statuses.map(() => randomUUID());
      for (const [idx, status] of statuses.entries()) {
        await pool.query(
          `INSERT INTO cards(id, project_id, title, status, color, created_by_kind, created_by_id, created_by_name)
           VALUES($1, $2, $3, $4, 'blue', 'human', 'human', '我')`,
          [ids[idx], projectId, `card-${status}`, status],
        );
      }

      await migrate(pool);

      const rows = (
        await pool.query<{ title: string; status: string; color: string | null }>(
          'SELECT title, status, color FROM cards WHERE project_id = $1 ORDER BY title ASC',
          [projectId],
        )
      ).rows;
      expect(rows).toEqual([
        { title: 'card-doing', status: 'open', color: 'blue' },
        { title: 'card-done', status: 'done', color: 'blue' },
        { title: 'card-review', status: 'open', color: 'blue' },
        { title: 'card-todo', status: 'open', color: 'blue' },
      ]);

      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(1, $1, $2, $3, 'agent_start_requested', 'human', 'human', '我', '{}')`,
        [randomUUID(), projectId, ids[0]],
      );
      await expect(
        pool.query(
          `INSERT INTO cards(id, project_id, title, status, created_by_kind, created_by_id, created_by_name)
           VALUES($1, $2, 'legacy-todo', 'todo', 'human', 'human', '我')`,
          [randomUUID(), projectId],
        ),
      ).rejects.toThrow();
    } finally {
      await pool.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('seeds human_read_seq from historical agent comments when applying 018_card_board_state', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slate-mig-018-'));
    const pool = createPool(path.join(dir, 'slate.sqlite'));
    try {
      await transaction(pool, async client => {
        client.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'))
        ) STRICT`);
        for (const name of migrationNames.slice(0, migrationNames.indexOf('018_card_board_state'))) {
          const sql = await readFile(new URL(`../src/db/${name}.sql`, import.meta.url), 'utf8');
          client.exec(sql);
          await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        }
      });
      const projectId = randomUUID();
      const cardWithComments = randomUUID();
      const cardWithoutComments = randomUUID();
      await pool.query("INSERT INTO projects(id, name) VALUES($1, 'legacy-board')", [projectId]);
      await pool.query(
        `INSERT INTO cards(id, project_id, title, status, created_by_kind, created_by_id, created_by_name)
         VALUES($1, $2, 'has-agent-reply', 'open', 'human', 'human', '我'),
               ($3, $2, 'no-agent-reply', 'open', 'human', 'human', '我')`,
        [cardWithComments, projectId, cardWithoutComments],
      );
      await pool.query(
        `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
         VALUES(10, $1, $2, $3, 'comment', 'agent', 'agent-1', 'Codex', '{"text":"hi"}'),
               (15, $4, $2, $3, 'comment', 'human', 'human', '我', '{"text":"ok"}')`,
        [randomUUID(), projectId, cardWithComments, randomUUID()],
      );

      await migrate(pool);

      const rows = (
        await pool.query<{ id: string; wall_placements: string; human_read_seq: number }>(
          'SELECT id, wall_placements, human_read_seq FROM cards WHERE project_id = $1',
          [projectId],
        )
      ).rows;
      const byId = new Map(rows.map(r => [r.id, r]));
      expect(byId.get(cardWithComments)).toEqual({
        id: cardWithComments,
        wall_placements: '{}',
        human_read_seq: 10,
      });
      expect(byId.get(cardWithoutComments)).toEqual({
        id: cardWithoutComments,
        wall_placements: '{}',
        human_read_seq: 0,
      });
    } finally {
      await pool.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
