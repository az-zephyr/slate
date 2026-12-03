import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  ATTACHMENT_MAX_BYTES,
  type AttachmentKind,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  COMMENT_MAX_ATTACHMENTS,
} from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { assertAgentProjectAccess, iso, type Queryable } from './cards/shared.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

export const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
};

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

interface AttachmentRow {
  id: string;
  project_id: string;
  card_id: string | null;
  event_id: string | null;
  output_id: string | null;
  filename: string;
  mime_type: string;
  kind: AttachmentKind;
  size_bytes: number;
  storage_path: string;
  uploaded_by_kind: 'human' | 'agent';
  uploaded_by_name: string;
  created_at: string;
}

const ATTACHMENT_COLS =
  'id, project_id, card_id, event_id, output_id, filename, mime_type, kind, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name, created_at';

export function sanitizeFilename(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip control characters from user filenames
  const cleaned = raw.replace(/[\x00-\x1f\x7f/\\]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'attachment';
  return cleaned.slice(0, 255);
}

export function normalizeMimeType(rawMime: string | undefined, filename: string): string {
  const base = rawMime?.split(';')[0]?.trim().toLowerCase() ?? '';
  const validMime = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base) ? base.slice(0, 128) : '';
  if (validMime && validMime !== 'application/octet-stream') {
    return validMime;
  }
  const ext = path.extname(filename).toLowerCase();
  return EXT_TO_MIME[ext] ?? 'application/octet-stream';
}

export function resolveSafeStoragePath(uploadsRoot: string, storagePath: string): string {
  const root = path.resolve(uploadsRoot);
  const full = path.resolve(root, storagePath);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new HttpError(400, '非法附件存储路径');
  }
  return full;
}

function safeExtension(filename: string, mimeType: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) return ext;
  return MIME_TO_EXT[mimeType] ?? '';
}

function buildContentDisposition(filename: string, inline: boolean): string {
  const type = inline ? 'inline' : 'attachment';
  // ASCII fallback for legacy clients + RFC 5987 UTF-8 filename*.
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'attachment';
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function mapAttachment(row: AttachmentRow, uploadsRoot: string): CardAttachment {
  return {
    id: row.id,
    projectId: row.project_id,
    cardId: row.card_id,
    eventId: row.event_id ?? null,
    filename: row.filename,
    mimeType: row.mime_type,
    kind: row.kind,
    sizeBytes: Number(row.size_bytes),
    url: `/v1/attachments/${row.id}/content`,
    localPath: resolveSafeStoragePath(uploadsRoot, row.storage_path),
    uploadedByKind: row.uploaded_by_kind,
    uploadedByName: row.uploaded_by_name,
    createdAt: iso(row.created_at),
  };
}

async function writeBoundedStream(stream: Readable, filePath: string, maxBytes: number): Promise<number> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const ws = createWriteStream(filePath, { mode: 0o600 });
  let sizeBytes = 0;

  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string);
      sizeBytes += buf.length;
      if (sizeBytes > maxBytes) {
        ws.destroy();
        stream.destroy();
        throw new HttpError(413, `单个附件不能超过 ${Math.round(maxBytes / (1024 * 1024))}MB`);
      }
      if (!ws.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          ws.once('drain', resolve);
          ws.once('error', reject);
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      ws.once('finish', resolve);
      ws.once('error', reject);
      ws.end();
    });
    if (sizeBytes === 0) {
      throw new HttpError(400, '附件内容不能为空');
    }
    return sizeBytes;
  } catch (err) {
    ws.destroy();
    await unlink(filePath).catch(() => {});
    throw err;
  }
}

export async function uploadAttachment(
  pool: Pool,
  actor: RequestActor,
  input: {
    projectId: string;
    cardId?: string;
    filename: string;
    mimeType?: string;
    contentLength?: number;
    stream: Readable;
  },
  uploadsRoot: string,
  publish?: PublishNotification,
): Promise<CardAttachment> {
  assertAgentProjectAccess(actor, input.projectId);

  if (input.contentLength !== undefined && input.contentLength > ATTACHMENT_MAX_BYTES) {
    input.stream.resume();
    throw new HttpError(413, `单个附件不能超过 ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`);
  }

  // Validate project and optional card before writing any bytes to disk.
  const project = (await pool.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [input.projectId]))
    .rows[0];
  if (!project) {
    input.stream.resume();
    throw new HttpError(404, '项目不存在');
  }
  if (input.cardId) {
    const card = (
      await pool.query<{ id: string; project_id: string }>('SELECT id, project_id FROM cards WHERE id = $1', [
        input.cardId,
      ])
    ).rows[0];
    if (!card) {
      input.stream.resume();
      throw new HttpError(404, '卡片不存在');
    }
    if (card.project_id !== input.projectId) {
      input.stream.resume();
      throw new HttpError(400, '附件所属项目与卡片不一致');
    }
    const existingCount = (
      await pool.query<{ count: number }>(
        'SELECT COUNT(*) AS count FROM card_attachments WHERE card_id = $1 AND event_id IS NULL AND output_id IS NULL',
        [input.cardId],
      )
    ).rows[0]!.count;
    if (existingCount >= CARD_MAX_ATTACHMENTS) {
      input.stream.resume();
      throw new HttpError(400, `单张卡片最多支持 ${CARD_MAX_ATTACHMENTS} 个附件`);
    }
  }

  const id = randomUUID();
  const filename = sanitizeFilename(input.filename);
  const mimeType = normalizeMimeType(input.mimeType, filename);
  const kind: AttachmentKind = INLINE_IMAGE_MIMES.has(mimeType) ? 'image' : 'file';
  const ext = safeExtension(filename, mimeType);
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const storagePath = `${input.projectId}/${ym}/${id}${ext}`;
  const diskPath = resolveSafeStoragePath(uploadsRoot, storagePath);

  const sizeBytes = await writeBoundedStream(input.stream, diskPath, ATTACHMENT_MAX_BYTES);

  try {
    const row = await transaction(pool, async client => {
      if (input.cardId) {
        const card = (
          await client.query<{ project_id: string }>('SELECT project_id FROM cards WHERE id = $1', [input.cardId])
        ).rows[0];
        if (!card) throw new HttpError(404, '卡片不存在');
        if (card.project_id !== input.projectId) throw new HttpError(400, '附件所属项目与卡片不一致');
        const count = (
          await client.query<{ count: number }>(
            'SELECT COUNT(*) AS count FROM card_attachments WHERE card_id = $1 AND event_id IS NULL AND output_id IS NULL',
            [input.cardId],
          )
        ).rows[0]!.count;
        if (count >= CARD_MAX_ATTACHMENTS) {
          throw new HttpError(400, `单张卡片最多支持 ${CARD_MAX_ATTACHMENTS} 个附件`);
        }
      }

      const inserted = (
        await client.query<AttachmentRow>(
          `INSERT INTO card_attachments(
             id, project_id, card_id, event_id, filename, mime_type, kind, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name
           ) VALUES($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10)
           RETURNING ${ATTACHMENT_COLS}`,
          [
            id,
            input.projectId,
            input.cardId ?? null,
            filename,
            mimeType,
            kind,
            sizeBytes,
            storagePath,
            actor.kind,
            actor.name,
          ],
        )
      ).rows[0]!;

      if (input.cardId) {
        await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
          input.cardId,
        ]);
        notifyAfterCommit(client, publish, {
          type: 'board_updated',
          projectId: input.projectId,
          cardId: input.cardId,
          reason: 'attachment_added',
        });
      }
      return inserted;
    });

    return mapAttachment(row, uploadsRoot);
  } catch (err) {
    await unlink(diskPath).catch(() => {});
    throw err;
  }
}

export async function getAttachmentContent(
  pool: Pool,
  actor: RequestActor,
  attachmentId: string,
  uploadsRoot: string,
  options?: { forceDownload?: boolean },
): Promise<{
  filePath: string;
  sizeBytes: number;
  contentType: string;
  contentDisposition: string;
}> {
  const row = (
    await pool.query<AttachmentRow>(`SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id = $1`, [attachmentId])
  ).rows[0];
  if (!row) throw new HttpError(404, '附件不存在');
  assertAgentProjectAccess(actor, row.project_id);

  const filePath = resolveSafeStoragePath(uploadsRoot, row.storage_path);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(filePath);
  } catch {
    throw new HttpError(404, '附件文件不存在或已被移除');
  }
  if (!info.isFile()) throw new HttpError(404, '附件文件不可读取');

  const inline = !options?.forceDownload && INLINE_IMAGE_MIMES.has(row.mime_type);
  // Never serve active HTML/SVG inline; force attachment download and safe MIME for active markup.
  const isActiveMarkup =
    row.mime_type === 'image/svg+xml' || row.mime_type === 'text/html' || row.mime_type === 'application/xhtml+xml';
  const contentType = inline ? row.mime_type : isActiveMarkup ? 'application/octet-stream' : row.mime_type;

  return {
    filePath,
    sizeBytes: info.size,
    contentType,
    contentDisposition: buildContentDisposition(row.filename, inline),
  };
}

export async function deleteAttachment(
  pool: Pool,
  attachmentId: string,
  uploadsRoot: string,
  publish?: PublishNotification,
): Promise<{ ok: true }> {
  let storagePath = '';
  await transaction(pool, async client => {
    const row = (
      await client.query<{ id: string; project_id: string; card_id: string | null; storage_path: string }>(
        'SELECT id, project_id, card_id, storage_path FROM card_attachments WHERE id = $1',
        [attachmentId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, '附件不存在');
    storagePath = row.storage_path;

    await client.query('DELETE FROM card_attachments WHERE id = $1', [attachmentId]);
    if (row.card_id) {
      await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
        row.card_id,
      ]);
      notifyAfterCommit(client, publish, {
        type: 'board_updated',
        projectId: row.project_id,
        cardId: row.card_id,
        reason: 'attachment_deleted',
      });
    }
  });

  if (storagePath) {
    await unlink(resolveSafeStoragePath(uploadsRoot, storagePath)).catch(() => {});
  }
  return { ok: true as const };
}

export async function bindAttachmentsToCard(
  client: Client,
  projectId: string,
  cardId: string,
  attachmentIds: string[],
): Promise<void> {
  const unique = [...new Set(attachmentIds)];
  if (unique.length === 0) return;
  if (unique.length > CARD_MAX_ATTACHMENTS) {
    throw new HttpError(400, `单张卡片最多支持 ${CARD_MAX_ATTACHMENTS} 个附件`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    id: string;
    project_id: string;
    card_id: string | null;
    event_id: string | null;
    output_id: string | null;
  }>(`SELECT id, project_id, card_id, event_id, output_id FROM card_attachments WHERE id IN (${placeholders})`, unique);
  const byId = new Map(rows.map(r => [r.id, r]));

  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `附件不存在或已过期：${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, '附件不属于当前项目');
    if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
      throw new HttpError(400, '附件已绑定到其他卡片');
    }
  }

  const updatePlaceholders = unique.map((_, i) => `$${i + 3}`).join(', ');
  await client.query(
    `UPDATE card_attachments
     SET card_id = $1
     WHERE project_id = $2 AND card_id IS NULL AND event_id IS NULL AND output_id IS NULL AND id IN (${updatePlaceholders})`,
    [cardId, projectId, ...unique],
  );
}

export async function validateAssistantRunAttachments(
  client: Client,
  projectId: string,
  attachmentIds: string[],
): Promise<string[]> {
  const unique = [...new Set(attachmentIds)];
  if (unique.length === 0) return [];
  if (unique.length > CARD_MAX_ATTACHMENTS) {
    throw new HttpError(400, `单次最多支持附加 ${CARD_MAX_ATTACHMENTS} 个附件`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{ id: string; project_id: string }>(
    `SELECT id, project_id FROM card_attachments WHERE id IN (${placeholders})`,
    unique,
  );
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `附件不存在或已过期：${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, '附件不属于当前项目');
  }
  return unique;
}

export async function validateCommentAttachments(
  client: Client,
  projectId: string,
  attachmentIds: string[],
): Promise<string[]> {
  const unique = [...new Set(attachmentIds)];
  if (unique.length === 0) return [];
  if (unique.length > COMMENT_MAX_ATTACHMENTS) {
    throw new HttpError(400, `单条评论最多支持 ${COMMENT_MAX_ATTACHMENTS} 个附件`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    id: string;
    project_id: string;
    card_id: string | null;
    event_id: string | null;
    output_id: string | null;
  }>(`SELECT id, project_id, card_id, event_id, output_id FROM card_attachments WHERE id IN (${placeholders})`, unique);
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `附件不存在或已过期：${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, '附件不属于当前项目');
    if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
      throw new HttpError(400, '附件已绑定到其他卡片或评论');
    }
  }
  return unique;
}

export async function bindAttachmentsToComment(
  client: Client,
  projectId: string,
  cardId: string,
  eventId: string,
  attachmentIds: string[],
  uploadsRoot: string,
): Promise<CardAttachment[]> {
  if (attachmentIds.length === 0) return [];
  const placeholders = attachmentIds.map((_, i) => `$${i + 4}`).join(', ');
  await client.query(
    `UPDATE card_attachments
     SET card_id = $1, event_id = $2
     WHERE project_id = $3 AND card_id IS NULL AND event_id IS NULL AND output_id IS NULL AND id IN (${placeholders})`,
    [cardId, eventId, projectId, ...attachmentIds],
  );
  return fetchAttachmentsByIds(client, projectId, attachmentIds, uploadsRoot);
}

export async function fetchCardAttachments(
  db: Queryable,
  cardId: string,
  uploadsRoot: string,
): Promise<CardAttachment[]> {
  const { rows } = await db.query<AttachmentRow>(
    `SELECT ${ATTACHMENT_COLS}
     FROM card_attachments
     WHERE card_id = $1 AND event_id IS NULL AND output_id IS NULL
     ORDER BY created_at ASC, id ASC`,
    [cardId],
  );
  return rows.map(row => mapAttachment(row, uploadsRoot));
}

export async function stageManagedOutputText(
  uploadsRoot: string,
  projectId: string,
  rawFilename: string,
  rawMimeType: string | undefined,
  content: string,
): Promise<{
  id: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  storagePath: string;
  diskPath: string;
}> {
  const id = randomUUID();
  const filename = sanitizeFilename(rawFilename);
  const mimeType = normalizeMimeType(rawMimeType, filename);
  const kind: AttachmentKind = INLINE_IMAGE_MIMES.has(mimeType) ? 'image' : 'file';
  const ext = safeExtension(filename, mimeType);
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const storagePath = `${projectId}/${ym}/${id}${ext}`;
  const diskPath = resolveSafeStoragePath(uploadsRoot, storagePath);
  const buf = Buffer.from(content, 'utf8');
  if (buf.byteLength === 0) throw new HttpError(400, '产出文档内容不能为空');
  if (buf.byteLength > ATTACHMENT_MAX_BYTES) {
    throw new HttpError(413, `单个产出文件不能超过 ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`);
  }
  await mkdir(path.dirname(diskPath), { recursive: true, mode: 0o700 });
  await writeFile(diskPath, buf, { mode: 0o600 });
  return { id, filename, mimeType, kind, sizeBytes: buf.byteLength, storagePath, diskPath };
}

export async function insertManagedOutputAttachment(
  client: Client,
  actor: RequestActor,
  staged: {
    id: string;
    filename: string;
    mimeType: string;
    kind: AttachmentKind;
    sizeBytes: number;
    storagePath: string;
  },
  projectId: string,
  cardId: string,
  outputId: string,
  uploadsRoot: string,
): Promise<CardAttachment> {
  const inserted = (
    await client.query<AttachmentRow>(
      `INSERT INTO card_attachments(
         id, project_id, card_id, event_id, output_id, filename, mime_type, kind, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name
       ) VALUES($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${ATTACHMENT_COLS}`,
      [
        staged.id,
        projectId,
        cardId,
        outputId,
        staged.filename,
        staged.mimeType,
        staged.kind,
        staged.sizeBytes,
        staged.storagePath,
        actor.kind,
        actor.name,
      ],
    )
  ).rows[0]!;
  return mapAttachment(inserted, uploadsRoot);
}

export async function bindAttachmentToOutput(
  client: Client,
  projectId: string,
  cardId: string,
  outputId: string,
  attachmentId: string,
  uploadsRoot: string,
): Promise<CardAttachment> {
  const row = (
    await client.query<AttachmentRow>(`SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id = $1`, [attachmentId])
  ).rows[0];
  if (!row) throw new HttpError(400, `产出附件不存在或已过期：${attachmentId}`);
  if (row.project_id !== projectId) throw new HttpError(400, '产出附件不属于当前项目');
  if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
    throw new HttpError(400, '产出附件已绑定到其他卡片、评论或产出');
  }
  const updated = (
    await client.query<AttachmentRow>(
      `UPDATE card_attachments
       SET card_id = $1, output_id = $2
       WHERE id = $3 AND project_id = $4 AND card_id IS NULL AND event_id IS NULL AND output_id IS NULL
       RETURNING ${ATTACHMENT_COLS}`,
      [cardId, outputId, attachmentId, projectId],
    )
  ).rows[0];
  if (!updated) throw new HttpError(409, '产出附件绑定冲突，请重试');
  return mapAttachment(updated, uploadsRoot);
}

export async function fetchAttachmentsByOutputIds(
  db: Queryable,
  cardId: string,
  outputIds: string[],
  uploadsRoot: string,
): Promise<Map<string, CardAttachment>> {
  const map = new Map<string, CardAttachment>();
  const unique = [...new Set(outputIds)];
  if (unique.length === 0) return map;
  const placeholders = unique.map((_, i) => `$${i + 2}`).join(', ');
  const { rows } = await db.query<AttachmentRow>(
    `SELECT ${ATTACHMENT_COLS}
     FROM card_attachments
     WHERE card_id = $1 AND output_id IN (${placeholders})`,
    [cardId, ...unique],
  );
  for (const row of rows) {
    if (row.output_id) map.set(row.output_id, mapAttachment(row, uploadsRoot));
  }
  return map;
}

export async function getOutputAttachmentFile(
  db: Queryable,
  cardId: string,
  outputId: string,
  attachmentId: string,
  uploadsRoot: string,
): Promise<{ filename: string; mimeType: string; kind: AttachmentKind; filePath: string } | null> {
  const row = (
    await db.query<AttachmentRow>(
      `SELECT ${ATTACHMENT_COLS}
       FROM card_attachments
       WHERE id = $1 AND card_id = $2 AND output_id = $3`,
      [attachmentId, cardId, outputId],
    )
  ).rows[0];
  if (!row) return null;
  return {
    filename: row.filename,
    mimeType: row.mime_type,
    kind: row.kind,
    filePath: resolveSafeStoragePath(uploadsRoot, row.storage_path),
  };
}

export async function fetchAttachmentsByEventIds(
  db: Queryable,
  eventIds: string[],
  uploadsRoot: string,
): Promise<Map<string, CardAttachment[]>> {
  const map = new Map<string, CardAttachment[]>();
  const unique = [...new Set(eventIds)];
  if (unique.length === 0) return map;

  const chunkSize = 500;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ');
    const { rows } = await db.query<AttachmentRow>(
      `SELECT ${ATTACHMENT_COLS}
       FROM card_attachments
       WHERE event_id IN (${placeholders})
       ORDER BY created_at ASC, id ASC`,
      chunk,
    );
    for (const row of rows) {
      if (!row.event_id) continue;
      const list = map.get(row.event_id) ?? [];
      list.push(mapAttachment(row, uploadsRoot));
      map.set(row.event_id, list);
    }
  }
  return map;
}

export async function fetchAttachmentsByIds(
  db: Queryable,
  projectId: string,
  attachmentIds: string[],
  uploadsRoot: string,
): Promise<CardAttachment[]> {
  const unique = [...new Set(attachmentIds)];
  if (unique.length === 0) return [];
  const placeholders = unique.map((_, i) => `$${i + 2}`).join(', ');
  const { rows } = await db.query<AttachmentRow>(
    `SELECT ${ATTACHMENT_COLS}
     FROM card_attachments
     WHERE project_id = $1 AND id IN (${placeholders})`,
    [projectId, ...unique],
  );
  const byId = new Map(rows.map(row => [row.id, mapAttachment(row, uploadsRoot)]));
  const ordered: CardAttachment[] = [];
  for (const id of unique) {
    const found = byId.get(id);
    if (found) ordered.push(found);
  }
  return ordered;
}

export async function collectStoragePathsForCard(client: Client, cardId: string): Promise<string[]> {
  const { rows } = await client.query<{ storage_path: string }>(
    'SELECT storage_path FROM card_attachments WHERE card_id = $1',
    [cardId],
  );
  return rows.map(r => r.storage_path);
}

export async function collectStoragePathsForProject(client: Client, projectId: string): Promise<string[]> {
  const { rows } = await client.query<{ storage_path: string }>(
    'SELECT storage_path FROM card_attachments WHERE project_id = $1',
    [projectId],
  );
  return rows.map(r => r.storage_path);
}

export async function unlinkStoragePaths(uploadsRoot: string, storagePaths: string[]): Promise<void> {
  await Promise.all(
    storagePaths.map(sp => {
      try {
        return unlink(resolveSafeStoragePath(uploadsRoot, sp)).catch(() => {});
      } catch {
        return Promise.resolve();
      }
    }),
  );
}

export async function cleanupOrphanAttachments(
  pool: Pool,
  uploadsRoot: string,
  maxAgeMs = 24 * 60 * 60 * 1000,
): Promise<{ removedCount: number }> {
  const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
  const stale = await transaction(pool, async client => {
    const { rows } = await client.query<{ storage_path: string }>(
      `SELECT storage_path FROM card_attachments WHERE card_id IS NULL AND created_at < $1`,
      [cutoff],
    );
    if (rows.length === 0) return [];
    await client.query(`DELETE FROM card_attachments WHERE card_id IS NULL AND created_at < $1`, [cutoff]);
    return rows;
  });

  if (stale.length > 0) {
    await unlinkStoragePaths(
      uploadsRoot,
      stale.map(r => r.storage_path),
    );
  }
  return { removedCount: stale.length };
}
