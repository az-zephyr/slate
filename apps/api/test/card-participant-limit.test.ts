import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CARD_MAX_PARTICIPANTS } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

describe('Single-card participant capacity limit', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('v2');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-part-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-part-uploads-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('caps collaborating agents per card at CARD_MAX_PARTICIPANTS (10) while allowing existing participants', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '单卡人数上限测试' } })
    ).json();

    const agents: Array<{ id: string; token: string }> = [];
    for (let i = 0; i < CARD_MAX_PARTICIPANTS + 1; i++) {
      const reg = (
        await app.inject({
          method: 'POST',
          url: '/v1/agents',
          payload: { name: `Agent-${i + 1}`, driver: 'codex' },
        })
      ).json();
      agents.push({ id: reg.agent.id, token: reg.token });
    }

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '多人协作卡片' },
      })
    ).json();

    // First 10 agents join the card by commenting
    for (let i = 0; i < CARD_MAX_PARTICIPANTS; i++) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/comments`,
        headers: { authorization: `Bearer ${agents[i]!.token}` },
        payload: { text: `Participant ${i + 1} joined` },
      });
      expect(res.statusCode).toBe(201);
    }

    const extra = agents[CARD_MAX_PARTICIPANTS]!;
    const existing = agents[0]!;

    // Existing participant can still be mentioned and post comments
    const existingMentionRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '继续协作', mentions: [existing.id] },
    });
    expect(existingMentionRes.statusCode).toBe(201);

    // 11th agent cannot be added via human mention, start, clarify, processing, or agent comment
    const extraMentionRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '尝试拉第 11 个', mentions: [extra.id] },
    });
    expect(extraMentionRes.statusCode).toBe(400);
    expect(extraMentionRes.json().message).toContain(`at most ${CARD_MAX_PARTICIPANTS}`);

    const extraStartRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/start`,
      payload: { agentId: extra.id },
    });
    expect(extraStartRes.statusCode).toBe(400);

    const extraClarifyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/clarify`,
      payload: { agentId: extra.id },
    });
    expect(extraClarifyRes.statusCode).toBe(400);

    const extraProcessingRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/processing`,
      headers: { authorization: `Bearer ${extra.token}` },
      payload: { activityText: '尝试加入' },
    });
    expect(extraProcessingRes.statusCode).toBe(400);

    const extraCommentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${extra.token}` },
      payload: { text: '第 11 个 Agent 尝试发言' },
    });
    expect(extraCommentRes.statusCode).toBe(400);
  });
});
