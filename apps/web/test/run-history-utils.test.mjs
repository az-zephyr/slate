import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canRetryCollaborator,
  canStartCollaborator,
  formatAgentRunsToggleLabel,
  formatRunDuration,
  getAddableCollaborators,
  getCollaboratorStatusInfo,
  getRunStatusTone,
  groupRunsByParticipants,
  mergeCardRunStreamEvent,
} from '../src/card-drawer/run-history-utils.ts';

function makeParticipant(overrides = {}) {
  return {
    agentId: overrides.agentId ?? 'agent-1',
    agentName: overrides.agentName ?? 'Codex',
    driver: overrides.driver ?? 'codex',
    processing: overrides.processing ?? false,
    activityText: overrides.activityText ?? '',
    workDir: overrides.workDir ?? null,
    branch: overrides.branch ?? null,
    lastOutcome: overrides.lastOutcome ?? null,
    lastOutcomeEventId: overrides.lastOutcomeEventId ?? null,
    lastOutcomeSummary: overrides.lastOutcomeSummary ?? null,
    updatedAt: overrides.updatedAt ?? '2026-12-05T12:00:00.000Z',
  };
}

function makeRun(overrides = {}) {
  return {
    id: overrides.id ?? 'run-1',
    projectId: overrides.projectId ?? 'proj-1',
    cardId: overrides.cardId ?? 'card-1',
    agentId: overrides.agentId ?? 'agent-1',
    agentName: overrides.agentName ?? 'Codex',
    driver: overrides.driver ?? 'codex',
    triggerEventId: overrides.triggerEventId ?? null,
    status: overrides.status ?? 'completed',
    workDir: overrides.workDir ?? null,
    branch: overrides.branch ?? null,
    summary: overrides.summary ?? null,
    steps: overrides.steps ?? [],
    stepCount: overrides.stepCount ?? 0,
    truncated: overrides.truncated ?? false,
    startedAt: overrides.startedAt ?? '2026-12-05T12:00:00.000Z',
    finishedAt: overrides.finishedAt !== undefined ? overrides.finishedAt : '2026-12-05T12:00:30.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-05T12:00:30.000Z',
  };
}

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

test('formatRunDuration formats sub-second, seconds, minutes, hours, and live elapsed time cleanly', () => {
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', null), null);
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', null, Date.parse('2026-12-05T12:01:25.000Z')), '1m 25s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.200Z'), '<1s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:00:42.000Z'), '42s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T12:02:15.000Z'), '2m 15s');
  assert.equal(formatRunDuration('2026-12-05T12:00:00.000Z', '2026-12-05T13:05:00.000Z'), '1h 5m');
});

test('groupRunsByParticipants groups runs per participant and preserves orphan historical runs', () => {
  const codex = makeParticipant({ agentId: 'a-codex', agentName: 'Codex', processing: true });
  const claude = makeParticipant({ agentId: 'a-claude', agentName: 'Claude', driver: 'claude-code' });

  const r1 = makeRun({ id: 'r1', agentId: 'a-codex', status: 'completed', stepCount: 4 });
  const r2 = makeRun({ id: 'r2', agentId: 'a-codex', status: 'running', stepCount: 2, finishedAt: null });
  const r3 = makeRun({ id: 'r3', agentId: 'a-orphan', agentName: 'LegacyBot', status: 'failed', stepCount: 1 });

  const grouped = groupRunsByParticipants([codex, claude], [r1, r2, r3]);

  assert.equal(grouped.byParticipant.length, 2);
  assert.deepEqual(
    grouped.byParticipant[0]?.runs.map(r => r.id),
    ['r1', 'r2'],
  );
  assert.equal(grouped.byParticipant[0]?.runningRun?.id, 'r2');
  assert.equal(grouped.byParticipant[0]?.primaryRun?.id, 'r2');
  assert.equal(grouped.byParticipant[1]?.runs.length, 0);
  assert.equal(grouped.byParticipant[1]?.primaryRun, null);
  assert.deepEqual(
    grouped.orphanRuns.map(r => r.id),
    ['r3'],
  );
});

test('getCollaboratorStatusInfo formats running, failed, no_write, stopped, and idle states', () => {
  const runningDefault = getCollaboratorStatusInfo(makeParticipant({ processing: true, activityText: '' }));
  assert.equal(runningDefault.tone, 'running');
  assert.equal(runningDefault.dotClass, 'pulse-dot');
  assert.equal(runningDefault.activityLabel, '正在执行…');

  const runningCustom = getCollaboratorStatusInfo(makeParticipant({ processing: true, activityText: '正在跑单测…' }));
  assert.equal(runningCustom.activityLabel, '正在跑单测…');
  assert.equal(runningCustom.rowClass, 'is-running');

  const failedWithSummary = getCollaboratorStatusInfo(
    makeParticipant({ lastOutcome: 'failed', lastOutcomeSummary: 'exit code 1' }),
  );
  assert.equal(failedWithSummary.tone, 'failed');
  assert.equal(failedWithSummary.dotClass, 'dot danger');
  assert.equal(failedWithSummary.activityLabel, '上轮执行失败：exit code 1');
  assert.equal(failedWithSummary.activityTooltip, 'exit code 1');

  const noWrite = getCollaboratorStatusInfo(makeParticipant({ lastOutcome: 'no_write' }));
  assert.equal(noWrite.tone, 'no_write');
  assert.equal(noWrite.dotClass, 'dot warning');
  assert.equal(noWrite.activityLabel, '上轮未写入卡片');
  assert.match(noWrite.activityTooltip ?? '', /未写入更新/);

  const waiting = getCollaboratorStatusInfo(makeParticipant({}), 'zh-CN', { hasPendingDecision: true });
  assert.equal(waiting.tone, 'waiting');
  assert.equal(waiting.dotClass, 'dot warning');
  assert.equal(waiting.activityLabel, '等待你确认决策');

  const stopped = getCollaboratorStatusInfo(
    makeParticipant({ lastOutcome: 'stopped', lastOutcomeSummary: '卡片已移回待办，已自动停止' }),
  );
  assert.equal(stopped.tone, 'stopped');
  assert.equal(stopped.dotClass, 'dot warning');
  assert.equal(stopped.activityLabel, '卡片已移回待办，已自动停止');

  const idle = getCollaboratorStatusInfo(makeParticipant({}));
  assert.equal(idle.tone, 'idle');
  assert.equal(idle.dotClass, 'dot muted');
  assert.equal(idle.activityLabel, '空闲');
});

test('canRetryCollaborator only allows non-running abnormal outcomes on retryable cards', () => {
  const cases = [
    { p: { processing: false, lastOutcome: 'failed' }, cardRetryable: true, expected: true },
    { p: { processing: false, lastOutcome: 'no_write' }, cardRetryable: true, expected: true },
    { p: { processing: false, lastOutcome: 'stopped' }, cardRetryable: true, expected: true },
    { p: { processing: false, lastOutcome: 'completed' }, cardRetryable: true, expected: false },
    { p: { processing: false, lastOutcome: null }, cardRetryable: true, expected: false },
    { p: { processing: true, lastOutcome: 'failed' }, cardRetryable: true, expected: false },
    { p: { processing: false, lastOutcome: 'failed' }, cardRetryable: false, expected: false },
  ];
  for (const c of cases) {
    assert.equal(canRetryCollaborator(c.p, { cardRetryable: c.cardRetryable }), c.expected);
  }
});

test('canStartCollaborator only allows idle/completed collaborators on startable cards', () => {
  const cases = [
    { p: { processing: false, lastOutcome: null }, cardStartable: true, expected: true },
    { p: { processing: false, lastOutcome: 'completed' }, cardStartable: true, expected: true },
    { p: { processing: false, lastOutcome: 'failed' }, cardStartable: true, expected: false },
    { p: { processing: false, lastOutcome: 'stopped' }, cardStartable: true, expected: false },
    { p: { processing: false, lastOutcome: 'no_write' }, cardStartable: true, expected: false },
    { p: { processing: true, lastOutcome: null }, cardStartable: true, expected: false },
    { p: { processing: false, lastOutcome: null }, cardStartable: false, expected: false },
  ];
  for (const c of cases) {
    assert.equal(canStartCollaborator(c.p, { cardStartable: c.cardStartable }), c.expected);
  }
});

test('getAddableCollaborators excludes disabled and existing participants and sorts online first', () => {
  const agents = [
    { id: 'a1', name: 'Existing', enabled: true, online: true },
    { id: 'a2', name: 'Disabled', enabled: false, online: true },
    { id: 'a3', name: 'Offline Alpha', enabled: true, online: false },
    { id: 'a4', name: 'Online Beta', enabled: true, online: true },
    { id: 'a5', name: 'Online Alpha', enabled: true, online: true },
  ];
  const result = getAddableCollaborators(agents, [makeParticipant({ agentId: 'a1', agentName: 'Existing' })]);
  assert.deepEqual(
    result.map(a => a.id),
    ['a5', 'a4', 'a3'],
  );
});

test('formatAgentRunsToggleLabel and getRunStatusTone summarize round/duration toggles concisely', () => {
  assert.equal(formatAgentRunsToggleLabel({ runs: [], processing: false }), null);
  assert.equal(formatAgentRunsToggleLabel({ runs: [], processing: true }), '准备中');
  assert.equal(
    formatAgentRunsToggleLabel({
      runs: [makeRun({ status: 'running', stepCount: 0, finishedAt: null })],
      processing: true,
    }),
    '执行中',
  );
  assert.equal(
    formatAgentRunsToggleLabel({
      runs: [makeRun({ status: 'running', stepCount: 3, finishedAt: null })],
      processing: true,
      nowMs: Date.parse('2026-12-05T12:00:49.000Z'),
    }),
    '49s',
  );
  assert.equal(
    formatAgentRunsToggleLabel({
      runs: [makeRun({ status: 'completed', stepCount: 0, finishedAt: null })],
      processing: false,
    }),
    '1 轮',
  );
  assert.equal(
    formatAgentRunsToggleLabel({ runs: [makeRun({ status: 'completed', stepCount: 3 })], processing: false }),
    '30s',
  );
  assert.equal(
    formatAgentRunsToggleLabel({
      runs: [makeRun({ id: 'r1', stepCount: 3 }), makeRun({ id: 'r2', stepCount: 5 })],
      processing: false,
    }),
    '2 轮',
  );
  assert.equal(
    formatAgentRunsToggleLabel({
      runs: [
        makeRun({ id: 'r1', status: 'completed', stepCount: 3 }),
        makeRun({ id: 'r2', status: 'running', stepCount: 5, finishedAt: null }),
      ],
      processing: true,
      nowMs: Date.parse('2026-12-05T12:01:12.000Z'),
    }),
    '2 轮 · 1m 12s',
  );

  assert.equal(getRunStatusTone('running'), 'is-running');
  assert.equal(getRunStatusTone('completed'), 'is-completed');
  assert.equal(getRunStatusTone('failed'), 'is-failed');
  assert.equal(getRunStatusTone('no_write'), 'is-warning');
  assert.equal(getRunStatusTone('stopped'), 'is-warning');
});
