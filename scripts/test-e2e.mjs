import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseEnvPort(name) {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a valid TCP port (1-65535), got: ${raw}`);
  const port = Number(raw);
  if (port < 1 || port > 65535) throw new Error(`${name} must be a valid TCP port (1-65535), got: ${raw}`);
  return String(port);
}

function reserveFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free localhost TCP port')));
        return;
      }
      resolve({ port: String(address.port), server });
    });
  });
}

async function resolveE2ePorts() {
  const envApiPort = parseEnvPort('SLATE_E2E_API_PORT');
  const envWebPort = parseEnvPort('SLATE_E2E_WEB_PORT');
  const reservations = [];
  try {
    let apiPort = envApiPort;
    if (!apiPort) {
      const reserved = await reserveFreePort();
      reservations.push(reserved.server);
      apiPort = reserved.port;
    }

    let webPort = envWebPort;
    if (!webPort) {
      const reserved = await reserveFreePort();
      reservations.push(reserved.server);
      webPort = reserved.port;
    }

    if (apiPort === webPort) {
      throw new Error(`SLATE_E2E_API_PORT and SLATE_E2E_WEB_PORT must be different (both ${apiPort})`);
    }
    return { apiPort, webPort };
  } finally {
    await Promise.all(reservations.map(server => new Promise(resolve => server.close(() => resolve()))));
  }
}

const root = fileURLToPath(new URL('../', import.meta.url));
const local = join(root, '.local');
mkdirSync(local, { recursive: true, mode: 0o700 });
const { apiPort, webPort } = await resolveE2ePorts();
const dir = mkdtempSync(join(local, '.e2e-test-'));
try {
  const result = spawnSync('pnpm', ['exec', 'playwright', 'test', ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      SLATE_E2E_DATABASE_PATH: join(dir, 'test.sqlite'),
      SLATE_E2E_API_PORT: apiPort,
      SLATE_E2E_WEB_PORT: webPort,
    },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
