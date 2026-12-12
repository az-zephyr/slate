import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCommentExcerpt,
  getCommentReplyToId,
  getDefaultExpandedCommentIds,
  getVisibleCommentResponses,
  sliceVisibleComments,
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

test('getDefaultExpandedCommentIds expands latest comment and preceding agent reply when latest is human', () => {
  const c1 = makeComment({ id: 'c-1', actorKind: 'human' });
  const c2 = makeComment({ id: 'c-2', actorKind: 'agent', actorId: 'a-1', actorName: 'Antigravity' });
  const c3 = makeComment({ id: 'c-3', actorKind: 'human' });

  assert.deepEqual([...getDefaultExpandedCommentIds([c1, c2])], ['c-2']);
  assert.deepEqual([...getDefaultExpandedCommentIds([c1, c2, c3])].sort(), ['c-2', 'c-3']);
  assert.deepEqual([...getDefaultExpandedCommentIds([])], []);
});

test('sliceVisibleComments keeps latest pageSize comments unless showAll is enabled', () => {
  const comments = Array.from({ length: 25 }, (_, i) => makeComment({ id: `c-${i + 1}`, serverSeq: i + 1 }));

  const collapsed = sliceVisibleComments(comments, false, 20);
  assert.equal(collapsed.hiddenCount, 5);
  assert.equal(collapsed.visibleComments.length, 20);
  assert.equal(collapsed.visibleComments[0]?.id, 'c-6');

  const expanded = sliceVisibleComments(comments, true, 20);
  assert.equal(expanded.hiddenCount, 0);
  assert.equal(expanded.visibleComments.length, 25);
});

test('getVisibleCommentResponses hides responded badge when follow-up comment exists and downgrades card-only updates', () => {
  const human1 = makeComment({
    id: 'h-1',
    actorKind: 'human',
    responses: [
      { agentId: 'a-1', agentName: 'Antigravity', status: 'responded' },
      { agentId: 'a-2', agentName: 'Codex', status: 'responded' },
      { agentId: 'a-3', agentName: 'Claude', status: 'no_write', summary: '无变更' },
    ],
  });
  const agent1Reply = makeComment({
    id: 'a-reply',
    actorKind: 'agent',
    actorId: 'a-1',
    actorName: 'Antigravity',
    data: { text: 'done', replyTo: 'h-1' },
  });

  const badges = getVisibleCommentResponses([human1, agent1Reply], 0);
  assert.deepEqual(
    badges.map(b => ({ agentId: b.response.agentId, kind: b.kind, status: b.response.status })),
    [
      { agentId: 'a-2', kind: 'updated', status: 'responded' },
      { agentId: 'a-3', kind: 'status', status: 'no_write' },
    ],
  );
});

test('getCommentReplyToId and formatCommentExcerpt normalize reply metadata and markdown preview', () => {
  const c = makeComment({
    data: {
      replyTo: '  parent-1  ',
      text: '### **标题**\n1. 查看 `src/app.ts` 和 [文档](https://example.com)\n```ts\nconst x = 1;\n```',
    },
  });
  assert.equal(getCommentReplyToId(c), 'parent-1');
  assert.equal(formatCommentExcerpt(c, '[附件]', 60), '标题 1. 查看 src/app.ts 和 文档 [code]');

  const attOnly = makeComment({
    data: { text: '' },
    attachments: [{ id: 'att-1' }],
  });
  assert.equal(formatCommentExcerpt(attOnly, '[附件]'), '[附件]');
});
