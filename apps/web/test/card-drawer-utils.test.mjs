import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterMentionCandidates,
  getCommentRoutingHint,
  getEffectiveDefaultAgent,
  isAgentEligibleForProject,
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
