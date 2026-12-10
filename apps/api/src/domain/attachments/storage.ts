import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { type AttachmentKind, type CardAttachment, IMAGE_ATTACHMENT_MIME_TYPES } from '@slate/contracts';
import { HttpError } from '../../http/errors.js';
import { iso } from '../cards/shared.js';

export const INLINE_IMAGE_MIMES = new Set<string>(IMAGE_ATTACHMENT_MIME_TYPES);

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

export interface AttachmentRow {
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

export const ATTACHMENT_COLS =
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
  const cmpRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const cmpFull = process.platform === 'win32' ? full.toLowerCase() : full;
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  if (cmpFull !== cmpRoot && !cmpFull.startsWith(prefix)) {
    throw new HttpError(400, 'Invalid attachment storage path');
  }
  return full;
}

export function safeExtension(filename: string, mimeType: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) return ext;
  return MIME_TO_EXT[mimeType] ?? '';
}

export function buildContentDisposition(filename: string, inline: boolean): string {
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

export async function writeBoundedStream(stream: Readable, filePath: string, maxBytes: number): Promise<number> {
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
        throw new HttpError(413, `Attachment size cannot exceed ${Math.round(maxBytes / (1024 * 1024))}MB`);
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
      throw new HttpError(400, 'Attachment content cannot be empty');
    }
    return sizeBytes;
  } catch (err) {
    ws.destroy();
    await unlink(filePath).catch(() => {});
    throw err;
  }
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
