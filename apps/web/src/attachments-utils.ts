import {
  ATTACHMENT_MAX_BYTES,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  IMAGE_ATTACHMENT_MIME_TYPES,
} from '@slate/contracts';

const SUPPORTED_IMAGE_MIMES = new Set<string>(IMAGE_ATTACHMENT_MIME_TYPES);
const SUPPORTED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const TEXT_PREVIEW_EXT_RE =
  /\.(md|markdown|txt|log|json|csv|ya?ml|xml|html?|svg|tsx?|jsx?|mjs|cjs|css|sql|sh|py|go|rs|toml)$/i;

export function isSupportedImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = file.type?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime && mime !== 'application/octet-stream') {
    return SUPPORTED_IMAGE_MIMES.has(mime);
  }
  return SUPPORTED_IMAGE_EXT_RE.test((file.name ?? '').trim());
}

export function isTextPreviewableAttachment(att: Pick<CardAttachment, 'kind' | 'mimeType' | 'filename'>): boolean {
  if (att.kind === 'image') return false;
  if (
    att.mimeType.startsWith('text/') ||
    att.mimeType === 'application/json' ||
    att.mimeType === 'application/xml' ||
    att.mimeType === 'application/yaml' ||
    att.mimeType === 'image/svg+xml'
  ) {
    return true;
  }
  return TEXT_PREVIEW_EXT_RE.test(att.filename);
}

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
  options: { imagesOnly?: boolean; locale?: 'zh-CN' | 'en' } = {},
): { valid: File[]; error?: string } {
  const imagesOnly = options.imagesOnly ?? false;
  const isEn = options.locale === 'en';
  const valid: File[] = [];
  const errors: string[] = [];
  let remaining = Math.max(0, maxCount - existingCount);

  for (const file of files) {
    const fallbackName = file.name || (isEn ? 'file' : '文件');
    if (file.size === 0) {
      errors.push(isEn ? `"${fallbackName}" is empty and was skipped` : `「${fallbackName}」内容为空，已跳过`);
      continue;
    }
    if (imagesOnly && !isSupportedImageFile(file)) {
      errors.push(
        isEn
          ? `"${fallbackName}" is not a supported image (PNG / JPG / WebP / GIF only)`
          : `「${fallbackName}」不是图片（仅支持 PNG / JPG / WebP / GIF）`,
      );
      continue;
    }
    if (file.size > maxBytes) {
      const limitMb = Math.round(maxBytes / (1024 * 1024));
      errors.push(
        isEn ? `"${fallbackName}" exceeds the ${limitMb}MB limit` : `「${fallbackName}」超过 ${limitMb}MB 限制`,
      );
      continue;
    }
    if (remaining <= 0) {
      errors.push(
        imagesOnly
          ? isEn
            ? `Up to ${maxCount} images allowed`
            : `最多支持 ${maxCount} 张图片`
          : isEn
            ? `Up to ${maxCount} attachments allowed`
            : `最多支持 ${maxCount} 个附件`,
      );
      break;
    }
    valid.push(file);
    remaining -= 1;
  }

  return { valid, ...(errors.length > 0 ? { error: errors.join(isEn ? '; ' : '；') } : {}) };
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
