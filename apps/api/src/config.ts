import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as dotenv } from 'dotenv';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
dotenv({ path: resolve(repositoryRoot, '.env'), quiet: true });

const slateHome = process.env.SLATE_HOME ? resolve(process.env.SLATE_HOME) : null;
const databasePath = process.env.SQLITE_PATH
  ? resolve(slateHome ?? repositoryRoot, process.env.SQLITE_PATH)
  : slateHome
    ? resolve(slateHome, 'slate.sqlite')
    : resolve(repositoryRoot, '.local/slate.sqlite');
const port = Number(process.env.API_PORT ?? 3100);
const webDistDir = process.env.SLATE_WEB_DIST ? resolve(process.env.SLATE_WEB_DIST) : null;

export const config = {
  databasePath,
  localDir: slateHome ?? dirname(databasePath),
  uploadsDir: process.env.SLATE_UPLOADS_DIR
    ? resolve(slateHome ?? repositoryRoot, process.env.SLATE_UPLOADS_DIR)
    : resolve(dirname(databasePath), 'uploads'),
  port,
  webOrigin: process.env.WEB_ORIGIN ?? (webDistDir ? `http://127.0.0.1:${port}` : 'http://localhost:5173'),
  webDistDir,
  sandboxRoot: process.env.SLATE_SANDBOX
    ? resolve(slateHome ?? repositoryRoot, process.env.SLATE_SANDBOX)
    : slateHome
      ? resolve(slateHome, 'sandbox')
      : resolve(repositoryRoot, '../slate-agent-sandbox'),
};
