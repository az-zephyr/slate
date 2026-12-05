import assert from 'node:assert/strict';
import test from 'node:test';
import { ATTACHMENT_MAX_BYTES, CARD_MAX_ATTACHMENTS } from '@slate/contracts';
import {
  formatFileSize,
  isSupportedImageFile,
  isTextPreviewableAttachment,
  normalizeUploadFilename,
  validateAttachmentFiles,
} from '../src/attachments-utils.ts';

test('formatFileSize renders bytes, KB, and MB cleanly', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(2.5 * 1024 * 1024), '2.5 MB');
});

test('normalizeUploadFilename preserves explicit filenames and timestamps pasted screenshots', () => {
  const fixedNow = new Date(2026, 11, 2, 9, 5, 3);
  assert.equal(normalizeUploadFilename({ name: 'design.png', type: 'image/png' }, fixedNow), 'design.png');
  assert.equal(normalizeUploadFilename({ name: 'image.png', type: 'image/png' }, fixedNow), 'screenshot-090503.png');
  assert.equal(normalizeUploadFilename({ name: '', type: 'image/webp' }, fixedNow), 'screenshot-090503.webp');
  assert.equal(normalizeUploadFilename({ name: 'blob', type: 'image/jpeg' }, fixedNow), 'screenshot-090503.jpg');
});

test('isSupportedImageFile and isTextPreviewableAttachment classify raster images and previewable texts', () => {
  assert.equal(isSupportedImageFile({ name: 'shot.png', type: 'image/png' }), true);
  assert.equal(isSupportedImageFile({ name: 'photo.jpg', type: '' }), true);
  assert.equal(isSupportedImageFile({ name: 'vector.svg', type: 'image/svg+xml' }), false);
  assert.equal(isSupportedImageFile({ name: 'spec.pdf', type: 'application/pdf' }), false);

  assert.equal(isTextPreviewableAttachment({ kind: 'file', mimeType: 'text/markdown', filename: 'a.md' }), true);
  assert.equal(
    isTextPreviewableAttachment({ kind: 'file', mimeType: 'application/octet-stream', filename: 'a.log' }),
    true,
  );
  assert.equal(isTextPreviewableAttachment({ kind: 'file', mimeType: 'application/pdf', filename: 'a.pdf' }), false);
  assert.equal(isTextPreviewableAttachment({ kind: 'image', mimeType: 'image/png', filename: 'a.png' }), false);
});

test('validateAttachmentFiles allows general files by default and enforces empty, optional imagesOnly, 20MB size, and count limits', () => {
  const mkFile = (name, size, type = 'image/png') => ({ name, size, type });

  const emptyRes = validateAttachmentFiles([mkFile('empty.png', 0)], 0);
  assert.equal(emptyRes.valid.length, 0);
  assert.match(emptyRes.error ?? '', /内容为空/);

  const generalFileRes = validateAttachmentFiles(
    [mkFile('notes.md', 256, 'text/markdown'), mkFile('spec.pdf', 1024, 'application/pdf')],
    0,
  );
  assert.equal(generalFileRes.valid.length, 2);
  assert.equal(generalFileRes.error, undefined);

  const imageOnlyRes = validateAttachmentFiles([mkFile('notes.md', 256, 'text/markdown')], 0, undefined, undefined, {
    imagesOnly: true,
  });
  assert.equal(imageOnlyRes.valid.length, 0);
  assert.match(imageOnlyRes.error ?? '', /不是图片（仅支持 PNG \/ JPG \/ WebP \/ GIF/);

  const tooBigRes = validateAttachmentFiles([mkFile('huge.png', ATTACHMENT_MAX_BYTES + 1)], 0);
  assert.equal(tooBigRes.valid.length, 0);
  assert.match(tooBigRes.error ?? '', /20MB/);

  const mixed = validateAttachmentFiles(
    [mkFile('ok1.png', 1024), mkFile('ok2.pdf', 2048, 'application/pdf'), mkFile('over.txt', 1024, 'text/plain')],
    CARD_MAX_ATTACHMENTS - 2,
  );
  assert.equal(mixed.valid.length, 2);
  assert.match(mixed.error ?? '', /最多支持 20 个附件/);
});
