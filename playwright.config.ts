import { defineConfig, devices } from '@playwright/test';
import { e2eDatabase } from './apps/api/test/test-database';

const apiPort = process.env.SLATE_E2E_API_PORT?.trim() || '3101';
const webPort = process.env.SLATE_E2E_WEB_PORT?.trim() || '5174';
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const webOrigin = `http://localhost:${webPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    channel: 'chrome',
    locale: 'zh-CN',
    launchOptions: { chromiumSandbox: true },
    baseURL: webOrigin,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command:
        'pnpm --filter @slate/api exec tsx ../../tests/e2e/setup.ts && SQLITE_PATH="$SLATE_E2E_DATABASE_PATH" pnpm --filter @slate/api exec tsx src/server.ts',
      url: `${apiOrigin}/health`,
      reuseExistingServer: false,
      env: { SLATE_E2E_DATABASE_PATH: e2eDatabase(), API_PORT: apiPort, WEB_ORIGIN: webOrigin },
    },
    {
      command: `pnpm --filter @slate/web dev --port ${webPort}`,
      url: webOrigin,
      reuseExistingServer: false,
      env: { API_PROXY_TARGET: apiOrigin },
    },
  ],
});
