import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parsePositiveIntEnv } from '../src/config.js';
import { AGENT_DEFAULT_NAME_POOL, DEFAULT_MAX_AGENTS_TOTAL, pickNextAgentName } from '../src/domain/agents.js';
import { createTestDatabase } from './test-database.js';

describe('Agent multi-instance spawn and Agent-to-Agent mentions', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let localDir: string;
  let uploadsDir: string;
  let launchedFiles: string[];

  const post = (url: string, payload: Record<string, unknown>, token?: string) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });

  beforeEach(async () => {
    db = await createTestDatabase('multi-instance');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-sandbox-'));
    localDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-local-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-uploads-'));
    launchedFiles = [];
    app = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      localDir,
      uploadsRoot: uploadsDir,
      detectDrivers: async () => ['codex', 'antigravity'],
      launchAgentCredential: async file => {
        launchedFiles.push(file);
        return { started: true };
      },
      maxAgentsTotal: 3,
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(localDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('picks unique short names from pool with fallback and parses global limit env', () => {
    expect(AGENT_DEFAULT_NAME_POOL).toHaveLength(50);
    expect(new Set(AGENT_DEFAULT_NAME_POOL).size).toBe(50);

    const first = pickNextAgentName([], 'codex', () => 0);
    expect(first).toBe(AGENT_DEFAULT_NAME_POOL[0]);
    expect(pickNextAgentName([first.toLowerCase()], 'codex', () => 0)).toBe(AGENT_DEFAULT_NAME_POOL[1]);
    expect(pickNextAgentName(AGENT_DEFAULT_NAME_POOL, 'codex', () => 0)).toBe(`${AGENT_DEFAULT_NAME_POOL[0]} #2`);
    expect(pickNextAgentName([...AGENT_DEFAULT_NAME_POOL, `${AGENT_DEFAULT_NAME_POOL[0]} #2`], 'codex', () => 0)).toBe(
      `${AGENT_DEFAULT_NAME_POOL[1]} #2`,
    );
    expect(
      pickNextAgentName(
        [...AGENT_DEFAULT_NAME_POOL, ...AGENT_DEFAULT_NAME_POOL.map(name => `${name} #2`)],
        'codex',
        () => 0,
      ),
    ).toBe(`${AGENT_DEFAULT_NAME_POOL[0]} #3`);

    expect(DEFAULT_MAX_AGENTS_TOTAL).toBe(20);
    expect(parsePositiveIntEnv(undefined, 20, 'TEST')).toBe(20);
    expect(parsePositiveIntEnv('10', 20, 'TEST')).toBe(10);
    expect(() => parsePositiveIntEnv('0', 20, 'TEST')).toThrow(/TEST/);
  });

  it('enforces spawn validation, global limit, cursor init and delete cleanup', async () => {
    expect((await post('/v1/agents/spawn', {})).statusCode).toBe(400);
    expect((await post('/v1/agents/spawn', { driver: 'pi-agent' })).statusCode).toBe(400);

    const project = (await post('/v1/projects', { name: 'Multi', rootPath: sandboxDir })).json();
    await post('/v1/cards', { projectId: project.id, title: 'History' });

    const s1 = (await post('/v1/agents/spawn', { driver: 'codex' })).json();
    expect(s1.started).toBe(true);
    expect(AGENT_DEFAULT_NAME_POOL).toContain(s1.agent.name);
    expect(launchedFiles).toHaveLength(1);

    const cred1Path = path.join(localDir, `agent-codex-${s1.agent.id}.json`);
    const cursor1Path = path.join(localDir, `agent-cursor-${s1.agent.id}.json`);
    const cred1 = JSON.parse(readFileSync(cred1Path, 'utf8'));
    expect(Number(JSON.parse(readFileSync(cursor1Path, 'utf8')).cursor)).toBeGreaterThan(0);

    // Agent omits driver -> defaults to own driver; 3rd same-driver succeeds, 4th hits global cap = 3
    const s2 = (await post('/v1/agents/spawn', {}, cred1.token)).json();
    expect(s2.agent.driver).toBe('codex');
    expect(AGENT_DEFAULT_NAME_POOL).toContain(s2.agent.name);
    expect(s2.agent.name).not.toBe(s1.agent.name);
    expect((await post('/v1/agents/spawn', { driver: 'codex' })).statusCode).toBe(201);
    expect((await post('/v1/agents/spawn', { driver: 'antigravity' })).statusCode).toBe(422);

    // Deleting agent removes local credential & cursor files
    expect((await app.inject({ method: 'DELETE', url: `/v1/agents/${s1.agent.id}` })).statusCode).toBe(200);
    expect(existsSync(cred1Path)).toBe(false);
    expect(existsSync(cursor1Path)).toBe(false);
  });

  it('routes explicit Agent mentions on comment/createCard while blocking self and implicit wakeups', async () => {
    const regA = (await post('/v1/agents', { name: 'Codex #1', driver: 'codex' })).json();
    const regB = (await post('/v1/agents', { name: 'Codex #2', driver: 'codex' })).json();
    const project = (
      await post('/v1/projects', { name: 'Collab', rootPath: sandboxDir, defaultAgentId: regA.agent.id })
    ).json();
    const card = (await post('/v1/cards', { projectId: project.id, title: 'Main', autoStart: true })).json();

    // Plain comment without mentions -> no implicit wakeup
    const plain = (await post(`/v1/cards/${card.id}/comments`, { text: 'Progress' }, regA.token)).json();
    expect(plain.data).toMatchObject({ targetActorIds: [], routingReason: 'none' });

    // Explicit mention strips self and targets peer; responses transitions pending -> responded
    const mentioned = (
      await post(
        `/v1/cards/${card.id}/comments`,
        { text: 'Review', mentions: [regA.agent.id, regB.agent.id] },
        regA.token,
      )
    ).json();
    expect(mentioned.data).toMatchObject({ targetActorIds: [regB.agent.id], routingReason: 'mention' });

    const before = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(before.events.find((e: { id: string }) => e.id === mentioned.id).responses[0]).toMatchObject({
      agentId: regB.agent.id,
      status: 'pending',
    });

    await post(`/v1/cards/${card.id}/comments`, { text: 'LGTM', replyTo: mentioned.id }, regB.token);
    const after = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(after.events.find((e: { id: string }) => e.id === mentioned.id).responses[0].status).toBe('responded');

    // Sub-card creation: no mentions -> silent; explicit mentions -> targets peer (self excluded)
    const subSilent = (
      await post('/v1/cards', { projectId: project.id, parentId: card.id, title: 'S1' }, regA.token)
    ).json();
    expect(subSilent.events[0].data.targetActorIds).toEqual([]);

    const subMention = (
      await post(
        '/v1/cards',
        {
          projectId: project.id,
          parentId: card.id,
          title: 'S2',
          status: 'open',
          mentions: [regA.agent.id, regB.agent.id],
        },
        regA.token,
      )
    ).json();
    expect(subMention.events[0].data).toMatchObject({ targetActorIds: [regB.agent.id], routingReason: 'mention' });
  });
});
