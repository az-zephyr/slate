import { defineConfig, devices } from '@playwright/test';
import { e2eDatabase } from './apps/api/test/test-database';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    channel: 'chrome',
    launchOptions: { chromiumSandbox: true },
    baseURL: 'http://localhost:5174',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command:
        'pnpm --filter @slate/api exec tsx ../../tests/e2e/setup.ts && SQLITE_PATH="$SLATE_E2E_DATABASE_PATH" pnpm --filter @slate/api exec tsx src/server.ts',
      url: 'http://127.0.0.1:3101/health',
      reuseExistingServer: false,
      env: { SLATE_E2E_DATABASE_PATH: e2eDatabase(), API_PORT: '3101', WEB_ORIGIN: 'http://localhost:5174' },
    },
    {
      command: 'pnpm --filter @slate/web dev --port 5174',
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      env: { API_PROXY_TARGET: 'http://127.0.0.1:3101' },
    },
  ],
});
