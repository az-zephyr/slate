import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from '../config.js';
import { migrate } from './migrate.js';
import { createPool, type Pool, transaction } from './pool.js';

export async function seed(pool: Pool) {
  await migrate(pool);
  await transaction(pool, async client => {
    const existing = await client.query<{ id: string }>('SELECT id FROM projects LIMIT 1');
    if (existing.rowCount > 0) return;
    const projectId = randomUUID();
    await client.query(
      `INSERT INTO projects(id, name, description, root_path, parallel_mode) VALUES($1, $2, $3, $4, 'auto')`,
      [projectId, '默认项目', '本机人机协同看板默认项目，可在项目设置中绑定真实工作目录与默认主 Agent。', ''],
    );
    const cardId = randomUUID();
    await client.query(
      `INSERT INTO cards(id, project_id, title, body, status, priority, tags, checklist, outputs, position, created_by_kind, created_by_id, created_by_name)
       VALUES($1, $2, $3, $4, 'open', 'medium', $5, $6, '[]', 0, 'human', 'local-user', '我')`,
      [
        cardId,
        projectId,
        '欢迎使用 Slate：在卡片里直接 @Agent 协同干活',
        '你可以：\n1. 在左侧项目设置中绑定真实代码目录与默认主 Agent；\n2. 直接在卡片墙上点击执行或完成，或在这里行内编辑 Markdown 正文与清单；\n3. 在下方评论区输入 `@Codex`、`@Claude Code`、`@Antigravity` 实现单卡多 Agent 真并行！',
        JSON.stringify(['引导']),
        JSON.stringify([
          { id: 'chk-1', text: '配置项目工作目录（可选）', done: false },
          { id: 'chk-2', text: '启动至少一个本机 CLI Agent', done: false },
          { id: 'chk-3', text: '尝试建卡并 @Agent 协同编辑卡片', done: false },
        ]),
      ],
    );
    const seq = (
      await client.query<{ value: number }>('UPDATE event_counter SET value = value + 1 WHERE id = 1 RETURNING value')
    ).rows[0]!.value;
    await client.query(
      `INSERT INTO card_events(server_seq, id, project_id, card_id, type, actor_kind, actor_id, actor_name, data)
       VALUES($1, $2, $3, $4, 'card_created', 'human', 'local-user', '我', $5)`,
      [
        seq,
        randomUUID(),
        projectId,
        cardId,
        JSON.stringify({
          title: '欢迎使用 Slate：在卡片里直接 @Agent 协同干活',
          mentions: [],
          targetActorIds: [],
          routingReason: 'none',
        }),
      ],
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(config.databasePath);
  try {
    await seed(pool);
    console.log('SQLite V2 默认初始化完成');
  } finally {
    await pool.end();
  }
}
