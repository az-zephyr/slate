import { randomUUID } from 'node:crypto';
import { open, realpath, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CardAttachment, CardDetail, CardOutput, CardOutputInput, OutputPreview } from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { config } from '../../config.js';
import { type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import {
  bindAttachmentToOutput,
  getOutputAttachmentFile,
  insertManagedOutputAttachment,
  normalizeMimeType,
  sanitizeFilename,
  stageManagedOutputText,
} from '../attachments.js';
import type { PublishNotification } from '../notifications.js';
import { getCardDetail } from './queries.js';
import { appendEvent, assertAgentProjectAccess, readCardRow, touchParticipant } from './shared.js';

const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_MANAGED_PREVIEW_BYTES = 256 * 1024;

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

function isTextPreviewable(mimeType: string, filename: string): boolean {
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

function defaultMarkdownFilename(label: string): string {
  const clean = sanitizeFilename(label)
    .replace(/[:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .trim();
  const base = (clean || 'output').slice(0, 80);
  return /\.md$/i.test(base) ? base : `${base}.md`;
}

function expandTilde(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function resolveUserPath(rawPath: string): string {
  return path.resolve(expandTilde(rawPath));
}

function isPathInsideRoot(root: string, target: string): boolean {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target === root || target.startsWith(prefix);
}

async function readBoundedFile(filePath: string, maxBytes: number): Promise<{ content: string; truncated: boolean }> {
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

export async function addCardOutput(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  input: CardOutputInput,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
): Promise<{ output: CardOutput; card: CardDetail }> {
  const outputId = randomUUID();
  const precheck = await readCardRow(pool, cardId);
  assertAgentProjectAccess(actor, precheck.project_id);

  let staged: Awaited<ReturnType<typeof stageManagedOutputText>> | undefined;
  if (input.content !== undefined) {
    const filename = input.filename?.trim() || defaultMarkdownFilename(input.label);
    const mimeType = input.mimeType ?? (/\.md$/i.test(filename) ? 'text/markdown' : undefined);
    staged = await stageManagedOutputText(uploadsRoot, precheck.project_id, filename, mimeType, input.content);
  }

  const storedOutput: CardOutput = {
    id: outputId,
    label: input.label,
    ...(input.path !== undefined ? { path: input.path } : {}),
    ...(input.branch !== undefined ? { branch: input.branch } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.url !== undefined ? { url: input.url } : {}),
    ...(staged ? { attachmentId: staged.id } : input.attachmentId ? { attachmentId: input.attachmentId } : {}),
    actorKind: actor.kind,
    actorId: actor.id,
    actorName: actor.name,
    ...(actor.kind === 'agent' ? { driver: actor.driver } : {}),
    createdAt: new Date().toISOString(),
  };

  let hydratedAttachment: CardAttachment | undefined;
  try {
    await transaction(pool, async client => {
      const current = await readCardRow(client, cardId);
      assertAgentProjectAccess(actor, current.project_id);
      if (staged) {
        hydratedAttachment = await insertManagedOutputAttachment(
          client,
          actor,
          staged,
          current.project_id,
          cardId,
          outputId,
          uploadsRoot,
        );
      } else if (input.attachmentId) {
        hydratedAttachment = await bindAttachmentToOutput(
          client,
          current.project_id,
          cardId,
          outputId,
          input.attachmentId,
          uploadsRoot,
        );
      }

      const outputs = JSON.parse(current.outputs) as CardOutput[];
      outputs.push(storedOutput);
      await client.query(
        `UPDATE cards SET outputs = $2, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
         WHERE id = $1`,
        [cardId, JSON.stringify(outputs)],
      );
      if (actor.kind === 'agent') {
        await touchParticipant(client, cardId, actor.id, undefined, `添加了产出：${storedOutput.label}`);
      }
      await appendEvent(client, current.project_id, cardId, actor, 'output_added', { output: storedOutput }, publish);
    });
  } catch (err) {
    if (staged) await unlink(staged.diskPath).catch(() => {});
    throw err;
  }

  const hydratedOutput: CardOutput = hydratedAttachment
    ? { ...storedOutput, attachment: hydratedAttachment }
    : storedOutput;
  return { output: hydratedOutput, card: await getCardDetail(pool, actor, cardId, uploadsRoot) };
}

export async function previewOutputFile(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  outputId: string,
  sandboxRoot: string,
  uploadsRoot = config.uploadsDir,
): Promise<OutputPreview> {
  const row = await readCardRow(pool, cardId);
  assertAgentProjectAccess(actor, row.project_id);
  const outputs = JSON.parse(row.outputs) as CardOutput[];
  const output = outputs.find(o => o.id === outputId);
  if (!output) throw new HttpError(404, '产出记录不存在');

  if (output.attachmentId) {
    const file = await getOutputAttachmentFile(pool, cardId, outputId, output.attachmentId, uploadsRoot);
    if (!file) throw new HttpError(404, '托管产出文件不存在或已被移除');
    if (!isTextPreviewable(file.mimeType, file.filename)) {
      throw new HttpError(400, '该产出为二进制文件，请直接下载或内联查看');
    }
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(file.filePath);
    } catch {
      throw new HttpError(404, '托管产出文件不存在或已被移除');
    }
    if (!info.isFile()) throw new HttpError(400, '目标路径不是普通文件');
    const { content, truncated } = await readBoundedFile(file.filePath, MAX_MANAGED_PREVIEW_BYTES);
    return {
      outputId: output.id,
      label: output.label,
      path: file.filename,
      filename: file.filename,
      mimeType: file.mimeType,
      content,
      truncated,
    };
  }

  if (!output.path?.trim()) throw new HttpError(400, '该产出没有关联本地文件路径');

  const proj = (
    await pool.query<{ root_path: string }>('SELECT root_path FROM projects WHERE id = $1', [row.project_id])
  ).rows[0];
  const allowedRoots: string[] = [];
  for (const candidate of [proj?.root_path, sandboxRoot]) {
    if (!candidate?.trim()) continue;
    try {
      allowedRoots.push(await realpath(resolveUserPath(candidate)));
    } catch {
      /* directory may not exist yet */
    }
  }

  const baseDir = proj?.root_path?.trim() ? resolveUserPath(proj.root_path) : resolveUserPath(sandboxRoot);
  const expandedOutputPath = expandTilde(output.path);
  const rawPath = path.isAbsolute(expandedOutputPath) ? expandedOutputPath : path.resolve(baseDir, expandedOutputPath);
  let actualPath: string;
  try {
    actualPath = await realpath(rawPath);
  } catch {
    throw new HttpError(404, `找不到本地文件：${output.path}`);
  }

  const inAllowed = allowedRoots.some(root => isPathInsideRoot(root, actualPath));
  if (!inAllowed) throw new HttpError(403, '仅允许预览项目工作目录或沙箱目录内的产出文件');

  const info = await stat(actualPath);
  if (!info.isFile()) throw new HttpError(400, '目标路径不是普通文件');

  const { content, truncated } = await readBoundedFile(actualPath, MAX_PREVIEW_BYTES);
  const filename = path.basename(output.path);
  const mimeType = normalizeMimeType(undefined, filename);
  return { outputId: output.id, label: output.label, path: output.path, filename, mimeType, content, truncated };
}
