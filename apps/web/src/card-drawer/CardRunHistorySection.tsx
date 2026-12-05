import type { CardAgentRun, CardRunStatus, CardRunStepKind, CardRunStepStreamEvent } from '@slate/contracts';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  GitBranch,
  MessageSquare,
  RotateCw,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listCardRuns } from '../api';
import { ActorMark } from '../BrandMarks';
import { formatRunDuration, formatStepClock, mergeCardRunStreamEvent } from './run-history-utils';
import { formatEventTime } from './utils';

const RUN_STATUS_LABELS: Record<CardRunStatus, string> = {
  running: '执行中',
  completed: '已完成',
  no_write: '未写入',
  failed: '执行失败',
  stopped: '已停止',
};

function renderStepIcon(kind: CardRunStepKind) {
  switch (kind) {
    case 'slate':
      return <Sparkles size={12} aria-hidden="true" />;
    case 'command':
      return <Terminal size={12} aria-hidden="true" />;
    case 'tool':
      return <Wrench size={12} aria-hidden="true" />;
    case 'message':
      return <MessageSquare size={12} aria-hidden="true" />;
    default:
      return <Activity size={12} aria-hidden="true" />;
  }
}

interface CardRunHistorySectionProps {
  cardId: string;
  hasRunningParticipant: boolean;
  participantCount: number;
  subscribeRunSteps: (listener: (event: CardRunStepStreamEvent) => void) => () => void;
}

export function CardRunHistorySection({
  cardId,
  hasRunningParticipant,
  participantCount,
  subscribeRunSteps,
}: CardRunHistorySectionProps) {
  const [runs, setRuns] = useState<CardAgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [openRunIds, setOpenRunIds] = useState<Record<string, boolean>>({});
  const autoOpenedRunRef = useRef<string | null>(null);
  const activeStepListRef = useRef<HTMLOListElement | null>(null);

  const loadRuns = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      try {
        const res = await listCardRuns(cardId, 15, signal);
        if (!signal?.aborted) {
          setRuns(res.runs);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : '加载执行记录失败');
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [cardId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadRuns(controller.signal);
    return () => controller.abort();
  }, [loadRuns]);

  useEffect(() => {
    return subscribeRunSteps(event => {
      if (event.cardId !== cardId) return;
      setRuns(prev => mergeCardRunStreamEvent(prev, event));
    });
  }, [cardId, subscribeRunSteps]);

  const runningRun = useMemo(() => runs.find(r => r.status === 'running') ?? null, [runs]);
  const primaryRun = runningRun ?? runs[0] ?? null;
  const primaryStepCount = primaryRun?.stepCount ?? 0;

  // Auto-open the active or latest run the first time the user expands the panel.
  useEffect(() => {
    if (!expanded || !primaryRun) return;
    if (autoOpenedRunRef.current === primaryRun.id) return;
    autoOpenedRunRef.current = primaryRun.id;
    setOpenRunIds(prev => (Object.keys(prev).length === 0 ? { [primaryRun.id]: true } : prev));
  }, [expanded, primaryRun]);

  // Keep live step list scrolled to the newest step when the active run is expanded.
  useEffect(() => {
    if (!expanded || !runningRun || !openRunIds[runningRun.id] || primaryStepCount === 0) return;
    const el = activeStepListRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [expanded, runningRun, openRunIds, primaryStepCount]);

  if (!loading && !error && runs.length === 0 && !hasRunningParticipant && participantCount === 0) {
    return null;
  }

  // Hide empty section on untouched cards once initial fetch finishes.
  if (!loading && !error && runs.length === 0 && !hasRunningParticipant) {
    return null;
  }

  const latestStep = primaryRun?.steps.at(-1) ?? null;
  const collapsedSummary = runningRun
    ? latestStep
      ? latestStep.detail
        ? `${latestStep.title} · ${latestStep.detail}`
        : latestStep.title
      : `${runningRun.agentName} 正在执行…`
    : primaryRun
      ? [
          primaryRun.agentName,
          RUN_STATUS_LABELS[primaryRun.status],
          `${primaryRun.stepCount} 步`,
          formatRunDuration(primaryRun.startedAt, primaryRun.finishedAt),
        ]
          .filter(Boolean)
          .join(' · ')
      : hasRunningParticipant
        ? '等待上报执行步骤…'
        : '';

  const toggleRun = (runId: string) => {
    setOpenRunIds(prev => ({ ...prev, [runId]: !prev[runId] }));
  };

  return (
    <div className={`run-history-box${runningRun ? ' is-running' : ''}`}>
      <button
        type="button"
        className="run-history-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
      >
        <span className="run-history-toggle-left">
          {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <Activity size={13} aria-hidden="true" />
          <span className="run-history-title">执行过程</span>
          {runningRun ? (
            <span className="run-history-badge is-running">
              <span className="pulse-dot" />
              进行中 · {runningRun.stepCount} 步
            </span>
          ) : runs.length > 0 ? (
            <span className="run-history-badge">{runs.length} 轮记录</span>
          ) : hasRunningParticipant ? (
            <span className="run-history-badge is-running">
              <span className="pulse-dot" />
              准备中
            </span>
          ) : null}
        </span>
        {!expanded && collapsedSummary && (
          <span className="run-history-preview" title={collapsedSummary}>
            {collapsedSummary}
          </span>
        )}
      </button>

      {expanded && (
        <div className="run-history-body">
          {loading && runs.length === 0 ? (
            <div className="run-history-state">正在加载执行记录…</div>
          ) : error && runs.length === 0 ? (
            <div className="run-history-state is-error" role="alert">
              <span>{error}</span>
              <button type="button" className="btn ghost xs" onClick={() => void loadRuns()}>
                <RotateCw size={12} aria-hidden="true" /> 重试
              </button>
            </div>
          ) : runs.length === 0 ? (
            <div className="run-history-state">等待 Agent 上报执行步骤…</div>
          ) : (
            <div className="run-card-list">
              {runs.map(run => {
                const isOpen = Boolean(openRunIds[run.id]);
                const duration = formatRunDuration(run.startedAt, run.finishedAt);
                const statusClass =
                  run.status === 'running'
                    ? 'is-running'
                    : run.status === 'completed'
                      ? 'is-completed'
                      : run.status === 'failed'
                        ? 'is-failed'
                        : 'is-warning';

                return (
                  <div key={run.id} className={`run-card-item ${statusClass}`}>
                    <button
                      type="button"
                      className="run-card-head"
                      aria-expanded={isOpen}
                      onClick={() => toggleRun(run.id)}
                    >
                      <span className="run-card-head-left">
                        {isOpen ? (
                          <ChevronDown size={13} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={13} aria-hidden="true" />
                        )}
                        <ActorMark variant={run.driver} size="sm" />
                        <strong className="run-card-agent">{run.agentName}</strong>
                        <span className={`run-status-pill ${statusClass}`}>
                          {run.status === 'running' && <span className="pulse-dot" />}
                          {RUN_STATUS_LABELS[run.status]}
                        </span>
                      </span>
                      <span className="run-card-head-right">
                        <span className="run-meta-item">{run.stepCount} 步</span>
                        {duration && <span className="run-meta-item">{duration}</span>}
                        <span className="run-meta-item">{formatEventTime(run.startedAt)}</span>
                      </span>
                    </button>

                    {isOpen && (
                      <div className="run-card-content">
                        {(run.branch || run.summary || run.truncated) && (
                          <div className="run-card-meta-bar">
                            {run.branch && (
                              <span className="branch-chip" title={run.workDir ?? run.branch}>
                                <GitBranch size={11} aria-hidden="true" /> {run.branch}
                              </span>
                            )}
                            {run.summary && (
                              <span className={`run-summary-note ${statusClass}`} title={run.summary}>
                                {run.summary}
                              </span>
                            )}
                            {run.truncated && (
                              <span className="run-truncated-note">
                                已保留最近 {run.steps.length} 步（本轮共 {run.stepCount} 步）
                              </span>
                            )}
                          </div>
                        )}

                        {run.steps.length === 0 ? (
                          <div className="run-step-empty">
                            {run.status === 'running' ? '正在初始化执行环境…' : '本轮未记录细分步骤'}
                          </div>
                        ) : (
                          <ol ref={run.status === 'running' ? activeStepListRef : undefined} className="run-step-list">
                            {run.steps.map(step => (
                              <li key={step.seq} className={`run-step-item kind-${step.kind}`}>
                                <span className={`run-step-icon kind-${step.kind}`}>{renderStepIcon(step.kind)}</span>
                                <div className="run-step-main">
                                  <div className="run-step-row">
                                    <span className="run-step-title">{step.title}</span>
                                    <span className="run-step-time">{formatStepClock(step.at)}</span>
                                  </div>
                                  {step.detail && (
                                    <div
                                      className={`run-step-detail${step.kind === 'command' || step.kind === 'slate' || step.kind === 'tool' ? ' is-mono' : ''}`}
                                      title={step.detail}
                                    >
                                      {step.detail}
                                    </div>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
