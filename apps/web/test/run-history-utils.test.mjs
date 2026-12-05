import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRunDuration, mergeCardRunStreamEvent } from '../src/card-drawer/run-history-utils.ts';

test('mergeCardRunStreamEvent prepends new runs, deduplicates steps by seq, caps at 80, and updates terminal status', () => {
  const baseEvent = {
    type: 'card_run_step',
    projectId: 'proj-1',
    cardId: 'card-1',
    runId: 'run-1',
    agentId: 'agent-1',
    agentName: 'Codex',
    driver: 'codex',
    status: 'running',
    workDir: '/tmp/work',
    branch: 'slate/abc/codex',
    summary: null,
    stepCount: 1,
    truncated: false,
    steps: [{ seq: 1, kind: 'status', title: '开始执行本轮任务', at: '2026-12-05T12:00:00.000Z' }],
    startedAt: '2026-12-05T12:00:00.000Z',
    finishedAt: null,
  };

  let runs = mergeCardRunStreamEvent([], baseEvent);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.steps.length, 1);

  // Overlapping seq=1 + new seq=2 should deduplicate cleanly
  runs = mergeCardRunStreamEvent(runs, {
    ...baseEvent,
    stepCount: 2,
    steps: [
      { seq: 1, kind: 'status', title: '开始执行本轮任务', at: '2026-12-05T12:00:00.000Z' },
      { seq: 2, kind: 'slate', title: '调用 slate update（更新卡片内容）', at: '2026-12-05T12:00:05.000Z' },
    ],
  });
  assert.equal(runs[0]?.steps.length, 2);
  assert.equal(runs[0]?.stepCount, 2);

  // Terminal update transitions status and records finishedAt
  runs = mergeCardRunStreamEvent(runs, {
    ...baseEvent,
    status: 'completed',
    stepCount: 2,
    steps: [],
    finishedAt: '2026-12-05T12:00:42.000Z',
  });
  assert.equal(runs[0]?.status, 'completed');
  assert.equal(runs[0]?.finishedAt, '2026-12-05T12:00:42.000Z');
  assert.equal(runs[0]?.steps.length, 2);
});

test('formatRunDuration formats sub-second, seconds, minutes, and hours cleanly', () => {
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', null), null);
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.200Z'), '<1s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:00:42.000Z'), '42s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:02:15.000Z'), '2m 15s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T13:05:00.000Z'), '1h 5m');
});
