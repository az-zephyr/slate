import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DriverType, driverLabels, driverTypeSchema } from '@slate/contracts';
import { z } from 'zod';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const local = path.join(root, '.local');
export const sandboxDefault = path.resolve(root, process.env.SLATE_SANDBOX ?? '../slate-agent-sandbox');

export function resolveUserPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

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
  if (!info.isFile() || (info.mode & 0o077) !== 0) {
    throw new Error('凭据必须是权限 0600 的本机文件');
  }
  const cred = credentialSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  assertLocalApi(cred.apiBase);
  return cred;
}

export async function ensureCredential(options: {
  driver: DriverType;
  name?: string;
  apiBase?: string;
  explicitFile?: string;
  projectId?: string | null;
}): Promise<{ file: string; credential: Credential }> {
  await mkdir(local, { recursive: true, mode: 0o700 });
  if (options.explicitFile) {
    const file = path.resolve(options.explicitFile);
    return { file, credential: await loadCredential(file) };
  }

  const apiBase = assertLocalApi(options.apiBase ?? 'http://127.0.0.1:3100/v1');
  const prefix = `agent-${options.driver}-`;
  const files = (await readdir(local)).filter(n => n.startsWith(prefix) && n.endsWith('.json')).sort();
  for (const name of files) {
    const file = path.join(local, name);
    try {
      const cred = await loadCredential(file);
      if (cred.apiBase !== apiBase || cred.driver !== options.driver) continue;
      if (options.name && cred.name !== options.name) continue;
      const res = await fetch(`${apiBase}/agents/me`, {
        headers: { authorization: `Bearer ${cred.token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (res.ok) return { file, credential: cred };
    } catch {
      /* try next */
    }
  }

  // Auto-register local CLI agent with loopback API for zero-friction startup.
  const displayName = options.name?.trim() || driverLabels[options.driver];
  const regRes = await fetch(`${apiBase}/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: displayName,
      driver: options.driver,
      projectId: options.projectId ?? null,
    }),
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!regRes.ok) {
    throw new Error(`自动注册本机 ${displayName} 失败（HTTP ${regRes.status}），请确认看板 API 已启动`);
  }
  const created = (await regRes.json()) as {
    agent: { id: string; name: string; driver: DriverType; projectId: string | null };
    token: string;
  };
  const credential: Credential = {
    apiBase,
    token: created.token,
    agentId: created.agent.id,
    name: created.agent.name,
    driver: created.agent.driver,
    projectId: created.agent.projectId,
  };
  const file = path.join(local, `agent-${credential.driver}-${credential.agentId}.json`);
  await atomicJson(file, credential);
  return { file, credential };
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
