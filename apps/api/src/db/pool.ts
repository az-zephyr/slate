import { closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

type Result<T> = { rows: T[]; rowCount: number };
type Query = <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) => Promise<Result<T>>;
export type Client = { query: Query; exec(sql: string): void; afterCommit(publish: () => void): void };

// Fixed-width UTC ISO timestamps preserve lexicographical chronology in SQLite TEXT columns.
export const sqliteTimestamp = (value: Date) => value.toISOString().replace(/Z$/, '000Z');

function bind(value: unknown): SQLInputValue {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint')
    return value ?? null;
  if (typeof value === 'boolean') return Number(value);
  if (value instanceof Date) return sqliteTimestamp(value);
  if (typeof value === 'object') return JSON.stringify(value);
  throw new TypeError('Unsupported SQLite parameter');
}

export class Pool {
  private readonly db: DatabaseSync;
  private tail = Promise.resolve();

  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = statSync(file);
    if (!info.isFile() || info.mode & 0o077)
      throw new Error('SQLite 文件必须是普通文件，且不能允许组或其他用户访问（建议 chmod 600）');
    this.db = new DatabaseSync(file, { enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: false });
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA recursive_triggers=ON;');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private enqueue<T>(run: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private run<T>(sql: string, params: readonly unknown[] = []): Result<T> {
    const statement = this.db.prepare(sql);
    // SQLite supports repeated, numbered $n names directly. Bind by name so
    // references in a different order (e.g. SET x=$2 WHERE id=$1) stay correct.
    const bindings = params.length ? Object.fromEntries(params.map((v, i) => [`$${i + 1}`, bind(v)])) : undefined;
    if (statement.columns().length) {
      const rows = (bindings ? statement.all(bindings) : statement.all()).map(row => ({ ...row }) as T);
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: Number((bindings ? statement.run(bindings) : statement.run()).changes) };
  }

  query: Query = <T>(sql: string, params?: readonly unknown[]) => this.enqueue(() => this.run<T>(sql, params));

  transact<T>(run: (client: Client) => Promise<T>, readOnly: boolean): Promise<T> {
    return this.enqueue(async () => {
      const pending: (() => void)[] = [];
      let active = true;
      const assertActive = () => {
        if (!active) throw new Error('SQLite transaction is closed');
      };
      const client: Client = {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          assertActive();
          return this.run<R>(sql, params);
        },
        exec: sql => {
          assertActive();
          this.db.exec(sql);
        },
        afterCommit: publish => {
          assertActive();
          pending.push(publish);
        },
      };
      this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
      let result: T;
      try {
        result = await run(client);
        this.db.exec('COMMIT');
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      } finally {
        active = false;
      }
      // Dispatch in commit order. Notification failure can't undo a commit, and
      // clients recover missed hints by reading the durable cursor log.
      for (const publish of pending) {
        try {
          publish();
        } catch {
          /* best effort */
        }
      }
      return result;
    });
  }

  end() {
    return this.enqueue(() => this.db.close());
  }
}

export const createPool = (file: string) => new Pool(file);
export function transaction<T>(pool: Pool, run: (client: Client) => Promise<T>, options?: { readOnly: boolean }) {
  return pool.transact(run, options?.readOnly ?? false);
}
