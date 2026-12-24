import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DriverType, driverLabels, driverTypeSchema } from '@slate/contracts';
import { z } from 'zod';

export { resolveUserPath } from '../../../scripts/git-worktree.mjs';

function resolvePackageRoot(): string {
  if (process.env.SLATE_PACKAGE_ROOT) return path.resolve(process.env.SLATE_PACKAGE_ROOT);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../..', '../..']) {
    const candidate = path.resolve(currentDir, rel);
    if (existsSync(path.join(candidate, 'scripts/slate-cli.mjs'))) return candidate;
  }
  return path.resolve(currentDir, '../../..');
}

export const root = resolvePackageRoot();
export const local = process.env.SLATE_HOME ? path.resolve(process.env.SLATE_HOME) : path.join(root, '.local');
export const sandboxDefault = process.env.SLATE_SANDBOX
  ? path.resolve(process.env.SLATE_HOME ? local : root, process.env.SLATE_SANDBOX)
  : process.env.SLATE_HOME
    ? path.join(local, 'sandbox')
    : path.resolve(root, '../slate-agent-sandbox');

export const credentialSchema = z.object({
  apiBase: z.string().url(),
  token: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/),
  agentId: z.string().uuid(),
  name: z.string().min(1),
  driver: driverTypeSchema,
  projectId: z.string().uuid().nullable().optional(),
});
export type Credential = z.infer<typeof credentialSchema>;

export function assertLocalApi(base: string) {
  const url = new URL(base);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/v1'
  ) {
    throw new Error('API 必须是本机回环 /v1 地址');
  }
  return base;
}

export async function atomicJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export async function loadCredential(file: string): Promise<Credential> {
  const info = await stat(file);
  if (!info.isFile()) {
    throw new Error('凭据必须是本机普通文件');
  }
  const cred = credentialSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  assertLocalApi(cred.apiBase);
  return cred;
}

const agentMeSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  driver: driverTypeSchema,
  projectId: z.string().uuid().nullable().optional(),
});

const agentRegisterResponseSchema = z.object({
  agent: z.object({
    id: z.string().uuid(),
    name: z.string().min(1),
    driver: driverTypeSchema,
    projectId: z.string().uuid().nullable(),
  }),
  token: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/),
});

export async function ensureCredential(options: {
  driver: DriverType;
  name?: string;
  apiBase?: string;
  explicitFile?: string;
  projectId?: string | null;
  localDir?: string;
  fetcher?: typeof fetch;
}): Promise<{ file: string; credential: Credential }> {
  const baseDir = options.localDir ?? local;
  const fetcher = options.fetcher ?? fetch;
  const normalizedProjectId = typeof options.projectId === 'string' ? options.projectId.trim() : options.projectId;
  const expectedProjectId =
    normalizedProjectId === undefined || normalizedProjectId === null
      ? null
      : z.string().uuid('项目 ID 必须是合法 UUID').parse(normalizedProjectId);
  const requestedName = options.name?.trim() || undefined;

  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  if (options.explicitFile) {
    const file = path.resolve(options.explicitFile);
    const credential = await loadCredential(file);
    if (options.projectId !== undefined && (credential.projectId ?? null) !== expectedProjectId) {
      throw new Error(
        `凭据文件所属项目（${credential.projectId ?? '全局'}）与指定的项目（${expectedProjectId ?? '全局'}）不匹配`,
      );
    }
    return { file, credential };
  }

  const apiBase = assertLocalApi(options.apiBase ?? 'http://127.0.0.1:3100/v1');
  const prefix = `agent-${options.driver}-`;
  const files = (await readdir(baseDir)).filter(n => n.startsWith(prefix) && n.endsWith('.json')).sort();
  for (const name of files) {
    const file = path.join(baseDir, name);
    try {
      const cred = await loadCredential(file);
      if (cred.apiBase !== apiBase || cred.driver !== options.driver) continue;
      const res = await fetcher(`${apiBase}/agents/me`, {
        headers: { authorization: `Bearer ${cred.token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (!res.ok) continue;
      const parsedMe = agentMeSchema.safeParse(await res.json().catch(() => null));
      if (!parsedMe.success) continue;
      const me = parsedMe.data;
      const serverProjectId = me.projectId ?? null;
      if (me.id !== cred.agentId || me.driver !== options.driver) continue;
      if (serverProjectId !== expectedProjectId) continue;
      if (requestedName && me.name !== requestedName) continue;

      const synced: Credential = {
        ...cred,
        name: me.name,
        projectId: serverProjectId,
      };
      if (me.name !== cred.name || serverProjectId !== (cred.projectId ?? null)) {
        await atomicJson(file, synced).catch(() => {});
      }
      return { file, credential: synced };
    } catch {
      /* try next */
    }
  }

  // Auto-register local CLI agent with loopback API for zero-friction startup.
  const displayName = requestedName || driverLabels[options.driver];
  const regRes = await fetcher(`${apiBase}/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(requestedName ? { name: requestedName } : {}),
      driver: options.driver,
      projectId: expectedProjectId,
    }),
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!regRes.ok) {
    const body = (await regRes.json().catch(() => null)) as { message?: unknown } | null;
    const detail =
      body && typeof body === 'object' && typeof body.message === 'string' && body.message.trim()
        ? body.message.trim()
        : '请确认看板 API 已启动';
    throw new Error(`自动注册本机 ${displayName} 失败（HTTP ${regRes.status}）：${detail}`);
  }
  const created = agentRegisterResponseSchema.parse(await regRes.json());
  const credential: Credential = {
    apiBase,
    token: created.token,
    agentId: created.agent.id,
    name: created.agent.name,
    driver: created.agent.driver,
    projectId: created.agent.projectId,
  };
  const file = path.join(baseDir, `agent-${credential.driver}-${credential.agentId}.json`);
  await atomicJson(file, credential);
  return { file, credential };
}

export async function cleanupStaleAgentFiles(agentId: string, localDir = local): Promise<void> {
  try {
    const entries = await readdir(localDir);
    const targets = entries.filter(
      name =>
        (name.startsWith('agent-') && name.endsWith(`-${agentId}.json`)) ||
        name === `agent-cursor-${agentId}.json` ||
        name === `agent-sessions-${agentId}.json`,
    );
    await Promise.all(targets.map(name => unlink(path.join(localDir, name)).catch(() => {})));
  } catch {
    /* ignore missing directory */
  }
}

export async function discoverValidCredentials(options?: {
  apiBase?: string;
  localDir?: string;
  drivers?: DriverType[];
  fetcher?: typeof fetch;
}): Promise<{
  valid: Array<{ file: string; credential: Credential }>;
  removed: string[];
}> {
  const baseDir = options?.localDir ?? local;
  const apiBase = assertLocalApi(options?.apiBase ?? 'http://127.0.0.1:3100/v1');
  const fetcher = options?.fetcher ?? fetch;
  const driverSet = options?.drivers ? new Set(options.drivers) : null;

  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  const files = (await readdir(baseDir))
    .filter(
      name =>
        name.startsWith('agent-') &&
        name.endsWith('.json') &&
        !name.startsWith('agent-cursor-') &&
        !name.startsWith('agent-sessions-'),
    )
    .sort();

  const valid: Array<{ file: string; credential: Credential }> = [];
  const removed: string[] = [];
  const seenAgentIds = new Set<string>();

  for (const name of files) {
    const file = path.join(baseDir, name);
    let cred: Credential;
    try {
      cred = await loadCredential(file);
    } catch {
      continue;
    }
    if (cred.apiBase !== apiBase) continue;
    if (driverSet && !driverSet.has(cred.driver)) continue;
    if (seenAgentIds.has(cred.agentId)) continue;

    try {
      const res = await fetcher(`${apiBase}/agents/me`, {
        headers: { authorization: `Bearer ${cred.token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (res.status === 401 || res.status === 403) {
        await cleanupStaleAgentFiles(cred.agentId, baseDir);
        removed.push(file);
        continue;
      }
      if (!res.ok) continue;
      const parsedMe = agentMeSchema.safeParse(await res.json().catch(() => null));
      if (!parsedMe.success) continue;
      const me = parsedMe.data;
      if (me.id !== cred.agentId || me.driver !== cred.driver) continue;

      const serverProjectId = me.projectId ?? null;
      const synced: Credential = {
        ...cred,
        name: me.name,
        projectId: serverProjectId,
      };
      if (me.name !== cred.name || serverProjectId !== (cred.projectId ?? null)) {
        await atomicJson(file, synced).catch(() => {});
      }
      seenAgentIds.add(synced.agentId);
      valid.push({ file, credential: synced });
    } catch {
      /* transient error: keep file untouched */
    }
  }

  return { valid, removed };
}

export async function processLock(agentId: string) {
  await mkdir(local, { recursive: true, mode: 0o700 });
  const file = path.join(local, `agent-loop-${agentId}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return async () => {
        await unlink(file).catch(() => {});
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(await readFile(file, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        await unlink(file).catch(() => {});
        continue;
      }
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
          await unlink(file).catch(() => {});
          continue;
        }
        throw err;
      }
      throw new Error(`Agent (${agentId}) 已有接入进程在运行（PID ${pid}）`);
    }
  }
  throw new Error('获取 Agent 进程锁失败');
}
