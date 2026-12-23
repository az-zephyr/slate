import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardSummary } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Pool } from '../src/db/pool.js';
import { createTestDatabase } from './test-database.js';

describe('Card wall placements and human read state persistence', () => {
  let pool: Pool;
  let cleanupDb: () => Promise<void>;
  let app: FastifyInstance;
  let sandboxDir: string;

  beforeAll(async () => {
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'slate-board-state-'));
    const db = await createTestDatabase('card-board-state');
    pool = db.pool;
    cleanupDb = db.cleanup;
    app = await createApp({ pool, sandboxRoot: sandboxDir });
  });

  afterAll(async () => {
    await app.close();
    await cleanupDb();
    rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('persists per-view wall placements without bumping card version and rejects agent writes', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '布局持久化项目', rootPath: sandboxDir },
      })
    ).json();

    const agent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'Codex', driver: 'codex', projectId: project.id },
      })
    ).json();
    const agentHeader = { authorization: `Bearer ${agent.token}` };

    const created = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: {
          projectId: project.id,
          title: '带初始坐标的卡片',
          placement: { x: 142.4, y: 68.7 },
        },
      })
    ).json();

    expect(created.wallPlacements).toEqual({ open: { x: 142, y: 69 } });
    expect(created.version).toBe(1);

    // Update done view placement while preserving open view placement
    const patchDone = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${created.id}/placement`,
      payload: { view: 'done', point: { x: 24, y: 310 } },
    });
    expect(patchDone.statusCode).toBe(200);
    expect(patchDone.json().wallPlacements).toEqual({
      open: { x: 142, y: 69 },
      done: { x: 24, y: 310 },
    });

    // Clear open view placement
    const clearOpen = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${created.id}/placement`,
      payload: { view: 'open', point: null },
    });
    expect(clearOpen.statusCode).toBe(200);
    expect(clearOpen.json().wallPlacements).toEqual({ done: { x: 24, y: 310 } });

    // Listing cards returns persisted placements and card version remains untouched
    const list: CardSummary[] = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    const found = list.find(c => c.id === created.id);
    expect(found?.wallPlacements).toEqual({ done: { x: 24, y: 310 } });
    expect(found?.version).toBe(1);

    // Agents cannot mutate human wall placement
    const agentAttempt = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${created.id}/placement`,
      headers: agentHeader,
      payload: { view: 'open', point: { x: 10, y: 10 } },
    });
    expect(agentAttempt.statusCode).toBe(403);
  });

  it('tracks exact unread agent comment counts in SQLite and clears them via POST /read', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '未读持久化项目', rootPath: sandboxDir },
      })
    ).json();

    const agent = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: `Agent-${randomUUID().slice(0, 6)}`, driver: 'codex', projectId: project.id },
      })
    ).json();
    const agentHeader = { authorization: `Bearer ${agent.token}` };

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '未读测试卡' },
      })
    ).json();

    const fetchSummary = async (): Promise<CardSummary> => {
      const list: CardSummary[] = (
        await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })
      ).json();
      return list.find(c => c.id === card.id)!;
    };

    expect((await fetchSummary()).unreadAgentCommentCount).toBe(0);

    // Human comment does not increment unread count
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '人类先说一句' },
    });
    expect((await fetchSummary()).unreadAgentCommentCount).toBe(0);

    // Two agent comments increment unread count to 2
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: 'Agent 回复 1' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: 'Agent 回复 2' },
    });
    expect((await fetchSummary()).unreadAgentCommentCount).toBe(2);

    // Agent cannot mark human read cursor
    const agentRead = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/read`,
      headers: agentHeader,
    });
    expect(agentRead.statusCode).toBe(403);

    // Human marks card as read -> unread count drops to 0
    const markRead = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/read`,
    });
    expect(markRead.statusCode).toBe(200);
    expect(markRead.json().unreadAgentCommentCount).toBe(0);
    expect((await fetchSummary()).unreadAgentCommentCount).toBe(0);

    // Subsequent agent comment increments unread count to 1
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: 'Agent 回复 3' },
    });
    expect((await fetchSummary()).unreadAgentCommentCount).toBe(1);
  });
});
