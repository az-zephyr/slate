import { config } from './config.js';
import { createPool } from './db/pool.js';
import { seed } from './db/seed.js';
import { createApp } from './app.js';

const pool = createPool(config.databasePath);
await seed(pool);
const app = await createApp({ pool, webOrigin: config.webOrigin, sandboxRoot: config.sandboxRoot, logger: true });
await app.listen({ host: '127.0.0.1', port: config.port });
console.log(`看板 API 已启动：http://127.0.0.1:${config.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
