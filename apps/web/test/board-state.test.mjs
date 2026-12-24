import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  buildRemoteAccessUrl,
  countWallSignals,
  EMPTY_WALL_SIGNALS,
  filterAndSortWallCards,
  parseProjectIdFromSearch,
  resolveInitialProjectId,
  sortWallCards,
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

test('buildRemoteAccessUrl includes current project query param and access token hash', () => {
  assert.equal(
    buildRemoteAccessUrl('https://demo.trycloudflare.com/', PROJECT_A, 'tok+1'),
    `https://demo.trycloudflare.com/?project=${PROJECT_A}#access-token=tok%2B1`,
  );
  assert.equal(
    buildRemoteAccessUrl('https://demo.trycloudflare.com', PROJECT_A, null),
    `https://demo.trycloudflare.com/?project=${PROJECT_A}`,
  );
  assert.equal(
    buildRemoteAccessUrl('https://demo.trycloudflare.com', null, 'tok'),
    'https://demo.trycloudflare.com/#access-token=tok',
  );
  assert.equal(
    buildRemoteAccessUrl('https://demo.trycloudflare.com/', 'invalid', null),
    'https://demo.trycloudflare.com',
  );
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
