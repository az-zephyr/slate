import {
  type CardAgentRun,
  type CardParticipant,
  type CardRunStatus,
  type CardRunStepKind,
  type CardRunStepStreamEvent,
  driverLabels,
} from '@slate/contracts';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  GitBranch,
  History,
  MessageSquare,
  RotateCw,
  Sparkles,
  StopCircle,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listCardRuns } from '../api';
import { ActorMark, shouldShowDriverBadge } from '../BrandMarks';
import {
  formatAgentRunsToggleLabel,
  formatRunDuration,
  formatStepClock,
  getCollaboratorStatusInfo,
  getRunStatusTone,
  groupRunsByParticipants,
  mergeCardRunStreamEvent,
} from './run-history-utils';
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

function RunStepList({ run }: { run: CardAgentRun }) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const didInitialScrollRef = useRef(false);
  const stepCount = run.stepCount;
  const loadedStepsLength = run.steps.length;

  useEffect(() => {
    if (run.status !== 'running' || (stepCount === 0 && loadedStepsLength === 0)) return;
    const el = listRef.current;
    if (!el) return;
    if (!didInitialScrollRef.current) {
      didInitialScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [run.status, stepCount, loadedStepsLength]);

  if (run.steps.length === 0) {
    return (
      <div className="run-step-empty">{run.status === 'running' ? '正在初始化执行环境…' : '本轮未记录细分步骤'}</div>
    );
  }

  return (
    <ol ref={listRef} className="run-step-list">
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
  );
}

interface RunRoundCardProps {
  run: CardAgentRun;
  isOpen: boolean;
  showAgentIdentity: boolean;
  parentBranch: string | null;
  onToggle: (runId: string) => void;
}

function RunRoundCard({ run, isOpen, showAgentIdentity, parentBranch, onToggle }: RunRoundCardProps) {
  const duration = formatRunDuration(run.startedAt, run.finishedAt);
  const statusClass = getRunStatusTone(run.status);
  const showBranchChip = Boolean(run.branch && (showAgentIdentity || run.branch !== parentBranch));

  return (
    <div className={`run-card-item ${statusClass}`}>
      <button type="button" className="run-card-head" aria-expanded={isOpen} onClick={() => onToggle(run.id)}>
        <span className="run-card-head-left">
          {isOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
          {showAgentIdentity && (
            <>
              <ActorMark variant={run.driver} size="sm" />
              <strong className="run-card-agent">{run.agentName}</strong>
            </>
          )}
          <span className={`run-status-pill ${statusClass}`}>
            {run.status === 'running' && <span className="pulse-dot" />}
            {RUN_STATUS_LABELS[run.status]}
          </span>
          {!isOpen && run.summary && (
            <span className="run-head-summary" title={run.summary}>
              {run.summary}
            </span>
          )}
        </span>
        <span className="run-card-head-right">
          <span className="run-meta-item">{run.stepCount} 步</span>
          {duration && <span className="run-meta-item">{duration}</span>}
          <span className="run-meta-item">{formatEventTime(run.startedAt)}</span>
        </span>
      </button>

      {isOpen && (
        <div className="run-card-content">
          {(showBranchChip || run.summary || run.truncated) && (
            <div className="run-card-meta-bar">
              {showBranchChip && run.branch && (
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
          <RunStepList run={run} />
        </div>
      )}
    </div>
  );
}

interface CardCollaboratorsSectionProps {
  cardId: string;
  participants: CardParticipant[];
  pending: boolean;
  subscribeRunSteps: (listener: (event: CardRunStepStreamEvent) => void) => () => void;
  onStopAgent: (agentId: string) => Promise<void>;
}

export function CardCollaboratorsSection({
  cardId,
  participants,
  pending,
  subscribeRunSteps,
  onStopAgent,
}: CardCollaboratorsSectionProps) {
  const [runs, setRuns] = useState<CardAgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasRetried, setHasRetried] = useState(false);
  const [expandedAgentIds, setExpandedAgentIds] = useState<Record<string, boolean>>({});
  const [orphanExpanded, setOrphanExpanded] = useState(false);
  const [openRunIds, setOpenRunIds] = useState<Record<string, boolean>>({});

  const autoOpenedByGroupRef = useRef<Record<string, string>>({});
  const activeAbortRef = useRef<AbortController | null>(null);

  const loadRuns = useCallback(
    async (isRetry = false) => {
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      if (isRetry) setHasRetried(true);
      setLoading(true);
      setError('');
      try {
        const res = await listCardRuns(cardId, 15, controller.signal);
        if (!controller.signal.aborted) {
          setRuns(res.runs);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : '加载执行记录失败');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [cardId],
  );

  useEffect(() => {
    void loadRuns(false);
    return () => activeAbortRef.current?.abort();
  }, [loadRuns]);

  useEffect(() => {
    return subscribeRunSteps(event => {
      if (event.cardId !== cardId) return;
      setRuns(prev => mergeCardRunStreamEvent(prev, event));
    });
  }, [cardId, subscribeRunSteps]);

  const { byParticipant, orphanRuns } = useMemo(
    () => groupRunsByParticipants(participants, runs),
    [participants, runs],
  );

  const orphanPrimaryRun = useMemo(
    () => orphanRuns.find(r => r.status === 'running') ?? orphanRuns[0] ?? null,
    [orphanRuns],
  );

  // Auto-open the active/latest round the first time an agent's multi-round panel (or orphan list) expands.
  useEffect(() => {
    const toOpen: string[] = [];
    for (const group of byParticipant) {
      const agentId = group.participant.agentId;
      if (!expandedAgentIds[agentId] || group.runs.length <= 1 || !group.primaryRun) continue;
      if (autoOpenedByGroupRef.current[agentId] !== group.primaryRun.id) {
        autoOpenedByGroupRef.current[agentId] = group.primaryRun.id;
        toOpen.push(group.primaryRun.id);
      }
    }
    if (orphanExpanded && orphanPrimaryRun && autoOpenedByGroupRef.current.__orphan !== orphanPrimaryRun.id) {
      autoOpenedByGroupRef.current.__orphan = orphanPrimaryRun.id;
      toOpen.push(orphanPrimaryRun.id);
    }
    if (toOpen.length > 0) {
      setOpenRunIds(prev => {
        let changed = false;
        const next = { ...prev };
        for (const id of toOpen) {
          if (!next[id]) {
            next[id] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [byParticipant, expandedAgentIds, orphanExpanded, orphanPrimaryRun]);

  // Completely hide on cards with zero participants and zero historical runs (avoid empty flash during initial load).
  if (participants.length === 0 && runs.length === 0 && !error && !hasRetried) {
    return null;
  }

  const toggleAgentExpanded = (agentId: string) => {
    setExpandedAgentIds(prev => ({ ...prev, [agentId]: !prev[agentId] }));
  };

  const toggleRun = (runId: string) => {
    setOpenRunIds(prev => ({ ...prev, [runId]: !prev[runId] }));
  };

  const hasExpandedEmptyParticipant = byParticipant.some(
    g =>
      expandedAgentIds[g.participant.agentId] &&
      g.runs.length === 0 &&
      Boolean(formatAgentRunsToggleLabel({ runs: g.runs, processing: g.participant.processing })),
  );
  const showSectionLevelStatus =
    runs.length === 0 && !hasExpandedEmptyParticipant && (Boolean(error) || (hasRetried && loading));

  return (
    <section className="clean-section collaborators-section" aria-label="协作者与执行过程">
      {participants.length > 0 && (
        <div className="section-row">
          <h3>协作者 ({participants.length})</h3>
        </div>
      )}

      {(byParticipant.length > 0 || orphanRuns.length > 0) && (
        <div className="participant-list">
          {byParticipant.map(({ participant: p, runs: agentRuns, runningRun, primaryRun }) => {
            const status = getCollaboratorStatusInfo(p);
            const branch = p.branch ?? primaryRun?.branch ?? null;
            const workDir = p.workDir ?? primaryRun?.workDir ?? null;
            const toggleLabel = formatAgentRunsToggleLabel({ runs: agentRuns, processing: p.processing });
            const isExpanded = Boolean(expandedAgentIds[p.agentId]);
            const singleRun = agentRuns.length === 1 ? agentRuns[0]! : null;

            return (
              <div key={p.agentId} className={`participant-item ${status.rowClass}`}>
                <div className="participant-row">
                  <div className="participant-left">
                    <span className={status.dotClass} />
                    <ActorMark variant={p.driver} size="sm" />
                    <strong className="participant-name">{p.agentName}</strong>
                    {shouldShowDriverBadge(p.agentName, p.driver) && (
                      <span className="driver-badge xs">{driverLabels[p.driver]}</span>
                    )}
                    <span
                      className={`participant-activity${status.tone === 'failed' ? ' is-failed' : status.tone === 'no_write' ? ' is-no-write' : ''}${status.activityTooltip ? ' has-tooltip' : ''}`}
                      {...(status.activityTooltip ? { 'data-tooltip': status.activityTooltip } : {})}
                    >
                      {status.activityLabel}
                    </span>
                  </div>
                  <div className="participant-right">
                    {branch && (
                      <span className="branch-chip has-tooltip" data-tooltip={workDir ?? branch}>
                        <GitBranch size={11} aria-hidden="true" /> {branch}
                      </span>
                    )}
                    {p.processing && (
                      <button
                        type="button"
                        className="btn ghost xs danger has-tooltip tooltip-right"
                        data-tooltip="中止该 Agent 本轮执行"
                        disabled={pending}
                        onClick={() => void onStopAgent(p.agentId)}
                      >
                        <StopCircle size={12} /> 停止
                      </button>
                    )}
                    {toggleLabel && (
                      <button
                        type="button"
                        className={`participant-steps-toggle${runningRun ? ' is-running' : ''}${isExpanded ? ' is-open' : ''}`}
                        aria-expanded={isExpanded}
                        aria-label={`${p.agentName} 执行过程（${toggleLabel}）`}
                        onClick={() => toggleAgentExpanded(p.agentId)}
                      >
                        <span>{toggleLabel}</span>
                        {isExpanded ? (
                          <ChevronDown size={13} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={13} aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {isExpanded && toggleLabel && (
                  <div className="participant-runs-panel">
                    {loading && agentRuns.length === 0 ? (
                      <div className="run-history-state">正在加载执行记录…</div>
                    ) : error && agentRuns.length === 0 ? (
                      <div className="run-history-state is-error" role="alert">
                        <span>{error}</span>
                        <button type="button" className="btn ghost xs" onClick={() => void loadRuns(true)}>
                          <RotateCw size={12} aria-hidden="true" /> 重试
                        </button>
                      </div>
                    ) : agentRuns.length === 0 ? (
                      <div className="run-history-state">
                        {p.processing ? '等待 Agent 上报执行步骤…' : '暂无执行步骤记录'}
                      </div>
                    ) : singleRun ? (
                      (() => {
                        const singleTone = getRunStatusTone(singleRun.status);
                        const singleDuration = formatRunDuration(singleRun.startedAt, singleRun.finishedAt);
                        const showRunBranch = Boolean(singleRun.branch && singleRun.branch !== p.branch);
                        return (
                          <>
                            <div className="run-single-meta">
                              <span className={`run-status-pill ${singleTone}`}>
                                {singleRun.status === 'running' && <span className="pulse-dot" />}
                                {RUN_STATUS_LABELS[singleRun.status]}
                              </span>
                              {showRunBranch && singleRun.branch && (
                                <span className="branch-chip" title={singleRun.workDir ?? singleRun.branch}>
                                  <GitBranch size={11} aria-hidden="true" /> {singleRun.branch}
                                </span>
                              )}
                              {singleRun.summary && (
                                <span className={`run-summary-note ${singleTone}`} title={singleRun.summary}>
                                  {singleRun.summary}
                                </span>
                              )}
                              {singleRun.truncated && (
                                <span className="run-truncated-note">
                                  已保留最近 {singleRun.steps.length} 步（共 {singleRun.stepCount} 步）
                                </span>
                              )}
                              <span className="run-single-meta-right">
                                <span>{singleRun.stepCount} 步</span>
                                {singleDuration && <span>{singleDuration}</span>}
                                <span>{formatEventTime(singleRun.startedAt)}</span>
                              </span>
                            </div>
                            <RunStepList run={singleRun} />
                          </>
                        );
                      })()
                    ) : (
                      <div className="run-card-list">
                        {agentRuns.map(run => (
                          <RunRoundCard
                            key={run.id}
                            run={run}
                            isOpen={Boolean(openRunIds[run.id])}
                            showAgentIdentity={false}
                            parentBranch={p.branch}
                            onToggle={toggleRun}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {orphanRuns.length > 0 && (
            <div className="participant-item is-orphan">
              <div className="participant-row">
                <div className="participant-left">
                  <History size={13} className="muted" aria-hidden="true" />
                  <strong className="participant-name">其他历史记录</strong>
                  <span className="participant-activity">未在当前协作者列表中的执行轮次</span>
                </div>
                <div className="participant-right">
                  <button
                    type="button"
                    className={`participant-steps-toggle${orphanExpanded ? ' is-open' : ''}`}
                    aria-expanded={orphanExpanded}
                    aria-label={`其他历史记录（${orphanRuns.length} 轮）`}
                    onClick={() => setOrphanExpanded(v => !v)}
                  >
                    <span>{orphanRuns.length} 轮</span>
                    {orphanExpanded ? (
                      <ChevronDown size={13} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={13} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {orphanExpanded && (
                <div className="participant-runs-panel">
                  <div className="run-card-list">
                    {orphanRuns.map(run => (
                      <RunRoundCard
                        key={run.id}
                        run={run}
                        isOpen={Boolean(openRunIds[run.id])}
                        showAgentIdentity
                        parentBranch={null}
                        onToggle={toggleRun}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showSectionLevelStatus &&
        (error ? (
          <div className="run-history-state is-error" role="alert">
            <span>{error}</span>
            <button type="button" className="btn ghost xs" onClick={() => void loadRuns(true)}>
              <RotateCw size={12} aria-hidden="true" /> 重试
            </button>
          </div>
        ) : (
          <div className="run-history-state">正在加载执行记录…</div>
        ))}
    </section>
  );
}
