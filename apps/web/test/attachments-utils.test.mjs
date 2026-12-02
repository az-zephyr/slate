import assert from 'node:assert/strict';
import test from 'node:test';
import { ATTACHMENT_MAX_BYTES, CARD_MAX_ATTACHMENTS } from '@slate/contracts';
import { formatFileSize, normalizeUploadFilename, validateAttachmentFiles } from '../src/attachments-utils.ts';

test('formatFileSize renders bytes, KB, and MB cleanly', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(2.5 * 1024 * 1024), '2.5 MB');
});

test('normalizeUploadFilename preserves explicit filenames and timestamps pasted screenshots', () => {
  const fixedNow = new Date(2026, 11, 2, 9, 5, 3);
  assert.equal(normalizeUploadFilename({ name: 'error.log', type: 'text/plain' }, fixedNow), 'error.log');
  assert.equal(normalizeUploadFilename({ name: 'image.png', type: 'image/png' }, fixedNow), 'screenshot-090503.png');
  assert.equal(normalizeUploadFilename({ name: '', type: 'image/webp' }, fixedNow), 'screenshot-090503.webp');
  assert.equal(normalizeUploadFilename({ name: 'blob', type: 'image/jpeg' }, fixedNow), 'screenshot-090503.jpg');
});

test('validateAttachmentFiles enforces empty, 20MB size, and 20-attachment count limits', () => {
  const mkFile = (name, size) => ({ name, size, type: 'image/png' });

  const emptyRes = validateAttachmentFiles([mkFile('empty.txt', 0)], 0);
  assert.equal(emptyRes.valid.length, 0);
  assert.match(emptyRes.error ?? '', /内容为空/);

  const tooBigRes = validateAttachmentFiles([mkFile('huge.png', ATTACHMENT_MAX_BYTES + 1)], 0);
  assert.equal(tooBigRes.valid.length, 0);
  assert.match(tooBigRes.error ?? '', /20MB/);

  const mixed = validateAttachmentFiles(
    [mkFile('ok1.png', 1024), mkFile('ok2.png', 2048), mkFile('over.png', 1024)],
    CARD_MAX_ATTACHMENTS - 2,
  );
  assert.equal(mixed.valid.length, 2);
  assert.match(mixed.error ?? '', /最多支持 20 个附件/);
});
