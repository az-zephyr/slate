import { CARD_RUN_MAX_STEPS, type CardAgentRun, type CardRunStepStreamEvent } from '@slate/contracts';

const MAX_DISPLAYED_RUNS = 20;

export function mergeCardRunStreamEvent(runs: CardAgentRun[], event: CardRunStepStreamEvent): CardAgentRun[] {
  const existingIdx = runs.findIndex(r => r.id === event.runId);
  if (existingIdx >= 0) {
    const existing = runs[existingIdx]!;
    const seenSeqs = new Set(existing.steps.map(s => s.seq));
    const additions = event.steps.filter(s => !seenSeqs.has(s.seq));
    const mergedSteps = additions.length > 0 ? [...existing.steps, ...additions] : existing.steps;
    const boundedSteps = mergedSteps.length > CARD_RUN_MAX_STEPS ? mergedSteps.slice(-CARD_RUN_MAX_STEPS) : mergedSteps;
    const updated: CardAgentRun = {
      ...existing,
      status: event.status,
      workDir: event.workDir ?? existing.workDir,
      branch: event.branch ?? existing.branch,
      summary: event.summary !== undefined ? event.summary : existing.summary,
      steps: boundedSteps,
      stepCount: Math.max(existing.stepCount, event.stepCount),
      truncated: event.truncated || Math.max(existing.stepCount, event.stepCount) > boundedSteps.length,
      finishedAt: event.finishedAt ?? existing.finishedAt,
      updatedAt: event.finishedAt ?? additions.at(-1)?.at ?? new Date().toISOString(),
    };
    const next = [...runs];
    next[existingIdx] = updated;
    return next;
  }

  const created: CardAgentRun = {
    id: event.runId,
    projectId: event.projectId,
    cardId: event.cardId,
    agentId: event.agentId,
    agentName: event.agentName,
    driver: event.driver,
    triggerEventId: null,
    status: event.status,
    workDir: event.workDir,
    branch: event.branch,
    summary: event.summary,
    steps: event.steps.slice(-CARD_RUN_MAX_STEPS),
    stepCount: event.stepCount,
    truncated: event.truncated,
    startedAt: event.startedAt,
    finishedAt: event.finishedAt,
    updatedAt: event.finishedAt ?? event.steps.at(-1)?.at ?? event.startedAt,
  };
  return [created, ...runs].slice(0, MAX_DISPLAYED_RUNS);
}

export function formatRunDuration(startedAt: string, finishedAt: string | null): string | null {
  if (!finishedAt) return null;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(finishedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  const totalSec = Math.round((endMs - startMs) / 1000);
  if (totalSec < 1) return '<1s';
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatStepClock(isoStr: string): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
