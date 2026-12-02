import assert from 'node:assert/strict';
import test from 'node:test';
import { cardCreateSchema, cardUpdateSchema, checklistSchema } from '@slate/contracts';
import {
  CARD_MAX_TAGS,
  CARD_TITLE_MAX_LENGTH,
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_TEXT_MAX_LENGTH,
  createChecklistItemId,
  TAG_MAX_LENGTH,
  validateChildCardTitle,
  validateNewTag,
} from '../src/card-drawer/utils.ts';

test('createChecklistItemId generates unique contract-valid IDs across rapid bursts', () => {
  const existing = [];
  for (let i = 0; i < CHECKLIST_MAX_ITEMS; i += 1) {
    const id = createChecklistItemId(existing);
    assert.match(id, /^chk-[a-z0-9-]+$/i);
    assert.ok(id.length <= 64);
    existing.push(id);
  }

  assert.equal(new Set(existing).size, CHECKLIST_MAX_ITEMS);
  const parsed = checklistSchema.safeParse(existing.map((id, i) => ({ id, text: `任务 ${i + 1}`, done: false })));
  assert.equal(parsed.success, true);
});

test('createChecklistItemId retries when UUID collides with existing IDs', () => {
  const uuids = ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'];
  let idx = 0;
  const id = createChecklistItemId(['chk-aaaaaaaaaaaa'], () => uuids[idx++] ?? 'cccccccc-cccc-cccc-cccc-cccccccccccc');
  assert.equal(id, 'chk-bbbbbbbbbbbb');
});

test('createChecklistItemId falls back to monotonic unique IDs when UUID source keeps colliding', () => {
  const taken = ['chk-aaaaaaaaaaaa'];
  const first = createChecklistItemId(taken, () => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.notEqual(first, 'chk-aaaaaaaaaaaa');
  assert.match(first, /^chk-/);
  assert.ok(first.length <= 64);

  const second = createChecklistItemId([...taken, first], () => 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.notEqual(second, first);
  assert.notEqual(second, 'chk-aaaaaaaaaaaa');
  assert.ok(second.length <= 64);
});

test('checklist UI limits stay aligned with @slate/contracts checklistSchema', () => {
  const maxItems = Array.from({ length: CHECKLIST_MAX_ITEMS }, (_, idx) => ({
    id: `chk-${idx}`,
    text: 'a'.repeat(CHECKLIST_TEXT_MAX_LENGTH),
    done: false,
  }));
  assert.equal(checklistSchema.safeParse(maxItems).success, true);

  const tooMany = [...maxItems, { id: 'chk-overflow', text: 'extra', done: false }];
  assert.equal(checklistSchema.safeParse(tooMany).success, false);

  const tooLong = [{ id: 'chk-long', text: 'a'.repeat(CHECKLIST_TEXT_MAX_LENGTH + 1), done: false }];
  assert.equal(checklistSchema.safeParse(tooLong).success, false);
});

test('validateNewTag trims input, blocks duplicates, and enforces count and length limits', () => {
  assert.deepEqual(validateNewTag('   ', ['frontend']), { ok: false, reason: 'empty' });

  const added = validateNewTag('  backend  ', ['frontend']);
  assert.deepEqual(added, { ok: true, tag: 'backend', nextTags: ['frontend', 'backend'] });

  const duplicate = validateNewTag(' frontend ', ['frontend', 'backend']);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.reason, 'duplicate');
    assert.match(duplicate.message ?? '', /已存在/);
  }

  const tooLong = validateNewTag('t'.repeat(TAG_MAX_LENGTH + 1), []);
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) {
    assert.equal(tooLong.reason, 'max_length');
    assert.match(tooLong.message ?? '', new RegExp(`${TAG_MAX_LENGTH}`));
  }

  const fullTags = Array.from({ length: CARD_MAX_TAGS }, (_, idx) => `tag-${idx + 1}`);
  const overflow = validateNewTag('extra-tag', fullTags);
  assert.equal(overflow.ok, false);
  if (!overflow.ok) {
    assert.equal(overflow.reason, 'max_items');
    assert.match(overflow.message ?? '', new RegExp(`${CARD_MAX_TAGS}`));
  }

  const duplicateAtLimit = validateNewTag('tag-1', fullTags);
  assert.equal(duplicateAtLimit.ok, false);
  if (!duplicateAtLimit.ok) {
    assert.equal(duplicateAtLimit.reason, 'duplicate');
  }
});

test('tag UI limits stay aligned with @slate/contracts cardUpdateSchema', () => {
  const maxTags = Array.from({ length: CARD_MAX_TAGS }, (_, idx) => `${idx}`.padEnd(TAG_MAX_LENGTH, 'x'));
  assert.equal(cardUpdateSchema.safeParse({ tags: maxTags }).success, true);
  assert.equal(cardUpdateSchema.safeParse({ tags: [...maxTags, 'one-more'] }).success, false);
  assert.equal(cardUpdateSchema.safeParse({ tags: ['x'.repeat(TAG_MAX_LENGTH + 1)] }).success, false);
});

test('validateChildCardTitle trims input, enforces max length, and aligns with cardCreateSchema', () => {
  assert.deepEqual(validateChildCardTitle('   '), { ok: false, reason: 'empty' });

  const valid = validateChildCardTitle('  拆分接口与单测  ');
  assert.deepEqual(valid, { ok: true, title: '拆分接口与单测' });

  const maxTitle = 'a'.repeat(CARD_TITLE_MAX_LENGTH);
  assert.deepEqual(validateChildCardTitle(maxTitle), { ok: true, title: maxTitle });

  const tooLong = validateChildCardTitle('a'.repeat(CARD_TITLE_MAX_LENGTH + 1));
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) {
    assert.equal(tooLong.reason, 'max_length');
    assert.match(tooLong.message ?? '', new RegExp(`${CARD_TITLE_MAX_LENGTH}`));
  }

  const basePayload = { projectId: '00000000-0000-4000-8000-000000000001' };
  assert.equal(cardCreateSchema.safeParse({ ...basePayload, title: maxTitle }).success, true);
  assert.equal(cardCreateSchema.safeParse({ ...basePayload, title: `${maxTitle}a` }).success, false);
});
