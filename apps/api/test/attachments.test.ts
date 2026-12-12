import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  let revealedPaths: string[];

  beforeEach(async () => {
    db = await createTestDatabase('v2');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'wb-v2-uploads-'));
    revealedPaths = [];
    app = await createApp({
      pool: db.pool,
      sandboxRoot: sandboxDir,
      uploadsRoot: uploadsDir,
      revealFile: async filePath => {
        revealedPaths.push(filePath);
      },
    });
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
    rmSync(sandboxDir, { recursive: true, force: true });
    rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('supports image and general file card/assistant uploads, XSS-safe serving, server-side clone, and orphan cleanup', async () => {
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

    // 1. Upload PNG & JPG screenshots (unbound) and SVG file (unbound for outputs only)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const uploadPng = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&imagesOnly=1&filename=${encodeURIComponent('设计稿.png')}&mimeType=image/png`,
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

    const uploadJpg = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&imagesOnly=1&filename=flow.jpg&mimeType=image/jpeg`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: jpgBytes,
    });
    expect(uploadJpg.statusCode).toBe(201);
    const jpgAtt = uploadJpg.json();

    // imagesOnly=1 rejects non-image uploads (including SVG/PDF/Markdown)
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const rejectedImgOnly = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&imagesOnly=1&filename=vector.svg&mimeType=image/svg%2Bxml`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: svgBytes,
    });
    expect(rejectedImgOnly.statusCode).toBe(400);

    // Unbound upload without imagesOnly still allows non-image files (for `slate output --file`)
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
      url: `/v1/attachments?projectId=${project.id}&filename=empty.png`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.alloc(0),
    });
    expect(emptyRes.statusCode).toBe(400);

    const oversizedRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=huge.png`,
      headers: {
        'content-type': 'image/png',
        'content-length': String(20 * 1024 * 1024 + 10),
      },
      payload: Buffer.from('x'),
    });
    expect(oversizedRes.statusCode).toBe(413);

    // 4. AI card_draft accepts both image and non-image attachments and exposes them in claimNextAssistantRun
    const runRes = await app.inject({
      method: 'POST',
      url: '/v1/assistant/runs',
      payload: {
        projectId: project.id,
        agentId: reg.agent.id,
        kind: 'card_draft',
        prompt: '根据截图和文件生成任务卡',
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
    expect(claimed.attachments[1].id).toBe(svgAtt.id);
    expect(claimed.attachments[1].kind).toBe('file');

    // 5. Creating card binds both image and non-image attachments cleanly
    const cardRes = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '带图片和文件的任务卡',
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

    // 5b. Server-side clone copies both image and file attachments on disk so multi-card AI drafts don't round-trip via browser
    const cloneRes = await app.inject({
      method: 'POST',
      url: '/v1/attachments/clone',
      payload: { projectId: project.id, attachmentIds: [pngAtt.id, svgAtt.id] },
    });
    expect(cloneRes.statusCode).toBe(201);
    const cloned = cloneRes.json().attachments;
    expect(cloned).toHaveLength(2);
    expect(cloned[0].id).not.toBe(pngAtt.id);
    expect(cloned[0].cardId).toBeNull();
    expect(cloned[0].localPath).not.toBe(pngAtt.localPath);
    expect(readFileSync(cloned[0].localPath).equals(pngBytes)).toBe(true);
    expect(cloned[1].kind).toBe('file');
    expect(readFileSync(cloned[1].localPath).equals(svgBytes)).toBe(true);

    // Agent cannot call human-only clone endpoint
    const agentCloneRes = await app.inject({
      method: 'POST',
      url: '/v1/attachments/clone',
      headers: { authorization: `Bearer ${reg.token}` },
      payload: { projectId: project.id, attachmentIds: [pngAtt.id] },
    });
    expect(agentCloneRes.statusCode).toBe(403);

    const card2Res = await app.inject({
      method: 'POST',
      url: '/v1/cards',
      payload: {
        projectId: project.id,
        title: '多卡草稿第二张',
        attachmentIds: cloned.map((a: { id: string }) => a.id),
      },
    });
    expect(card2Res.statusCode).toBe(201);
    expect(card2Res.json().attachments).toHaveLength(2);

    // 6. Direct card upload accepts both non-image files and images
    const directLogUpload = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&cardId=${card.id}&filename=error.log&mimeType=text/plain`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('TypeError: boom\n'),
    });
    expect(directLogUpload.statusCode).toBe(201);
    const logFile = directLogUpload.json();
    expect(logFile.cardId).toBe(card.id);
    expect(logFile.kind).toBe('file');

    const directUpload = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&cardId=${card.id}&filename=extra.webp&mimeType=image/webp`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('RIFFxxxxWEBP'),
    });
    expect(directUpload.statusCode).toBe(201);
    const extraImg = directUpload.json();
    expect(extraImg.cardId).toBe(card.id);

    const listRes = (await app.inject({ method: 'GET', url: `/v1/cards?projectId=${project.id}` })).json();
    const listedCard = listRes.find((c: { id: string }) => c.id === card.id);
    expect(listedCard.attachmentCount).toBe(4);

    // 7. Delete one attachment removes DB row & disk file and logs card_updated timeline events for card attachments
    const delAtt = await app.inject({ method: 'DELETE', url: `/v1/attachments/${extraImg.id}` });
    expect(delAtt.statusCode).toBe(200);
    expect(existsSync(extraImg.localPath)).toBe(false);

    const cardAfterAttachments = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    const attachmentEvents = cardAfterAttachments.events.filter(
      (ev: { type: string; data: { changedFields?: string[] } }) =>
        ev.type === 'card_updated' && ev.data.changedFields?.includes('attachments'),
    );
    expect(attachmentEvents).toHaveLength(3);
    expect(attachmentEvents[0].data).toMatchObject({
      summary: '上传了附件「error.log」',
      changedFields: ['attachments'],
      attachmentAction: 'added',
      attachmentId: logFile.id,
      filename: 'error.log',
      kind: 'file',
    });
    expect(attachmentEvents[1].data).toMatchObject({
      summary: '上传了附件「extra.webp」',
      attachmentAction: 'added',
      attachmentId: extraImg.id,
      kind: 'image',
    });
    expect(attachmentEvents[2].data).toMatchObject({
      summary: '移除了附件「extra.webp」',
      changedFields: ['attachments'],
      attachmentAction: 'deleted',
      attachmentId: extraImg.id,
      filename: 'extra.webp',
      kind: 'image',
    });
    expect(attachmentEvents.every((ev: { data: { targetActorIds?: unknown } }) => !ev.data.targetActorIds)).toBe(true);

    // 8. Deleting card cascades DB rows & removes remaining attachment disk files (without harming cloned files)
    const delCard = await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(delCard.statusCode).toBe(200);
    expect(existsSync(pngAtt.localPath)).toBe(false);
    expect(existsSync(svgAtt.localPath)).toBe(false);
    expect(existsSync(logFile.localPath)).toBe(false);
    expect(existsSync(cloned[0].localPath)).toBe(true);

    // Clean up card 2 & unused jpg orphan
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card2Res.json().id}` });
    expect(existsSync(cloned[0].localPath)).toBe(false);
    await app.inject({ method: 'DELETE', url: `/v1/attachments/${jpgAtt.id}` });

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

  it('supports comment image and file attachments, text preview, Finder reveal, and cascade cleanup', async () => {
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

    // Non-image unbound file can also be attached to a comment
    const logUnbound = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=trace.log&mimeType=text/plain`,
        headers: { 'content-type': 'application/octet-stream' },
        payload: Buffer.from('stack trace\n'),
      })
    ).json();
    const logCommentRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      payload: { text: '附报错日志', attachmentIds: [logUnbound.id] },
    });
    expect(logCommentRes.statusCode).toBe(201);
    expect(logCommentRes.json().attachments).toHaveLength(1);
    expect(logCommentRes.json().attachments[0].kind).toBe('file');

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

    // Legacy non-image text attachment already in DB supports inline preview & Finder reveal
    const legacyId = '11111111-1111-4111-8111-111111111111';
    const legacyRelPath = `${project.id}/2026-12/${legacyId}.md`;
    const legacyDiskPath = path.join(uploadsDir, legacyRelPath);
    mkdirSync(path.dirname(legacyDiskPath), { recursive: true });
    writeFileSync(legacyDiskPath, '# 历史需求文档\n\n- 兼容页内预览\n', 'utf8');
    await db.pool.query(
      `INSERT INTO card_attachments(
         id, project_id, card_id, event_id, output_id, filename, mime_type, kind, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name
       ) VALUES($1, $2, $3, NULL, NULL, 'legacy-spec.md', 'text/markdown', 'file', 36, $4, 'human', '我')`,
      [legacyId, project.id, card.id, legacyRelPath],
    );

    const previewLegacy = await app.inject({ method: 'GET', url: `/v1/attachments/${legacyId}/preview` });
    expect(previewLegacy.statusCode).toBe(200);
    expect(previewLegacy.json().filename).toBe('legacy-spec.md');
    expect(previewLegacy.json().localPath).toBe(legacyDiskPath);
    expect(previewLegacy.json().content).toContain('# 历史需求文档');

    // Previewing an image as text returns 400
    const previewImgRes = await app.inject({ method: 'GET', url: `/v1/attachments/${cardImg.id}/preview` });
    expect(previewImgRes.statusCode).toBe(400);

    // Reveal attachment invokes local reveal hook (human only)
    const revealRes = await app.inject({ method: 'POST', url: `/v1/attachments/${legacyId}/reveal`, payload: {} });
    expect(revealRes.statusCode).toBe(200);
    expect(revealRes.json()).toEqual({ ok: true, localPath: legacyDiskPath });
    expect(revealedPaths).toContain(legacyDiskPath);

    const agentRevealRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments/${legacyId}/reveal`,
      headers: { authorization: `Bearer ${reg.token}` },
      payload: {},
    });
    expect(agentRevealRes.statusCode).toBe(403);

    // Card detail keeps card-level attachments separate from comment attachments, while attachmentCount includes all
    const detail = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}` })).json();
    expect(detail.attachments.map((a: { id: string }) => a.id)).toEqual([cardImg.id, legacyId]);
    expect(detail.attachmentCount).toBe(5);
    const hydratedComment = detail.events.find((e: { id: string }) => e.id === commentEv.id);
    expect(hydratedComment.attachments.map((a: { id: string }) => a.id)).toEqual([bugShot.id]);

    // GET /v1/events also hydrates comment event attachments
    const eventsPage = (await app.inject({ method: 'GET', url: `/v1/events?cursor=0&cardId=${card.id}` })).json();
    const polledComment = eventsPage.events.find((e: { id: string }) => e.id === commentEv.id);
    expect(polledComment.attachments).toHaveLength(1);
    expect(polledComment.attachments[0].localPath).toBe(bugShot.localPath);

    // Deleting card cleans up card-level, legacy, and comment-level attachment disk files
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(existsSync(cardImg.localPath)).toBe(false);
    expect(existsSync(legacyDiskPath)).toBe(false);
    expect(existsSync(logUnbound.localPath)).toBe(false);
    expect(existsSync(bugShot.localPath)).toBe(false);
    expect(existsSync(onlyShot.localPath)).toBe(false);
  });

  it('supports managed Markdown/file outputs, repo output preview & Finder reveal, export, and delete cleanup', async () => {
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

    // Preview endpoint serves managed Markdown content with mimeType, filename & localPath
    const previewRes = await app.inject({
      method: 'GET',
      url: `/v1/cards/${card.id}/outputs/${mdOut.id}/preview`,
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json();
    expect(preview.filename).toBe('overview.md');
    expect(preview.mimeType).toBe('text/markdown');
    expect(preview.localPath).toBe(mdOut.attachment.localPath);
    expect(preview.content).toContain('# 架构概览');
    expect(preview.truncated).toBe(false);

    // Export endpoint serves the managed file
    const dlRes = await app.inject({
      method: 'GET',
      url: `${mdOut.attachment.url}?download=1`,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.body).toContain('| api | HTTP 与 SQLite |');

    // 2. Agent uploads a non-image CSV artifact and an architecture PNG as managed outputs
    const csvUpload = (
      await app.inject({
        method: 'POST',
        url: `/v1/attachments?projectId=${project.id}&filename=metrics.csv`,
        headers: { ...agentHeader, 'content-type': 'text/csv' },
        payload: Buffer.from('metric,value\nlatency,12\n'),
      })
    ).json();
    const csvOutRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { label: '性能指标表', attachmentId: csvUpload.id },
    });
    expect(csvOutRes.statusCode).toBe(201);
    const csvOut = csvOutRes.json().output;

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

    // Cloning a managed output attachment must be rejected
    const cloneOutputRes = await app.inject({
      method: 'POST',
      url: '/v1/attachments/clone',
      payload: { projectId: project.id, attachmentIds: [uploadedImg.id] },
    });
    expect(cloneOutputRes.statusCode).toBe(400);

    // Rebinding an output attachment to a comment must be rejected
    const reuseRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/comments`,
      headers: agentHeader,
      payload: { text: '复用', attachmentIds: [uploadedImg.id] },
    });
    expect(reuseRes.statusCode).toBe(400);

    // 3. Repo-path output preview returns localPath and reveal endpoint enforces project/sandbox boundary
    const repoFile = path.join(sandboxDir, 'notes.md');
    writeFileSync(repoFile, '# Repo Notes\n', 'utf8');
    const repoOut = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/outputs`,
        headers: agentHeader,
        payload: { path: 'notes.md', summary: '仓库文件' },
      })
    ).json().output;

    const repoPreview = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/outputs/${repoOut.id}/preview` })
    ).json();
    expect(repoPreview.localPath).toBe(realpathSync(repoFile));
    expect(repoPreview.content).toContain('# Repo Notes');

    const repoReveal = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs/${repoOut.id}/reveal`,
      payload: {},
    });
    expect(repoReveal.statusCode).toBe(200);
    expect(revealedPaths).toContain(repoReveal.json().localPath);

    const managedReveal = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs/${csvOut.id}/reveal`,
      payload: {},
    });
    expect(managedReveal.statusCode).toBe(200);
    expect(managedReveal.json().localPath).toBe(csvOut.attachment.localPath);

    // Escaping outside project/sandbox root is blocked on reveal
    const outsideOut = (
      await app.inject({
        method: 'POST',
        url: `/v1/cards/${card.id}/outputs`,
        headers: agentHeader,
        payload: { path: '/etc/hosts' },
      })
    ).json().output;
    const outsideReveal = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs/${outsideOut.id}/reveal`,
      payload: {},
    });
    expect(outsideReveal.statusCode).toBe(403);

    // Deleting the card cleans up all managed output files from disk
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
    expect(existsSync(mdOut.attachment.localPath)).toBe(false);
    expect(existsSync(csvOut.attachment.localPath)).toBe(false);
    expect(existsSync(imgOut.attachment.localPath)).toBe(false);
  });

  it('previews and reveals relative paths in the matching worktree of the output author', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Dev', driver: 'codex' } })
    ).json();
    const headers = { authorization: `Bearer ${reg.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'Worktree', rootPath: sandboxDir } })
    ).json();
    const card = (
      await app.inject({ method: 'POST', url: '/v1/cards', payload: { projectId: project.id, title: 'Code' } })
    ).json();
    const url = `/v1/cards/${card.id}`;
    const branch = 'slate/test/codex';
    const workDir = path.join(sandboxDir, '.slate-worktrees', 'test', 'codex');
    mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
    const file = 'scripts/run.ts';
    const workFile = path.join(workDir, file);
    writeFileSync(workFile, 'worktree');
    await app.inject({ method: 'POST', url: `${url}/processing`, headers, payload: { workDir, branch } });

    async function addOutput(outputPath: string, outputBranch?: string) {
      const payload = { path: outputPath, branch: outputBranch };
      const res = await app.inject({ method: 'POST', url: `${url}/outputs`, headers, payload });
      return `${url}/outputs/${res.json().output.id}`;
    }
    const output = await addOutput(file, branch);
    const preview = await app.inject({ method: 'GET', url: `${output}/preview` });
    expect(preview.json()).toMatchObject({ path: file, localPath: realpathSync(workFile), content: 'worktree' });

    mkdirSync(path.join(sandboxDir, 'scripts'));
    const rootFile = path.join(sandboxDir, file);
    writeFileSync(rootFile, 'main');
    await app.inject({ method: 'POST', url: `${output}/reveal` });
    expect(revealedPaths).toEqual([realpathSync(workFile)]);
    const rootOutputs = [await addOutput(file), await addOutput(file, 'other'), await addOutput(rootFile, branch)];
    for (const other of rootOutputs) {
      const result = await app.inject({ method: 'GET', url: `${other}/preview` });
      expect(result.json().content).toBe('main');
    }
    rmSync(workFile);
    const fallback = await app.inject({ method: 'GET', url: `${output}/preview` });
    expect(fallback.json().localPath).toBe(realpathSync(rootFile));

    writeFileSync(path.join(uploadsDir, 'outside.txt'), 'outside');
    await app.inject({ method: 'POST', url: `${url}/processing`, headers, payload: { workDir: uploadsDir, branch } });
    const outside = await addOutput('outside.txt', branch);
    expect((await app.inject({ method: 'GET', url: `${outside}/preview` })).statusCode).toBe(403);
  });

  it('auto-populates output label from filename when label is omitted', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Antigravity', driver: 'antigravity' } })
    ).json();
    const agentHeader = { authorization: `Bearer ${reg.token}` };
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: '统一命名项目', rootPath: sandboxDir } })
    ).json();
    const card = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: '文件名即标题', body: '验证不传 label 时的统一命名。' },
      })
    ).json();

    // 1. Inline Markdown output with filename only (no label)
    const mdRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: {
        filename: 'Lorelei 项目架构概览.md',
        summary: '覆盖入口与分层架构',
        content: '# Lorelei\n\n细节说明。',
      },
    });
    expect(mdRes.statusCode).toBe(201);
    const mdOut = mdRes.json().output;
    expect(mdOut.label).toBe('Lorelei 项目架构概览.md');
    expect(mdOut.attachment.filename).toBe('Lorelei 项目架构概览.md');

    // 2. Uploaded attachment bound without label inherits attachment filename
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/v1/attachments?projectId=${project.id}&filename=${encodeURIComponent('系统架构图.png')}`,
      headers: { ...agentHeader, 'content-type': 'image/png' },
      payload: pngBytes,
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedImg = uploadRes.json();

    const imgOutRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { attachmentId: uploadedImg.id, summary: '模块关系图' },
    });
    expect(imgOutRes.statusCode).toBe(201);
    const imgOut = imgOutRes.json().output;
    expect(imgOut.label).toBe('系统架构图.png');
    expect(imgOut.attachment.filename).toBe('系统架构图.png');

    // 3. Reject output with neither label nor file/path/branch/url
    const emptyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { summary: '只有摘要' },
    });
    expect(emptyRes.statusCode).toBe(400);

    // 4. Both human and agent can delete outputs; managed files are removed and audit events are recorded
    expect(existsSync(mdOut.attachment.localPath)).toBe(true);
    const humanDelRes = await app.inject({
      method: 'DELETE',
      url: `/v1/cards/${card.id}/outputs/${mdOut.id}`,
    });
    expect(humanDelRes.statusCode).toBe(200);
    expect(humanDelRes.json().removedOutput.id).toBe(mdOut.id);
    expect(humanDelRes.json().card.outputs.map((o: { id: string }) => o.id)).toEqual([imgOut.id]);
    expect(existsSync(mdOut.attachment.localPath)).toBe(false);

    const agentDelRes = await app.inject({
      method: 'DELETE',
      url: `/v1/cards/${card.id}/outputs/${imgOut.id}`,
      headers: agentHeader,
    });
    expect(agentDelRes.statusCode).toBe(200);
    expect(agentDelRes.json().card.outputs).toEqual([]);
    expect(existsSync(imgOut.attachment.localPath)).toBe(false);

    const auditEvents = agentDelRes
      .json()
      .card.events.filter(
        (e: { type: string; data: { outputAction?: string } }) =>
          e.type === 'card_updated' && e.data.outputAction === 'deleted',
      );
    expect(auditEvents).toHaveLength(2);
    expect(auditEvents[0].data.summary).toBe('移除了产出「Lorelei 项目架构概览.md」');
    expect(auditEvents[1].data.summary).toBe('移除了产出「系统架构图.png」');
    expect(auditEvents[1].actorKind).toBe('agent');

    // Deleting an already-removed output returns 404
    const missingDelRes = await app.inject({
      method: 'DELETE',
      url: `/v1/cards/${card.id}/outputs/${mdOut.id}`,
    });
    expect(missingDelRes.statusCode).toBe(404);

    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
  });
});
