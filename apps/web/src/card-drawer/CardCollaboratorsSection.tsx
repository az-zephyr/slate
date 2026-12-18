import {
  type AgentInfo,
  type CardAgentRun,
  type CardDecision,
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
import { useI18n } from '../i18n';
import {
  canRetryCollaborator,
  formatAgentRunsToggleLabel,
  formatRunDuration,
  formatStepClock,
  getCollaboratorStatusInfo,
  getRunStatusTone,
  groupRunsByParticipants,
  mergeCardRunStreamEvent,
} from './run-history-utils';
import { formatEventTime } from './utils';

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

function renderStepTitle(title: string) {
  const toolPrefix = title.startsWith('调用工具：') ? '调用工具' : title.startsWith('Tool: ') ? 'Tool' : null;
  if (!toolPrefix) return title;
  const toolName = title.slice(toolPrefix.length + (toolPrefix === 'Tool' ? 2 : 1)).trim();
  if (!toolName) return title;
  return (
    <>
      <span className="run-step-title-prefix">{toolPrefix}</span>
      <code className="run-step-code">{toolName}</code>
    </>
  );
}

function RunStepList({ run }: { run: CardAgentRun }) {
  const { locale, t } = useI18n();
  const listRef = useRef<HTMLOListElement | null>(null);
  const didInitialScrollRef = useRef(false);
  const stepCount = run.stepCount;
  const loadedStepsLength = run.steps.length;
  const isRunning = run.status === 'running';

  useEffect(() => {
    if (!isRunning || (stepCount === 0 && loadedStepsLength === 0)) return;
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
  }, [isRunning, stepCount, loadedStepsLength]);

  if (run.steps.length === 0) {
    return (
      <div className={`run-step-empty${isRunning ? ' is-running' : ''}`}>
        {isRunning && <span className="pulse-dot" />}
        <span>{isRunning ? t('card.runs.initializing') : t('card.runs.noSteps')}</span>
      </div>
    );
  }

  return (
    <ol ref={listRef} className="run-step-list">
      {run.steps.map((step, index) => {
        const isLatestActive = isRunning && index === run.steps.length - 1;
        return (
          <li key={step.seq} className={`run-step-item kind-${step.kind}${isLatestActive ? ' is-latest' : ''}`}>
            <span className={`run-step-icon kind-${step.kind}${isLatestActive ? ' is-latest' : ''}`}>
              {renderStepIcon(step.kind)}
            </span>
            <div className="run-step-main">
              <div className="run-step-row">
                <span className="run-step-title">{renderStepTitle(step.title)}</span>
                <span className="run-step-time">{formatStepClock(step.at, locale)}</span>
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
        );
      })}
    </ol>
  );
}

interface RunRoundCardProps {
  run: CardAgentRun;
  isOpen: boolean;
  showAgentIdentity: boolean;
  parentBranch: string | null;
  nowMs: number;
  onToggle: (runId: string) => void;
}

function RunRoundCard({ run, isOpen, showAgentIdentity, parentBranch, nowMs, onToggle }: RunRoundCardProps) {
  const { locale, t } = useI18n();
  const duration = formatRunDuration(run.startedAt, run.finishedAt, run.status === 'running' ? nowMs : undefined);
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
            {t(`card.runs.status.${run.status as CardRunStatus}`)}
          </span>
          {!isOpen && run.summary && (
            <span className="run-head-summary" title={run.summary}>
              {run.summary}
            </span>
          )}
        </span>
        <span className="run-card-head-right">
          {duration && <span className="run-meta-item">{duration}</span>}
          <span className="run-meta-item">{formatEventTime(run.startedAt, locale)}</span>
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
                  {t('card.runs.truncatedRound', { kept: run.steps.length, total: run.stepCount })}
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
  agents: AgentInfo[];
  participants: CardParticipant[];
  decisions?: CardDecision[];
  canRetry: boolean;
  pending: boolean;
  subscribeRunSteps: (listener: (event: CardRunStepStreamEvent) => void) => () => void;
  onStopAgent: (agentId: string) => Promise<void>;
  onRetryAgent: (agentId: string) => Promise<void>;
}

export function CardCollaboratorsSection({
  cardId,
  agents,
  participants,
  decisions = [],
  canRetry,
  pending,
  subscribeRunSteps,
  onStopAgent,
  onRetryAgent,
}: CardCollaboratorsSectionProps) {
  const { locale, t } = useI18n();
  const [runs, setRuns] = useState<CardAgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasRetried, setHasRetried] = useState(false);
  const [expandedAgentIds, setExpandedAgentIds] = useState<Record<string, boolean>>({});
  const [orphanExpanded, setOrphanExpanded] = useState(false);
  const [openRunIds, setOpenRunIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const autoOpenedByGroupRef = useRef<Record<string, string>>({});
  const activeAbortRef = useRef<AbortController | null>(null);

  const hasRunningRun = useMemo(() => runs.some(r => r.status === 'running'), [runs]);
  const pendingDecisionAgentIds = useMemo(
    () => new Set(decisions.filter(d => d.status === 'pending').map(d => d.agentId)),
    [decisions],
  );
  const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);

  useEffect(() => {
    if (!hasRunningRun) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunningRun]);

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
          setError(err instanceof Error ? err.message : t('card.runs.loadFailed'));
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [cardId, t],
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
      Boolean(formatAgentRunsToggleLabel({ runs: g.runs, processing: g.participant.processing, locale })),
  );
  const showSectionLevelStatus =
    runs.length === 0 && !hasExpandedEmptyParticipant && (Boolean(error) || (hasRetried && loading));

  return (
    <section className="clean-section collaborators-section" aria-label={t('card.runs.sectionAria')}>
      {participants.length > 0 && (
        <div className="section-row">
          <h3>{t('card.runs.collaboratorsTitle', { count: participants.length })}</h3>
        </div>
      )}

      {(byParticipant.length > 0 || orphanRuns.length > 0) && (
        <div className="participant-list">
          {byParticipant.map(({ participant: p, runs: agentRuns, runningRun, primaryRun }) => {
            const status = getCollaboratorStatusInfo(p, locale, {
              hasPendingDecision: pendingDecisionAgentIds.has(p.agentId),
            });
            const branch = p.branch ?? primaryRun?.branch ?? null;
            const workDir = p.workDir ?? primaryRun?.workDir ?? null;
            const toggleLabel = formatAgentRunsToggleLabel({
              runs: agentRuns,
              processing: p.processing,
              locale,
              nowMs,
            });
            const isExpanded = Boolean(expandedAgentIds[p.agentId]);
            const singleRun = agentRuns.length === 1 ? agentRuns[0]! : null;

            return (
              <div key={p.agentId} className={`participant-item ${status.rowClass}`}>
                {p.processing && <span className="running-orbit-ring" aria-hidden="true" />}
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
                      <span className="branch-chip has-tooltip tooltip-right" data-tooltip={workDir ?? branch}>
                        <GitBranch size={11} aria-hidden="true" /> {branch}
                      </span>
                    )}
                    {p.processing && (
                      <button
                        type="button"
                        className="btn ghost xs danger has-tooltip tooltip-right"
                        data-tooltip={t('card.runs.stopTooltip')}
                        disabled={pending}
                        onClick={() => void onStopAgent(p.agentId)}
                      >
                        <StopCircle size={12} /> {t('assistant.stop')}
                      </button>
                    )}
                    {canRetryCollaborator(p, { cardRetryable: canRetry }) &&
                      (() => {
                        const agent = agentById.get(p.agentId);
                        const isDisabled = !agent?.enabled;
                        const isOffline = Boolean(agent?.enabled && !agent.online);
                        const tooltip = isDisabled
                          ? t('card.runs.retryDisabledTooltip')
                          : isOffline
                            ? t('card.runs.retryOfflineTooltip')
                            : t('card.runs.retryTooltip');
                        return (
                          <button
                            type="button"
                            className="btn ghost xs has-tooltip tooltip-right"
                            data-tooltip={tooltip}
                            disabled={pending || isDisabled || isOffline}
                            onClick={() => void onRetryAgent(p.agentId)}
                          >
                            <RotateCw size={12} aria-hidden="true" /> {t('common.retry')}
                          </button>
                        );
                      })()}
                    {toggleLabel && (
                      <button
                        type="button"
                        className={`participant-steps-toggle${runningRun ? ' is-running' : ''}${isExpanded ? ' is-open' : ''}`}
                        aria-expanded={isExpanded}
                        aria-label={t('card.runs.toggleAria', { name: p.agentName, label: toggleLabel })}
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
                  <div className={`participant-runs-panel${singleRun ? ' is-single' : ''}`}>
                    {loading && agentRuns.length === 0 ? (
                      <div className="run-history-state">{t('card.runs.loading')}</div>
                    ) : error && agentRuns.length === 0 ? (
                      <div className="run-history-state is-error" role="alert">
                        <span>{error}</span>
                        <button type="button" className="btn ghost xs" onClick={() => void loadRuns(true)}>
                          <RotateCw size={12} aria-hidden="true" /> {t('common.retry')}
                        </button>
                      </div>
                    ) : agentRuns.length === 0 ? (
                      <div className={`run-history-state${p.processing ? ' is-running' : ''}`}>
                        {p.processing && <span className="pulse-dot" />}
                        <span>{p.processing ? t('card.runs.waitingSteps') : t('card.runs.noStepRecords')}</span>
                      </div>
                    ) : singleRun ? (
                      (() => {
                        const singleTone = getRunStatusTone(singleRun.status);
                        const showRunBranch = Boolean(singleRun.branch && singleRun.branch !== p.branch);
                        const showStatusPill = !(singleRun.status === 'running' && p.processing);
                        const hasSingleMeta =
                          showStatusPill || showRunBranch || Boolean(singleRun.summary) || singleRun.truncated;
                        return (
                          <>
                            {hasSingleMeta && (
                              <div className="run-single-meta">
                                <span className="run-single-meta-left">
                                  {showStatusPill && (
                                    <span className={`run-status-pill ${singleTone}`}>
                                      {singleRun.status === 'running' && <span className="pulse-dot" />}
                                      {t(`card.runs.status.${singleRun.status as CardRunStatus}`)}
                                    </span>
                                  )}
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
                                      {t('card.runs.truncatedShort', {
                                        kept: singleRun.steps.length,
                                        total: singleRun.stepCount,
                                      })}
                                    </span>
                                  )}
                                </span>
                              </div>
                            )}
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
                            nowMs={nowMs}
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
                  <strong className="participant-name">{t('card.runs.otherHistory')}</strong>
                  <span className="participant-activity">{t('card.runs.otherHistoryDesc')}</span>
                </div>
                <div className="participant-right">
                  <button
                    type="button"
                    className={`participant-steps-toggle${orphanExpanded ? ' is-open' : ''}`}
                    aria-expanded={orphanExpanded}
                    aria-label={t('card.runs.otherHistoryAria', { count: orphanRuns.length })}
                    onClick={() => setOrphanExpanded(v => !v)}
                  >
                    <span>{t('card.runs.roundsCount', { count: orphanRuns.length })}</span>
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
                        nowMs={nowMs}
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
              <RotateCw size={12} aria-hidden="true" /> {t('common.retry')}
            </button>
          </div>
        ) : (
          <div className="run-history-state">{t('card.runs.loading')}</div>
        ))}
    </section>
  );
}
