import assert from 'node:assert/strict';
import test from 'node:test';
import { getCommentThreads, getDefaultExpandedCommentIds } from '../src/card-drawer/comment-display-utils.ts';

function makeComment(overrides = {}) {
  return {
    id: overrides.id ?? 'c-1',
    serverSeq: overrides.serverSeq ?? 1,
    cardId: 'card-1',
    actorKind: overrides.actorKind ?? 'human',
    actorId: overrides.actorId ?? 'human-1',
    actorName: overrides.actorName ?? '我',
    type: 'comment',
    data: overrides.data ?? { text: 'hello' },
    attachments: overrides.attachments,
    responses: overrides.responses,
    createdAt: overrides.createdAt ?? '2026-12-11T00:07:00.000Z',
  };
}

test('getDefaultExpandedCommentIds expands latest comment and preceding agent reply when latest is human', () => {
  const c1 = makeComment({ id: 'c-1', actorKind: 'human' });
  const c2 = makeComment({ id: 'c-2', actorKind: 'agent', actorId: 'a-1', actorName: 'Antigravity' });
  const c3 = makeComment({ id: 'c-3', actorKind: 'human' });

  assert.deepEqual([...getDefaultExpandedCommentIds([c1, c2])], ['c-2']);
  assert.deepEqual([...getDefaultExpandedCommentIds([c1, c2, c3])].sort(), ['c-2', 'c-3']);
  assert.deepEqual([...getDefaultExpandedCommentIds([])], []);
});

function reply(id, replyTo) {
  return makeComment({ id, data: { replyTo } });
}

test('threads order newest-first by latest activity while keeping replies chronological', () => {
  const comments = [makeComment({ id: 'old' }), makeComment({ id: 'mid' }), makeComment({ id: 'new' })];
  const { visibleThreads } = getCommentThreads(comments, false, new Set(), null);
  assert.deepEqual(
    visibleThreads.map(thread => thread.root.id),
    ['new', 'mid', 'old'],
  );
});

test('threads flatten nested replies in time order and preserve the exact reply target across other discussions', () => {
  const comments = [
    makeComment({ id: 'a' }),
    reply('b', '  a '),
    makeComment({ id: 'c' }),
    reply('d', 'b'),
    reply('e', 'd'),
  ];
  const { visibleThreads } = getCommentThreads(comments, false, new Set(['a']), null);
  assert.deepEqual(
    visibleThreads.map(thread => thread.root.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    visibleThreads[0].replies.map(({ event, target }) => [event.id, target?.id ?? null]),
    [
      ['b', null],
      ['d', 'b'],
      ['e', 'd'],
    ],
  );
});

test('collapsed threads preview only the last two replies and keep a live reply editor visible', () => {
  const comments = [makeComment({ id: 'root' }), reply('a', 'root'), reply('b', 'root'), reply('c', 'a')];
  const [thread] = getCommentThreads(comments, false, new Set(), null).visibleThreads;
  assert.equal(thread.replyCount, 3);
  assert.deepEqual(
    thread.replies.map(row => row.event.id),
    ['b', 'c'],
  );
  assert.equal(thread.replies[1].target.id, 'a');
  const [active] = getCommentThreads(comments, false, new Set(), 'a').visibleThreads;
  assert.equal(active.expanded, true);
  assert.equal(active.replies[0].event.id, 'a');
});

test('recent replies bring their complete thread to the top of the latest page without losing earlier roots', () => {
  const comments = Array.from({ length: 25 }, (_, i) => makeComment({ id: `c${i}` }));
  comments.push(reply('new', 'c0'));
  const recent = getCommentThreads(comments, false, new Set(), null);
  assert.equal(recent.hiddenCount, 5);
  assert.equal(recent.visibleThreads[0].root.id, 'c0');
  assert.equal(recent.visibleThreads[0].replies[0].event.id, 'new');
  assert.equal(recent.visibleThreads[1].root.id, 'c24');
  const all = getCommentThreads(comments, true, new Set(), null);
  assert.equal(all.visibleThreads.length, 25);
  assert.equal(all.hiddenCount, 0);
});

test('unavailable or invalid parents start a new thread and can still receive replies', () => {
  const comments = [reply('a', 'missing'), reply('b', 'a'), reply('c', ' '), reply('d', 12)];
  const { visibleThreads } = getCommentThreads(comments, false, new Set(), null);
  assert.deepEqual(
    visibleThreads.map(t => t.root.id),
    ['d', 'c', 'a'],
  );
  assert.equal(visibleThreads[2].replies[0].event.id, 'b');
});
