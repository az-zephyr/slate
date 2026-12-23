import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as dotenv } from 'dotenv';
import { parseAccessToken, parseOriginList } from './auth/context.js';
import { DEFAULT_MAX_AGENTS_TOTAL } from './domain/agents.js';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
dotenv({ path: resolve(repositoryRoot, '.env'), quiet: true });

export function parsePositiveIntEnv(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} 必须是大于 0 的整数（当前值：${raw}）`);
  }
  return parsed;
}

const slateHome = process.env.SLATE_HOME ? resolve(process.env.SLATE_HOME) : null;
const databasePath = process.env.SQLITE_PATH
  ? resolve(slateHome ?? repositoryRoot, process.env.SQLITE_PATH)
  : slateHome
    ? resolve(slateHome, 'slate.sqlite')
    : resolve(repositoryRoot, '.local/slate.sqlite');
const port = Number(process.env.API_PORT ?? 3100);
const webDistDir = process.env.SLATE_WEB_DIST ? resolve(process.env.SLATE_WEB_DIST) : null;
const publicOrigins = parseOriginList(process.env.SLATE_PUBLIC_URL, 'SLATE_PUBLIC_URL');
const accessToken = parseAccessToken(process.env.SLATE_ACCESS_TOKEN, 'SLATE_ACCESS_TOKEN');
const maxAgentsTotal = parsePositiveIntEnv(
  process.env.SLATE_MAX_AGENTS_TOTAL,
  DEFAULT_MAX_AGENTS_TOTAL,
  'SLATE_MAX_AGENTS_TOTAL',
);

export const config = {
  databasePath,
  localDir: slateHome ?? dirname(databasePath),
  uploadsDir: process.env.SLATE_UPLOADS_DIR
    ? resolve(slateHome ?? repositoryRoot, process.env.SLATE_UPLOADS_DIR)
    : resolve(dirname(databasePath), 'uploads'),
  port,
  webOrigin: process.env.WEB_ORIGIN ?? (webDistDir ? `http://127.0.0.1:${port}` : 'http://localhost:5173'),
  publicOrigins,
  accessToken,
  webDistDir,
  maxAgentsTotal,
  sandboxRoot: process.env.SLATE_SANDBOX
    ? resolve(slateHome ?? repositoryRoot, process.env.SLATE_SANDBOX)
    : slateHome
      ? resolve(slateHome, 'sandbox')
      : resolve(repositoryRoot, '../slate-agent-sandbox'),
};
