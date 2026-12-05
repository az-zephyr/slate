import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  parseProjectIdFromSearch,
  resolveCreateCardInitialMode,
  resolveInitialProjectId,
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
