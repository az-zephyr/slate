import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { driverTypeSchema } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parsePositiveIntEnv } from '../src/config.js';
import { DEFAULT_MAX_AGENTS_PER_DRIVER, DEFAULT_MAX_AGENTS_TOTAL, pickNextAgentName } from '../src/domain/agents.js';
import { createTestDatabase } from './test-database.js';

describe('Agent multi-instance spawn and Agent-to-Agent mentions', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let localDir: string;
  let uploadsDir: string;
  let installedDrivers: Array<'codex' | 'claude-code' | 'antigravity' | 'pi-agent'>;
  let launchedFiles: string[];

  beforeEach(async () => {
    db = await createTestDatabase('multi-instance');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-sandbox-'));
    localDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-local-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-mi-uploads-'));
    installedDrivers = ['codex', 'antigravity'];
    launchedFiles = [];
    app = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      localDir,
      uploadsRoot: uploadsDir,
      detectDrivers: async () => [...installedDrivers],
      launchAgentCredential: async file => {
        launchedFiles.push(file);
        return { started: true };
      },
      maxAgentsPerDriver: 2,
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

  it('picks sequential default names per driver and parses instance limit config', () => {
    expect(pickNextAgentName([], 'codex')).toBe('Codex');
    expect(pickNextAgentName(['Codex'], 'codex')).toBe('Codex #2');
    expect(pickNextAgentName(['Codex', 'Codex #2'], 'codex')).toBe('Codex #3');
    expect(pickNextAgentName(['Codex', 'Codex #3'], 'codex')).toBe('Codex #2');

    expect(DEFAULT_MAX_AGENTS_PER_DRIVER).toBe(5);
    expect(DEFAULT_MAX_AGENTS_TOTAL).toBe(20);
    expect(parsePositiveIntEnv(undefined, 5, 'TEST')).toBe(5);
    expect(parsePositiveIntEnv('10', 5, 'TEST')).toBe(10);
    expect(() => parsePositiveIntEnv('0', 5, 'TEST')).toThrow(/TEST/);
    expect(() => parsePositiveIntEnv('abc', 5, 'TEST')).toThrow(/TEST/);
  });

  it('exposes installed drivers and enforces spawn validation, limits, cursor init, heartbeat name sync and cleanup', async () => {
    const driversRes = await app.inject({ method: 'GET', url: '/v1/agents/drivers' });
    expect(driversRes.statusCode).toBe(200);
    expect(driversRes.json()).toEqual({
      drivers: [...driverTypeSchema.options],
      installed: ['codex', 'antigravity'],
    });

    // Human spawn requires driver
    const missingDriver = await app.inject({ method: 'POST', url: '/v1/agents/spawn', payload: {} });
    expect(missingDriver.statusCode).toBe(400);

    // Rejects uninstalled driver
    const notInstalled = await app.inject({
      method: 'POST',
      url: '/v1/agents/spawn',
      payload: { driver: 'pi-agent' },
    });
    expect(notInstalled.statusCode).toBe(400);

    // Create a project and card first so server_seq > 0
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'Multi', rootPath: sandboxDir } })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: { projectId: project.id, title: 'History card' },
    });

    // Spawn first codex instance as human
    const spawn1 = await app.inject({ method: 'POST', url: '/v1/agents/spawn', payload: { driver: 'codex' } });
    expect(spawn1.statusCode).toBe(201);
    const s1 = spawn1.json();
    expect(s1.started).toBe(true);
    expect(s1.agent.name).toBe('Codex');
    expect(launchedFiles).toHaveLength(1);

    // Verify credential & cursor files written at latest server_seq
    const cred1Path = path.join(localDir, `agent-codex-${s1.agent.id}.json`);
    const cursor1Path = path.join(localDir, `agent-cursor-${s1.agent.id}.json`);
    expect(existsSync(cred1Path)).toBe(true);
    expect(existsSync(cursor1Path)).toBe(true);
    const cred1 = JSON.parse(readFileSync(cred1Path, 'utf8'));
    const cursor1 = JSON.parse(readFileSync(cursor1Path, 'utf8'));
    expect(Number(cursor1.cursor)).toBeGreaterThan(0);

    // Agent spawns same driver without passing driver explicitly
    const spawn2 = await app.inject({
      method: 'POST',
      url: '/v1/agents/spawn',
      headers: { authorization: `Bearer ${cred1.token}` },
      payload: {},
    });
    expect(spawn2.statusCode).toBe(201);
    expect(spawn2.json().agent.name).toBe('Codex #2');
    expect(spawn2.json().agent.driver).toBe('codex');

    // Per-driver limit (maxAgentsPerDriver = 2) blocks 3rd codex
    const spawn3 = await app.inject({ method: 'POST', url: '/v1/agents/spawn', payload: { driver: 'codex' } });
    expect(spawn3.statusCode).toBe(422);

    // 3rd total agent of another installed driver succeeds, 4th blocked by maxAgentsTotal = 3
    const spawnAg = await app.inject({ method: 'POST', url: '/v1/agents/spawn', payload: { driver: 'antigravity' } });
    expect(spawnAg.statusCode).toBe(201);
    const spawnOverTotal = await app.inject({
      method: 'POST',
      url: '/v1/agents/spawn',
      payload: { driver: 'antigravity' },
    });
    expect(spawnOverTotal.statusCode).toBe(422);

    // Rename & heartbeat returns updated name
    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${s1.agent.id}`,
      payload: { name: 'Codex-Main' },
    });
    expect(renameRes.statusCode).toBe(200);
    const presenceRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: { authorization: `Bearer ${cred1.token}` },
      payload: {
        adapterInstanceId: 'inst-1',
        hostLabel: 'local',
        sseConnected: true,
        lastEventCursor: '1',
        loginState: 'logged_in',
      },
    });
    expect(presenceRes.statusCode).toBe(200);
    expect(presenceRes.json().name).toBe('Codex-Main');

    // Delete agent cleans up local credential and cursor files
    const delRes = await app.inject({ method: 'DELETE', url: `/v1/agents/${s1.agent.id}` });
    expect(delRes.statusCode).toBe(200);
    expect(existsSync(cred1Path)).toBe(false);
    expect(existsSync(cursor1Path)).toBe(false);
  });

  it('routes explicit Agent-to-Agent mentions on comment and createCard while blocking self and implicit wakeups', async () => {
    const regA = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex #1', driver: 'codex' } })
    ).json();
    const regB = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex #2', driver: 'codex' } })
    ).json();
    const headerA = { authorization: `Bearer ${regA.token}` };
    const headerB = { authorization: `Bearer ${regB.token}` };

    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'Collab', rootPath: sandboxDir, defaultAgentId: regA.agent.id },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Main card', status: 'doing' },
      })
    ).json();

    // Plain agent comment without mentions -> no implicit wakeup
    const plainComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: headerA,
        payload: { text: 'Progress update only' },
      })
    ).json();
    expect(plainComment.data.targetActorIds).toEqual([]);
    expect(plainComment.data.routingReason).toBe('none');

    // Agent comment mentioning self + peer -> self stripped, peer targeted
    const mentionComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: headerA,
        payload: { text: 'Please review this branch', mentions: [regA.agent.id, regB.agent.id] },
      })
    ).json();
    expect(mentionComment.data.targetActorIds).toEqual([regB.agent.id]);
    expect(mentionComment.data.mentions).toEqual([regB.agent.id]);
    expect(mentionComment.data.routingReason).toBe('mention');

    // Card detail computes responses for Agent-authored targeted comment (pending -> responded)
    const detailBefore = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const evBefore = detailBefore.events.find((e: { id: string }) => e.id === mentionComment.id);
    expect(evBefore.responses).toEqual([
      { agentId: regB.agent.id, agentName: 'Codex #2', driver: 'codex', status: 'pending' },
    ]);

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: headerB,
      payload: { text: 'LGTM!', replyTo: mentionComment.id },
    });

    const detailAfter = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const evAfter = detailAfter.events.find((e: { id: string }) => e.id === mentionComment.id);
    expect(evAfter.responses[0].status).toBe('responded');

    // Agent creates sub-card without mentions -> no implicit wakeup
    const subNoMention = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        headers: headerA,
        payload: { projectId: project.id, parentId: card.id, title: 'Sub silent', status: 'doing' },
      })
    ).json();
    expect(subNoMention.events[0].data.targetActorIds).toEqual([]);

    // Agent creates sub-card with explicit mention (self excluded) -> targets peer
    const subMention = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        headers: headerA,
        payload: {
          projectId: project.id,
          parentId: card.id,
          title: 'Sub parallel',
          status: 'doing',
          mentions: [regA.agent.id, regB.agent.id],
        },
      })
    ).json();
    expect(subMention.events[0].data.targetActorIds).toEqual([regB.agent.id]);
    expect(subMention.events[0].data.routingReason).toBe('mention');
  });
});
