import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ATTACHMENT_MAX_BYTES,
  type AttachmentKind,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  COMMENT_MAX_ATTACHMENTS,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { type Client, type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import type { Queryable } from '../cards/shared.js';
import {
  ATTACHMENT_COLS,
  type AttachmentRow,
  INLINE_IMAGE_MIMES,
  mapAttachment,
  normalizeMimeType,
  resolveSafeStoragePath,
  safeExtension,
  sanitizeFilename,
  unlinkStoragePaths,
} from './storage.js';

export async function bindAttachmentsToCard(
  client: Client,
  projectId: string,
  cardId: string,
  attachmentIds: string[],
): Promise<void> {
  const unique = [...new Set(attachmentIds)];
  if (unique.length === 0) return;
  if (unique.length > CARD_MAX_ATTACHMENTS) {
    throw new HttpError(400, `A card can have at most ${CARD_MAX_ATTACHMENTS} attachments`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    id: string;
    project_id: string;
    card_id: string | null;
    event_id: string | null;
    output_id: string | null;
    kind: AttachmentKind;
  }>(
    `SELECT id, project_id, card_id, event_id, output_id, kind FROM card_attachments WHERE id IN (${placeholders})`,
    unique,
  );
  const byId = new Map(rows.map(r => [r.id, r]));

  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `Attachment not found or expired: ${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, 'Attachment does not belong to this project');
    if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
      throw new HttpError(400, 'Attachment is already bound to another card');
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
    throw new HttpError(400, `Cannot attach more than ${CARD_MAX_ATTACHMENTS} files at once`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{ id: string; project_id: string; kind: AttachmentKind }>(
    `SELECT id, project_id, kind FROM card_attachments WHERE id IN (${placeholders})`,
    unique,
  );
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `Attachment not found or expired: ${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, 'Attachment does not belong to this project');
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
    throw new HttpError(400, `A comment can have at most ${COMMENT_MAX_ATTACHMENTS} attachments`);
  }

  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    id: string;
    project_id: string;
    card_id: string | null;
    event_id: string | null;
    output_id: string | null;
    kind: AttachmentKind;
  }>(
    `SELECT id, project_id, card_id, event_id, output_id, kind FROM card_attachments WHERE id IN (${placeholders})`,
    unique,
  );
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw new HttpError(400, `Attachment not found or expired: ${id}`);
    if (row.project_id !== projectId) throw new HttpError(400, 'Attachment does not belong to this project');
    if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
      throw new HttpError(400, 'Attachment is already bound to another card or comment');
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
  if (buf.byteLength === 0) throw new HttpError(400, 'Output document content cannot be empty');
  if (buf.byteLength > ATTACHMENT_MAX_BYTES) {
    throw new HttpError(413, `Output file size cannot exceed ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`);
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
  if (!row) throw new HttpError(400, `Output attachment not found or expired: ${attachmentId}`);
  if (row.project_id !== projectId) throw new HttpError(400, 'Output attachment does not belong to this project');
  if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
    throw new HttpError(400, 'Output attachment is already bound to another card, comment, or output');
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
  if (!updated) throw new HttpError(409, 'Output attachment binding conflict; please retry');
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
