import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createSlateCommand, main } from './slate-cli.mjs';
import { createBufferWriter, setupRuntimeFixture } from './slate-cli-test-helpers.mjs';

test('slate create/update/output return compact confirmations without revisions or full event history', async () => {
  const fullCard = {
    id: 'card-1',
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: 'card-0',
    defaultAgentId: null,
    title: '优化加载',
    body: '很长的正文'.repeat(200),
    status: 'doing',
    priority: 'high',
    tags: ['后端'],
    checklist: [{ id: 'c1', text: '完成改造', done: true, updatedBy: 'Codex' }],
    outputs: [{ id: 'out-1', label: 'report.md' }],
    attachments: [{ id: 'att-1', filename: 'a.png' }],
    decisions: [{ id: 'dec-1', question: 'q' }],
    children: [{ id: 'child-1', title: '子卡' }],
    events: [{ id: 'ev-1', type: 'comment', data: { text: '历史评论' } }],
    revisions: [{ id: 'rev-1', version: 1, beforeSnapshot: { body: 'old' }, afterSnapshot: { body: 'new' } }],
    version: 4,
    updatedAt: '2026-12-08T10:00:00.000Z',
  };

  const cmd = createSlateCommand(
    async suffix => {
      if (suffix.endsWith('/outputs')) {
        return { output: { id: 'out-1', label: 'report.md', summary: '报告' }, card: fullCard };
      }
      return fullCard;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const created = await cmd('create', [], { title: '优化加载' });
  const updated = await cmd('update', [], { summary: '勾选清单' });
  for (const res of [created, updated]) {
    assert.deepEqual(res, {
      id: 'card-1',
      title: '优化加载',
      status: 'doing',
      priority: 'high',
      tags: ['后端'],
      version: 4,
      updatedAt: '2026-12-08T10:00:00.000Z',
      parentId: 'card-0',
      checklist: [{ id: 'c1', text: '完成改造', done: true }],
    });
    assert.equal('revisions' in res, false);
    assert.equal('events' in res, false);
    assert.equal('body' in res, false);
  }

  const outRes = await cmd('output', [], { filename: 'report.md', content: '# ok' });
  assert.deepEqual(outRes, {
    output: { id: 'out-1', label: 'report.md', summary: '报告' },
    card: { id: 'card-1', status: 'doing', version: 4, outputCount: 1 },
  });
  assert.equal('revisions' in outRes.card, false);
  assert.equal('events' in outRes.card, false);
});

test('slate list returns compact paginated card index with status counts and validates --limit/--offset', async () => {
  const sampleCards = Array.from({ length: 4 }, (_, i) => ({
    id: `card-${i + 1}`,
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: i === 1 ? 'card-1' : null,
    title: `任务 ${i + 1}`,
    bodyPreview: 'x'.repeat(130),
    status: ['todo', 'doing', 'review', 'done'][i],
    priority: 'medium',
    tags: ['cli'],
    checklistDone: i,
    checklistTotal: 4,
    outputCount: i === 1 ? 2 : 0,
    attachmentCount: 0,
    commentCount: i === 2 ? 3 : 0,
    pendingDecisionCount: i === 1 ? 1 : 0,
    participants:
      i === 1
        ? [
            { agentName: 'Codex', processing: true, workDir: '/huge/path', branch: 'slate/a' },
            { agentName: 'Claude', processing: false, workDir: '/other/path' },
          ]
        : [],
    updatedAt: `2026-12-08T0${i}:00:00.000Z`,
  }));

  const calls = [];
  const cmd = createSlateCommand(
    async suffix => {
      calls.push(suffix);
      return sampleCards;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const page1 = await cmd('list', ['--limit', '2', '--offset', '1']);
  assert.equal(calls[0], '/cards?projectId=proj-1');
  assert.equal(page1.total, 4);
  assert.equal(page1.offset, 1);
  assert.equal(page1.limit, 2);
  assert.equal(page1.truncated, true);
  assert.deepEqual(page1.counts, { todo: 1, doing: 1, review: 1, done: 1 });
  assert.match(page1.hint, /--offset 3 --limit 2/);
  assert.deepEqual(page1.cards, [
    {
      id: 'card-2',
      title: '任务 2',
      status: 'doing',
      priority: 'medium',
      tags: ['cli'],
      checklist: '1/4',
      updatedAt: '2026-12-08T01:00:00.000Z',
      parentId: 'card-1',
      bodyPreview: 'x'.repeat(100),
      pendingDecisionCount: 1,
      outputCount: 2,
      runningAgents: ['Codex'],
    },
    {
      id: 'card-3',
      title: '任务 3',
      status: 'review',
      priority: 'medium',
      tags: ['cli'],
      checklist: '2/4',
      updatedAt: '2026-12-08T02:00:00.000Z',
      bodyPreview: 'x'.repeat(100),
      commentCount: 3,
    },
  ]);

  const all = await cmd('list', ['--limit', '10']);
  assert.equal(all.truncated, false);
  assert.equal(all.hint, undefined);
  assert.equal(all.cards.length, 4);

  await assert.rejects(() => cmd('list', ['--limit', '0']), /list --limit 必须是 1~200 之间的整数/);
  await assert.rejects(() => cmd('list', ['--limit', '201']), /list --limit 必须是 1~200 之间的整数/);
  await assert.rejects(() => cmd('list', ['--offset', '-1']), /list --offset 必须是非负整数/);
});

test('slate read and events return compact projections and format single-line JSON for non-TTY stdout', async t => {
  const fullCard = {
    id: 'card-1',
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: null,
    defaultAgentId: null,
    title: '精简读取测试',
    body: '完整正文',
    bodyPreview: '完整正文',
    status: 'doing',
    priority: 'high',
    color: 'blue',
    position: 3,
    tags: ['api'],
    checklist: [{ id: 'c1', text: '任务1', done: false, updatedBy: '我' }],
    outputs: [],
    attachments: [
      {
        id: 'att-1',
        projectId: 'proj-1',
        cardId: 'card-1',
        filename: 'doc.md',
        kind: 'file',
        mimeType: 'text/markdown',
        sizeBytes: 10,
        url: '/v1/attachments/att-1/content',
        localPath: '/tmp/doc.md',
        uploadedByKind: 'human',
        uploadedByName: '我',
        createdAt: '2026-12-08T10:00:00.000Z',
      },
    ],
    decisions: [
      {
        id: 'd1',
        agentName: 'Codex',
        question: '保留这个',
        context: null,
        options: [],
        status: 'pending',
        createdAt: '2026-12-08T10:00:00.000Z',
      },
      {
        id: 'd2',
        agentName: 'Codex',
        question: '历史已解决',
        context: null,
        options: [],
        status: 'resolved',
        createdAt: '2026-12-08T09:00:00.000Z',
      },
    ],
    participants: [
      {
        agentName: 'Codex',
        driver: 'codex',
        processing: true,
        workDir: '/tmp/w',
        branch: null,
        activityText: '执行中',
      },
    ],
    children: Array.from({ length: 21 }, (_, i) => ({
      id: `child-${i + 1}`,
      title: `子卡 ${i + 1}`,
      status: 'todo',
      priority: 'low',
      tags: [],
      checklistDone: 0,
      checklistTotal: 1,
      pendingDecisionCount: 0,
    })),
    events: [
      {
        id: 'ev-1',
        serverSeq: '10',
        projectId: 'proj-1',
        cardId: 'card-1',
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '评论内容', mentions: ['a1'], targetActorIds: ['a1'], routingReason: 'mention' },
        responses: [{ agentId: 'a1', agentName: 'Codex', status: 'responded' }],
        createdAt: '2026-12-08T10:00:00.000Z',
      },
    ],
    revisions: [{ id: 'rev-1', version: 1 }],
    revisionsOmitted: true,
    eventsTruncated: false,
    version: 5,
    updatedAt: '2026-12-08T10:00:00.000Z',
  };

  const cmd = createSlateCommand(
    async suffix => {
      if (suffix.startsWith('/events')) {
        return { events: fullCard.events, nextCursor: '10', hasMore: false };
      }
      return fullCard;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const readRes = await cmd('read', []);
  assert.equal('bodyPreview' in readRes, false);
  assert.equal('color' in readRes, false);
  assert.equal('revisions' in readRes, false);
  assert.equal(readRes.revisionsOmitted, true);
  assert.equal(readRes.decisions.length, 1);
  assert.equal(readRes.decisions[0].id, 'd1');
  assert.equal(readRes.children.length, 20);
  assert.equal(readRes.childrenTotal, 21);
  assert.equal(readRes.childrenTruncated, true);
  assert.equal('responses' in readRes.events[0], false);
  assert.equal('targetActorIds' in readRes.events[0].data, false);
  assert.equal('cardId' in readRes.events[0], false);
  assert.equal('url' in readRes.attachments[0], false);
  assert.equal('state' in readRes.participants[0], false);
  assert.equal(readRes.participants[0].processing, true);

  const readWithRev = await cmd('read', ['--with-revisions']);
  assert.deepEqual(readWithRev.revisions, [{ id: 'rev-1', version: 1 }]);

  const cardEvents = await cmd('events', ['0', '10']);
  assert.equal('cardId' in cardEvents.events[0], false);
  assert.equal('responses' in cardEvents.events[0], false);

  const projectCmd = createSlateCommand(async () => ({ events: fullCard.events, nextCursor: '10', hasMore: false }), {
    projectId: 'proj-1',
  });
  const projectEvents = await projectCmd('events', ['0', '10']);
  assert.equal(projectEvents.events[0].cardId, 'card-1');

  // Non-TTY stdout writes single-line compact JSON; TTY stdout keeps indented formatting
  const fixture = await setupRuntimeFixture(t);
  const fetcher = async () =>
    new Response(JSON.stringify({ ok: true, nested: { a: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const nonTtyOut = createBufferWriter();
  assert.equal(
    await main(fixture.configFile, ['read'], Readable.from([]), nonTtyOut, createBufferWriter(), fetcher),
    0,
  );
  assert.equal(nonTtyOut.output(), '{"ok":true,"nested":{"a":1}}\n');

  const ttyOut = Object.assign(createBufferWriter(), { isTTY: true });
  assert.equal(await main(fixture.configFile, ['read'], Readable.from([]), ttyOut, createBufferWriter(), fetcher), 0);
  assert.equal(ttyOut.output(), `${JSON.stringify({ ok: true, nested: { a: 1 } }, null, 2)}\n`);
});
