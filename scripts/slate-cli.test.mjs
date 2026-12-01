import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlateCommand } from './slate-cli.mjs';

test('slate CLI supports full card editing and status commands', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async (suffix, opts = {}) => {
      calls.push({ suffix, method: opts.method ?? 'GET', body: opts.body });
      return { ok: true };
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  await cmd('list', ['--status', 'doing']);
  await cmd('read', []);
  await cmd('create', [], { title: '子任务', parentId: 'card-1' });
  await cmd('update', [], { body: '新正文', tags: ['前端'] });
  await cmd('status', ['review'], { note: '已完成' });
  await cmd('comment', [], { text: '补充说明' });
  await cmd('output', [], { label: '页面组件', path: 'src/App.tsx' });
  await cmd('ask', [], { question: '选哪个方案？', options: ['页内弹窗', '跳转页面'] });

  assert.equal(calls[0].suffix, '/cards?projectId=proj-1&status=doing');
  assert.equal(calls[1].suffix, '/cards/card-1');
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].body.projectId, 'proj-1');
  assert.equal(calls[3].method, 'PATCH');
  assert.equal(calls[3].body.body, '新正文');
  assert.equal(calls[4].suffix, '/cards/card-1/status');
  assert.equal(calls[4].body.status, 'review');
  assert.equal(calls[5].suffix, '/cards/card-1/comments');
  assert.equal(calls[6].suffix, '/cards/card-1/outputs');
  assert.equal(calls[7].suffix, '/cards/card-1/decisions');
  assert.equal(calls[7].body.options[0].label, '页内弹窗');
  assert.equal(calls[7].body.options[0].recommended, true);

  await assert.rejects(() => cmd('status', ['done']), /todo\|doing\|review/);
});
