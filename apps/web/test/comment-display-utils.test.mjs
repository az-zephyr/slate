import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCommentRefMap,
  formatQuotedCommentText,
  getCommentThreads,
  normalizeQuoteSelection,
} from '../src/card-drawer/comment-display-utils.ts';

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

function reply(id, replyTo) {
  return makeComment({ id, data: { replyTo } });
}

test('threads order newest-first by original outer comment even when older threads get replies', () => {
  const comments = [
    makeComment({ id: 'old' }),
    makeComment({ id: 'mid' }),
    makeComment({ id: 'new' }),
    reply('late-reply', 'old'),
  ];
  const { visibleThreads } = getCommentThreads(comments, false, new Set(), null);
  assert.deepEqual(
    visibleThreads.map(thread => thread.root.id),
    ['new', 'mid', 'old'],
  );
  assert.equal(visibleThreads[2].replies[0].event.id, 'late-reply');
});

test('threads flatten nested replies newest-first and preserve outer comment order across discussions', () => {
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
    ['c', 'a'],
  );
  assert.deepEqual(
    visibleThreads[1].replies.map(({ event, target }) => [event.id, target?.id ?? null]),
    [
      ['e', 'd'],
      ['d', 'b'],
      ['b', null],
    ],
  );
});

test('collapsed threads preview the latest two replies newest-first and keep a live reply editor visible', () => {
  const comments = [makeComment({ id: 'root' }), reply('a', 'root'), reply('b', 'root'), reply('c', 'a')];
  const [thread] = getCommentThreads(comments, false, new Set(), null).visibleThreads;
  assert.equal(thread.replyCount, 3);
  assert.deepEqual(
    thread.replies.map(row => row.event.id),
    ['c', 'b'],
  );
  assert.equal(thread.replies[0].target.id, 'a');
  const [active] = getCommentThreads(comments, false, new Set(), 'a').visibleThreads;
  assert.equal(active.expanded, true);
  assert.deepEqual(
    active.replies.map(row => row.event.id),
    ['c', 'b', 'a'],
  );
});

test('recent replies keep their thread visible in its original outer-comment position without bumping it to the top', () => {
  const comments = Array.from({ length: 25 }, (_, i) => makeComment({ id: `c${i}` }));
  comments.push(reply('new', 'c0'));
  const recent = getCommentThreads(comments, false, new Set(), null);
  assert.equal(recent.hiddenCount, 5);
  assert.equal(recent.visibleThreads[0].root.id, 'c24');
  assert.equal(recent.visibleThreads.at(-1).root.id, 'c0');
  assert.equal(recent.visibleThreads.at(-1).replies[0].event.id, 'new');
  const all = getCommentThreads(comments, true, new Set(), null);
  assert.equal(all.visibleThreads.length, 25);
  assert.equal(all.hiddenCount, 0);
  assert.equal(all.visibleThreads[0].root.id, 'c24');
  assert.equal(all.visibleThreads.at(-1).root.id, 'c0');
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

test('formatQuotedCommentText formats single/multi-line quotes cleanly ahead of reply body', () => {
  assert.equal(normalizeQuoteSelection('  选中这一句  '), '选中这一句');
  assert.equal(formatQuotedCommentText('  选中这一句  '), '> 选中这一句');
  assert.equal(formatQuotedCommentText('第一行\r\n\r\n\r\n第二行'), '> 第一行\n>\n> 第二行');
  assert.equal(formatQuotedCommentText('选中这一句', '同意这个方案'), '> 选中这一句\n\n同意这个方案');
  assert.equal(formatQuotedCommentText('   \n  ', '  只发正文  '), '只发正文');
});

test('buildCommentRefMap indexes comments by serverSeq with thread rootId and compact excerpt', () => {
  const longText = '硬删方案会级联删除已确认的决策和执行记录'.repeat(5);
  const root = makeComment({ id: 'c-root', serverSeq: '620', actorName: 'Codex', data: { text: longText } });
  const nestedReply = makeComment({
    id: 'c-reply',
    serverSeq: '621',
    actorName: '我',
    data: { text: '同意先归档', replyTo: 'c-root' },
  });
  const attOnly = makeComment({
    id: 'c-att',
    serverSeq: '622',
    actorName: 'Antigravity',
    data: { text: '', replyTo: 'c-reply' },
    attachments: [{ filename: 'a.png' }, { filename: 'b.png' }, { filename: 'c.png' }],
  });
  const invalidSeq = makeComment({ id: 'c-bad', serverSeq: 'abc', data: { text: 'ignored' } });

  const refs = buildCommentRefMap([root, nestedReply, attOnly, invalidSeq]);
  assert.equal(refs.size, 3);
  assert.equal(refs.get('620')?.rootId, 'c-root');
  assert.equal(refs.get('620')?.excerpt.endsWith('…'), true);
  assert.equal(refs.get('620')?.excerpt.length <= 81, true);
  assert.deepEqual(refs.get('621'), {
    id: 'c-reply',
    rootId: 'c-root',
    serverSeq: '621',
    actorName: '我',
    excerpt: '同意先归档',
  });
  assert.equal(refs.get('622')?.rootId, 'c-root');
  assert.equal(refs.get('622')?.excerpt, 'a.png、b.png 等 3 个附件');
  assert.equal(refs.has('abc'), false);
});
