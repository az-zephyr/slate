import assert from 'node:assert/strict';
import test from 'node:test';
import { cardCreateSchema, cardUpdateSchema, checklistSchema } from '@slate/contracts';
import {
  CARD_BODY_MAX_LENGTH,
  CARD_MAX_TAGS,
  CARD_TITLE_MAX_LENGTH,
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_TEXT_MAX_LENGTH,
  createChecklistItemId,
  filterMentionCandidates,
  getCommentRoutingHint,
  getEffectiveDefaultAgent,
  isAgentEligibleForProject,
  planCardBodySave,
  planCardTitleSave,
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

test('planCardTitleSave handles empty, unchanged, valid, and max-length drafts aligned with cardUpdateSchema', () => {
  assert.deepEqual(planCardTitleSave('   ', '原标题'), { action: 'noop' });
  assert.deepEqual(planCardTitleSave('  原标题  ', '原标题'), { action: 'noop' });
  assert.deepEqual(planCardTitleSave('  新标题  ', '原标题'), { action: 'save', title: '新标题' });

  const maxTitle = '标'.repeat(CARD_TITLE_MAX_LENGTH);
  assert.deepEqual(planCardTitleSave(maxTitle, '原标题'), { action: 'save', title: maxTitle });
  assert.equal(cardUpdateSchema.safeParse({ title: maxTitle }).success, true);

  const tooLong = '标'.repeat(CARD_TITLE_MAX_LENGTH + 1);
  const overflow = planCardTitleSave(tooLong, '原标题');
  assert.equal(overflow.action, 'error');
  if (overflow.action === 'error') {
    assert.match(overflow.message, new RegExp(`${CARD_TITLE_MAX_LENGTH}`));
  }
  assert.equal(cardUpdateSchema.safeParse({ title: tooLong }).success, false);
});

test('planCardBodySave handles unchanged, valid, and max-length drafts aligned with cardUpdateSchema', () => {
  assert.deepEqual(planCardBodySave('现有正文', '现有正文'), { action: 'noop' });
  assert.deepEqual(planCardBodySave('## 新正文\n- 要点', '现有正文'), {
    action: 'save',
    body: '## 新正文\n- 要点',
  });

  const maxBody = '正'.repeat(CARD_BODY_MAX_LENGTH);
  assert.deepEqual(planCardBodySave(maxBody, ''), { action: 'save', body: maxBody });
  assert.equal(cardUpdateSchema.safeParse({ body: maxBody }).success, true);

  const tooLong = '正'.repeat(CARD_BODY_MAX_LENGTH + 1);
  const overflow = planCardBodySave(tooLong, '');
  assert.equal(overflow.action, 'error');
  if (overflow.action === 'error') {
    assert.match(overflow.message, new RegExp(`${CARD_BODY_MAX_LENGTH}`));
  }
  assert.equal(cardUpdateSchema.safeParse({ body: tooLong }).success, false);
});

function makeAgent(overrides = {}) {
  return {
    id: overrides.id ?? 'agent-1',
    name: overrides.name ?? 'Codex',
    driver: overrides.driver ?? 'codex',
    projectId: overrides.projectId ?? null,
    enabled: overrides.enabled ?? true,
    online: overrides.online ?? true,
    authMode: 'local_session',
    loginState: 'logged_in',
    loginMessage: null,
    hostLabel: null,
    lastSeenAt: null,
    activeCards: [],
    loginRequest: null,
    createdAt: '2026-12-03T00:00:00.000Z',
  };
}

test('filterMentionCandidates excludes disabled agents and matches name or driver case-insensitively', () => {
  const codex = makeAgent({ id: 'a-codex', name: 'Codex', driver: 'codex', enabled: true });
  const pausedClaude = makeAgent({ id: 'a-claude', name: 'Claude', driver: 'claude-code', enabled: false });
  const agy = makeAgent({ id: 'a-agy', name: 'Antigravity', driver: 'antigravity', enabled: true });
  const list = [codex, pausedClaude, agy];

  assert.deepEqual(filterMentionCandidates(list, null), []);
  assert.deepEqual(
    filterMentionCandidates(list, '').map(a => a.id),
    ['a-codex', 'a-agy'],
  );
  assert.deepEqual(filterMentionCandidates(list, 'claude'), []);
  assert.deepEqual(
    filterMentionCandidates(list, 'ANTI').map(a => a.id),
    ['a-agy'],
  );
  assert.deepEqual(
    filterMentionCandidates(list, 'codex').map(a => a.id),
    ['a-codex'],
  );
});

test('getEffectiveDefaultAgent and isAgentEligibleForProject skip disabled and cross-project agents', () => {
  const p1 = 'proj-1';
  const p2 = 'proj-2';
  const enabledCard = makeAgent({ id: 'a-card', name: 'CardBot', projectId: p1, enabled: true });
  const pausedCard = makeAgent({ id: 'a-card-off', name: 'CardOff', projectId: p1, enabled: false });
  const otherProject = makeAgent({ id: 'a-other', name: 'OtherBot', projectId: p2, enabled: true });
  const enabledGlobal = makeAgent({ id: 'a-global', name: 'GlobalBot', projectId: null, enabled: true });
  const pausedGlobal = makeAgent({ id: 'a-global-off', name: 'GlobalOff', projectId: null, enabled: false });

  assert.equal(isAgentEligibleForProject(enabledCard, p1), true);
  assert.equal(isAgentEligibleForProject(pausedCard, p1), false);
  assert.equal(isAgentEligibleForProject(otherProject, p1), false);
  assert.equal(isAgentEligibleForProject(enabledGlobal, p1), true);

  assert.equal(getEffectiveDefaultAgent(enabledCard, enabledGlobal, p1)?.id, 'a-card');
  assert.equal(getEffectiveDefaultAgent(pausedCard, enabledGlobal, p1)?.id, 'a-global');
  assert.equal(getEffectiveDefaultAgent(otherProject, enabledGlobal, p1)?.id, 'a-global');
  assert.equal(getEffectiveDefaultAgent(pausedCard, pausedGlobal, p1), null);
});

test('getCommentRoutingHint aligns with server routing for disabled mentions, replies, defaults, and participants', () => {
  const projectId = 'proj-1';
  const codex = makeAgent({ id: 'a-codex', name: 'Codex', driver: 'codex', enabled: true });
  const claudePaused = makeAgent({ id: 'a-claude', name: 'Claude', driver: 'claude-code', enabled: false });
  const agy = makeAgent({ id: 'a-agy', name: 'Antigravity', driver: 'antigravity', enabled: true });
  const projectAgents = [codex, claudePaused, agy];
  const agentById = new Map(projectAgents.map(a => [a.id, a]));

  // Disabled agent lingering in mentions blocks submission with actionable guidance
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: ['a-claude'],
      replyTo: null,
      cardDefaultAgent: codex,
      defaultAgent: agy,
      participants: [],
      projectId,
      projectAgents,
      agentById,
    }),
    { text: 'Claude 已暂停或不可用，请先移除再发表', blockedByDisabledMention: true },
  );

  // Explicit mention combined with an enabled reply target wakes both
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: ['a-agy'],
      replyTo: { actorKind: 'agent', actorId: 'a-codex', actorName: 'Codex' },
      cardDefaultAgent: null,
      defaultAgent: null,
      participants: [],
      projectId,
      projectAgents,
      agentById,
    }),
    { text: '将唤醒 Antigravity、Codex', blockedByDisabledMention: false },
  );

  // Replying to a paused agent does not claim to wake it
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: { actorKind: 'agent', actorId: 'a-claude', actorName: 'Claude' },
      cardDefaultAgent: codex,
      defaultAgent: agy,
      participants: [],
      projectId,
      projectAgents,
      agentById,
    }),
    { text: '仅记录评论（Claude 已暂停）', blockedByDisabledMention: false },
  );

  // Disabled card default falls through to sole enabled participant (ignoring paused participant)
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: null,
      cardDefaultAgent: claudePaused,
      defaultAgent: agy,
      participants: [
        { agentId: 'a-claude', agentName: 'Claude' },
        { agentId: 'a-codex', agentName: 'Codex' },
      ],
      projectId,
      projectAgents,
      agentById,
    }),
    { text: '默认唤醒 Codex', blockedByDisabledMention: false },
  );

  // Two enabled participants + disabled card default falls through to enabled project default
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: null,
      cardDefaultAgent: claudePaused,
      defaultAgent: agy,
      participants: [
        { agentId: 'a-codex', agentName: 'Codex' },
        { agentId: 'a-agy', agentName: 'Antigravity' },
      ],
      projectId,
      projectAgents,
      agentById,
    }),
    { text: '默认唤醒 Antigravity', blockedByDisabledMention: false },
  );

  // No enabled agents in the project at all
  const onlyPaused = [claudePaused];
  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: null,
      cardDefaultAgent: claudePaused,
      defaultAgent: claudePaused,
      participants: [{ agentId: 'a-claude', agentName: 'Claude' }],
      projectId,
      projectAgents: onlyPaused,
      agentById: new Map(onlyPaused.map(a => [a.id, a])),
    }),
    { text: '暂无启用中的 Agent，评论将仅作记录', blockedByDisabledMention: false },
  );
});
