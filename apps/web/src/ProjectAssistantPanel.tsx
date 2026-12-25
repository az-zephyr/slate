import {
  type AgentInfo,
  type AssistantPreset,
  type AssistantProposalAction,
  type AssistantStreamDelta,
  driverLabels,
  type Project,
  type ProjectAssistantRun,
} from '@slate/contracts';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  ListChecks,
  MessageSquarePlus,
  RotateCw,
  Send,
  Square,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { DriverGlyph, shouldShowDriverBadge } from './BrandMarks';
import { filterEligibleAgentsForProject } from './card-drawer/utils';
import { getCardStatusLabel, getPriorityLabel, joinLocaleList, useI18n } from './i18n';
import { MarkdownContent } from './MarkdownContent';
import { Select } from './Select';

const QUICK_PRESET_IDS: readonly AssistantPreset[] = ['focus', 'risk', 'cleanup', 'summary'];

interface ProjectAssistantPanelProps {
  open: boolean;
  project: Project | null;
  agents: AgentInfo[];
  refreshTick: number;
  streamByRunId: Record<string, AssistantStreamDelta>;
  onClose: () => void;
  onOpenCard: (cardId: string) => void;
  onOpenAgents: () => void;
  onBoardChanged: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function ProjectAssistantPanel({
  open,
  project,
  agents,
  refreshTick,
  streamByRunId,
  onClose,
  onOpenCard,
  onOpenAgents,
  onBoardChanged,
  onToast,
}: ProjectAssistantPanelProps) {
  const { locale, t } = useI18n();
  const quickPresets = useMemo(
    () =>
      QUICK_PRESET_IDS.map(id => ({
        id,
        label: t(`assistant.preset.${id}.label`),
        desc: t(`assistant.preset.${id}.desc`),
        prompt: t(`assistant.preset.${id}.prompt`),
      })),
    [t],
  );
  const onlineAgents = useMemo(
    () => filterEligibleAgentsForProject(agents, project?.id).filter(a => a.online),
    [agents, project?.id],
  );
  const defaultAgentId = useMemo(() => {
    if (project?.defaultAgentId && onlineAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return onlineAgents[0]?.id ?? '';
  }, [project?.defaultAgentId, onlineAgents]);

  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ProjectAssistantRun[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadError, setLoadError] = useState('');
  const historyLoadedRef = useRef(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [applyingRunId, setApplyingRunId] = useState<string | null>(null);
  const [checkedByRun, setCheckedByRun] = useState<Record<string, Record<string, boolean>>>({});
  const [expandedProposals, setExpandedProposals] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  const projectId = project?.id ?? null;
  const mountedRef = useRef(true);

  const effectiveAgentId = useMemo(
    () => (selectedAgentId && onlineAgents.some(a => a.id === selectedAgentId) ? selectedAgentId : defaultAgentId),
    [selectedAgentId, onlineAgents, defaultAgentId],
  );

  useEffect(() => {
    if (selectedAgentId !== effectiveAgentId) {
      setSelectedAgentId(effectiveAgentId);
    }
  }, [selectedAgentId, effectiveAgentId]);

  // Abort in-flight fetches and clear stale error banners when closing the panel
  useEffect(() => {
    if (open) return;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    loadSeqRef.current += 1;
    setError('');
    setLoadError('');
    setLoadingHistory(false);
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const activeEl = document.activeElement;
      const panelEl = panelRef.current;
      if (
        activeEl instanceof HTMLElement &&
        panelEl &&
        !panelEl.contains(activeEl) &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const loadRuns = useCallback(async () => {
    if (!projectId || !open) return;
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    if (!historyLoadedRef.current) setLoadingHistory(true);
    setLoadError('');
    try {
      const qs = new URLSearchParams({ projectId, kind: 'assistant_chat', limit: '30' });
      if (threadId) qs.set('threadId', threadId);
      const res = await api<{ runs: ProjectAssistantRun[] }>(`/assistant/runs?${qs.toString()}`, { signal });
      if (signal.aborted || seq !== loadSeqRef.current) return;
      if (!threadId) {
        if (res.runs.length > 0) {
          const latestThread = res.runs[0]!.threadId;
          setThreadId(latestThread);
          const sameThread = res.runs.filter(r => r.threadId === latestThread).reverse();
          setRuns(sameThread);
        } else {
          setRuns([]);
        }
      } else {
        setRuns(res.runs);
      }
      historyLoadedRef.current = true;
    } catch (err) {
      if (signal.aborted || seq !== loadSeqRef.current) return;
      setLoadError(err instanceof Error ? err.message : t('assistant.loadFailed'));
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
      if (!signal.aborted && seq === loadSeqRef.current) {
        setLoadingHistory(false);
      }
    }
  }, [projectId, open, threadId, t]);

  const lastRunsLoadRef = useRef<{ loadRuns: () => Promise<void>; refreshTick: number } | null>(null);

  useEffect(() => {
    const prev = lastRunsLoadRef.current;
    if (prev && prev.loadRuns === loadRuns && prev.refreshTick === refreshTick) return;
    lastRunsLoadRef.current = { loadRuns, refreshTick };
    void loadRuns();
  }, [loadRuns, refreshTick]);

  // Initialize default checked boxes when new proposals arrive
  useEffect(() => {
    setCheckedByRun(prev => {
      let changed = false;
      const next = { ...prev };
      for (const run of runs) {
        if (!run.result?.proposals.length || next[run.id]) continue;
        const map: Record<string, boolean> = {};
        for (const p of run.result.proposals) {
          map[p.id] = !run.appliedActionIds.includes(p.id);
        }
        next[run.id] = map;
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [runs]);

  const activeRun = runs.find(r => r.status === 'queued' || r.status === 'running');
  const activeStreamText = activeRun ? (streamByRunId[activeRun.id]?.text ?? '') : '';
  const scrollKey = `${runs.length}:${activeRun?.id ?? ''}:${activeStreamText.length}`;
  const lastScrollKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      lastScrollKeyRef.current = null;
      return;
    }
    if (!streamRef.current || lastScrollKeyRef.current === scrollKey) return;
    lastScrollKeyRef.current = scrollKey;
    streamRef.current.scrollTop = streamRef.current.scrollHeight;
  }, [open, scrollKey]);

  if (!open) return null;

  async function sendPrompt(promptText: string, preset?: AssistantPreset) {
    if (!project || sending || activeRun) return;
    const agentId = effectiveAgentId;
    if (!agentId) {
      setError(t('assistant.noOnlineAgentError'));
      return;
    }
    const trimmed = promptText.trim();
    if (!trimmed) return;
    const targetProjectId = project.id;
    setError('');
    setSending(true);
    try {
      const created = await api<ProjectAssistantRun>('/assistant/runs', {
        method: 'POST',
        body: JSON.stringify({
          projectId: targetProjectId,
          agentId,
          kind: 'assistant_chat',
          prompt: trimmed,
          ...(threadId ? { threadId } : {}),
          ...(preset ? { preset } : {}),
          options: {
            includeExistingCards: true,
            readWorkspace: Boolean(project.rootPath),
            allowMultipleCards: true,
          },
        }),
      });
      if (!mountedRef.current) return;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      loadSeqRef.current += 1;
      if (!threadId) setThreadId(created.threadId);
      setInput('');
      setRuns(prev => (prev.some(r => r.id === created.id) ? prev : [...prev, created]));
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : t('assistant.sendFailed'));
    } finally {
      if (mountedRef.current) setSending(false);
    }
  }

  async function cancelRun(runId: string) {
    if (cancellingRunId === runId) return;
    setCancellingRunId(runId);
    setError('');
    try {
      await api(`/assistant/runs/${runId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.cancelFailed'));
    } finally {
      setCancellingRunId(prev => (prev === runId ? null : prev));
    }
  }

  async function applyProposals(run: ProjectAssistantRun) {
    const proposals = run.result?.proposals ?? [];
    const map = checkedByRun[run.id] ?? {};
    const selected: AssistantProposalAction[] = proposals.filter(
      p => map[p.id] && !run.appliedActionIds.includes(p.id),
    );
    if (selected.length === 0) return;

    setApplyingRunId(run.id);
    setError('');
    try {
      const res = await api<{
        appliedIds: string[];
        createdCardIds: string[];
        updatedCardIds: string[];
        archivedCardIds: string[];
      }>(`/assistant/runs/${run.id}/apply`, {
        method: 'POST',
        body: JSON.stringify({ actions: selected }),
      });
      await Promise.all([loadRuns(), onBoardChanged()]);
      const summaryParts: string[] = [];
      if (res.createdCardIds.length)
        summaryParts.push(t('assistant.appliedCreated', { count: res.createdCardIds.length }));
      if (res.updatedCardIds.length)
        summaryParts.push(t('assistant.appliedUpdated', { count: res.updatedCardIds.length }));
      if (res.archivedCardIds.length)
        summaryParts.push(t('assistant.appliedArchived', { count: res.archivedCardIds.length }));
      const summary =
        joinLocaleList(summaryParts, locale) || t('assistant.appliedFallbackCount', { count: res.appliedIds.length });
      onToast(t('assistant.appliedToast', { summary }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('assistant.applyFailed'));
    } finally {
      setApplyingRunId(null);
    }
  }

  function startNewThread() {
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    loadSeqRef.current += 1;
    setThreadId(crypto.randomUUID());
    setRuns([]);
    historyLoadedRef.current = true;
    setLoadingHistory(false);
    setLoadError('');
    setCheckedByRun({});
    setExpandedProposals({});
    setError('');
    setCancellingRunId(null);
  }

  return (
    <aside ref={panelRef} className="assistant-panel" aria-label={t('assistant.title')}>
      <div className="assistant-head">
        <div className="assistant-head-left">
          <SquareTerminal size={15} className="assistant-sparkle" />
          <span>{t('assistant.title')}</span>
        </div>
        <div className="assistant-head-right">
          {onlineAgents.length > 0 ? (
            <Select
              aria-label={t('assistant.selectAgentAria')}
              value={effectiveAgentId}
              onChange={setSelectedAgentId}
              className="meta-select"
              options={onlineAgents.map(a => ({
                value: a.id,
                label: `${a.name}`,
                dotColor: 'var(--mint)',
              }))}
            />
          ) : (
            <button type="button" className="text-link xs" onClick={onOpenAgents}>
              {t('assistant.noOnlineAgentShort')}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title={t('assistant.newThread')}
            aria-label={t('assistant.newThread')}
            onClick={startNewThread}
          >
            <MessageSquarePlus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={t('assistant.closeTitle')}
            aria-label={t('assistant.closeAria')}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {error && <div className="banner danger mx-sm">{error}</div>}
      {loadError && runs.length > 0 && (
        <div className="banner danger mx-sm assistant-load-error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn ghost xs" onClick={() => void loadRuns()}>
            <RotateCw size={12} aria-hidden="true" /> {t('common.retry')}
          </button>
        </div>
      )}

      <div className="assistant-stream" ref={streamRef}>
        {loadingHistory && runs.length === 0 ? (
          <div className="assistant-loading" role="status" aria-label={t('assistant.loadingHistory')}>
            <span className="skeleton-line w-75" />
            <span className="skeleton-line w-100" />
            <span className="skeleton-line w-45" />
          </div>
        ) : loadError && runs.length === 0 ? (
          <div className="assistant-load-error" role="alert">
            <p className="assistant-load-error-text">{loadError}</p>
            <button type="button" className="btn ghost xs" onClick={() => void loadRuns()}>
              <RotateCw size={12} aria-hidden="true" /> {t('common.retry')}
            </button>
          </div>
        ) : runs.length === 0 ? (
          <div className="assistant-empty">
            <p className="assistant-empty-title">{t('assistant.emptyTitle')}</p>
            <p className="assistant-empty-desc">{t('assistant.emptyDesc')}</p>
            <div className="assistant-preset-grid">
              {quickPresets.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="assistant-preset-card"
                  disabled={sending || Boolean(activeRun) || onlineAgents.length === 0}
                  onClick={() => void sendPrompt(p.prompt, p.id)}
                >
                  <strong>{p.label}</strong>
                  <span>{p.desc}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          runs.map(run => {
            const proposals = run.result?.proposals ?? [];
            const checkMap = checkedByRun[run.id] ?? {};
            const pendingCount = proposals.filter(p => checkMap[p.id] && !run.appliedActionIds.includes(p.id)).length;
            const allApplied = proposals.length > 0 && proposals.every(p => run.appliedActionIds.includes(p.id));

            return (
              <div key={run.id} className="assistant-turn">
                <div className="msg-user">{run.prompt}</div>

                {(run.status === 'queued' || run.status === 'running') &&
                  (() => {
                    const stream = streamByRunId[run.id];
                    const liveStatus =
                      stream?.activityText ||
                      (stream?.stage === 'structuring'
                        ? t('assistant.structuringStatus')
                        : stream?.text
                          ? t('assistant.streamingStatus', { agentName: run.agentName })
                          : run.activityText || t('assistant.analyzingStatus', { agentName: run.agentName }));
                    return (
                      <>
                        {stream?.text && (
                          <div className="msg-ai streaming">
                            <div className="msg-ai-meta">
                              <DriverGlyph variant={run.driver} size={13} />
                              <span>{run.agentName}</span>
                              {shouldShowDriverBadge(run.agentName, run.driver) && (
                                <span className="driver-badge xs">{driverLabels[run.driver]}</span>
                              )}
                            </div>
                            <div className="msg-ai-reply">
                              <MarkdownContent content={stream.text} compact />
                              {stream.stage === 'streaming' && <span className="stream-cursor" aria-hidden="true" />}
                            </div>
                          </div>
                        )}
                        <div className="msg-running">
                          <span className="pulse-dot" />
                          <span className="msg-running-text">{liveStatus}</span>
                          <button
                            type="button"
                            className="btn ghost xs"
                            disabled={cancellingRunId === run.id}
                            onClick={() => void cancelRun(run.id)}
                          >
                            <Square size={11} />{' '}
                            {cancellingRunId === run.id ? t('assistant.stopping') : t('assistant.stop')}
                          </button>
                        </div>
                      </>
                    );
                  })()}

                {run.status === 'cancelled' && <div className="muted xs">{t('assistant.cancelled')}</div>}

                {run.status === 'failed' && (
                  <div className="banner danger">{run.errorMessage || t('assistant.failedFallback')}</div>
                )}

                {run.status === 'succeeded' && run.result && (
                  <div className="msg-ai">
                    <div className="msg-ai-meta">
                      <DriverGlyph variant={run.driver} size={13} />
                      <span>{run.agentName}</span>
                      {shouldShowDriverBadge(run.agentName, run.driver) && (
                        <span className="driver-badge xs">{driverLabels[run.driver]}</span>
                      )}
                    </div>
                    {run.result.reply && (
                      <div className="msg-ai-reply">
                        <MarkdownContent content={run.result.reply} compact />
                      </div>
                    )}

                    {run.result.cardRefs.length > 0 && (
                      <div className="card-ref-list">
                        {run.result.cardRefs.map(ref => (
                          <button
                            key={ref.cardId}
                            type="button"
                            className={`card-ref-pill ${ref.note ? 'has-note' : ''}`}
                            onClick={() => onOpenCard(ref.cardId)}
                          >
                            <span className="card-ref-left">
                              <span className={`status-dot tiny ${ref.status}`} />
                              <span className="card-ref-title">{ref.title}</span>
                            </span>
                            <small className="card-ref-note">{ref.note || getCardStatusLabel(t, ref.status)}</small>
                          </button>
                        ))}
                      </div>
                    )}

                    {proposals.length > 0 && (
                      <div className="proposal-box">
                        <div className="proposal-head">
                          <span className="proposal-head-title">{t('assistant.proposalTitle')}</span>
                          <span className="proposal-head-count">
                            {t('assistant.proposalCount', { count: proposals.length })}
                          </span>
                        </div>
                        <div className="proposal-items">
                          {proposals.map(action => {
                            const applied = run.appliedActionIds.includes(action.id);
                            const expandKey = `${run.id}:${action.id}`;
                            const expanded = Boolean(expandedProposals[expandKey]);
                            const toggleExpand = () =>
                              setExpandedProposals(prev => ({ ...prev, [expandKey]: !prev[expandKey] }));
                            const typeLabel =
                              action.type === 'create_card'
                                ? t('assistant.proposalCreate')
                                : action.type === 'update_card'
                                  ? t('assistant.proposalUpdate')
                                  : t('assistant.proposalArchive');
                            const typeVariant =
                              action.type === 'create_card'
                                ? 'create'
                                : action.type === 'update_card'
                                  ? 'update'
                                  : 'archive';
                            const itemTitle = action.type === 'create_card' ? action.draft.title : action.cardTitle;

                            return (
                              <div
                                key={action.id}
                                className={`proposal-item ${applied ? 'applied' : ''} ${expanded ? 'is-expanded' : ''}`}
                              >
                                <div className="proposal-item-head">
                                  <input
                                    type="checkbox"
                                    className="proposal-checkbox"
                                    disabled={applied}
                                    checked={applied ? true : Boolean(checkMap[action.id])}
                                    aria-label={itemTitle}
                                    onChange={e =>
                                      setCheckedByRun(prev => ({
                                        ...prev,
                                        [run.id]: { ...(prev[run.id] ?? {}), [action.id]: e.target.checked },
                                      }))
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="proposal-item-trigger"
                                    aria-expanded={expanded}
                                    title={expanded ? t('assistant.proposalCollapse') : t('assistant.proposalPreview')}
                                    onClick={toggleExpand}
                                  >
                                    <span className={`proposal-type-badge ${typeVariant}`}>{typeLabel}</span>
                                    <span className="proposal-item-title">{itemTitle}</span>
                                    {applied && <CheckCircle2 size={13} className="proposal-applied-icon" />}
                                    <ChevronDown
                                      size={14}
                                      className={`proposal-chevron ${expanded ? 'is-open' : ''}`}
                                      aria-hidden="true"
                                    />
                                  </button>
                                </div>

                                {action.type === 'create_card' && (
                                  <div className="proposal-meta-row">
                                    <span className="proposal-meta-pill">
                                      <span className={`status-dot tiny ${action.draft.status}`} />
                                      {getCardStatusLabel(t, action.draft.status)}
                                    </span>
                                    <span className={`proposal-meta-pill priority-${action.draft.priority}`}>
                                      {getPriorityLabel(t, action.draft.priority)}
                                    </span>
                                    {action.draft.checklist.length > 0 && (
                                      <span className="proposal-meta-pill">
                                        <ListChecks size={11} aria-hidden="true" />
                                        {t('assistant.proposalChecklistCount', {
                                          count: action.draft.checklist.length,
                                        })}
                                      </span>
                                    )}
                                    {action.draft.tags.slice(0, 3).map(tag => (
                                      <span key={tag} className="proposal-tag-pill">
                                        {tag}
                                      </span>
                                    ))}
                                    {action.draft.tags.length > 3 && (
                                      <span className="proposal-tag-pill">+{action.draft.tags.length - 3}</span>
                                    )}
                                  </div>
                                )}

                                {action.type === 'update_card' && (
                                  <div className="proposal-meta-row">
                                    {action.patch.status && (
                                      <span className="proposal-meta-pill">
                                        <span className={`status-dot tiny ${action.patch.status}`} />
                                        {getCardStatusLabel(t, action.patch.status)}
                                      </span>
                                    )}
                                    {action.patch.priority && (
                                      <span className={`proposal-meta-pill priority-${action.patch.priority}`}>
                                        {getPriorityLabel(t, action.patch.priority)}
                                      </span>
                                    )}
                                    {action.patch.tags?.slice(0, 3).map(tag => (
                                      <span key={tag} className="proposal-tag-pill">
                                        {tag}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {expanded && (
                                  <div className="proposal-preview">
                                    {action.type === 'create_card' ? (
                                      <>
                                        {action.draft.duplicateOfCardId && (
                                          <div className="proposal-duplicate-note">
                                            <AlertTriangle size={12} aria-hidden="true" />
                                            <span>
                                              {action.draft.duplicateReason || t('assistant.proposalDuplicateWarn')}
                                            </span>
                                            <button
                                              type="button"
                                              className="proposal-view-link"
                                              onClick={() => onOpenCard(action.draft.duplicateOfCardId!)}
                                            >
                                              {t('assistant.proposalViewCard')}
                                              <ExternalLink size={11} />
                                            </button>
                                          </div>
                                        )}
                                        {action.draft.body ? (
                                          <div className="proposal-preview-body">
                                            <MarkdownContent content={action.draft.body} compact />
                                          </div>
                                        ) : (
                                          <p className="proposal-preview-empty">{t('assistant.proposalNoBody')}</p>
                                        )}
                                        {action.draft.checklist.length > 0 && (
                                          <ul className="proposal-preview-checklist">
                                            {action.draft.checklist.map(item => (
                                              <li key={`${action.id}-chk-${item}`}>
                                                <Square size={11} className="proposal-chk-icon" aria-hidden="true" />
                                                <span>{item}</span>
                                              </li>
                                            ))}
                                          </ul>
                                        )}
                                      </>
                                    ) : (
                                      <div className="proposal-preview-summary">
                                        <p>{action.summary}</p>
                                        <button
                                          type="button"
                                          className="proposal-view-link"
                                          onClick={() => onOpenCard(action.cardId)}
                                        >
                                          {t('assistant.proposalViewCard')}
                                          <ExternalLink size={11} />
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        <div className="proposal-foot">
                          {allApplied ? (
                            <span className="proposal-done-inline">{t('assistant.proposalAllApplied')}</span>
                          ) : (
                            <button
                              type="button"
                              className="btn primary xs"
                              disabled={pendingCount === 0 || applyingRunId === run.id}
                              onClick={() => void applyProposals(run)}
                            >
                              {applyingRunId === run.id
                                ? t('assistant.applying')
                                : t('assistant.applySelected', { count: pendingCount })}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="assistant-composer">
        <div className="composer-box">
          <textarea
            rows={2}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                !sending &&
                !activeRun
              ) {
                e.preventDefault();
                void sendPrompt(input);
              }
            }}
            placeholder={t('assistant.inputPlaceholder')}
          />
          <div className="composer-foot">
            <button
              type="button"
              className="btn primary xs"
              title={t('assistant.composerHint')}
              disabled={sending || Boolean(activeRun) || !input.trim() || onlineAgents.length === 0}
              onClick={() => void sendPrompt(input)}
            >
              <Send size={12} /> {t('assistant.send')}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
