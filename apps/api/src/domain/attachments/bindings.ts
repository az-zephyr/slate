import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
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

const MAX_OUTPUT_STEM_BYTES = 160;
const MAX_COLLISION_INDEX = 20;

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let result = '';
  let bytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    result += ch;
    bytes += chBytes;
  }
  return result.trim();
}

function buildOutputFilenameParts(filename: string, mimeType: string): { stem: string; ext: string } {
  const ext = safeExtension(filename, mimeType);
  const rawStem = ext && filename.toLowerCase().endsWith(ext) ? filename.slice(0, -ext.length) : filename;
  const cleaned = rawStem
    .replace(/[:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const stem = truncateUtf8(cleaned, MAX_OUTPUT_STEM_BYTES) || 'output';
  return { stem, ext };
}

function outputFilenameCandidates(stem: string, ext: string, fallbackId: string): string[] {
  const candidates = [`${stem}${ext}`];
  for (let i = 2; i <= MAX_COLLISION_INDEX; i++) {
    candidates.push(`${stem}-${i}${ext}`);
  }
  candidates.push(`${stem}-${fallbackId.slice(0, 8)}${ext}`);
  return candidates;
}

async function writeUniqueOutputFile(
  uploadsRoot: string,
  projectId: string,
  filename: string,
  mimeType: string,
  id: string,
  writeAt: (diskPath: string) => Promise<void>,
): Promise<{ storagePath: string; diskPath: string }> {
  const { stem, ext } = buildOutputFilenameParts(filename, mimeType);
  const outputsDir = resolveSafeStoragePath(uploadsRoot, `${projectId}/outputs`);
  await mkdir(outputsDir, { recursive: true, mode: 0o700 });

  for (const candidate of outputFilenameCandidates(stem, ext, id)) {
    const storagePath = `${projectId}/outputs/${candidate}`;
    const diskPath = resolveSafeStoragePath(uploadsRoot, storagePath);
    try {
      await writeAt(diskPath);
      return { storagePath, diskPath };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new HttpError(409, 'Unable to allocate a unique output filename; please retry');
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
  const buf = Buffer.from(content, 'utf8');
  if (buf.byteLength === 0) throw new HttpError(400, 'Output document content cannot be empty');
  if (buf.byteLength > ATTACHMENT_MAX_BYTES) {
    throw new HttpError(413, `Output file size cannot exceed ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`);
  }
  const { storagePath, diskPath } = await writeUniqueOutputFile(
    uploadsRoot,
    projectId,
    filename,
    mimeType,
    id,
    target => writeFile(target, buf, { flag: 'wx', mode: 0o600 }),
  );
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
): Promise<{ attachment: CardAttachment; movedDiskPath?: string; oldDiskPath?: string }> {
  const row = (
    await client.query<AttachmentRow>(`SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id = $1`, [attachmentId])
  ).rows[0];
  if (!row) throw new HttpError(400, `Output attachment not found or expired: ${attachmentId}`);
  if (row.project_id !== projectId) throw new HttpError(400, 'Output attachment does not belong to this project');
  if (row.card_id !== null || row.event_id !== null || row.output_id !== null) {
    throw new HttpError(400, 'Output attachment is already bound to another card, comment, or output');
  }

  let nextStoragePath = row.storage_path;
  let movedDiskPath: string | undefined;
  let oldDiskPath: string | undefined;
  const currentDiskPath = resolveSafeStoragePath(uploadsRoot, row.storage_path);
  try {
    const placed = await writeUniqueOutputFile(uploadsRoot, projectId, row.filename, row.mime_type, row.id, target =>
      copyFile(currentDiskPath, target, fsConstants.COPYFILE_EXCL),
    );
    await chmod(placed.diskPath, 0o600).catch(() => {});
    nextStoragePath = placed.storagePath;
    movedDiskPath = placed.diskPath;
    oldDiskPath = currentDiskPath;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  const updated = (
    await client.query<AttachmentRow>(
      `UPDATE card_attachments
       SET card_id = $1, output_id = $2, storage_path = $3
       WHERE id = $4 AND project_id = $5 AND card_id IS NULL AND event_id IS NULL AND output_id IS NULL
       RETURNING ${ATTACHMENT_COLS}`,
      [cardId, outputId, nextStoragePath, attachmentId, projectId],
    )
  ).rows[0];
  if (!updated) {
    if (movedDiskPath) await unlinkStoragePaths(uploadsRoot, [nextStoragePath]);
    throw new HttpError(409, 'Output attachment binding conflict; please retry');
  }
  return {
    attachment: mapAttachment(updated, uploadsRoot),
    ...(movedDiskPath ? { movedDiskPath } : {}),
    ...(oldDiskPath ? { oldDiskPath } : {}),
  };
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
