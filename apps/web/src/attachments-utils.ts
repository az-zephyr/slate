import { ATTACHMENT_MAX_BYTES, CARD_MAX_ATTACHMENTS } from '@slate/contracts';

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MIME_DEFAULT_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
};

export function normalizeUploadFilename(file: Pick<File, 'name' | 'type'>, now = new Date()): string {
  const rawName = (file.name ?? '').trim();
  const isGenericPaste = !rawName || /^image\.(png|jpe?g|webp|gif)$/i.test(rawName) || rawName.toLowerCase() === 'blob';
  if (!isGenericPaste) return rawName;

  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const extFromName = rawName.includes('.') ? rawName.slice(rawName.lastIndexOf('.')).toLowerCase() : '';
  const ext = extFromName || MIME_DEFAULT_EXT[file.type?.toLowerCase() ?? ''] || '.png';
  return `screenshot-${stamp}${ext}`;
}

export function validateAttachmentFiles(
  files: readonly File[],
  existingCount: number,
  maxCount = CARD_MAX_ATTACHMENTS,
  maxBytes = ATTACHMENT_MAX_BYTES,
): { valid: File[]; error?: string } {
  const valid: File[] = [];
  const errors: string[] = [];
  let remaining = Math.max(0, maxCount - existingCount);

  for (const file of files) {
    if (file.size === 0) {
      errors.push(`「${file.name || '文件'}」内容为空，已跳过`);
      continue;
    }
    if (file.size > maxBytes) {
      errors.push(`「${file.name || '文件'}」超过 ${Math.round(maxBytes / (1024 * 1024))}MB 限制`);
      continue;
    }
    if (remaining <= 0) {
      errors.push(`最多支持 ${maxCount} 个附件`);
      break;
    }
    valid.push(file);
    remaining -= 1;
  }

  return { valid, ...(errors.length > 0 ? { error: errors.join('；') } : {}) };
}

export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    files.push(...Array.from(clipboardData.files));
  }
  return files;
}
