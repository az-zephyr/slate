import { config as dotenv } from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
dotenv({ path: resolve(repositoryRoot, '.env'), quiet: true });

export const config = {
  databasePath: resolve(repositoryRoot, process.env.SQLITE_PATH ?? '.local/slate.sqlite'),
  port: Number(process.env.API_PORT ?? 3100),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sandboxRoot: resolve(repositoryRoot, process.env.SLATE_SANDBOX ?? '../slate-agent-sandbox'),
};
