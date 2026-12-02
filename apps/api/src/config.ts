import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as dotenv } from 'dotenv';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
dotenv({ path: resolve(repositoryRoot, '.env'), quiet: true });

const databasePath = resolve(repositoryRoot, process.env.SQLITE_PATH ?? '.local/slate.sqlite');

export const config = {
  databasePath,
  uploadsDir: resolve(repositoryRoot, process.env.SLATE_UPLOADS_DIR ?? resolve(dirname(databasePath), 'uploads')),
  port: Number(process.env.API_PORT ?? 3100),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sandboxRoot: resolve(repositoryRoot, process.env.SLATE_SANDBOX ?? '../slate-agent-sandbox'),
};
