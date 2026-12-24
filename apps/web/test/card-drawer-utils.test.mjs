import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChecklistOpPatch,
  buildMentionOptions,
  filterEligibleAgentsForProject,
  filterMentionCandidates,
  formatChecklistMutationError,
  getAllMentionTargets,
  getCommentRoutingHint,
  getEffectiveDefaultAgent,
  isAgentBusyOnCard,
  isAgentEligibleForProject,
  isVersionConflictError,
  matchesAllMentionQuery,
  mergeMentionIds,
} from '../src/card-drawer/utils.ts';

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
    activeCards: overrides.activeCards ?? [],
    loginRequest: null,
    createdAt: '2026-12-03T00:00:00.000Z',
  };
}

test('isAgentBusyOnCard only returns true when active on the target card', () => {
  const idle = makeAgent({ activeCards: [] });
  const busyElsewhere = makeAgent({
    activeCards: [
      {
        cardId: 'card-other',
        title: 'Other',
        activityText: 'working',
        workDir: null,
        branch: null,
        leaseUntil: '2026-12-20T05:00:00.000Z',
      },
    ],
  });
  const busyHereAndElsewhere = makeAgent({
    activeCards: [
      {
        cardId: 'card-other',
        title: 'Other',
        activityText: 'working',
        workDir: null,
        branch: null,
        leaseUntil: '2026-12-20T05:00:00.000Z',
      },
      {
        cardId: 'card-current',
        title: 'Current',
        activityText: 'editing',
        workDir: null,
        branch: null,
        leaseUntil: '2026-12-20T05:00:00.000Z',
      },
    ],
  });

  assert.equal(isAgentBusyOnCard(idle, 'card-current'), false);
  assert.equal(isAgentBusyOnCard(busyElsewhere, 'card-current'), false);
  assert.equal(isAgentBusyOnCard(busyHereAndElsewhere, 'card-current'), true);
});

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

test('buildMentionOptions prepends @All when >=2 enabled agents match query and respects cap', () => {
  const codex = makeAgent({ id: 'a-codex', name: 'Codex', driver: 'codex', enabled: true, online: true });
  const pausedClaude = makeAgent({ id: 'a-claude', name: 'Claude', driver: 'claude-code', enabled: false });
  const agy = makeAgent({ id: 'a-agy', name: 'Antigravity', driver: 'antigravity', enabled: true, online: false });
  const list = [codex, pausedClaude, agy];

  assert.equal(matchesAllMentionQuery(null, 2), false);
  assert.equal(matchesAllMentionQuery('', 1), false);
  assert.equal(matchesAllMentionQuery('', 2), true);
  assert.equal(matchesAllMentionQuery('ALl', 2), true);
  assert.equal(matchesAllMentionQuery('所有人', 2), true);
  assert.equal(matchesAllMentionQuery('codex', 2), false);

  const emptyQueryOptions = buildMentionOptions(list, '');
  assert.equal(emptyQueryOptions[0]?.kind, 'all');
  if (emptyQueryOptions[0]?.kind === 'all') {
    assert.deepEqual(
      emptyQueryOptions[0].agents.map(a => a.id),
      ['a-codex', 'a-agy'],
    );
  }
  assert.deepEqual(
    emptyQueryOptions.slice(1).map(o => (o.kind === 'agent' ? o.agent.id : null)),
    ['a-codex', 'a-agy'],
  );

  // Typing "@all" shows only @All (no agent named "all")
  const allOnly = buildMentionOptions(list, 'all');
  assert.equal(allOnly.length, 1);
  assert.equal(allOnly[0]?.kind, 'all');

  // Single enabled agent hides @All
  const singleEnabled = buildMentionOptions([codex, pausedClaude], '');
  assert.deepEqual(
    singleEnabled.map(o => (o.kind === 'agent' ? o.agent.id : 'all')),
    ['a-codex'],
  );

  // Exceeding cap prefers online agents first
  const many = [
    makeAgent({ id: 'off-1', name: 'Off1', enabled: true, online: false }),
    makeAgent({ id: 'on-1', name: 'On1', enabled: true, online: true }),
    makeAgent({ id: 'on-2', name: 'On2', enabled: true, online: true }),
  ];
  assert.deepEqual(
    getAllMentionTargets(many, 2).map(a => a.id),
    ['on-1', 'on-2'],
  );

  // Respects existing card participants (10-agent single-card cap): keeps joined enabled agents and fills only remaining slots
  const twelve = Array.from({ length: 12 }, (_, i) =>
    makeAgent({ id: `ag-${i + 1}`, name: `Agent ${i + 1}`, enabled: true, online: i >= 10 }),
  );
  const existingNine = twelve.slice(0, 9).map(a => a.id);
  assert.deepEqual(
    getAllMentionTargets(twelve, 10, existingNine).map(a => a.id),
    [...existingNine, 'ag-11'],
  );

  // Merging mentions deduplicates and enforces maxMentions
  assert.deepEqual(mergeMentionIds(['a-codex'], ['a-codex', 'a-agy', 'a-extra'], 2), ['a-codex', 'a-agy']);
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

test('getCommentRoutingHint summarizes mentions, replies, and default agent cleanly', () => {
  const projectId = 'proj-1';
  const codex = makeAgent({ id: 'a-codex', name: 'Codex', driver: 'codex', enabled: true });
  const claudePaused = makeAgent({ id: 'a-claude', name: 'Claude', driver: 'claude-code', enabled: false });
  const agy = makeAgent({ id: 'a-agy', name: 'Antigravity', driver: 'antigravity', enabled: true });
  const agentById = new Map([codex, claudePaused, agy].map(a => [a.id, a]));

  assert.deepEqual(
    getCommentRoutingHint({
      mentions: ['a-claude'],
      replyTo: null,
      effectiveDefaultAgent: codex,
      hasEnabledAgent: true,
      projectId,
      agentById,
    }),
    { text: 'Claude 已暂停或不可用，请先移除再发表', blockedByDisabledMention: true },
  );

  assert.deepEqual(
    getCommentRoutingHint({
      mentions: ['a-agy'],
      replyTo: null,
      effectiveDefaultAgent: null,
      hasEnabledAgent: true,
      projectId,
      agentById,
    }),
    { text: '将唤醒 Antigravity', blockedByDisabledMention: false },
  );

  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: { actorKind: 'agent', actorId: 'a-claude', actorName: 'Claude' },
      effectiveDefaultAgent: codex,
      hasEnabledAgent: true,
      projectId,
      agentById,
    }),
    { text: '仅记录评论（Claude 已暂停）', blockedByDisabledMention: false },
  );

  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: null,
      effectiveDefaultAgent: codex,
      hasEnabledAgent: true,
      projectId,
      agentById,
    }),
    { text: '默认唤醒 Codex', blockedByDisabledMention: false },
  );

  assert.deepEqual(
    getCommentRoutingHint({
      mentions: [],
      replyTo: null,
      effectiveDefaultAgent: null,
      hasEnabledAgent: false,
      projectId,
      agentById: new Map([[claudePaused.id, claudePaused]]),
    }),
    { text: '暂无启用中的 Agent，评论将仅作记录', blockedByDisabledMention: false },
  );
});

test('filterEligibleAgentsForProject matches CardDrawer eligibility rules for CreateCardModal', () => {
  const p1 = 'proj-1';
  const p2 = 'proj-2';
  const globalEnabled = makeAgent({ id: 'a-global', name: 'Codex', projectId: null, enabled: true });
  const proj1Enabled = makeAgent({ id: 'a-p1', name: 'P1Bot', projectId: p1, enabled: true });
  const disabled = makeAgent({ id: 'a-off', name: 'PausedBot', projectId: p1, enabled: false });
  const otherProj = makeAgent({ id: 'a-p2', name: 'P2Bot', projectId: p2, enabled: true });
  const list = [globalEnabled, proj1Enabled, disabled, otherProj];

  assert.deepEqual(
    filterEligibleAgentsForProject(list, p1).map(a => a.id),
    ['a-global', 'a-p1'],
  );
  assert.deepEqual(
    filterEligibleAgentsForProject(list, p2).map(a => a.id),
    ['a-global', 'a-p2'],
  );
  assert.deepEqual(
    filterEligibleAgentsForProject(list, null).map(a => a.id),
    ['a-global', 'a-p1', 'a-p2'],
  );
});

test('buildChecklistOpPatch and formatChecklistMutationError build optimistic-locked ops and friendly 409 notices', () => {
  assert.deepEqual(buildChecklistOpPatch(7, { op: 'add', id: 'chk-1', text: '补充单测', done: false }), {
    expectedVersion: 7,
    checklistOps: [{ op: 'add', id: 'chk-1', text: '补充单测', done: false }],
  });
  assert.deepEqual(buildChecklistOpPatch(8, { op: 'update', id: 'chk-1', done: true }), {
    expectedVersion: 8,
    checklistOps: [{ op: 'update', id: 'chk-1', done: true }],
  });
  assert.deepEqual(buildChecklistOpPatch(9, { op: 'remove', id: 'chk-1' }), {
    expectedVersion: 9,
    checklistOps: [{ op: 'remove', id: 'chk-1' }],
  });

  const conflictErr = Object.assign(new Error('卡片版本冲突：请先运行 slate read'), { status: 409 });
  assert.equal(isVersionConflictError(conflictErr), true);
  assert.deepEqual(formatChecklistMutationError(conflictErr, '更新失败'), {
    message: '清单已被其他协作者更新，已为你刷新最新内容，请核对后再操作',
    isConflict: true,
  });

  const badReqErr = Object.assign(new Error('清单项不存在'), { status: 400 });
  assert.equal(isVersionConflictError(badReqErr), false);
  assert.deepEqual(formatChecklistMutationError(badReqErr, '更新失败'), {
    message: '清单项不存在',
    isConflict: false,
  });
  assert.deepEqual(formatChecklistMutationError('unknown', '更新失败'), {
    message: '更新失败',
    isConflict: false,
  });
});
