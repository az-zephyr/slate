import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  collectTerminalRunIds,
  isTerminalAssistantRunStatus,
  MAX_ASSISTANT_STREAM_CACHE_ENTRIES,
  parseProjectIdFromSearch,
  pruneAssistantStreamCache,
  resolveInitialProjectId,
  upsertAssistantStreamDelta,
} from '../src/board-state.ts';

function makeDelta(runId, overrides = {}) {
  return {
    projectId: 'proj-1',
    runId,
    threadId: 'thread-1',
    kind: 'assistant_chat',
    text: `stream-${runId}`,
    stage: 'streaming',
    ...overrides,
  };
}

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

test('isTerminalAssistantRunStatus and collectTerminalRunIds classify run statuses accurately', () => {
  assert.equal(isTerminalAssistantRunStatus('queued'), false);
  assert.equal(isTerminalAssistantRunStatus('running'), false);
  assert.equal(isTerminalAssistantRunStatus('succeeded'), true);
  assert.equal(isTerminalAssistantRunStatus('failed'), true);
  assert.equal(isTerminalAssistantRunStatus('cancelled'), true);

  const ids = collectTerminalRunIds([
    { id: 'r1', status: 'queued' },
    { id: 'r2', status: 'succeeded' },
    { id: 'r3', status: 'running' },
    { id: 'r4', status: 'failed' },
    { id: 'r5', status: 'cancelled' },
  ]);
  assert.deepEqual(ids, ['r2', 'r4', 'r5']);
});

test('upsertAssistantStreamDelta skips state updates on identical deltas and refreshes LRU order on changes', () => {
  const initial = {};
  const d1 = makeDelta('run-1', { text: 'hello' });
  const c1 = upsertAssistantStreamDelta(initial, d1);
  assert.equal(c1['run-1']?.text, 'hello');

  // Exact duplicate returns same reference to avoid unnecessary React renders
  const c1Dup = upsertAssistantStreamDelta(c1, makeDelta('run-1', { text: 'hello' }));
  assert.equal(c1Dup, c1);

  // Adding run-2 then updating run-1 promotes run-1 to newest
  const c2 = upsertAssistantStreamDelta(c1, makeDelta('run-2', { text: 'world' }));
  const c3 = upsertAssistantStreamDelta(c2, makeDelta('run-1', { text: 'hello!', stage: 'structuring' }));
  assert.deepEqual(Object.keys(c3), ['run-2', 'run-1']);
  assert.equal(c3['run-1']?.stage, 'structuring');
});

test('upsertAssistantStreamDelta enforces bounded cache size by evicting oldest entries first', () => {
  let cache = {};
  for (let i = 1; i <= 4; i += 1) {
    cache = upsertAssistantStreamDelta(cache, makeDelta(`run-${i}`), 3);
  }
  assert.deepEqual(Object.keys(cache), ['run-2', 'run-3', 'run-4']);

  // Refreshing run-2 keeps it alive when run-5 arrives
  cache = upsertAssistantStreamDelta(cache, makeDelta('run-2', { text: 'updated' }), 3);
  cache = upsertAssistantStreamDelta(cache, makeDelta('run-5'), 3);
  assert.deepEqual(Object.keys(cache), ['run-4', 'run-2', 'run-5']);
  assert.ok(MAX_ASSISTANT_STREAM_CACHE_ENTRIES >= 10);
});

test('pruneAssistantStreamCache removes only listed terminal runs and preserves reference on no-op', () => {
  const cache = {
    'run-active': makeDelta('run-active'),
    'run-done': makeDelta('run-done'),
    'run-cancelled': makeDelta('run-cancelled'),
  };

  // No matching keys -> returns exact same reference
  assert.equal(pruneAssistantStreamCache(cache, ['run-missing']), cache);
  assert.equal(pruneAssistantStreamCache(cache, []), cache);

  const pruned = pruneAssistantStreamCache(cache, ['run-done', 'run-cancelled', 'run-done']);
  assert.notEqual(pruned, cache);
  assert.deepEqual(Object.keys(pruned), ['run-active']);
  assert.equal(pruned['run-active'], cache['run-active']);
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
