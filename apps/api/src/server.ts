import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db/pool.js';
import { seed } from './db/seed.js';
import { cleanupOrphanAttachments } from './domain/attachments.js';
import { reconcileStaleRuns } from './domain/cards.js';

const pool = createPool(config.databasePath);
await seed(pool);
const cleaned = await cleanupOrphanAttachments(pool, config.uploadsDir);
if (cleaned.removedCount > 0) {
  console.log(`已清理 ${cleaned.removedCount} 个超过 24 小时未绑定的临时附件`);
}
const reconciled = await reconcileStaleRuns(pool);
if (reconciled.closedRuns > 0 || reconciled.resetParticipants > 0) {
  console.log(
    `已收敛 ${reconciled.closedRuns} 条心跳超时的历史执行记录，重置 ${reconciled.resetParticipants} 条卡滞协作者状态`,
  );
}
const app = await createApp({
  pool,
  webOrigin: config.webOrigin,
  publicOrigins: config.publicOrigins,
  accessToken: config.accessToken,
  sandboxRoot: config.sandboxRoot,
  uploadsRoot: config.uploadsDir,
  webDistDir: config.webDistDir,
  maxAgentsTotal: config.maxAgentsTotal,
  logger: true,
});
await app.listen({ host: '127.0.0.1', port: config.port });
console.log(`看板 API 已启动：http://127.0.0.1:${config.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
