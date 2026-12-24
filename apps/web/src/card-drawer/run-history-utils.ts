import {
  type AgentInfo,
  CARD_RUN_MAX_STEPS,
  type CardAgentRun,
  type CardParticipant,
  type CardRunStatus,
  type CardRunStepStreamEvent,
} from '@slate/contracts';

const MAX_DISPLAYED_RUNS = 20;

export interface CollaboratorRunGroup {
  participant: CardParticipant;
  runs: CardAgentRun[];
  runningRun: CardAgentRun | null;
  primaryRun: CardAgentRun | null;
}

export interface GroupedCardRuns {
  byParticipant: CollaboratorRunGroup[];
  orphanRuns: CardAgentRun[];
}

export interface CollaboratorStatusInfo {
  tone: 'running' | 'waiting' | 'failed' | 'no_write' | 'stopped' | 'idle';
  rowClass: string;
  dotClass: string;
  activityLabel: string;
  activityTooltip: string | undefined;
}

export function groupRunsByParticipants(
  participants: readonly CardParticipant[],
  runs: readonly CardAgentRun[],
): GroupedCardRuns {
  const participantIds = new Set(participants.map(p => p.agentId));
  const runsByAgent = new Map<string, CardAgentRun[]>();
  const orphanRuns: CardAgentRun[] = [];

  for (const run of runs) {
    if (!participantIds.has(run.agentId)) {
      orphanRuns.push(run);
      continue;
    }
    const list = runsByAgent.get(run.agentId);
    if (list) list.push(run);
    else runsByAgent.set(run.agentId, [run]);
  }

  const byParticipant = participants.map(participant => {
    const agentRuns = runsByAgent.get(participant.agentId) ?? [];
    const runningRun = agentRuns.find(r => r.status === 'running') ?? null;
    const primaryRun = runningRun ?? agentRuns[0] ?? null;
    return {
      participant,
      runs: agentRuns,
      runningRun,
      primaryRun,
    };
  });

  return { byParticipant, orphanRuns };
}

export function canRetryCollaborator(
  p: Pick<CardParticipant, 'processing' | 'lastOutcome'>,
  options: { cardRetryable: boolean },
): boolean {
  if (!options.cardRetryable || p.processing) return false;
  return p.lastOutcome === 'failed' || p.lastOutcome === 'no_write' || p.lastOutcome === 'stopped';
}

export function canStartCollaborator(
  p: Pick<CardParticipant, 'processing' | 'lastOutcome'>,
  options: { cardStartable: boolean },
): boolean {
  if (!options.cardStartable || p.processing) return false;
  return !canRetryCollaborator(p, { cardRetryable: true });
}

export function getAddableCollaborators(
  agents: readonly AgentInfo[],
  participants: readonly CardParticipant[],
): AgentInfo[] {
  const existingIds = new Set(participants.map(p => p.agentId));
  return agents
    .filter(a => a.enabled && !existingIds.has(a.id))
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export function getCollaboratorStatusInfo(
  p: CardParticipant,
  locale: 'zh-CN' | 'en' = 'zh-CN',
  options?: { hasPendingDecision?: boolean },
): CollaboratorStatusInfo {
  const isEn = locale === 'en';
  if (p.processing) {
    return {
      tone: 'running',
      rowClass: 'is-running',
      dotClass: 'pulse-dot',
      activityLabel: p.activityText || (isEn ? 'Running…' : '正在执行…'),
      activityTooltip: undefined,
    };
  }

  if (options?.hasPendingDecision) {
    return {
      tone: 'waiting',
      rowClass: '',
      dotClass: 'dot warning',
      activityLabel: isEn ? 'Waiting for your decision' : '等待你确认决策',
      activityTooltip: undefined,
    };
  }

  if (p.lastOutcome === 'failed') {
    return {
      tone: 'failed',
      rowClass: 'is-failed',
      dotClass: 'dot danger',
      activityLabel: p.lastOutcomeSummary
        ? isEn
          ? `Last run failed: ${p.lastOutcomeSummary}`
          : `上轮执行失败：${p.lastOutcomeSummary}`
        : isEn
          ? 'Last run failed'
          : '上轮执行失败',
      activityTooltip: p.lastOutcomeSummary || undefined,
    };
  }

  if (p.lastOutcome === 'no_write') {
    return {
      tone: 'no_write',
      rowClass: 'is-no-write',
      dotClass: 'dot warning',
      activityLabel: isEn ? 'No card updates in last run' : '上轮未写入卡片',
      activityTooltip:
        p.lastOutcomeSummary ||
        (isEn
          ? 'Run finished without card updates. @mention again to retry.'
          : '执行已结束但未写入更新，可重新 @ 重试'),
    };
  }

  if (p.lastOutcome === 'stopped') {
    return {
      tone: 'stopped',
      rowClass: '',
      dotClass: 'dot warning',
      activityLabel: p.lastOutcomeSummary || (isEn ? 'Stopped' : '已停止'),
      activityTooltip: p.lastOutcomeSummary || undefined,
    };
  }

  return {
    tone: 'idle',
    rowClass: '',
    dotClass: 'dot muted',
    activityLabel: isEn ? 'Idle' : '空闲',
    activityTooltip: undefined,
  };
}

export function formatAgentRunsToggleLabel(options: {
  runs: readonly CardAgentRun[];
  processing: boolean;
  locale?: 'zh-CN' | 'en';
  nowMs?: number;
}): string | null {
  const { runs, processing, locale = 'zh-CN', nowMs } = options;
  const isEn = locale === 'en';
  if (runs.length > 1) {
    const runningRun = runs.find(r => r.status === 'running');
    if (runningRun) {
      const elapsed = formatRunDuration(runningRun.startedAt, null, nowMs);
      if (elapsed) {
        return isEn ? `${runs.length} rounds · ${elapsed}` : `${runs.length} 轮 · ${elapsed}`;
      }
    }
    return isEn ? `${runs.length} rounds` : `${runs.length} 轮`;
  }
  if (runs.length === 1) {
    const single = runs[0]!;
    const duration = formatRunDuration(
      single.startedAt,
      single.finishedAt,
      single.status === 'running' ? nowMs : undefined,
    );
    if (duration) return duration;
    if (single.status === 'running') return isEn ? 'Running' : '执行中';
    return isEn ? '1 round' : '1 轮';
  }
  if (processing) {
    return isEn ? 'Preparing' : '准备中';
  }
  return null;
}

export function getRunStatusTone(status: CardRunStatus): 'is-running' | 'is-completed' | 'is-failed' | 'is-warning' {
  if (status === 'running') return 'is-running';
  if (status === 'completed') return 'is-completed';
  if (status === 'failed') return 'is-failed';
  return 'is-warning';
}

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

export function formatRunDuration(startedAt: string, finishedAt: string | null, nowMs?: number): string | null {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return null;
  if (finishedAt !== null) {
    const endMs = Date.parse(finishedAt);
    if (!Number.isFinite(endMs) || endMs < startMs) return null;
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
  if (nowMs === undefined || !Number.isFinite(nowMs)) return null;
  const totalSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatStepClock(isoStr: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
