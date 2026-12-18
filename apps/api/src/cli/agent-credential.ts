import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { driverTypeSchema } from '@slate/contracts';
import { config, repositoryRoot } from '../config.js';
import { migrate } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { registerAgent } from '../domain/agents.js';

const [driverArg, nameArg, projectIdArg] = process.argv.slice(2);
if (!driverArg || !nameArg) {
  console.error(
    `用法：pnpm --filter @slate/api agent:credential <${driverTypeSchema.options.join('|')}> <显示名> [PROJECT_UUID]`,
  );
  process.exit(1);
}

const driver = driverTypeSchema.parse(driverArg);
const pool = createPool(config.databasePath);
try {
  await migrate(pool);
  const { agent, token } = await registerAgent(pool, {
    driver,
    name: nameArg,
    projectId: projectIdArg ?? null,
  });
  const dir = path.join(repositoryRoot, '.local');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `agent-${driver}-${agent.id}.json`);
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(
      JSON.stringify(
        {
          apiBase: `http://127.0.0.1:${config.port}/v1`,
          token,
          agentId: agent.id,
          name: agent.name,
          driver: agent.driver,
          projectId: agent.projectId,
        },
        null,
        2,
      ),
    );
  } finally {
    await handle.close();
  }
  console.log(file);
} finally {
  await pool.end();
}
