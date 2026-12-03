import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { cleanupOrphanAttachments } from '../src/domain/attachments.js';
import { createTestDatabase } from './test-database.js';

describe('Card & Comment Attachments API', () => {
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

  it('supports two-stage attachment uploads, XSS-safe serving, card/assistant binding, limits, and orphan cleanup', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '附件项目', defaultAgentId: reg.agent.id },
      })
    ).json();

    // 1. Upload PNG screenshot & SVG file (unbound)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const uploadPng = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=${encodeURIComponent('设计稿.png')}&mimeType=image/png`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: pngBytes,
    });
    expect(uploadPng.statusCode).toBe(201);
    const pngAtt = uploadPng.json();
    expect(pngAtt.kind).toBe('image');
    expect(pngAtt.cardId).toBeNull();
    expect(pngAtt.sizeBytes).toBe(pngBytes.length);
    expect(pngAtt.url).toBe(`/v1/attachments/${pngAtt.id}/content`);
    expect(existsSync(pngAtt.localPath)).toBe(true);

    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const uploadSvg = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=vector.svg&mimeType=image/svg%2Bxml`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: svgBytes,
    });
    expect(uploadSvg.statusCode).toBe(201);
    const svgAtt = uploadSvg.json();
    expect(svgAtt.kind).toBe('file'); // SVG must not be treated as inline raster image

    // 2. Serving safety headers: PNG inline, SVG forced attachment + nosniff + sandbox CSP
    const pngGet = await app.inject({ method: 'GET', url: `/v1/attachments/${pngAtt.id}/content` });
    expect(pngGet.statusCode).toBe(200);
    expect(pngGet.headers['x-content-type-options']).toBe('nosniff');
    expect(pngGet.headers['content-disposition']).toContain('inline');
    expect(pngGet.headers['content-type']).toBe('image/png');
    expect(pngGet.rawPayload.equals(pngBytes)).toBe(true);

    const pngDownload = await app.inject({ method: 'GET', url: `/v1/attachments/${pngAtt.id}/content?download=1` });
    expect(pngDownload.headers['content-disposition']).toContain('attachment');

    const svgGet = await app.inject({ method: 'GET', url: `/v1/attachments/${svgAtt.id}/content` });
    expect(svgGet.statusCode).toBe(200);
    expect(svgGet.headers['x-content-type-options']).toBe('nosniff');
    expect(svgGet.headers['content-disposition']).toContain('attachment');
    expect(svgGet.headers['content-type']).toBe('application/octet-stream');
    expect(svgGet.headers['content-security-policy']).toContain('sandbox');

    // 3. Reject empty uploads and >20MB uploads
    const emptyRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=empty.txt`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(0),
    });
    expect(emptyRes.statusCode).toBe(400);

    const oversizedRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=huge.bin`,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(20 * 1024 * 1024 + 10),
      },
      payload: Buffer.from('x'),
    });
    expect(oversizedRes.statusCode).toBe(413);

    // 4. AI card_draft run attaches uploaded files and exposes them in claimNextAssistantRun
    const runRes = await app.inject({
      method: 'POST',
      url: '/v1/assistant/runs',
      payload: {
        projectId: project.id,
        agentId: reg.agent.id,
        kind: 'card_draft',
        prompt: '根据截图生成任务卡',
        attachmentIds: [pngAtt.id, svgAtt.id],
      },
    });
    expect(runRes.statusCode).toBe(201);
    expect(runRes.json().attachmentIds).toEqual([pngAtt.id, svgAtt.id]);

    const claimed = (
      await app.inject({
        method: 'POST',
        url: '/v1/agents/assistant-runs/claim',
        headers: { authorization: `Bearer ${reg.token}` },
        payload: {},
      })
    ).json().claimed;
    expect(claimed.attachments).toHaveLength(2);
    expect(claimed.attachments[0].id).toBe(pngAtt.id);
    expect(claimed.attachments[0].localPath).toBe(pngAtt.localPath);

    // 5. Create card binding both attachments; verify attachmentCount & CardDetail.attachments
    const cardRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '带附件的任务卡',
        attachmentIds: [pngAtt.id, svgAtt.id],
      },
    });
    expect(cardRes.statusCode).toBe(201);
    const card = cardRes.json();
    expect(card.attachmentCount).toBe(2);
    expect(card.attachments).toHaveLength(2);
    expect(card.attachments[0].cardId).toBe(card.id);

    // Re-binding already-bound attachment to another card must fail
    const rebindRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '尝试窃取附件',
        attachmentIds: [pngAtt.id],
      },
    });
    expect(rebindRes.statusCode).toBe(400);

    // 6. Direct upload to existing card (CardDrawer flow) & listCards attachmentCount
    const directUpload = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&cardId=${card.id}&filename=error.log&mimeType=text/plain`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('TypeError: boom\n'),
    });
    expect(directUpload.statusCode).toBe(201);
    const logAtt = directUpload.json();
    expect(logAtt.cardId).toBe(card.id);

    const listRes = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    const listedCard = listRes.find((c: { id: string }) => c.id === card.id);
    expect(listedCard.attachmentCount).toBe(3);

    // 7. Delete one attachment removes DB row & disk file
    const delAtt = await app.inject({ method: 'DELETE', url: `/v1/attachments/${logAtt.id}` });
    expect(delAtt.statusCode).toBe(200);
    expect(existsSync(logAtt.localPath)).toBe(false);

    // 8. Deleting card cascades DB rows & removes remaining attachment disk files
    const delCard = await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(delCard.statusCode).toBe(200);
    expect(existsSync(pngAtt.localPath)).toBe(false);
    expect(existsSync(svgAtt.localPath)).toBe(false);

    // 9. Orphan cleanup removes >24h unbound attachments but preserves fresh unbound attachments
    const staleUpload = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=stale.png&mimeType=image/png`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: pngBytes,
      })
    ).json();
    const freshUpload = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=fresh.png&mimeType=image/png`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: pngBytes,
      })
    ).json();
    await db.pool.query('UPDATE card_attachments SET created_at = $2 WHERE id = $1', [
      staleUpload.id,
      new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    ]);

    const cleaned = await cleanupOrphanAttachments(db.pool, uploadsDir);
    expect(cleaned.removedCount).toBe(1);
    expect(existsSync(staleUpload.localPath)).toBe(false);
    expect(existsSync(freshUpload.localPath)).toBe(true);
  });

  it('supports comment attachments with @mention wakeup, event hydration, isolation from card attachments, and cascade cleanup', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: '评论附图项目', defaultAgentId: reg.agent.id },
      })
    ).json();

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const cardImg = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=design.png&mimeType=image/png`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: pngBytes,
      })
    ).json();

    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '验收带图评论测试', attachmentIds: [cardImg.id] },
      })
    ).json();

    // Upload two bug screenshots and attach to a review comment mentioning Codex
    const bugShot = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=bug-align.png&mimeType=image/png`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: pngBytes,
      })
    ).json();
    const onlyShot = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=only-shot.png&mimeType=image/png`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: pngBytes,
      })
    ).json();

    const commentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: {
        text: '验收发现弹窗对齐有偏差，请按截图修复',
        mentions: [reg.agent.id],
        attachmentIds: [bugShot.id],
      },
    });
    expect(commentRes.statusCode).toBe(201);
    const commentEv = commentRes.json();
    expect(commentEv.data.targetActorIds).toEqual([reg.agent.id]);
    expect(commentEv.attachments).toHaveLength(1);
    expect(commentEv.attachments[0].id).toBe(bugShot.id);
    expect(commentEv.attachments[0].eventId).toBe(commentEv.id);
    expect(commentEv.attachments[0].cardId).toBe(card.id);

    // Pure screenshot comment (empty text) is also accepted
    const imageOnlyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '', attachmentIds: [onlyShot.id] },
    });
    expect(imageOnlyRes.statusCode).toBe(201);
    expect(imageOnlyRes.json().attachments).toHaveLength(1);

    // Re-binding a comment's attachment to another comment must fail
    const stealRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '重复绑定', attachmentIds: [bugShot.id] },
    });
    expect(stealRes.statusCode).toBe(400);

    // Card detail keeps card-level attachments separate from comment attachments, while attachmentCount includes all
    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail.attachments.map((a: { id: string }) => a.id)).toEqual([cardImg.id]);
    expect(detail.attachmentCount).toBe(3);
    const hydratedComment = detail.events.find((e: { id: string }) => e.id === commentEv.id);
    expect(hydratedComment.attachments.map((a: { id: string }) => a.id)).toEqual([bugShot.id]);

    // GET /v1/events also hydrates comment event attachments
    const eventsPage = (await app.inject({ method: 'GET', url: `/v1/events?cursor=0&cardId=${card.id}` })).json();
    const polledComment = eventsPage.events.find((e: { id: string }) => e.id === commentEv.id);
    expect(polledComment.attachments).toHaveLength(1);
    expect(polledComment.attachments[0].localPath).toBe(bugShot.localPath);

    // Deleting card cleans up both card-level and comment-level attachment disk files
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(existsSync(cardImg.localPath)).toBe(false);
    expect(existsSync(bugShot.localPath)).toBe(false);
    expect(existsSync(onlyShot.localPath)).toBe(false);
  });

  it('supports managed Markdown content outputs and file attachment outputs with preview, download, and delete cleanup', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '托管产出项目', rootPath: sandboxDir } })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '架构只读盘点', body: '仅产出报告，不修改仓库代码。' },
      })
    ).json();

    // 1. Agent delivers a Markdown report directly via content (no repo files touched)
    const mdRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: {
        label: '项目全景架构盘点',
        filename: 'overview.md',
        summary: '完成目录与核心链路盘点',
        content: '# 架构概览\n\n| 模块 | 说明 |\n| --- | --- |\n| api | HTTP 与 SQLite |\n',
      },
    });
    expect(mdRes.statusCode).toBe(201);
    const mdOut = mdRes.json().output;
    expect(mdOut.attachmentId).toBeTruthy();
    expect(mdOut.attachment.filename).toBe('overview.md');
    expect(mdOut.attachment.mimeType).toBe('text/markdown');
    expect(existsSync(mdOut.attachment.localPath)).toBe(true);

    // Managed output must NOT leak into input card attachments or attachmentCount
    const detail1 = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail1.attachments).toHaveLength(0);
    expect(detail1.attachmentCount).toBe(0);
    expect(detail1.outputs).toHaveLength(1);
    expect(detail1.outputs[0].attachment.filename).toBe('overview.md');

    // Preview endpoint serves managed Markdown content with mimeType & filename
    const previewRes = await app.inject({
      method: 'GET',
      url: `/v1/cards/${card.id}/outputs/${mdOut.id}/preview`,
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json();
    expect(preview.filename).toBe('overview.md');
    expect(preview.mimeType).toBe('text/markdown');
    expect(preview.content).toContain('# 架构概览');
    expect(preview.truncated).toBe(false);

    // Download endpoint serves the managed file
    const dlRes = await app.inject({
      method: 'GET',
      url: `${mdOut.attachment.url}?download=1`,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.body).toContain('| api | HTTP 与 SQLite |');

    // 2. Agent uploads an architecture PNG and binds it as an output attachment
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=arch.png`,
      headers: { ...agentHeader, 'content-type': 'image/png' },
      payload: pngBytes,
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedImg = uploadRes.json();

    const imgOutRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { label: '系统架构图', attachmentId: uploadedImg.id, summary: '模块关系示意' },
    });
    expect(imgOutRes.statusCode).toBe(201);
    const imgOut = imgOutRes.json().output;
    expect(imgOut.attachment.kind).toBe('image');
    expect(existsSync(imgOut.attachment.localPath)).toBe(true);

    // Rebinding an output attachment to a comment must be rejected
    const reuseRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: '复用', attachmentIds: [uploadedImg.id] },
    });
    expect(reuseRes.statusCode).toBe(400);

    // Deleting the card cleans up both managed output files from disk
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(existsSync(mdOut.attachment.localPath)).toBe(false);
    expect(existsSync(imgOut.attachment.localPath)).toBe(false);
  });
});
