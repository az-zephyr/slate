import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  getUnreadAgentCommentCount,
  parseProjectIdFromSearch,
  parseSeenAgentComments,
  resolveCreateCardInitialMode,
  resolveInitialProjectId,
  syncSeenAgentComments,
} from '../src/board-state.ts';

test('buildCardsQueryString includes active filters and ignores blank search', () => {
  assert.equal(
    buildCardsQueryString({
      projectId: 'proj-1',
      search: '  auth bug  ',
      agentId: 'agent-1',
      includeArchived: true,
    }),
    'projectId=proj-1&search=auth+bug&agentId=agent-1&includeArchived=true',
  );

  assert.equal(
    buildCardsQueryString({
      projectId: 'proj-1',
      search: '   ',
      agentId: '',
      includeArchived: false,
    }),
    'projectId=proj-1',
  );
});

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const CARD_1 = '33333333-3333-4333-8333-333333333333';

test('parseProjectIdFromSearch and resolveInitialProjectId prefer URL query over localStorage and ignore invalid UUIDs', () => {
  assert.equal(parseProjectIdFromSearch(`?project=${PROJECT_A}`), PROJECT_A);
  assert.equal(parseProjectIdFromSearch('?project=not-a-uuid'), '');
  assert.equal(parseProjectIdFromSearch(''), '');

  assert.equal(resolveInitialProjectId(`?project=${PROJECT_A}`, PROJECT_B), PROJECT_A);
  assert.equal(resolveInitialProjectId('', PROJECT_B), PROJECT_B);
  assert.equal(resolveInitialProjectId('?project=invalid', PROJECT_B), PROJECT_B);
  assert.equal(resolveInitialProjectId('', 'corrupted'), '');
  assert.equal(resolveInitialProjectId('', null), '');
});

test('buildProjectUrl updates project query param while preserving other params and hash', () => {
  assert.equal(buildProjectUrl('/', '', '', PROJECT_A), `/?project=${PROJECT_A}`);
  assert.equal(
    buildProjectUrl('/', `?foo=1&project=${PROJECT_A}`, `#card=${CARD_1}`, PROJECT_B),
    `/?foo=1&project=${PROJECT_B}#card=${CARD_1}`,
  );
  assert.equal(buildProjectUrl('/', `?project=${PROJECT_A}`, `#card=${CARD_1}`, ''), `/#card=${CARD_1}`);
  assert.equal(buildProjectUrl('/', `?foo=1&project=${PROJECT_A}`, '', ''), '/?foo=1');
});

test('buildCardUrl preserves project query param when opening and closing a card', () => {
  assert.equal(buildCardUrl('/', `?project=${PROJECT_A}`, CARD_1), `/?project=${PROJECT_A}#card=${CARD_1}`);
  assert.equal(buildCardUrl('/', `?project=${PROJECT_A}`, null), `/?project=${PROJECT_A}`);
  assert.equal(buildCardUrl('/', '', CARD_1), `/#card=${CARD_1}`);
  assert.equal(buildCardUrl('/', '', null), '/');
});

test('resolveCreateCardInitialMode restores remembered mode unless active draft run exists or no agent is online', () => {
  // Active or succeeded AI draft always opens on AI tab regardless of stored mode or agent availability
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: 'manual', hasActiveDraftRun: true, hasOnlineAgent: false }),
    'ai',
  );

  // Restores remembered manual mode even when agents are online
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: 'manual', hasActiveDraftRun: false, hasOnlineAgent: true }),
    'manual',
  );

  // Restores remembered ai mode when an online agent exists, otherwise falls back to manual
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: 'ai', hasActiveDraftRun: false, hasOnlineAgent: true }),
    'ai',
  );
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: 'ai', hasActiveDraftRun: false, hasOnlineAgent: false }),
    'manual',
  );

  // First-time / corrupted stored values follow online agent availability
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: null, hasActiveDraftRun: false, hasOnlineAgent: true }),
    'ai',
  );
  assert.equal(
    resolveCreateCardInitialMode({ storedMode: 'bogus', hasActiveDraftRun: false, hasOnlineAgent: false }),
    'manual',
  );
});

test('seen agent comments seed baseline without false positives, track new replies, and clear on open', () => {
  // Invalid / empty storage returns null so caller knows to seed baseline.
  assert.equal(parseSeenAgentComments(null), null);
  assert.equal(parseSeenAgentComments('not-json'), null);
  assert.equal(parseSeenAgentComments('{"baselineSeq":-1}'), null);

  const initialCards = [
    { id: 'c1', agentCommentCount: 2, latestAgentCommentSeq: '40' },
    { id: 'c2', agentCommentCount: 0, latestAgentCommentSeq: null },
  ];
  const seeded = syncSeenAgentComments(null, initialCards, null);
  assert.equal(seeded.baselineSeq, 40);
  assert.equal(getUnreadAgentCommentCount(initialCards[0], seeded), 0);
  assert.equal(getUnreadAgentCommentCount(initialCards[1], seeded), 0);

  // Round-trip through JSON serialization preserves state.
  const restored = parseSeenAgentComments(JSON.stringify(seeded));
  assert.deepEqual(restored, seeded);

  // New agent comments arriving after baseline show exact unread count on unopened cards.
  const updatedCards = [
    { id: 'c1', agentCommentCount: 4, latestAgentCommentSeq: '45' },
    { id: 'c2', agentCommentCount: 1, latestAgentCommentSeq: '46' },
  ];
  const unchanged = syncSeenAgentComments(restored, updatedCards, null);
  assert.equal(unchanged, restored);
  assert.equal(getUnreadAgentCommentCount(updatedCards[0], unchanged), 2);
  assert.equal(getUnreadAgentCommentCount(updatedCards[1], unchanged), 1);

  // Opening c1 clears its unread badge immediately while c2 stays unread.
  const afterOpenC1 = syncSeenAgentComments(unchanged, updatedCards, 'c1');
  assert.equal(getUnreadAgentCommentCount(updatedCards[0], afterOpenC1), 0);
  assert.equal(getUnreadAgentCommentCount(updatedCards[1], afterOpenC1), 1);

  // Switching to another project with older historical cards below baseline does not flash unread.
  const otherProjectOldCard = { id: 'c3', agentCommentCount: 3, latestAgentCommentSeq: '25' };
  const afterSwitch = syncSeenAgentComments(afterOpenC1, [otherProjectOldCard], null);
  assert.equal(getUnreadAgentCommentCount(otherProjectOldCard, afterSwitch), 0);

  // A subsequent new agent comment on that historical card reports exact unread delta (+1).
  const otherProjectNewReply = { id: 'c3', agentCommentCount: 4, latestAgentCommentSeq: '52' };
  assert.equal(getUnreadAgentCommentCount(otherProjectNewReply, afterSwitch), 1);
});
