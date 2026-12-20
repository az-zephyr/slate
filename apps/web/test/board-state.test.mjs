import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  countWallSignals,
  EMPTY_WALL_SIGNALS,
  filterAndSortWallCards,
  getUnreadAgentCommentCount,
  parseProjectIdFromSearch,
  parseSeenAgentComments,
  resolveInitialProjectId,
  sortWallCards,
  syncSeenAgentComments,
} from '../src/board-state.ts';
import { deriveTitleFromBody, parseTagsText } from '../src/create-card/shared.ts';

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

test('deriveTitleFromBody strips leading markdown markers and truncates long first lines', () => {
  assert.equal(deriveTitleFromBody('\n## 优化新建任务体验\n更多细节'), '优化新建任务体验');
  assert.equal(deriveTitleFromBody('- 1. 修复登录页闪烁'), '修复登录页闪烁');
  assert.equal(deriveTitleFromBody('   \n  '), '');
  const longLine = '超长任务描述第一行用来验证自动截取标题时不会超过上限'.repeat(3);
  const derived = deriveTitleFromBody(longLine);
  assert.equal(derived.length, 48);
  assert.ok(derived.endsWith('…'));
});

test('parseTagsText splits spaces and commas, strips leading #, and deduplicates', () => {
  assert.deepEqual(parseTagsText('#前端, 架构，前端  #UX'), ['前端', '架构', 'UX']);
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

function makeWallCard(overrides = {}) {
  return {
    id: 'card-1',
    projectId: 'proj-1',
    projectName: 'slate',
    parentId: null,
    defaultAgentId: null,
    title: 'Sample',
    bodyPreview: '',
    status: 'open',
    priority: 'medium',
    color: null,
    tags: [],
    checklistTotal: 0,
    checklistDone: 0,
    outputCount: 0,
    attachmentCount: 0,
    commentCount: 0,
    pendingDecisionCount: 0,
    position: 0,
    version: 1,
    participants: [],
    archivedAt: null,
    completedAt: null,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

test('card wall sorting keeps open cards stable by createdAt desc and done cards by completedAt desc', () => {
  const olderActive = makeWallCard({
    id: 'c-old',
    createdAt: '2026-12-19T08:00:00.000Z',
    updatedAt: '2026-12-19T12:00:00.000Z',
    pendingDecisionCount: 1,
    participants: [{ agentId: 'a1', processing: true }],
  });
  const newerIdle = makeWallCard({
    id: 'c-new',
    createdAt: '2026-12-19T09:00:00.000Z',
    updatedAt: '2026-12-19T09:00:00.000Z',
  });
  assert.deepEqual(
    sortWallCards([olderActive, newerIdle], 'open').map(c => c.id),
    ['c-new', 'c-old'],
  );

  const doneFirst = makeWallCard({
    id: 'd-1',
    status: 'done',
    completedAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T15:00:00.000Z',
  });
  const doneSecond = makeWallCard({
    id: 'd-2',
    status: 'done',
    completedAt: '2026-12-19T11:00:00.000Z',
    updatedAt: '2026-12-19T11:00:00.000Z',
  });
  assert.deepEqual(
    sortWallCards([doneFirst, doneSecond], 'done').map(c => c.id),
    ['d-2', 'd-1'],
  );
});

test('card wall signal counting deduplicates multi-agent cards and filters intersect cleanly', () => {
  const multiRunningWithDecision = makeWallCard({
    id: 'c1',
    createdAt: '2026-12-19T10:00:00.000Z',
    pendingDecisionCount: 2,
    participants: [
      { agentId: 'a1', processing: true },
      { agentId: 'a2', processing: true },
    ],
  });
  const onlyRunning = makeWallCard({
    id: 'c2',
    createdAt: '2026-12-19T11:00:00.000Z',
    participants: [{ agentId: 'a1', processing: true }],
  });
  const doneCard = makeWallCard({
    id: 'c3',
    status: 'done',
    completedAt: '2026-12-19T12:00:00.000Z',
    pendingDecisionCount: 1,
  });

  const unread = { c1: 3 };
  assert.deepEqual(countWallSignals([multiRunningWithDecision, onlyRunning], unread), {
    running: 2,
    pendingDecision: 1,
    unread: 1,
  });

  assert.deepEqual(
    filterAndSortWallCards(
      [multiRunningWithDecision, onlyRunning, doneCard],
      'open',
      { ...EMPTY_WALL_SIGNALS, running: true, pendingDecision: true },
      unread,
    ).map(c => c.id),
    ['c1'],
  );
  assert.deepEqual(
    filterAndSortWallCards([multiRunningWithDecision, onlyRunning, doneCard], 'done', EMPTY_WALL_SIGNALS, unread).map(
      c => c.id,
    ),
    ['c3'],
  );
});
