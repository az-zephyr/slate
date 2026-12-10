import { randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  ATTACHMENT_MAX_BYTES,
  type AttachmentCloneInput,
  type AttachmentKind,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
} from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import {
  ATTACHMENT_COLS,
  type AttachmentRow,
  INLINE_IMAGE_MIMES,
  mapAttachment,
  normalizeMimeType,
  resolveSafeStoragePath,
  safeExtension,
  sanitizeFilename,
  writeBoundedStream,
} from './attachments/storage.js';
import { appendEvent, assertAgentProjectAccess } from './cards/shared.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

export {
  bindAttachmentsToCard,
  bindAttachmentsToComment,
  bindAttachmentToOutput,
  cleanupOrphanAttachments,
  collectStoragePathsForCard,
  collectStoragePathsForProject,
  fetchAttachmentsByEventIds,
  fetchAttachmentsByIds,
  fetchAttachmentsByOutputIds,
  fetchCardAttachments,
  getOutputAttachmentFile,
  insertManagedOutputAttachment,
  stageManagedOutputText,
  validateAssistantRunAttachments,
  validateCommentAttachments,
} from './attachments/bindings.js';
export {
  getAttachmentContent,
  getAttachmentLocalPath,
  isTextPreviewable,
  MAX_TEXT_PREVIEW_BYTES,
  previewAttachmentText,
  readBoundedUtf8File,
  revealLocalFile,
} from './attachments/preview.js';
export {
  INLINE_IMAGE_MIMES,
  mapAttachment,
  normalizeMimeType,
  resolveSafeStoragePath,
  sanitizeFilename,
  unlinkStoragePaths,
} from './attachments/storage.js';

const IMAGE_ONLY_ERROR_MESSAGE = 'Only PNG / JPG / WebP / GIF images are supported';

export async function uploadAttachment(
  pool: Pool,
  actor: RequestActor,
  input: {
    projectId: string;
    cardId?: string;
    imagesOnly?: boolean;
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
    throw new HttpError(413, `Attachment size cannot exceed ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))}MB`);
  }

  const filename = sanitizeFilename(input.filename);
  const mimeType = normalizeMimeType(input.mimeType, filename);
  const kind: AttachmentKind = INLINE_IMAGE_MIMES.has(mimeType) ? 'image' : 'file';

  if (input.imagesOnly && kind !== 'image') {
    input.stream.resume();
    throw new HttpError(400, IMAGE_ONLY_ERROR_MESSAGE);
  }

  // Validate project and optional card before writing any bytes to disk.
  const project = (await pool.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [input.projectId]))
    .rows[0];
  if (!project) {
    input.stream.resume();
    throw new HttpError(404, 'Project not found');
  }
  if (input.cardId) {
    const card = (
      await pool.query<{ id: string; project_id: string }>('SELECT id, project_id FROM cards WHERE id = $1', [
        input.cardId,
      ])
    ).rows[0];
    if (!card) {
      input.stream.resume();
      throw new HttpError(404, 'Card not found');
    }
    if (card.project_id !== input.projectId) {
      input.stream.resume();
      throw new HttpError(400, 'Attachment project does not match the card project');
    }
    const existingCount = (
      await pool.query<{ count: number }>(
        'SELECT COUNT(*) AS count FROM card_attachments WHERE card_id = $1 AND event_id IS NULL AND output_id IS NULL',
        [input.cardId],
      )
    ).rows[0]!.count;
    if (existingCount >= CARD_MAX_ATTACHMENTS) {
      input.stream.resume();
      throw new HttpError(400, `A card can have at most ${CARD_MAX_ATTACHMENTS} attachments`);
    }
  }

  const id = randomUUID();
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
        if (!card) throw new HttpError(404, 'Card not found');
        if (card.project_id !== input.projectId)
          throw new HttpError(400, 'Attachment project does not match the card project');
        const count = (
          await client.query<{ count: number }>(
            'SELECT COUNT(*) AS count FROM card_attachments WHERE card_id = $1 AND event_id IS NULL AND output_id IS NULL',
            [input.cardId],
          )
        ).rows[0]!.count;
        if (count >= CARD_MAX_ATTACHMENTS) {
          throw new HttpError(400, `A card can have at most ${CARD_MAX_ATTACHMENTS} attachments`);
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
        await appendEvent(
          client,
          input.projectId,
          input.cardId,
          actor,
          'card_updated',
          {
            summary: `上传了附件「${filename}」`,
            changedFields: ['attachments'],
            attachmentAction: 'added',
            attachmentId: id,
            filename,
            kind,
          },
          publish,
        );
      }
      return inserted;
    });

    return mapAttachment(row, uploadsRoot);
  } catch (err) {
    await unlink(diskPath).catch(() => {});
    throw err;
  }
}

export async function cloneAttachments(
  pool: Pool,
  actor: RequestActor,
  input: AttachmentCloneInput,
  uploadsRoot: string,
): Promise<CardAttachment[]> {
  assertAgentProjectAccess(actor, input.projectId);
  const uniqueIds = [...new Set(input.attachmentIds)];
  if (uniqueIds.length === 0) return [];
  if (uniqueIds.length > CARD_MAX_ATTACHMENTS) {
    throw new HttpError(400, `Cannot clone more than ${CARD_MAX_ATTACHMENTS} attachments at once`);
  }

  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await pool.query<AttachmentRow>(
    `SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id IN (${placeholders})`,
    uniqueIds,
  );
  const byId = new Map(rows.map(r => [r.id, r]));

  const sources: Array<{ row: AttachmentRow; srcPath: string }> = [];
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (!row) throw new HttpError(404, `Attachment not found or expired: ${id}`);
    if (row.project_id !== input.projectId) throw new HttpError(400, 'Attachment does not belong to this project');
    if (row.output_id !== null) throw new HttpError(400, 'Output files cannot be cloned as card input attachments');

    const srcPath = resolveSafeStoragePath(uploadsRoot, row.storage_path);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(srcPath);
    } catch {
      throw new HttpError(404, `Attachment file not found or removed: ${row.filename}`);
    }
    if (!info.isFile()) throw new HttpError(404, `Attachment file is not readable: ${row.filename}`);
    sources.push({ row, srcPath });
  }

  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const staged: Array<{
    id: string;
    source: AttachmentRow;
    storagePath: string;
    diskPath: string;
  }> = [];

  try {
    for (const { row, srcPath } of sources) {
      const id = randomUUID();
      const ext = safeExtension(row.filename, row.mime_type);
      const storagePath = `${input.projectId}/${ym}/${id}${ext}`;
      const diskPath = resolveSafeStoragePath(uploadsRoot, storagePath);
      await mkdir(path.dirname(diskPath), { recursive: true, mode: 0o700 });
      await copyFile(srcPath, diskPath);
      await chmod(diskPath, 0o600);
      staged.push({ id, source: row, storagePath, diskPath });
    }

    const insertedRows = await transaction(pool, async client => {
      const out: AttachmentRow[] = [];
      for (const item of staged) {
        const inserted = (
          await client.query<AttachmentRow>(
            `INSERT INTO card_attachments(
               id, project_id, card_id, event_id, filename, mime_type, kind, size_bytes, storage_path, uploaded_by_kind, uploaded_by_name
             ) VALUES($1, $2, NULL, NULL, $3, $4, $5, $6, $7, $8, $9)
             RETURNING ${ATTACHMENT_COLS}`,
            [
              item.id,
              input.projectId,
              item.source.filename,
              item.source.mime_type,
              item.source.kind,
              item.source.size_bytes,
              item.storagePath,
              actor.kind,
              actor.name,
            ],
          )
        ).rows[0]!;
        out.push(inserted);
      }
      return out;
    });

    return insertedRows.map(row => mapAttachment(row, uploadsRoot));
  } catch (err) {
    await Promise.all(staged.map(item => unlink(item.diskPath).catch(() => {})));
    throw err;
  }
}

export async function deleteAttachment(
  pool: Pool,
  actor: RequestActor,
  attachmentId: string,
  uploadsRoot: string,
  publish?: PublishNotification,
): Promise<{ ok: true }> {
  let storagePath = '';
  await transaction(pool, async client => {
    const row = (
      await client.query<{
        id: string;
        project_id: string;
        card_id: string | null;
        event_id: string | null;
        output_id: string | null;
        filename: string;
        kind: AttachmentKind;
        storage_path: string;
      }>(
        'SELECT id, project_id, card_id, event_id, output_id, filename, kind, storage_path FROM card_attachments WHERE id = $1',
        [attachmentId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, 'Attachment not found');
    storagePath = row.storage_path;

    await client.query('DELETE FROM card_attachments WHERE id = $1', [attachmentId]);
    if (row.card_id) {
      await client.query(`UPDATE cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') WHERE id = $1`, [
        row.card_id,
      ]);
      if (row.event_id === null && row.output_id === null) {
        await appendEvent(
          client,
          row.project_id,
          row.card_id,
          actor,
          'card_updated',
          {
            summary: `移除了附件「${row.filename}」`,
            changedFields: ['attachments'],
            attachmentAction: 'deleted',
            attachmentId: row.id,
            filename: row.filename,
            kind: row.kind,
          },
          publish,
        );
      } else {
        notifyAfterCommit(client, publish, {
          type: 'board_updated',
          projectId: row.project_id,
          cardId: row.card_id,
          reason: 'attachment_deleted',
        });
      }
    }
  });

  if (storagePath) {
    await unlink(resolveSafeStoragePath(uploadsRoot, storagePath)).catch(() => {});
  }
  return { ok: true as const };
}
