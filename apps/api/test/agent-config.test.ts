import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_DEFAULT_NAME_POOL } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { BoardNotification } from '../src/domain/notifications.js';
import { BoardEventStreams } from '../src/http/event-stream.js';
import { createTestDatabase } from './test-database.js';

describe('Agent config, manual spawn & model probing API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let localDir: string;
  let uploadsDir: string;
  let published: BoardNotification[];
  let listDriverModelsMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    db = await createTestDatabase('agent-config');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-agent-cfg-sandbox-'));
    localDir = mkdtempSync(path.join(tmpdir(), 'wb-agent-cfg-local-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-agent-cfg-uploads-'));
    published = [];
    const streams = new BoardEventStreams();
    const originalPublish = streams.publish;
    streams.publish = n => {
      published.push(n);
      originalPublish(n);
    };
    listDriverModelsMock = vi.fn(async (driver: string) => {
      if (driver === 'antigravity') {
        return {
          driver: 'antigravity' as const,
          supported: true,
          models: [{ id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' }],
        };
      }
      if (driver === 'pi-agent') {
        return {
          driver: 'pi-agent' as const,
          supported: true,
          models: [{ id: 'gpt-6-sol', provider: 'openai-codex', label: 'openai-codex/gpt-6-sol' }],
        };
      }
      return { driver: driver as 'codex' | 'claude-code', supported: false, models: [] };
    });

    app = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      localDir,
      uploadsRoot: uploadsDir,
      streams,
      detectDrivers: async () => ['codex', 'antigravity', 'pi-agent'],
      listDriverModels: listDriverModelsMock,
      launchAgentCredential: async () => ({ started: true }),
      maxAgentsTotal: 10,
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(localDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('persists config on spawn & register, updates name/config with SSE command, and syncs via presence ack', async () => {
    const spawnRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/spawn',
      payload: {
        driver: 'pi-agent',
        name: 'Pi Fast',
        config: {
          provider: 'openai-codex',
          model: 'gpt-6-sol',
          effort: 'medium',
        },
      },
    });
    expect(spawnRes.statusCode).toBe(201);
    const spawned = spawnRes.json();
    expect(spawned.agent.name).toBe('Pi Fast');
    expect(spawned.agent.config).toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-sol',
      effort: 'medium',
    });

    const regRes = await app.inject({
      method: 'POST',
      url: '/v1/agents',
      payload: {
        name: 'Codex Deep',
        driver: 'codex',
        config: { model: 'gpt-5.4', effort: 'high' },
      },
    });
    expect(regRes.statusCode).toBe(201);
    const reg = regRes.json();
    expect(reg.agent.config).toEqual({ model: 'gpt-5.4', effort: 'high' });

    const autoNamedRegRes = await app.inject({
      method: 'POST',
      url: '/v1/agents',
      payload: { driver: 'antigravity' },
    });
    expect(autoNamedRegRes.statusCode).toBe(201);
    expect(AGENT_DEFAULT_NAME_POOL).toContain(autoNamedRegRes.json().agent.name);

    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/agents/me',
      headers: { authorization: `Bearer ${reg.token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().config).toEqual({ model: 'gpt-5.4', effort: 'high' });

    published.length = 0;
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${reg.agent.id}`,
      payload: {
        name: 'Codex Quick',
        config: { model: 'o3', effort: '' },
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().name).toBe('Codex Quick');
    expect(patchRes.json().config).toEqual({ model: 'o3' });
    expect(
      published.some(n => n.type === 'command' && n.command === 'agent-config-updated' && n.agentId === reg.agent.id),
    ).toBe(true);

    const presenceRes = await app.inject({
      method: 'POST',
      url: '/v1/agents/presence',
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {
        adapterInstanceId: 'inst-1',
        hostLabel: 'Mac',
        sseConnected: true,
        lastEventCursor: '0',
        loginState: 'logged_in',
      },
    });
    expect(presenceRes.statusCode).toBe(200);
    expect(presenceRes.json()).toMatchObject({
      ok: true,
      agentName: 'Codex Quick',
      agentConfig: { model: 'o3' },
    });
  });

  it('exposes installed drivers and driver models to humans and blocks agent tokens', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();

    const driversRes = await app.inject({ method: 'GET', url: '/v1/agents/drivers' });
    expect(driversRes.statusCode).toBe(200);
    expect(driversRes.json()).toEqual({
      installed: ['codex', 'antigravity', 'pi-agent'],
      all: ['codex', 'claude-code', 'antigravity', 'pi-agent'],
      totalAgents: 1,
      maxAgentsTotal: 10,
    });

    const modelsRes = await app.inject({ method: 'GET', url: '/v1/agents/drivers/antigravity/models?refresh=true' });
    expect(modelsRes.statusCode).toBe(200);
    expect(modelsRes.json()).toEqual({
      driver: 'antigravity',
      supported: true,
      models: [{ id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' }],
    });
    expect(listDriverModelsMock).toHaveBeenCalledWith('antigravity', { refresh: true });

    const unsupportedRes = await app.inject({ method: 'GET', url: '/v1/agents/drivers/codex/models' });
    expect(unsupportedRes.statusCode).toBe(200);
    expect(unsupportedRes.json()).toEqual({ driver: 'codex', supported: false, models: [] });

    const badDriverRes = await app.inject({ method: 'GET', url: '/v1/agents/drivers/unknown/models' });
    expect(badDriverRes.statusCode).toBe(400);

    const agentBlockedDrivers = await app.inject({
      method: 'GET',
      url: '/v1/agents/drivers',
      headers: { authorization: `Bearer ${reg.token}` },
    });
    expect(agentBlockedDrivers.statusCode).toBe(403);

    const agentBlockedModels = await app.inject({
      method: 'GET',
      url: '/v1/agents/drivers/antigravity/models',
      headers: { authorization: `Bearer ${reg.token}` },
    });
    expect(agentBlockedModels.statusCode).toBe(403);
  });
});
