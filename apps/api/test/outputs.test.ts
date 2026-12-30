import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

describe('Card Outputs API', () => {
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
    expect(mdOut.attachment.localPath).toBe(path.join(uploadsDir, project.id, 'outputs', 'Lorelei 项目架构概览.md'));

    // Duplicate filename in the same project gets a numeric collision suffix
    const dupRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: {
        filename: 'Lorelei 项目架构概览.md',
        content: '# Lorelei v2\n',
      },
    });
    expect(dupRes.statusCode).toBe(201);
    const dupOut = dupRes.json().output;
    expect(dupOut.attachment.localPath).toBe(path.join(uploadsDir, project.id, 'outputs', 'Lorelei 项目架构概览-2.md'));
    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}/outputs/${dupOut.id}` });
    expect(existsSync(dupOut.attachment.localPath)).toBe(false);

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
    expect(imgOut.attachment.localPath).toBe(path.join(uploadsDir, project.id, 'outputs', '系统架构图.png'));
    expect(existsSync(imgOut.attachment.localPath)).toBe(true);
    expect(existsSync(uploadedImg.localPath)).toBe(false);

    // 3. Reject output without an actual deliverable (empty or branch-only)
    const emptyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { summary: '只有摘要' },
    });
    expect(emptyRes.statusCode).toBe(400);

    const branchOnlyRes = await app.inject({
      method: 'POST',
      url: `/v1/cards/${card.id}/outputs`,
      headers: agentHeader,
      payload: { label: '分支变更', branch: 'slate/demo', summary: '纯分支不再作为产出' },
    });
    expect(branchOnlyRes.statusCode).toBe(400);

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
    expect(auditEvents).toHaveLength(3);
    expect(auditEvents[1].data.summary).toBe('移除了产出「Lorelei 项目架构概览.md」');
    expect(auditEvents[2].data.summary).toBe('移除了产出「系统架构图.png」');
    expect(auditEvents[2].actorKind).toBe('agent');

    // Deleting an already-removed output returns 404
    const missingDelRes = await app.inject({
      method: 'DELETE',
      url: `/v1/cards/${card.id}/outputs/${mdOut.id}`,
    });
    expect(missingDelRes.statusCode).toBe(404);

    await app.inject({ method: 'DELETE', url: `/v1/cards/${card.id}` });
  });
});
