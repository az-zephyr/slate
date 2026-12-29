import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { fetchCardCountsByCards } from '../src/domain/cards/shared.js';
import { createTestDatabase } from './test-database.js';

describe('Cards CRUD, Validation & Queries API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('v2');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-uploads-'));
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('parses includeArchived query booleans strictly without treating "false" or "0" as true', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '归档测试项目', rootPath: sandboxDir },
      })
    ).json();
    const activeCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '活跃卡片' },
      })
    ).json();
    const archivedCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '已归档卡片', status: 'done' },
      })
    ).json();
    const archiveOpenRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${activeCard.id}/archive`,
      payload: { archived: true },
    });
    expect(archiveOpenRes.statusCode).toBe(400);

    const archiveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${archivedCard.id}/archive`,
      payload: { archived: true },
    });
    expect(archiveRes.statusCode).toBe(200);

    const statusArchivedRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${archivedCard.id}/status`,
      payload: { status: 'open' },
    });
    expect(statusArchivedRes.statusCode).toBe(400);

    for (const query of ['', '&includeArchived=false', '&includeArchived=0']) {
      const res = await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}${query}` });
      expect(res.statusCode).toBe(200);
      expect(res.json().map((c: { id: string }) => c.id)).toEqual([activeCard.id]);
    }

    for (const query of ['&includeArchived=true', '&includeArchived=1']) {
      const res = await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}${query}` });
      expect(res.statusCode).toBe(200);
      expect(
        res
          .json()
          .map((c: { id: string }) => c.id)
          .sort(),
      ).toEqual([activeCard.id, archivedCard.id].sort());
    }

    const invalidRes = await app.inject({
      method: 'GET',
      url: `/v1/cards?projectId=${project.id}&includeArchived=yes`,
    });
    expect(invalidRes.statusCode).toBe(400);
  });

  it('prevents multi-level parent cycles, preserves metadata on reorder/archive, and enforces card error and project boundaries', async () => {
    const projectA = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '边界项目 A', rootPath: sandboxDir },
      })
    ).json();
    const projectB = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '边界项目 B', rootPath: sandboxDir },
      })
    ).json();

    const defaultAgentA = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'A 默认 Agent', driver: 'codex', projectId: projectA.id },
      })
    ).json();
    const replyAgentA = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'A 协作者', driver: 'claude-code', projectId: projectA.id },
      })
    ).json();
    const scopedAgentB = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents',
        payload: { name: 'B 专属 Agent', driver: 'antigravity', projectId: projectB.id },
      })
    ).json();
    await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${projectA.id}`,
      payload: { defaultAgentId: defaultAgentA.agent.id },
    });

    // 1. Multi-level parent cycle detection & 404/400 parentId validation
    const cardA = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, title: '卡片 A' },
      })
    ).json();
    const cardB = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, parentId: cardA.id, title: '卡片 B' },
      })
    ).json();
    const cardC = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectA.id, parentId: cardB.id, title: '卡片 C' },
      })
    ).json();
    const cardOtherProj = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: projectB.id, title: '项目 B 卡片' },
      })
    ).json();

    // Direct self-cycle (A -> A), 2-hop cycle (A -> B -> A), and 3-hop cycle (A -> C -> B -> A)
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardA.id } })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardB.id } })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardC.id } })).statusCode,
    ).toBe(400);

    // Non-existent parentId returns 404; cross-project parentId returns 400
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/v1/cards/${cardA.id}`,
          payload: { parentId: '00000000-0000-4000-8000-000000000099' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { parentId: cardOtherProj.id } }))
        .statusCode,
    ).toBe(400);

    // Valid reparenting (C -> A) and detaching (C -> null) still succeed
    const reparented = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardC.id}`, payload: { parentId: cardA.id } })
    ).json();
    expect(reparented.parentId).toBe(cardA.id);
    expect(reparented.parent).toEqual({ id: cardA.id, title: '卡片 A', status: 'open' });
    const detached = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardC.id}`, payload: { parentId: null } })
    ).json();
    expect(detached.parentId).toBeNull();
    expect(detached.parent).toBeNull();

    // 2. Same-status reorder in done column preserves completedAt & version; no-op update/archive are idempotent
    const doneRes = (
      await app.inject({ method: 'POST', url: `/v1/cards/${cardA.id}/status`, payload: { status: 'done' } })
    ).json();
    expect(doneRes.changed).toBe(true);
    const fixedPast = '2026-01-01T00:00:00.000000Z';
    await db.pool.query('UPDATE cards SET completed_at = $2, updated_at = $2 WHERE id = $1', [cardA.id, fixedPast]);

    const reorderDone = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardA.id}/status`,
        payload: { status: 'done', position: 7 },
      })
    ).json();
    expect(reorderDone.changed).toBe(false);
    expect(reorderDone.card.position).toBe(7);
    expect(reorderDone.card.version).toBe(doneRes.card.version);
    expect(reorderDone.card.completedAt).toBe('2026-01-01T00:00:00.000Z');

    // Exact same position reorder & no-op PATCH leave updatedAt untouched
    await db.pool.query('UPDATE cards SET updated_at = $2 WHERE id = $1', [cardA.id, fixedPast]);
    const samePosRes = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardA.id}/status`,
        payload: { status: 'done', position: 7 },
      })
    ).json();
    expect(samePosRes.card.updatedAt).toBe('2026-01-01T00:00:00.000Z');

    const noopPatch = (
      await app.inject({ method: 'PATCH', url: `/v1/cards/${cardA.id}`, payload: { title: '卡片 A' } })
    ).json();
    expect(noopPatch.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(noopPatch.version).toBe(doneRes.card.version);

    // Archiving requires done status; re-archiving an already-archived card preserves original archivedAt; unarchiving restores status edits
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: true } }))
        .statusCode,
    ).toBe(400);
    await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/status`, payload: { status: 'done' } });
    await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: true } });
    await db.pool.query('UPDATE cards SET archived_at = $2, updated_at = $2 WHERE id = $1', [cardC.id, fixedPast]);
    await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: true } });
    const archivedDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${cardC.id}` })).json();
    expect(archivedDetail.archivedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/status`, payload: { status: 'open' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/archive`, payload: { archived: false } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardC.id}/status`, payload: { status: 'open' } }))
        .statusCode,
    ).toBe(200);

    // 3. dismissCardDecision returns 404 when missing and 409 when already dismissed or resolved
    const ask1 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/decisions`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { question: '决策 1' },
      })
    ).json();
    const ask2 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/decisions`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { question: '决策 2' },
      })
    ).json();

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${cardB.id}/decisions/00000000-0000-4000-8000-000000000099/dismiss`,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask1.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask1.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/cards/${cardB.id}/decisions/${ask2.id}/resolve`,
          payload: { note: '通过', wakeAgent: false },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/cards/${cardB.id}/decisions/${ask2.id}/dismiss`, payload: {} }))
        .statusCode,
    ).toBe(409);

    // 4. Cross-project output preview & stopCardAgent are blocked with 403
    writeFileSync(path.join(sandboxDir, 'secret-a.txt'), 'project A private output');
    const outA = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/outputs`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { label: '项目 A 产物', path: 'secret-a.txt' },
      })
    ).json();

    const crossPreview = await app.inject({
      method: 'GET',
      url: `/v1/cards/${cardB.id}/outputs/${outA.output.id}/preview`,
      headers: { authorization: `Bearer ${scopedAgentB.token}` },
    });
    expect(crossPreview.statusCode).toBe(403);

    const sameProjectPreview = await app.inject({
      method: 'GET',
      url: `/v1/cards/${cardB.id}/outputs/${outA.output.id}/preview`,
      headers: { authorization: `Bearer ${replyAgentA.token}` },
    });
    expect(sameProjectPreview.statusCode).toBe(200);
    expect(sameProjectPreview.json().content).toBe('project A private output');

    const crossStop = await app.inject({
      method: 'POST',
      url: `/v1/cards/${cardB.id}/agents/${scopedAgentB.agent.id}/stop`,
    });
    expect(crossStop.statusCode).toBe(403);

    // 5. Replying to a subsequently disabled agent does not wake it or fall back to defaultAgent
    const agentComment = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/comments`,
        headers: { authorization: `Bearer ${replyAgentA.token}` },
        payload: { text: '协作者留言' },
      })
    ).json();
    await app.inject({
      method: 'PATCH',
      url: `/v1/agents/${replyAgentA.agent.id}`,
      payload: { enabled: false },
    });

    const replyToDisabled = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${cardB.id}/comments`,
        payload: { text: '回复已停用协作者', replyTo: agentComment.id },
      })
    ).json();
    expect(replyToDisabled.data.targetActorIds).toEqual([]);
    expect(replyToDisabled.data.routingReason).toBe('none');
  });

  it('rejects duplicate checklist item IDs on card creation and update', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '清单校验项目' } })
    ).json();

    const createDupRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '重复清单项建卡',
        checklist: [
          { id: 'c1', text: '步骤一' },
          { id: ' c1 ', text: '步骤二' },
        ],
      },
    });
    expect(createDupRes.statusCode).toBe(400);

    const validCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: {
          projectId: project.id,
          title: '正常清单建卡',
          checklist: [{ id: 'c1', text: '步骤一' }],
        },
      })
    ).json();
    expect(validCard.checklistTotal).toBe(1);

    const updateDupRes = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${validCard.id}`,
      payload: {
        checklist: [
          { id: 'c1', text: '步骤一', done: true },
          { id: 'c1', text: '重复项', done: false },
        ],
      },
    });
    expect(updateDupRes.statusCode).toBe(400);
  });

  it('batch-aggregates comment and pending decision counts across card list, detail children, status changes, and >500 ID chunks', async () => {
    const agent = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'BatchAgent', driver: 'codex' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${agent.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '批量聚合测试项目' } })
    ).json();

    const parentCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '父卡片' },
      })
    ).json();
    const childCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, parentId: parentCard.id, title: '子卡片' },
      })
    ).json();
    const emptyCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '无评论无决策卡片' },
      })
    ).json();

    // Non-comment events should never inflate commentCount.
    await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${emptyCard.id}`,
      payload: { body: '仅更新正文，无评论' },
    });

    // Parent card: 1 human comment + 2 decisions + resolve 1 decision (audit events only, no extra comments) => 1 comment, 1 pending decision.
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/comments`,
      payload: { text: '人工说明' },
    });
    const parentDec1 = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/decisions`,
        headers: agentHeader,
        payload: {
          question: '选择缓存方案？',
          options: [
            { id: 'mem', label: '内存' },
            { id: 'sqlite', label: 'SQLite' },
          ],
        },
      })
    ).json();
    const parentDec2Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/decisions`,
      headers: agentHeader,
      payload: {
        question: '是否开启限流？',
        options: [
          { id: 'yes', label: '开启' },
          { id: 'no', label: '暂不开启' },
        ],
      },
    });
    expect(parentDec2Res.statusCode).toBe(201);
    const resolveRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/decisions/${parentDec1.id}/resolve`,
      payload: { optionId: 'sqlite', wakeAgent: false },
    });
    expect(resolveRes.statusCode).toBe(200);

    // Child card: 2 open-ended decisions (audit events only, 0 comments), dismiss 1 => 0 comments, 1 pending decision.
    const childDec1Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions`,
      headers: agentHeader,
      payload: { question: '子任务决策 1' },
    });
    expect(childDec1Res.statusCode).toBe(201);
    const childDec1 = childDec1Res.json();
    const childDec2Res = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions`,
      headers: agentHeader,
      payload: { question: '子任务决策 2' },
    });
    expect(childDec2Res.statusCode).toBe(201);
    const dismissRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${childCard.id}/decisions/${childDec1.id}/dismiss`,
    });
    expect(dismissRes.statusCode).toBe(200);

    const list = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json() as Array<{
      id: string;
      commentCount: number;
      agentCommentCount: number;
      latestAgentCommentSeq: string | null;
      pendingDecisionCount: number;
    }>;
    const byId = new Map(list.map(c => [c.id, c]));
    expect(byId.get(parentCard.id)).toMatchObject({
      commentCount: 1,
      agentCommentCount: 0,
      latestAgentCommentSeq: null,
      pendingDecisionCount: 1,
    });
    expect(byId.get(childCard.id)).toMatchObject({
      commentCount: 0,
      agentCommentCount: 0,
      latestAgentCommentSeq: null,
      pendingDecisionCount: 1,
    });
    expect(byId.get(emptyCard.id)).toMatchObject({
      commentCount: 0,
      agentCommentCount: 0,
      latestAgentCommentSeq: null,
      pendingDecisionCount: 0,
    });

    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${parentCard.id}` })).json();
    expect(detail.commentCount).toBe(1);
    expect(detail.pendingDecisionCount).toBe(1);
    expect(detail.children).toHaveLength(1);
    expect(detail.children[0]).toMatchObject({
      id: childCard.id,
      commentCount: 0,
      pendingDecisionCount: 1,
    });
    expect(detail.children[0].participants).toHaveLength(1);
    expect(detail.children[0].participants[0].agentId).toBe(agent.agent.id);

    const moved = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/status`,
        payload: { status: 'done' },
      })
    ).json();
    expect(moved.changed).toBe(true);
    expect(moved.card).toMatchObject({ commentCount: 1, pendingDecisionCount: 1 });

    const noop = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${parentCard.id}/status`,
        payload: { status: 'done' },
      })
    ).json();
    expect(noop.changed).toBe(false);
    expect(noop.card).toMatchObject({ commentCount: 1, pendingDecisionCount: 1 });

    // Direct helper verification: empty input, duplicate IDs, and chunking beyond 500 IDs.
    expect((await fetchCardCountsByCards(db.pool, [])).size).toBe(0);
    const paddedIds = [
      parentCard.id,
      parentCard.id,
      ...Array.from({ length: 505 }, (_, i) => `missing-card-${i}`),
      childCard.id,
      emptyCard.id,
    ];
    const chunkedCounts = await fetchCardCountsByCards(db.pool, paddedIds);
    expect(chunkedCounts.get(parentCard.id)).toEqual({
      attachmentCount: 0,
      commentCount: 1,
      agentCommentCount: 0,
      latestAgentCommentSeq: null,
      unreadAgentCommentCount: 0,
      pendingDecisionCount: 1,
    });
    expect(chunkedCounts.get(childCard.id)).toEqual({
      attachmentCount: 0,
      commentCount: 0,
      agentCommentCount: 0,
      latestAgentCommentSeq: null,
      unreadAgentCommentCount: 0,
      pendingDecisionCount: 1,
    });
    expect(chunkedCounts.has(emptyCard.id)).toBe(false);

    // Agent comments populate agentCommentCount and latestAgentCommentSeq without conflating human comments.
    const agentCommentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${parentCard.id}/comments`,
      headers: agentHeader,
      payload: { text: 'Agent 已完成分析' },
    });
    expect(agentCommentRes.statusCode).toBe(201);
    const agentComment = agentCommentRes.json() as { serverSeq: string };
    const afterAgentComment = (
      await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })
    ).json() as Array<{
      id: string;
      commentCount: number;
      agentCommentCount: number;
      latestAgentCommentSeq: string | null;
    }>;
    expect(afterAgentComment.find(c => c.id === parentCard.id)).toMatchObject({
      commentCount: 2,
      agentCommentCount: 1,
      latestAgentCommentSeq: agentComment.serverSeq,
    });
  });

  it('supports slim card detail queries (includeRevisions/eventLimit), optimistic locking, checklistOps, and ask hint', async () => {
    const regCodex = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const codexHeader = { authorization: `Bearer ${regCodex.token}` };
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'Primitives', rootPath: sandboxDir },
      })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: {
          projectId: project.id,
          title: '并发防踩踏卡片',
          body: '初始背景',
          checklist: [
            { id: 'c1', text: '步骤一', done: false },
            { id: 'c2', text: '步骤二', done: false },
          ],
        },
      })
    ).json();
    expect(card.version).toBe(1);

    // 1. Incremental checklistOps with matching expectedVersion succeeds
    const patchOk = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 1,
        checklistOps: [
          { op: 'update', id: 'c1', done: true },
          { op: 'add', id: 'c3', text: '步骤三' },
        ],
      },
    });
    expect(patchOk.statusCode).toBe(200);
    const updatedV2 = patchOk.json();
    expect(updatedV2.version).toBe(2);
    expect(updatedV2.checklist).toHaveLength(3);
    expect(updatedV2.checklist.find((i: { id: string }) => i.id === 'c1')?.done).toBe(true);
    expect(updatedV2.checklist.find((i: { id: string }) => i.id === 'c3')?.text).toBe('步骤三');

    // 2. Stale expectedVersion returns 409 with self-healing details
    const patchConflict = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 1,
        checklistOps: [{ op: 'update', id: 'c2', done: true }],
      },
    });
    expect(patchConflict.statusCode).toBe(409);
    const conflictBody = patchConflict.json();
    expect(conflictBody.currentVersion).toBe(2);
    expect(conflictBody.expectedVersion).toBe(1);
    expect(conflictBody.checklist).toHaveLength(3);
    expect(conflictBody.hint).toContain('slate read');

    // 3. Invalid checklistOps id returns 400 with availableChecklistIds & hint; duplicate add id returns existingIds
    const badOp = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 2,
        checklistOps: [{ op: 'update', id: 'missing-id', done: true }],
      },
    });
    expect(badOp.statusCode).toBe(400);
    expect(badOp.json().availableChecklistIds).toHaveLength(3);
    expect(badOp.json().hint).toContain('availableChecklistIds');

    const dupAddOp = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 2,
        checklistOps: [{ op: 'add', id: 'c1', text: '重复项' }],
      },
    });
    expect(dupAddOp.statusCode).toBe(400);
    expect(dupAddOp.json().existingIds).toEqual(['c1', 'c2', 'c3']);

    // 4. Auto-generated id on add + remove op + idempotent no-op update
    const patchV3 = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 2,
        checklistOps: [
          { op: 'remove', id: 'c2' },
          { op: 'add', text: '自动生成ID项' },
        ],
      },
    });
    expect(patchV3.statusCode).toBe(200);
    expect(patchV3.json().version).toBe(3);
    expect(patchV3.json().checklist.map((i: { text: string }) => i.text)).toEqual(['步骤一', '步骤三', '自动生成ID项']);

    const noopPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${card.id}`,
      headers: codexHeader,
      payload: {
        expectedVersion: 3,
        checklistOps: [{ op: 'update', id: 'c1', done: true }],
      },
    });
    expect(noopPatch.statusCode).toBe(200);
    expect(noopPatch.json().version).toBe(3);

    // 5. Add comments + ask decision (verify self-healing hint)
    await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: codexHeader,
      payload: { text: '评论 A' },
    });
    const askRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/decisions`,
      headers: codexHeader,
      payload: { question: '是否上线？' },
    });
    expect(askRes.statusCode).toBe(201);
    expect(askRes.json().hint).toContain('不会自动发评论');
    expect(askRes.json().hint).toContain('不中断当前进程');

    // 6. Full GET /v1/cards/:id preserves revisions & all events; slim query omits revisions and bounds events
    const fullDetail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(fullDetail.revisions.length).toBeGreaterThanOrEqual(2);
    expect(fullDetail.events.length).toBeGreaterThanOrEqual(5);
    expect(fullDetail.revisionsOmitted).toBeUndefined();

    const slimDetail = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}?includeRevisions=false&eventLimit=2` })
    ).json();
    expect(slimDetail.revisions).toEqual([]);
    expect(slimDetail.revisionsOmitted).toBe(true);
    expect(slimDetail.events).toHaveLength(2);
    expect(slimDetail.eventsTruncated).toBe(true);
    expect(slimDetail.totalEventCount).toBe(fullDetail.events.length);
    // Latest 2 events returned in ascending serverSeq order
    expect(slimDetail.events.map((e: { id: string }) => e.id)).toEqual(
      fullDetail.events.slice(-2).map((e: { id: string }) => e.id),
    );

    const zeroEventsDetail = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}?includeRevisions=false&eventLimit=0` })
    ).json();
    expect(zeroEventsDetail.events).toEqual([]);
    expect(zeroEventsDetail.eventsTruncated).toBe(true);
    expect(zeroEventsDetail.totalEventCount).toBe(fullDetail.events.length);
  });

  it('supports creating, updating, clearing, and auditing preset card colors', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '颜色测试项目', rootPath: sandboxDir },
      })
    ).json();

    const defaultCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '默认无色卡' },
      })
    ).json();
    expect(defaultCard.color).toBeNull();

    const coloredCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '蓝卡', color: 'blue' },
      })
    ).json();
    expect(coloredCard.color).toBe('blue');

    const badCreate = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: { projectId: project.id, title: '非法颜色卡', color: '#2563eb' },
    });
    expect(badCreate.statusCode).toBe(400);

    const listed = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    expect(new Map(listed.map((c: { id: string; color: string | null }) => [c.id, c.color]))).toEqual(
      new Map([
        [defaultCard.id, null],
        [coloredCard.id, 'blue'],
      ]),
    );

    // Updating to same color is a no-op (version stays 1)
    const noopRes = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${coloredCard.id}`,
      payload: { color: 'blue' },
    });
    expect(noopRes.statusCode).toBe(200);
    expect(noopRes.json().version).toBe(1);

    // Change color blue -> orange and record revision snapshot
    const updatedRes = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${coloredCard.id}`,
      payload: { color: 'orange' },
    });
    expect(updatedRes.statusCode).toBe(200);
    const updated = updatedRes.json();
    expect(updated.color).toBe('orange');
    expect(updated.version).toBe(2);
    expect(updated.revisions[0].summary).toContain('橙色');
    expect(updated.revisions[0].beforeSnapshot.color).toBe('blue');
    expect(updated.revisions[0].afterSnapshot.color).toBe('orange');

    // Clear color orange -> null
    const clearedRes = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${coloredCard.id}`,
      payload: { color: null },
    });
    expect(clearedRes.statusCode).toBe(200);
    const cleared = clearedRes.json();
    expect(cleared.color).toBeNull();
    expect(cleared.version).toBe(3);
    expect(cleared.revisions[0].summary).toContain('清除');
    expect(cleared.revisions[0].beforeSnapshot.color).toBe('orange');
    expect(cleared.revisions[0].afterSnapshot.color).toBeNull();

    // Reject invalid color on PATCH
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/cards/${coloredCard.id}`,
      payload: { color: 'cyan' },
    });
    expect(badPatch.statusCode).toBe(400);
  });
});
