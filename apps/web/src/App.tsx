import {
  type AgentInfo,
  type CardStatus,
  type CardSummary,
  driverLabels,
  type ParallelMode,
  type Project,
  type ProjectAssistantRun,
  priorityLabels,
} from '@slate/contracts';
import { CheckSquare, FolderGit2, MessageSquare, Paperclip, Plus, Search, Sparkles, Star, X } from 'lucide-react';
import { type DragEvent, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentDrawer } from './AgentDrawer';
import { api, subscribeBoardStream } from './api';
import { CardDrawer } from './CardDrawer';
import { CreateCardModal } from './CreateCardModal';
import { FilterPopover } from './FilterPopover';
import { ProjectAssistantPanel } from './ProjectAssistantPanel';
import { ProjectMenu } from './ProjectMenu';
import { Select } from './Select';

const COLUMNS: { id: CardStatus; label: string; dotColor: string }[] = [
  { id: 'todo', label: '待办', dotColor: '#2563eb' },
  { id: 'doing', label: '进行中', dotColor: '#ff6b35' },
  { id: 'review', label: '待验收', dotColor: '#eab308' },
  { id: 'done', label: '已完成', dotColor: '#06d6a0' },
];

const PARALLEL_MODE_OPTIONS: { value: ParallelMode; label: string }[] = [
  { value: 'auto', label: '自动（Git 用独立 Worktree / 普通目录分目录）' },
  { value: 'worktree', label: '强制 Git Worktree 独立分支' },
  { value: 'isolated_dir', label: '按 Agent 独立子目录' },
  { value: 'shared', label: '共享项目目录（慎用并发写）' },
];

interface FloatingToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() =>
    /^#card=[0-9a-f-]{36}$/.test(location.hash) ? location.hash.slice(6) : null,
  );
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filterAgentId, setFilterAgentId] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<FloatingToastState | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  // Drag state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<CardStatus | null>(null);

  // Inline quick add per column
  const [quickAddCol, setQuickAddCol] = useState<CardStatus | null>(null);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickWakeDefault, setQuickWakeDefault] = useState(true);

  // Full modals & background AI draft run
  const [createCardOpen, setCreateCardOpen] = useState(false);
  const [createInitialStatus, setCreateInitialStatus] = useState<CardStatus>('todo');
  const [draftRun, setDraftRun] = useState<ProjectAssistantRun | null>(null);

  const [projectModal, setProjectModal] = useState<'create' | 'edit' | null>(null);
  const [projName, setProjName] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [projRootPath, setProjRootPath] = useState('');
  const [projDefaultAgent, setProjDefaultAgent] = useState('');
  const [projParallelMode, setProjParallelMode] = useState<ParallelMode>('auto');

  const currentProject = useMemo(
    () => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
    [projects, selectedProjectId],
  );

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;

    try {
      const [projList, agentRes] = await Promise.all([
        api<Project[]>('/projects', { signal }),
        api<{ agents: AgentInfo[] }>('/agents', { signal }),
      ]);
      if (signal.aborted || seq !== loadSeqRef.current) return;

      setProjects(projList);
      setAgents(agentRes.agents);
      const activeProjId = projList.find(p => p.id === selectedProjectId)?.id ?? projList[0]?.id ?? '';
      if (activeProjId && activeProjId !== selectedProjectId) setSelectedProjectId(activeProjId);

      const qs = new URLSearchParams();
      if (activeProjId) qs.set('projectId', activeProjId);
      if (search.trim()) qs.set('search', search.trim());
      if (filterAgentId) qs.set('agentId', filterAgentId);
      if (includeArchived) qs.set('includeArchived', 'true');
      const cardList = await api<CardSummary[]>(`/cards?${qs.toString()}`, { signal });
      if (signal.aborted || seq !== loadSeqRef.current) return;

      setCards(cardList);
      setError('');
      setRefreshTick(t => t + 1);
    } catch (err) {
      if (signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载看板数据失败');
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [selectedProjectId, search, filterAgentId, includeArchived]);

  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => () => loadAbortRef.current?.abort(), []);

  useEffect(() => {
    const unsub = subscribeBoardStream(() => {
      void loadAllRef.current();
    });
    return unsub;
  }, []);

  const showToast = useCallback((next: FloatingToastState) => {
    setToast(next);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  // Global ⌘K / Ctrl+K shortcut toggles docked Project Assistant
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAssistantOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Keep active AI card draft run synced with SSE updates & short fallback poll
  useEffect(() => {
    if (!draftRun || (draftRun.status !== 'queued' && draftRun.status !== 'running')) return;
    let cancelled = false;
    const sync = async () => {
      try {
        const latest = await api<ProjectAssistantRun>(`/assistant/runs/${draftRun.id}`);
        if (!cancelled) setDraftRun(latest);
      } catch {
        // Ignore transient fetch errors
      }
    };
    void sync();
    const timer = window.setInterval(() => {
      void sync();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [draftRun?.id, draftRun?.status, refreshTick]);

  // Clear stale draft run when switching projects
  useEffect(() => {
    if (draftRun && currentProject && draftRun.projectId !== currentProject.id) {
      setDraftRun(null);
    }
  }, [draftRun, currentProject]);

  function openCard(id: string | null) {
    setSelectedCardId(id);
    if (id) history.replaceState(null, '', `#card=${id}`);
    else history.replaceState(null, '', location.pathname);
  }

  function openCreateCardModal(status: CardStatus = 'todo') {
    setCreateInitialStatus(status);
    setCreateCardOpen(true);
  }

  async function handleCardsCreated(createdList: { id: string; mentions: string[] }[]) {
    setCreateCardOpen(false);
    await loadAll();
    const hasFilter = Boolean(search.trim() || filterAgentId);
    if (hasFilter) {
      const hiddenLikely =
        Boolean(search.trim()) || createdList.some(c => filterAgentId && !c.mentions.includes(filterAgentId));
      if (hiddenLikely) {
        showToast({
          message: `已创建 ${createdList.length} 张卡片（可能被当前筛选隐藏）`,
          actionLabel: '清空筛选查看',
          onAction: () => {
            setSearch('');
            setFilterAgentId('');
          },
        });
        return;
      }
    }
    if (createdList.length === 1) {
      openCard(createdList[0]!.id);
    } else if (createdList.length > 1) {
      showToast({ message: `已创建 ${createdList.length} 张任务卡片` });
    }
  }

  async function submitQuickAdd(e: FormEvent, status: CardStatus) {
    e.preventDefault();
    if (!currentProject || !quickTitle.trim()) return;
    try {
      await api('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: currentProject.id,
          title: quickTitle.trim(),
          status,
          skipDefaultAgent: !quickWakeDefault,
        }),
      });
      setQuickTitle('');
      setQuickAddCol(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '快速建卡失败');
    }
  }

  function openProjectModal(mode: 'create' | 'edit') {
    if (mode === 'edit' && currentProject) {
      setProjName(currentProject.name);
      setProjDesc(currentProject.description);
      setProjRootPath(currentProject.rootPath);
      setProjDefaultAgent(currentProject.defaultAgentId ?? '');
      setProjParallelMode(currentProject.parallelMode);
    } else {
      setProjName('');
      setProjDesc('');
      setProjRootPath('');
      setProjDefaultAgent('');
      setProjParallelMode('auto');
    }
    setProjectModal(mode);
  }

  async function submitProject(e: FormEvent) {
    e.preventDefault();
    if (!projName.trim()) return;
    try {
      const payload = {
        name: projName.trim(),
        description: projDesc.trim(),
        rootPath: projRootPath.trim(),
        defaultAgentId: projDefaultAgent || null,
        parallelMode: projParallelMode,
      };
      if (projectModal === 'edit' && currentProject) {
        await api(`/projects/${currentProject.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      } else {
        const created = await api<Project>('/projects', { method: 'POST', body: JSON.stringify(payload) });
        setSelectedProjectId(created.id);
      }
      setProjectModal(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存项目失败');
    }
  }

  async function moveCard(cardId: string, status: CardStatus) {
    setCards(prev => prev.map(c => (c.id === cardId ? { ...c, status } : c)));
    try {
      await api(`/cards/${cardId}/status`, { method: 'POST', body: JSON.stringify({ status }) });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移动卡片失败');
      await loadAll();
    }
  }

  function onDragStart(e: DragEvent, cardId: string) {
    setDraggingId(cardId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', cardId);
  }

  function onDropColumn(e: DragEvent, status: CardStatus) {
    e.preventDefault();
    const cardId = e.dataTransfer.getData('text/plain') || draggingId;
    setDraggingId(null);
    setDragOverCol(null);
    if (cardId) void moveCard(cardId, status);
  }

  const cardsByColumn = useMemo(() => {
    const grouped: Record<CardStatus, CardSummary[]> = { todo: [], doing: [], review: [], done: [] };
    for (const c of cards) grouped[c.status].push(c);
    for (const col of COLUMNS) {
      grouped[col.id].sort((a, b) => Number(b.pendingDecisionCount > 0) - Number(a.pendingDecisionCount > 0));
    }
    return grouped;
  }, [cards]);

  const pendingDecisionCards = useMemo(() => cards.filter(c => c.pendingDecisionCount > 0), [cards]);
  const totalPendingDecisions = useMemo(
    () => pendingDecisionCards.reduce((sum, c) => sum + c.pendingDecisionCount, 0),
    [pendingDecisionCards],
  );

  const onlineAgents = agents.filter(a => a.online);
  const authIssueAgents = agents.filter(a => a.online && ['expired', 'logged_out', 'error'].includes(a.loginState));
  const runningAgents = agents.filter(a => a.activeCards.length > 0);
  const defaultAgent = currentProject?.defaultAgentId
    ? (agents.find(a => a.id === currentProject.defaultAgentId) ?? null)
    : null;

  return (
    <div className="app-shell">
      <div className="main-area">
        {/* Single-Row Minimal Topbar */}
        <header className="topbar">
          <div className="topbar-left">
            <span className="brand-mark">Slate</span>
            <span className="topbar-slash" aria-hidden="true">
              /
            </span>
            <ProjectMenu
              projects={projects}
              currentProject={currentProject}
              onSelectProject={setSelectedProjectId}
              onCreateProject={() => openProjectModal('create')}
              onEditProject={() => openProjectModal('edit')}
            />
          </div>

          <div className="topbar-right">
            <div className="topbar-filters">
              <div className="search-box compact">
                <Search size={13} />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="搜索任务…"
                  aria-label="搜索标题、正文或标签"
                />
                {search && (
                  <button type="button" className="search-clear" aria-label="清空搜索" onClick={() => setSearch('')}>
                    <X size={12} />
                  </button>
                )}
              </div>

              <FilterPopover
                agents={agents}
                filterAgentId={filterAgentId}
                includeArchived={includeArchived}
                onChangeAgentId={setFilterAgentId}
                onToggleArchived={() => setIncludeArchived(v => !v)}
                onReset={() => {
                  setFilterAgentId('');
                  setIncludeArchived(false);
                }}
              />
            </div>

            <span className="topbar-divider" aria-hidden="true" />

            <div className="topbar-actions">
              <button
                type="button"
                className={`agent-pill has-tooltip ${authIssueAgents.length ? 'danger' : runningAgents.length ? 'accent' : onlineAgents.length ? 'success' : 'neutral'}`}
                data-tooltip="管理本机 CLI Agent 状态与接入"
                onClick={() => setAgentDrawerOpen(true)}
              >
                <span
                  className={
                    runningAgents.length
                      ? 'pulse-dot'
                      : `dot tiny ${authIssueAgents.length ? 'danger' : onlineAgents.length ? 'success' : 'warning'}`
                  }
                />
                {authIssueAgents.length > 0
                  ? `${authIssueAgents.length} 个 Agent 登录失效`
                  : runningAgents.length > 0
                    ? `${runningAgents.length} 个 Agent 执行中`
                    : `${onlineAgents.length} 个 Agent 在线`}
              </button>
              <button
                type="button"
                className={`assistant-trigger has-tooltip ${assistantOpen ? 'active' : ''}`}
                data-tooltip="项目助手 · 全局分析与批量整理 (⌘K)"
                aria-pressed={assistantOpen}
                onClick={() => setAssistantOpen(v => !v)}
              >
                <Sparkles size={14} />
                <span className="assistant-trigger-label">助手</span>
              </button>
              <button type="button" className="btn primary small" onClick={() => openCreateCardModal('todo')}>
                <Plus size={15} /> 新建任务
              </button>
            </div>
          </div>
        </header>

        {error && <div className="banner danger mx">{error}</div>}

        {/* Workspace Split: Full-Width 4-Column Kanban + Optional Docked Project Assistant */}
        <div className="workspace-split">
          <div className="kanban-board">
            {COLUMNS.map(col => {
              const colCards = cardsByColumn[col.id];
              const isOver = dragOverCol === col.id;
              return (
                <section
                  key={col.id}
                  className={`kanban-col col-${col.id} ${isOver ? 'drag-over' : ''}`}
                  onDragOver={e => {
                    e.preventDefault();
                    if (dragOverCol !== col.id) setDragOverCol(col.id);
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragOverCol(prev => (prev === col.id ? null : prev));
                    }
                  }}
                  onDrop={e => onDropColumn(e, col.id)}
                >
                  <div className="col-head">
                    <div className="col-title">
                      <span className={`status-dot ${col.id}`} />
                      <h2>{col.label}</h2>
                      <span className="col-count">{colCards.length}</span>
                    </div>
                  </div>

                  <div className="col-cards">
                    {colCards.map(card => {
                      const hasRunning = card.participants.some(p => p.processing);
                      const needsDecision = card.pendingDecisionCount > 0;
                      const hasMeta =
                        card.priority !== 'medium' ||
                        card.checklistTotal > 0 ||
                        card.outputCount > 0 ||
                        card.commentCount > 0 ||
                        Boolean(card.archivedAt);
                      return (
                        <article
                          key={card.id}
                          draggable
                          onDragStart={e => onDragStart(e, card.id)}
                          onDragEnd={() => {
                            setDraggingId(null);
                            setDragOverCol(null);
                          }}
                          className={`kanban-card ${hasRunning ? 'is-running' : ''} ${needsDecision ? 'needs-decision' : ''} ${selectedCardId === card.id ? 'selected' : ''} ${draggingId === card.id ? 'dragging' : ''}`}
                          onClick={() => openCard(card.id)}
                        >
                          <div className="card-head-row">
                            <h3 className="card-title">{card.title}</h3>
                            {(needsDecision || card.priority === 'high') && (
                              <div className="card-head-badges">
                                {needsDecision && (
                                  <span className="decision-pill">
                                    待确认{card.pendingDecisionCount > 1 ? ` · ${card.pendingDecisionCount}` : ''}
                                  </span>
                                )}
                                {card.priority === 'high' && <span className="prio-pill high">高优</span>}
                              </div>
                            )}
                          </div>
                          {card.bodyPreview && <p className="card-preview">{card.bodyPreview}</p>}

                          {card.tags.length > 0 && (
                            <div className="card-tags">
                              {card.tags.map(t => (
                                <span key={t} className="tag-chip">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}

                          {card.participants.length > 0 && (
                            <div className="card-participants">
                              {card.participants.map(p => (
                                <span
                                  key={p.agentId}
                                  className={`participant-pill ${p.processing ? 'running' : ''}`}
                                  title={p.activityText || p.agentName}
                                >
                                  {p.processing && <span className="pulse-dot" />}
                                  {p.agentName}
                                </span>
                              ))}
                            </div>
                          )}

                          {hasMeta && (
                            <div className="card-foot">
                              {card.priority === 'low' && <span className="prio-pill low">{priorityLabels.low}</span>}
                              {card.archivedAt && <span className="tag-chip muted">已归档</span>}
                              {card.checklistTotal > 0 && (
                                <span>
                                  <CheckSquare size={12} /> {card.checklistDone}/{card.checklistTotal}
                                </span>
                              )}
                              {card.outputCount > 0 && (
                                <span>
                                  <Paperclip size={12} /> {card.outputCount}
                                </span>
                              )}
                              {card.commentCount > 0 && (
                                <span>
                                  <MessageSquare size={12} /> {card.commentCount}
                                </span>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}

                    {quickAddCol === col.id ? (
                      <form className="quick-add-card" onSubmit={e => void submitQuickAdd(e, col.id)}>
                        <input
                          autoFocus
                          value={quickTitle}
                          onChange={e => setQuickTitle(e.target.value)}
                          placeholder="输入一句话标题，回车建卡…"
                          onKeyDown={e => {
                            if (e.key === 'Escape') setQuickAddCol(null);
                          }}
                        />
                        {defaultAgent && (
                          <label className="quick-wake-toggle">
                            <input
                              type="checkbox"
                              checked={quickWakeDefault}
                              onChange={e => setQuickWakeDefault(e.target.checked)}
                            />
                            <span>自动唤醒主 Agent：{defaultAgent.name}</span>
                          </label>
                        )}
                        <div className="quick-add-actions">
                          <button type="submit" className="btn primary xs">
                            创建
                          </button>
                          <button type="button" className="btn ghost xs" onClick={() => setQuickAddCol(null)}>
                            取消
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="col-quick-add-btn"
                        onClick={() => {
                          setQuickAddCol(col.id);
                          setQuickTitle('');
                          setQuickWakeDefault(Boolean(defaultAgent));
                        }}
                      >
                        <Plus size={14} /> 添加任务
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>

          {/* Docked Right Split Panel: Project Assistant */}
          <ProjectAssistantPanel
            open={assistantOpen}
            project={currentProject}
            agents={agents}
            refreshTick={refreshTick}
            onClose={() => setAssistantOpen(false)}
            onOpenCard={id => openCard(id)}
            onOpenAgents={() => setAgentDrawerOpen(true)}
            onBoardChanged={loadAll}
            onToast={message => showToast({ message })}
          />
        </div>
      </div>

      {/* Bottom 32px Status Bar */}
      <footer className="status-bar" role="contentinfo" aria-label="项目与看板状态栏">
        <div className="status-bar-left">
          {currentProject && (
            <>
              <button
                type="button"
                className={`status-bar-item has-tooltip tooltip-top tooltip-left ${currentProject.rootPath ? '' : 'muted'}`}
                data-tooltip={
                  currentProject.rootPath
                    ? `工作目录：${currentProject.rootPath}（点击修改）`
                    : '点击绑定真实本地仓库路径'
                }
                onClick={() => openProjectModal('edit')}
              >
                <FolderGit2 size={12} />
                <span className="status-bar-text">
                  {currentProject.rootPath
                    ? currentProject.rootPath.split('/').slice(-2).join('/')
                    : '沙箱目录 · 点击绑定仓库'}
                </span>
              </button>
              <span className="status-bar-sep" aria-hidden="true" />
              <button
                type="button"
                className={`status-bar-item has-tooltip tooltip-top ${defaultAgent ? '' : 'muted'}`}
                data-tooltip="点击切换或取消项目默认主 Agent"
                onClick={() => openProjectModal('edit')}
              >
                <Star
                  size={12}
                  fill={defaultAgent ? 'currentColor' : 'none'}
                  className={defaultAgent ? 'status-star-icon' : ''}
                />
                <span className="status-bar-text">
                  {defaultAgent ? `默认主 Agent：${defaultAgent.name}` : '默认主 Agent：未设置'}
                </span>
              </button>
            </>
          )}
        </div>

        {((!createCardOpen &&
          draftRun &&
          (draftRun.status === 'queued' || draftRun.status === 'running' || draftRun.status === 'succeeded')) ||
          pendingDecisionCards.length > 0) && (
          <div className="status-bar-center">
            {pendingDecisionCards.length > 0 && (
              <button
                type="button"
                className="status-decision-pill"
                onClick={() => openCard(pendingDecisionCards[0]!.id)}
              >
                <span className="dot tiny warning" />
                <span>{totalPendingDecisions} 项待确认 · 点击处理</span>
              </button>
            )}
            {!createCardOpen &&
              draftRun &&
              (draftRun.status === 'queued' || draftRun.status === 'running' || draftRun.status === 'succeeded') && (
                <button type="button" className="status-ai-pill" onClick={() => setCreateCardOpen(true)}>
                  <span className={draftRun.status === 'succeeded' ? 'dot tiny accent' : 'pulse-dot'} />
                  <span>
                    {draftRun.status === 'succeeded'
                      ? `AI 建卡草稿已就绪（${draftRun.result?.drafts.length ?? 1} 张）· 点击核对`
                      : `${draftRun.agentName} 正在整理建卡草稿…`}
                  </span>
                </button>
              )}
          </div>
        )}

        <div className="status-bar-right">
          <div className="status-counts">
            {COLUMNS.map(col => (
              <span key={col.id} className="status-stat-item">
                <span className={`status-dot tiny ${col.id}`} />
                <span>
                  {col.label} {cardsByColumn[col.id].length}
                </span>
              </span>
            ))}
          </div>
          <span className="status-bar-sep" aria-hidden="true" />
          <span className="status-stat-total">
            {search.trim() || filterAgentId
              ? `筛选 ${cards.length} 项`
              : includeArchived
                ? `共 ${cards.length} 项（含归档）`
                : `共 ${cards.length} 项任务`}
          </span>
        </div>
      </footer>

      {/* Card Detail Drawer */}
      <CardDrawer
        cardId={selectedCardId}
        project={currentProject}
        agents={agents}
        refreshTick={refreshTick}
        onClose={() => openCard(null)}
        onChanged={loadAll}
        onSelectCard={id => openCard(id)}
      />

      {/* Agent Management Drawer */}
      <AgentDrawer
        open={agentDrawerOpen}
        onClose={() => setAgentDrawerOpen(false)}
        agents={agents}
        currentProject={currentProject}
        onRefresh={loadAll}
        onOpenCard={id => openCard(id)}
      />

      {/* Zero-Layout-Shift Floating Toast */}
      {toast && (
        <div className="floating-toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="text-link xs"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          <button type="button" className="icon-btn xs" aria-label="关闭提示" onClick={() => setToast(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Create Card Modal (AI 建卡 | 手动表单) */}
      <CreateCardModal
        open={createCardOpen}
        initialStatus={createInitialStatus}
        project={currentProject}
        cards={cards}
        agents={agents}
        draftRun={draftRun}
        onDraftRunChange={setDraftRun}
        onClose={() => {
          setCreateCardOpen(false);
          if (draftRun?.status === 'failed' || draftRun?.status === 'cancelled') setDraftRun(null);
        }}
        onMinimize={() => setCreateCardOpen(false)}
        onOpenCard={id => openCard(id)}
        onOpenAgents={() => setAgentDrawerOpen(true)}
        onCreated={handleCardsCreated}
      />

      {/* Project Create/Edit Modal */}
      {projectModal && (
        <div className="modal-overlay" onClick={() => setProjectModal(null)}>
          <form
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="项目设置"
            onClick={e => e.stopPropagation()}
            onSubmit={e => void submitProject(e)}
          >
            <div className="modal-head">
              <h2>{projectModal === 'edit' ? '项目设置' : '新建项目'}</h2>
              <button type="button" className="icon-btn" onClick={() => setProjectModal(null)}>
                <X size={16} />
              </button>
            </div>
            <label className="field">
              <span>项目名称 *</span>
              <input
                autoFocus
                required
                value={projName}
                onChange={e => setProjName(e.target.value)}
                placeholder="例如：Slate / 客户端重构"
              />
            </label>
            <label className="field">
              <span>项目说明</span>
              <input value={projDesc} onChange={e => setProjDesc(e.target.value)} placeholder="一句话描述协作范围" />
            </label>
            <label className="field">
              <span>本机工作目录 / Git 仓库路径（留空则使用默认沙箱）</span>
              <input
                value={projRootPath}
                onChange={e => setProjRootPath(e.target.value)}
                placeholder="/Users/xzhang/vscode_workspace/my-project"
              />
            </label>
            <div className="form-row">
              <div className="field">
                <span>默认主 Agent（建卡未 @ 时自动接手）</span>
                <Select
                  aria-label="默认主 Agent"
                  value={projDefaultAgent}
                  onChange={setProjDefaultAgent}
                  options={[
                    { value: '', label: '不设默认（等你 @ 指定）' },
                    ...agents.map(a => ({ value: a.id, label: `${a.name} (${driverLabels[a.driver]})` })),
                  ]}
                />
              </div>
              <div className="field">
                <span>单卡真并行隔离策略</span>
                <Select
                  aria-label="单卡真并行隔离策略"
                  value={projParallelMode}
                  onChange={setProjParallelMode}
                  options={PARALLEL_MODE_OPTIONS}
                />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => setProjectModal(null)}>
                取消
              </button>
              <button type="submit" className="btn primary">
                保存
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
