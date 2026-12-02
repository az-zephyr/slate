import {
  type AgentInfo,
  type AssistantPreset,
  type AssistantProposalAction,
  type AssistantStreamDelta,
  cardStatusLabels,
  driverLabels,
  type Project,
  type ProjectAssistantRun,
} from '@slate/contracts';
import { CheckCircle2, RotateCcw, Send, Square, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { collectTerminalRunIds } from './board-state';
import { MarkdownContent } from './MarkdownContent';
import { Select } from './Select';

const QUICK_PRESETS: { id: AssistantPreset; label: string; desc: string; prompt: string }[] = [
  {
    id: 'focus',
    label: '今日聚焦',
    desc: '挑出最该先处理的 3 张卡',
    prompt: '结合当前所有未完成卡片，挑出今天最该先处理的 3 张卡片（优先待验收和阻塞项），说明理由。',
  },
  {
    id: 'risk',
    label: '风险与阻塞',
    desc: '扫描停滞任务与异常项',
    prompt: '扫描当前看板中的风险、卡住较久的进行中任务或异常项，如有需要调整优先级或拆分补救请给出提案。',
  },
  {
    id: 'cleanup',
    label: '去重与清理',
    desc: '找出重复卡与待归档旧卡',
    prompt: '检查看板上有没有重复卡片、已完成很久待归档的卡片或空壳待办，把建议归档/整理的项列成待确认清单。',
  },
  {
    id: 'summary',
    label: '进展汇总',
    desc: '按列梳理当前阶段进展',
    prompt: '按已完成、待验收、进行中、待办汇总当前项目阶段进展与下一步重点。',
  },
];

interface ProjectAssistantPanelProps {
  open: boolean;
  project: Project | null;
  agents: AgentInfo[];
  refreshTick: number;
  streamByRunId: Record<string, AssistantStreamDelta>;
  onPruneAssistantStreams: (runIds: string[]) => void;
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
  onPruneAssistantStreams,
  onClose,
  onOpenCard,
  onOpenAgents,
  onBoardChanged,
  onToast,
}: ProjectAssistantPanelProps) {
  const onlineAgents = useMemo(() => agents.filter(a => a.enabled && a.online), [agents]);
  const defaultAgentId = useMemo(() => {
    if (project?.defaultAgentId && onlineAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return onlineAgents[0]?.id ?? '';
  }, [project?.defaultAgentId, onlineAgents]);

  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ProjectAssistantRun[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [applyingRunId, setApplyingRunId] = useState<string | null>(null);
  const [checkedByRun, setCheckedByRun] = useState<Record<string, Record<string, boolean>>>({});
  const [error, setError] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  const projectId = project?.id ?? null;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  const effectiveAgentId = useMemo(
    () => (selectedAgentId && onlineAgents.some(a => a.id === selectedAgentId) ? selectedAgentId : defaultAgentId),
    [selectedAgentId, onlineAgents, defaultAgentId],
  );

  useEffect(() => {
    if (selectedAgentId !== effectiveAgentId) {
      setSelectedAgentId(effectiveAgentId);
    }
  }, [selectedAgentId, effectiveAgentId]);

  const prevProjectIdRef = useRef(projectId);

  // Reset thread and agent selection when switching projects
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    loadSeqRef.current += 1;
    setSelectedAgentId('');
    setThreadId(null);
    setRuns([]);
    setCheckedByRun({});
    setError('');
    setCancellingRunId(null);
  }, [projectId]);

  // Abort in-flight fetches and clear stale error banners when closing the panel
  useEffect(() => {
    if (open) return;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    loadSeqRef.current += 1;
    setError('');
  }, [open]);

  useEffect(() => () => loadAbortRef.current?.abort(), []);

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
    } catch {
      if (signal.aborted || seq !== loadSeqRef.current) return;
      // Keep existing state on transient error
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [projectId, open, threadId]);

  const lastRunsLoadRef = useRef<{ loadRuns: () => Promise<void>; refreshTick: number } | null>(null);

  useEffect(() => {
    const prev = lastRunsLoadRef.current;
    if (prev && prev.loadRuns === loadRuns && prev.refreshTick === refreshTick) return;
    lastRunsLoadRef.current = { loadRuns, refreshTick };
    void loadRuns();
  }, [loadRuns, refreshTick]);

  // Evict stream deltas once runs reach terminal status
  useEffect(() => {
    const terminalIds = collectTerminalRunIds(runs);
    if (terminalIds.length > 0) {
      onPruneAssistantStreams(terminalIds);
    }
  }, [runs, onPruneAssistantStreams]);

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
      setError('当前没有在线的本机 CLI Agent，请先确认 Agent 在线。');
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
            readWorkspace: false,
            allowMultipleCards: true,
          },
        }),
      });
      if (projectIdRef.current !== targetProjectId) return;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
      loadSeqRef.current += 1;
      if (!threadId) setThreadId(created.threadId);
      setInput('');
      setRuns(prev => (prev.some(r => r.id === created.id) ? prev : [...prev, created]));
    } catch (err) {
      if (projectIdRef.current !== targetProjectId) return;
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  async function cancelRun(runId: string) {
    if (cancellingRunId === runId) return;
    setCancellingRunId(runId);
    setError('');
    try {
      await api(`/assistant/runs/${runId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      onPruneAssistantStreams([runId]);
      await loadRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : '取消失败');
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
      if (res.createdCardIds.length) summaryParts.push(`新建 ${res.createdCardIds.length} 张`);
      if (res.updatedCardIds.length) summaryParts.push(`更新 ${res.updatedCardIds.length} 张`);
      if (res.archivedCardIds.length) summaryParts.push(`归档 ${res.archivedCardIds.length} 张`);
      onToast(`已执行提案：${summaryParts.join('、') || `${res.appliedIds.length} 项`}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行提案失败');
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
    setCheckedByRun({});
    setError('');
    setCancellingRunId(null);
  }

  return (
    <aside ref={panelRef} className="assistant-panel" aria-label="项目助手">
      <div className="assistant-head">
        <div className="assistant-head-left">
          <SquareTerminal size={15} className="assistant-sparkle" />
          <span>项目助手</span>
        </div>
        <div className="assistant-head-right">
          {onlineAgents.length > 0 ? (
            <Select
              aria-label="选择项目助手 Agent"
              value={effectiveAgentId}
              onChange={setSelectedAgentId}
              className="meta-select"
              options={onlineAgents.map(a => ({
                value: a.id,
                label: `${a.name}`,
                dotColor: '#06d6a0',
              }))}
            />
          ) : (
            <button type="button" className="text-link xs" onClick={onOpenAgents}>
              无在线 Agent
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title="开启新会话"
            aria-label="开启新会话"
            onClick={startNewThread}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="收起助手 (⌘K / Esc)"
            aria-label="收起助手"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {runs.length > 0 && (
        <div className="assistant-chips">
          {QUICK_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className="quick-chip"
              disabled={sending || Boolean(activeRun) || onlineAgents.length === 0}
              onClick={() => void sendPrompt(p.prompt, p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {error && <div className="banner danger mx-sm">{error}</div>}

      <div className="assistant-stream" ref={streamRef}>
        {runs.length === 0 ? (
          <div className="assistant-empty">
            <p className="assistant-empty-title">跨卡分析与批量整理</p>
            <p className="assistant-empty-desc">只读分析自由做，涉及改卡或建卡都会先生成可勾选提案。</p>
            <div className="assistant-preset-grid">
              {QUICK_PRESETS.map(p => (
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
                        ? '正在整理卡片引用与待确认提案…'
                        : stream?.text
                          ? `${run.agentName} 正在输出…`
                          : run.activityText || `${run.agentName} 正在分析…`);
                    return (
                      <>
                        {stream?.text && (
                          <div className="msg-ai streaming">
                            <div className="msg-ai-meta">
                              <span>{run.agentName}</span>
                              <span className="driver-badge xs">{driverLabels[run.driver]}</span>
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
                            <Square size={11} /> {cancellingRunId === run.id ? '停止中…' : '停止'}
                          </button>
                        </div>
                      </>
                    );
                  })()}

                {run.status === 'cancelled' && <div className="muted xs">已取消本轮分析</div>}

                {run.status === 'failed' && (
                  <div className="banner danger">{run.errorMessage || '本轮分析执行失败'}</div>
                )}

                {run.status === 'succeeded' && run.result && (
                  <div className="msg-ai">
                    <div className="msg-ai-meta">
                      <span>{run.agentName}</span>
                      <span className="driver-badge xs">{driverLabels[run.driver]}</span>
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
                            className="card-ref-pill"
                            onClick={() => onOpenCard(ref.cardId)}
                          >
                            <span className="card-ref-left">
                              <span className={`status-dot tiny ${ref.status}`} />
                              <span className="card-ref-title">{ref.title}</span>
                            </span>
                            <small>{ref.note || cardStatusLabels[ref.status]}</small>
                          </button>
                        ))}
                      </div>
                    )}

                    {proposals.length > 0 && (
                      <div className="proposal-box">
                        <div className="proposal-head">
                          <span>待确认行动清单</span>
                          <span>{proposals.length} 项</span>
                        </div>
                        <div className="proposal-items">
                          {proposals.map(action => {
                            const applied = run.appliedActionIds.includes(action.id);
                            return (
                              <label key={action.id} className={`proposal-row ${applied ? 'applied' : ''}`}>
                                <input
                                  type="checkbox"
                                  disabled={applied}
                                  checked={applied ? true : Boolean(checkMap[action.id])}
                                  onChange={e =>
                                    setCheckedByRun(prev => ({
                                      ...prev,
                                      [run.id]: { ...(prev[run.id] ?? {}), [action.id]: e.target.checked },
                                    }))
                                  }
                                />
                                <span>{action.summary}</span>
                                {applied && <CheckCircle2 size={13} className="proposal-applied-icon" />}
                              </label>
                            );
                          })}
                        </div>
                        <div className="proposal-foot">
                          {allApplied ? (
                            <span className="proposal-done-inline">✓ 已全部执行</span>
                          ) : (
                            <button
                              type="button"
                              className="btn ink xs"
                              disabled={pendingCount === 0 || applyingRunId === run.id}
                              onClick={() => void applyProposals(run)}
                            >
                              {applyingRunId === run.id ? '执行中…' : `执行已选 (${pendingCount})`}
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
            placeholder="提问看板进展，或粘贴需求让我生成批量建卡/整理提案…"
          />
          <div className="composer-foot">
            <span>⌘Enter 发送 · 写操作先确认后执行</span>
            <button
              type="button"
              className="btn ink xs"
              disabled={sending || Boolean(activeRun) || !input.trim() || onlineAgents.length === 0}
              onClick={() => void sendPrompt(input)}
            >
              <Send size={12} /> 发送
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
