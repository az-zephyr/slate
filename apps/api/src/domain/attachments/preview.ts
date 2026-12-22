import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AttachmentPreview } from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import type { Pool } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { assertAgentProjectAccess } from '../cards/shared.js';
import {
  ATTACHMENT_COLS,
  type AttachmentRow,
  buildContentDisposition,
  INLINE_IMAGE_MIMES,
  resolveSafeStoragePath,
} from './storage.js';

const execFileAsync = promisify(execFile);

export const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

const PREVIEWABLE_TEXT_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.svg',
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.css',
  '.sql',
  '.sh',
  '.py',
  '.go',
  '.rs',
  '.toml',
]);

export function isTextPreviewable(mimeType: string, filename: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (
    mimeType === 'application/json' ||
    mimeType === 'application/xml' ||
    mimeType === 'application/yaml' ||
    mimeType === 'image/svg+xml'
  ) {
    return true;
  }
  return PREVIEWABLE_TEXT_EXTS.has(path.extname(filename).toLowerCase());
}

export async function readBoundedUtf8File(
  filePath: string,
  maxBytes: number,
): Promise<{ content: string; truncated: boolean }> {
  const handle = await open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const truncated = offset > maxBytes;
    const slice = buf.subarray(0, truncated ? maxBytes : offset);
    const content = truncated
      ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(slice, { stream: true })
      : slice.toString('utf8');
    return { content, truncated };
  } finally {
    await handle.close();
  }
}

export function buildRevealCommand(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): {
  command: string;
  args: string[];
  options?: { windowsHide?: boolean; windowsVerbatimArguments?: boolean };
} {
  if (platform === 'darwin') {
    return { command: 'open', args: ['-R', filePath] };
  }
  if (platform === 'win32') {
    // explorer.exe is a GUI shell app: windowsHide: true suppresses the new Explorer window,
    // and without windowsVerbatimArguments Node quotes the entire "/select,..." arg when paths contain spaces.
    const winPath = path.win32.normalize(filePath);
    return {
      command: 'explorer.exe',
      args: [`/select,"${winPath}"`],
      options: { windowsHide: false, windowsVerbatimArguments: true },
    };
  }
  return { command: 'xdg-open', args: [path.dirname(filePath)] };
}

export async function revealLocalFile(filePath: string): Promise<void> {
  const { command, args, options } = buildRevealCommand(filePath);
  try {
    if (process.platform === 'win32') {
      try {
        await execFileAsync(command, args, options);
      } catch (err) {
        // explorer.exe frequently returns exit code 1 even when opening the folder succeeds.
        if ((err as { code?: number | string } | null)?.code !== 1) throw err;
      }
    } else {
      await execFileAsync(command, args, options);
    }
  } catch {
    throw new HttpError(500, 'Unable to reveal file in local file manager');
  }
}

async function statAttachmentFile(uploadsRoot: string, storagePath: string) {
  const filePath = resolveSafeStoragePath(uploadsRoot, storagePath);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(filePath);
  } catch {
    throw new HttpError(404, 'Attachment file not found or removed');
  }
  if (!info.isFile()) throw new HttpError(404, 'Attachment file is not readable');
  return { filePath, sizeBytes: info.size };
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
  if (!row) throw new HttpError(404, 'Attachment not found');
  assertAgentProjectAccess(actor, row.project_id);

  const { filePath, sizeBytes } = await statAttachmentFile(uploadsRoot, row.storage_path);
  const inline = !options?.forceDownload && INLINE_IMAGE_MIMES.has(row.mime_type);
  // Never serve active HTML/SVG inline; force attachment download and safe MIME for active markup.
  const isActiveMarkup =
    row.mime_type === 'image/svg+xml' || row.mime_type === 'text/html' || row.mime_type === 'application/xhtml+xml';
  const contentType = inline ? row.mime_type : isActiveMarkup ? 'application/octet-stream' : row.mime_type;

  return {
    filePath,
    sizeBytes,
    contentType,
    contentDisposition: buildContentDisposition(row.filename, inline),
  };
}

export async function getAttachmentLocalPath(
  pool: Pool,
  actor: RequestActor,
  attachmentId: string,
  uploadsRoot: string,
): Promise<string> {
  const row = (
    await pool.query<AttachmentRow>(`SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id = $1`, [attachmentId])
  ).rows[0];
  if (!row) throw new HttpError(404, 'Attachment not found');
  assertAgentProjectAccess(actor, row.project_id);

  const { filePath } = await statAttachmentFile(uploadsRoot, row.storage_path);
  return filePath;
}

export async function previewAttachmentText(
  pool: Pool,
  actor: RequestActor,
  attachmentId: string,
  uploadsRoot: string,
): Promise<AttachmentPreview> {
  const row = (
    await pool.query<AttachmentRow>(`SELECT ${ATTACHMENT_COLS} FROM card_attachments WHERE id = $1`, [attachmentId])
  ).rows[0];
  if (!row) throw new HttpError(404, 'Attachment not found');
  assertAgentProjectAccess(actor, row.project_id);

  if (!isTextPreviewable(row.mime_type, row.filename)) {
    throw new HttpError(
      400,
      'Text preview is not supported for this attachment; open it in the local file manager or view the image',
    );
  }

  const { filePath } = await statAttachmentFile(uploadsRoot, row.storage_path);
  const { content, truncated } = await readBoundedUtf8File(filePath, MAX_TEXT_PREVIEW_BYTES);
  return {
    attachmentId: row.id,
    filename: row.filename,
    mimeType: row.mime_type,
    localPath: filePath,
    content,
    truncated,
  };
}
