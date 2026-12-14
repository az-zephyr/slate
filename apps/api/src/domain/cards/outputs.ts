import { randomUUID } from 'node:crypto';
import { realpath, stat, unlink } from 'node:fs/promises';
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
  isTextPreviewable,
  MAX_TEXT_PREVIEW_BYTES,
  normalizeMimeType,
  readBoundedUtf8File,
  sanitizeFilename,
  stageManagedOutputText,
} from '../attachments.js';
import type { PublishNotification } from '../notifications.js';
import { getCardDetail } from './queries.js';
import { appendEvent, assertAgentProjectAccess, readCardRow, touchParticipant } from './shared.js';

const MAX_PREVIEW_BYTES = 64 * 1024;

function defaultMarkdownFilename(label: string): string {
  const clean = sanitizeFilename(label)
    .replace(/[:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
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
  const cmpRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const cmpTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  return cmpTarget === cmpRoot || cmpTarget.startsWith(prefix);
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
    const filename = input.filename?.trim() || defaultMarkdownFilename(input.label ?? 'output');
    const mimeType = input.mimeType ?? (/\.md$/i.test(filename) ? 'text/markdown' : undefined);
    staged = await stageManagedOutputText(uploadsRoot, precheck.project_id, filename, mimeType, input.content);
  }

  let storedOutput!: CardOutput;
  let hydratedAttachment: CardAttachment | undefined;
  let movedOutputDiskPath: string | undefined;
  let replacedUploadDiskPath: string | undefined;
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
        const bound = await bindAttachmentToOutput(
          client,
          current.project_id,
          cardId,
          outputId,
          input.attachmentId,
          uploadsRoot,
        );
        hydratedAttachment = bound.attachment;
        movedOutputDiskPath = bound.movedDiskPath;
        replacedUploadDiskPath = bound.oldDiskPath;
      }

      const resolvedLabel =
        input.label?.trim() ||
        hydratedAttachment?.filename ||
        staged?.filename ||
        input.path?.trim() ||
        input.branch?.trim() ||
        input.url?.trim() ||
        '产出文件';

      storedOutput = {
        id: outputId,
        label: resolvedLabel,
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
    if (movedOutputDiskPath) await unlink(movedOutputDiskPath).catch(() => {});
    throw err;
  }
  if (replacedUploadDiskPath) {
    await unlink(replacedUploadDiskPath).catch(() => {});
  }

  const hydratedOutput: CardOutput = hydratedAttachment
    ? { ...storedOutput, attachment: hydratedAttachment }
    : storedOutput;
  return { output: hydratedOutput, card: await getCardDetail(pool, actor, cardId, uploadsRoot) };
}

export async function deleteCardOutput(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  outputId: string,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
): Promise<{ ok: true; removedOutput: CardOutput; card: CardDetail }> {
  let removedOutput!: CardOutput;
  let storagePaths: string[] = [];

  await transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    const outputs = JSON.parse(current.outputs) as CardOutput[];
    const idx = outputs.findIndex(o => o.id === outputId);
    if (idx === -1) throw new HttpError(404, 'Output not found');

    removedOutput = outputs[idx]!;
    const nextOutputs = outputs.filter((_, i) => i !== idx);

    const attRows = (
      await client.query<{ id: string; storage_path: string }>(
        'SELECT id, storage_path FROM card_attachments WHERE card_id = $1 AND output_id = $2',
        [cardId, outputId],
      )
    ).rows;
    storagePaths = attRows.map(r => r.storage_path).filter(Boolean);
    if (attRows.length > 0) {
      await client.query('DELETE FROM card_attachments WHERE card_id = $1 AND output_id = $2', [cardId, outputId]);
    }

    await client.query(
      `UPDATE cards SET outputs = $2, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [cardId, JSON.stringify(nextOutputs)],
    );

    if (actor.kind === 'agent') {
      await touchParticipant(client, cardId, actor.id, undefined, `移除了产出：${removedOutput.label}`);
    }

    await appendEvent(
      client,
      current.project_id,
      cardId,
      actor,
      'card_updated',
      {
        summary: `移除了产出「${removedOutput.label}」`,
        changedFields: ['outputs'],
        outputAction: 'deleted',
        outputId: removedOutput.id,
        output: removedOutput,
      },
      publish,
    );
  });

  for (const relPath of storagePaths) {
    await unlink(path.join(uploadsRoot, relPath)).catch(() => {});
  }

  return {
    ok: true as const,
    removedOutput,
    card: await getCardDetail(pool, actor, cardId, uploadsRoot),
  };
}

async function resolveLocalOutputPath(outputPath: string, baseDir: string, workDir?: string | null): Promise<string> {
  const expanded = expandTilde(outputPath);
  const candidates: string[] = [];
  if (path.isAbsolute(expanded)) {
    candidates.push(expanded);
  } else {
    // Prefer the author's matching checkout even when the project has a file with the same name.
    if (workDir?.trim()) candidates.push(path.resolve(resolveUserPath(workDir), expanded));
    candidates.push(path.resolve(resolveUserPath(baseDir), expanded));
  }

  for (const candidate of candidates) {
    try {
      return await realpath(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') break;
    }
  }
  throw new HttpError(404, `Local file not found: ${outputPath}`);
}

async function resolveOutputTarget(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  outputId: string,
  sandboxRoot: string,
  uploadsRoot: string,
): Promise<{
  output: CardOutput;
  managed: boolean;
  displayPath: string;
  filename: string;
  mimeType: string;
  filePath: string;
}> {
  const row = await readCardRow(pool, cardId);
  assertAgentProjectAccess(actor, row.project_id);
  const outputs = JSON.parse(row.outputs) as CardOutput[];
  const output = outputs.find(o => o.id === outputId);
  if (!output) throw new HttpError(404, 'Output record not found');

  if (output.attachmentId) {
    const file = await getOutputAttachmentFile(pool, cardId, outputId, output.attachmentId, uploadsRoot);
    if (!file) throw new HttpError(404, 'Managed output file not found or removed');
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(file.filePath);
    } catch {
      throw new HttpError(404, 'Managed output file not found or removed');
    }
    if (!info.isFile()) throw new HttpError(400, 'Target path is not a regular file');
    return {
      output,
      managed: true,
      displayPath: file.filename,
      filename: file.filename,
      mimeType: file.mimeType,
      filePath: file.filePath,
    };
  }

  if (!output.path?.trim()) throw new HttpError(400, 'This output has no associated local file path');

  const workspace = (
    await pool.query<{ root_path: string; work_dir: string | null }>(
      `SELECT p.root_path, cp.work_dir
       FROM projects p
       LEFT JOIN card_participants cp ON cp.card_id = $2 AND cp.agent_id = $3 AND cp.branch = $4
       WHERE p.id = $1`,
      [row.project_id, cardId, output.actorKind === 'agent' ? output.actorId : null, output.branch || null],
    )
  ).rows[0];
  // An agent-reported directory can locate a file, but cannot grant access outside these roots.
  const allowedRoots: string[] = [];
  for (const candidate of [workspace?.root_path, sandboxRoot]) {
    if (!candidate?.trim()) continue;
    try {
      allowedRoots.push(await realpath(resolveUserPath(candidate)));
    } catch {
      /* directory may not exist yet */
    }
  }

  const baseDir = workspace?.root_path?.trim() || sandboxRoot;
  const actualPath = await resolveLocalOutputPath(output.path, baseDir, workspace?.work_dir);
  const inAllowed = allowedRoots.some(root => isPathInsideRoot(root, actualPath));
  if (!inAllowed)
    throw new HttpError(403, 'Access is restricted to output files inside the project workspace or sandbox directory');

  const info = await stat(actualPath);
  if (!info.isFile()) throw new HttpError(400, 'Target path is not a regular file');

  const filename = path.basename(output.path);
  const mimeType = normalizeMimeType(undefined, filename);
  return {
    output,
    managed: false,
    displayPath: output.path,
    filename,
    mimeType,
    filePath: actualPath,
  };
}

export async function getOutputLocalPath(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  outputId: string,
  sandboxRoot: string,
  uploadsRoot = config.uploadsDir,
): Promise<string> {
  const target = await resolveOutputTarget(pool, actor, cardId, outputId, sandboxRoot, uploadsRoot);
  return target.filePath;
}

export async function previewOutputFile(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  outputId: string,
  sandboxRoot: string,
  uploadsRoot = config.uploadsDir,
): Promise<OutputPreview> {
  const target = await resolveOutputTarget(pool, actor, cardId, outputId, sandboxRoot, uploadsRoot);
  if (target.managed && !isTextPreviewable(target.mimeType, target.filename)) {
    throw new HttpError(400, 'This output is a binary file; open it in Finder to view');
  }
  const maxBytes = target.managed ? MAX_TEXT_PREVIEW_BYTES : MAX_PREVIEW_BYTES;
  const { content, truncated } = await readBoundedUtf8File(target.filePath, maxBytes);
  return {
    outputId: target.output.id,
    label: target.output.label,
    path: target.displayPath,
    filename: target.filename,
    mimeType: target.mimeType,
    localPath: target.filePath,
    content,
    truncated,
  };
}
