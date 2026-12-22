import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

describe('Card events numeric server_seq ordering', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('seq-order');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-seq-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-seq-uploads-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('orders events numerically across digit boundaries (e.g. 999 -> 1000)', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '序号排序测试', rootPath: sandboxDir },
      })
    ).json();

    // Advance event_counter so events straddle the 3-digit -> 4-digit boundary.
    await db.pool.query('UPDATE event_counter SET value = 997 WHERE id = 1');

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '跨位排序测试卡' },
      })
    ).json(); // server_seq = 998

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/status`,
      payload: { status: 'done', note: '第一次完成' },
    }); // server_seq = 999

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '第 1000 号评论' },
    }); // server_seq = 1000

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/status`,
      payload: { status: 'open', note: '重新打开' },
    }); // server_seq = 1001

    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/status`,
      payload: { status: 'done', note: '第二次完成' },
    }); // server_seq = 1002

    const expectedSeqs = ['998', '999', '1000', '1001', '1002'];

    const fullDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(fullDetail.events.map((e: { serverSeq: string }) => e.serverSeq)).toEqual(expectedSeqs);

    const limitedDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}?eventLimit=3` })).json();
    expect(limitedDetail.events.map((e: { serverSeq: string }) => e.serverSeq)).toEqual(['1000', '1001', '1002']);

    const eventsPage = (await app.inject({ method: 'GET', url: `/v1/events?cardId=${card.id}&cursor=0` })).json();
    expect(eventsPage.events.map((e: { serverSeq: string }) => e.serverSeq)).toEqual(expectedSeqs);
    expect(eventsPage.nextCursor).toBe('1002');

    // Idempotent status transition should read the latest status_changed event (1002, not 999).
    const idempotentStatus = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/status`,
        payload: { status: 'done' },
      })
    ).json();
    expect(idempotentStatus.changed).toBe(false);
    expect(idempotentStatus.lastStatusChange?.note).toBe('第二次完成');
  });
});
