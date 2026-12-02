import assert from 'node:assert/strict';
import test from 'node:test';
import { checklistSchema } from '@slate/contracts';
import { CHECKLIST_MAX_ITEMS, CHECKLIST_TEXT_MAX_LENGTH, createChecklistItemId } from '../src/card-drawer/utils.ts';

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
