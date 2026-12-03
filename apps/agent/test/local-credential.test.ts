import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { atomicJson, type Credential, ensureCredential, loadCredential } from '../src/local.js';

const API_BASE = 'http://127.0.0.1:3100/v1';
const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AGENT_GLOBAL = '11111111-1111-4111-8111-111111111111';
const AGENT_PROJ_A = '22222222-2222-4222-8222-222222222222';
const AGENT_NEW = '33333333-3333-4333-8333-333333333333';

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'slate-cred-test-'));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function writeCred(dir: string, cred: Credential) {
  const file = path.join(dir, `agent-${cred.driver}-${cred.agentId}.json`);
  await atomicJson(file, cred);
  return file;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('ensureCredential', () => {
  it('reuses only the credential matching the requested projectId', async () => {
    const dir = await makeTempDir();
    const globalCred: Credential = {
      apiBase: API_BASE,
      token: 'global-token-1234567890',
      agentId: AGENT_GLOBAL,
      name: 'Codex',
      driver: 'codex',
      projectId: null,
    };
    const projACred: Credential = {
      apiBase: API_BASE,
      token: 'proja-token-1234567890',
      agentId: AGENT_PROJ_A,
      name: 'Codex',
      driver: 'codex',
      projectId: PROJECT_A,
    };
    await writeCred(dir, globalCred);
    const projAFile = await writeCred(dir, projACred);

    const registeredBodies: unknown[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization');
      if (url === `${API_BASE}/agents/me` && auth === `Bearer ${globalCred.token}`) {
        return jsonResponse({ id: AGENT_GLOBAL, name: 'Codex', driver: 'codex', projectId: null });
      }
      if (url === `${API_BASE}/agents/me` && auth === `Bearer ${projACred.token}`) {
        return jsonResponse({ id: AGENT_PROJ_A, name: 'Codex', driver: 'codex', projectId: PROJECT_A });
      }
      if (url === `${API_BASE}/agents` && init?.method === 'POST') {
        registeredBodies.push(JSON.parse(String(init.body)));
      }
      return jsonResponse({ message: 'unexpected' }, 500);
    };

    const result = await ensureCredential({
      driver: 'codex',
      apiBase: API_BASE,
      projectId: PROJECT_A,
      localDir: dir,
      fetcher,
    });

    expect(result.file).toBe(projAFile);
    expect(result.credential.agentId).toBe(AGENT_PROJ_A);
    expect(result.credential.projectId).toBe(PROJECT_A);
    expect(registeredBodies).toHaveLength(0);
  });

  it('registers a new project-scoped credential instead of reusing global or another project credential', async () => {
    const dir = await makeTempDir();
    const globalCred: Credential = {
      apiBase: API_BASE,
      token: 'global-token-1234567890',
      agentId: AGENT_GLOBAL,
      name: 'Codex',
      driver: 'codex',
      projectId: null,
    };
    const projACred: Credential = {
      apiBase: API_BASE,
      token: 'proja-token-1234567890',
      agentId: AGENT_PROJ_A,
      name: 'Codex',
      driver: 'codex',
      projectId: PROJECT_A,
    };
    await writeCred(dir, globalCred);
    await writeCred(dir, projACred);

    let registerPayload: Record<string, unknown> | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization');
      if (url === `${API_BASE}/agents/me` && auth === `Bearer ${globalCred.token}`) {
        return jsonResponse({ id: AGENT_GLOBAL, name: 'Codex', driver: 'codex', projectId: null });
      }
      if (url === `${API_BASE}/agents/me` && auth === `Bearer ${projACred.token}`) {
        return jsonResponse({ id: AGENT_PROJ_A, name: 'Codex', driver: 'codex', projectId: PROJECT_A });
      }
      if (url === `${API_BASE}/agents` && init?.method === 'POST') {
        registerPayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(
          {
            agent: { id: AGENT_NEW, name: 'Codex', driver: 'codex', projectId: PROJECT_B },
            token: 'projb-token-1234567890',
          },
          201,
        );
      }
      return jsonResponse({ message: 'unexpected' }, 500);
    };

    const result = await ensureCredential({
      driver: 'codex',
      apiBase: API_BASE,
      projectId: PROJECT_B,
      localDir: dir,
      fetcher,
    });

    expect(registerPayload).toEqual({ name: 'Codex', driver: 'codex', projectId: PROJECT_B });
    expect(result.credential.agentId).toBe(AGENT_NEW);
    expect(result.credential.projectId).toBe(PROJECT_B);
    expect(result.file).toBe(path.join(dir, `agent-codex-${AGENT_NEW}.json`));

    const fileStat = await stat(result.file);
    expect(fileStat.mode & 0o077).toBe(0);
    expect(await loadCredential(result.file)).toEqual(result.credential);
  });

  it('skips project-scoped credentials when starting in global mode (no projectId)', async () => {
    const dir = await makeTempDir();
    const projACred: Credential = {
      apiBase: API_BASE,
      token: 'proja-token-1234567890',
      agentId: AGENT_PROJ_A,
      name: 'Codex',
      driver: 'codex',
      projectId: PROJECT_A,
    };
    await writeCred(dir, projACred);

    let registerPayload: Record<string, unknown> | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === `${API_BASE}/agents/me`) {
        return jsonResponse({ id: AGENT_PROJ_A, name: 'Codex', driver: 'codex', projectId: PROJECT_A });
      }
      if (url === `${API_BASE}/agents` && init?.method === 'POST') {
        registerPayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(
          {
            agent: { id: AGENT_GLOBAL, name: 'Codex', driver: 'codex', projectId: null },
            token: 'global-token-1234567890',
          },
          201,
        );
      }
      return jsonResponse({ message: 'unexpected' }, 500);
    };

    const result = await ensureCredential({
      driver: 'codex',
      apiBase: API_BASE,
      localDir: dir,
      fetcher,
    });

    expect(registerPayload).toEqual({ name: 'Codex', driver: 'codex', projectId: null });
    expect(result.credential.agentId).toBe(AGENT_GLOBAL);
    expect(result.credential.projectId).toBeNull();
  });

  it('uses authoritative server projectId and name from /agents/me and syncs drifted local metadata', async () => {
    const dir = await makeTempDir();
    // Local file still has stale global projectId & old name, but server was updated to PROJECT_A & 'Codex 后端'.
    const staleCred: Credential = {
      apiBase: API_BASE,
      token: 'stale-token-1234567890',
      agentId: AGENT_PROJ_A,
      name: 'Codex',
      driver: 'codex',
      projectId: null,
    };
    const file = await writeCred(dir, staleCred);

    const fetcher: typeof fetch = async input => {
      const url = String(input);
      if (url === `${API_BASE}/agents/me`) {
        return jsonResponse({ id: AGENT_PROJ_A, name: 'Codex 后端', driver: 'codex', projectId: PROJECT_A });
      }
      return jsonResponse({ message: 'should not register' }, 500);
    };

    const result = await ensureCredential({
      driver: 'codex',
      name: '  Codex 后端  ',
      apiBase: API_BASE,
      projectId: PROJECT_A,
      localDir: dir,
      fetcher,
    });

    expect(result.file).toBe(file);
    expect(result.credential.name).toBe('Codex 后端');
    expect(result.credential.projectId).toBe(PROJECT_A);

    const persisted = JSON.parse(await readFile(file, 'utf8')) as Credential;
    expect(persisted.name).toBe('Codex 后端');
    expect(persisted.projectId).toBe(PROJECT_A);
  });

  it('validates projectId against explicit credential file when both are provided', async () => {
    const dir = await makeTempDir();
    const projACred: Credential = {
      apiBase: API_BASE,
      token: 'proja-token-1234567890',
      agentId: AGENT_PROJ_A,
      name: 'Codex',
      driver: 'codex',
      projectId: PROJECT_A,
    };
    const file = await writeCred(dir, projACred);

    const okWithoutProject = await ensureCredential({
      driver: 'codex',
      explicitFile: file,
      localDir: dir,
    });
    expect(okWithoutProject.credential.projectId).toBe(PROJECT_A);

    const okMatchingProject = await ensureCredential({
      driver: 'codex',
      explicitFile: file,
      projectId: PROJECT_A,
      localDir: dir,
    });
    expect(okMatchingProject.credential.projectId).toBe(PROJECT_A);

    await expect(
      ensureCredential({
        driver: 'codex',
        explicitFile: file,
        projectId: PROJECT_B,
        localDir: dir,
      }),
    ).rejects.toThrow('不匹配');
  });

  it('rejects malformed projectId before network calls and surfaces server registration error message', async () => {
    const dir = await makeTempDir();
    let fetchCalls = 0;
    const countingFetcher: typeof fetch = async () => {
      fetchCalls += 1;
      return jsonResponse({ message: '项目不存在' }, 404);
    };

    await expect(
      ensureCredential({
        driver: 'codex',
        apiBase: API_BASE,
        projectId: 'not-a-uuid',
        localDir: dir,
        fetcher: countingFetcher,
      }),
    ).rejects.toThrow('项目 ID 必须是合法 UUID');
    expect(fetchCalls).toBe(0);

    await expect(
      ensureCredential({
        driver: 'codex',
        apiBase: API_BASE,
        projectId: PROJECT_B,
        localDir: dir,
        fetcher: countingFetcher,
      }),
    ).rejects.toThrow('项目不存在');
    expect(fetchCalls).toBe(1);
  });
});
