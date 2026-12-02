import {
  type AgentInfo,
  type AssistantStreamDelta,
  type CardStatus,
  type CardSummary,
  driverLabels,
  type ParallelMode,
  type Project,
  type ProjectAssistantRun,
  priorityLabels,
} from '@slate/contracts';
import { CheckSquare, MessageSquare, Paperclip, Plus, Search, Sparkles, X } from 'lucide-react';
import {
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AgentDrawer } from './AgentDrawer';
import { api, subscribeBoardStream } from './api';
import { CardDrawer } from './CardDrawer';
import { CreateCardModal } from './CreateCardModal';
import { FilterPopover } from './FilterPopover';
import { ProjectAssistantPanel } from './ProjectAssistantPanel';
import { ProjectMenu } from './ProjectMenu';
import { Select } from './Select';
import { StatusBarProjectControls } from './StatusBarProjectControls';

const COLUMNS: { id: CardStatus; label: string; dotColor: string }[] = [
  { id: 'todo', label: '待办', dotColor: '#2563eb' },
  { id: 'doing', label: '进行中', dotColor: '#ff6b35' },
  { id: 'review', label: '待验收', dotColor: '#eab308' },
  { id: 'done', label: '已完成', dotColor: '#06d6a0' },
];

const PARALLEL_MODE_OPTIONS: { value: ParallelMode; label: string; description: string; hint: string }[] = [
  {
    value: 'auto',
    label: '自动隔离（推荐）',
    description: 'Git 仓库自动建独立分支（Worktree），普通目录分文件夹，防止互相覆盖',
    hint: 'Git 用独立分支，普通目录分文件夹，防覆盖',
  },
  {
    value: 'isolated_dir',
    label: '独立子目录',
    description: '在 .slate-actors/ 下按任务各自运行，不创建 Git 分支',
    hint: '在 .slate-actors/ 下各自运行，不建分支',
  },
  {
    value: 'shared',
    label: '直接改原目录',
    description: '直接在当前项目目录修改文件；多 Agent 同时写可能冲突',
    hint: '直接改原目录，多 Agent 同时写可能冲突',
  },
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
  const [initialLoading, setInitialLoading] = useState(true);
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
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');
  const quickAddTriggerRef = useRef<HTMLButtonElement>(null);

  // Full modals & background AI draft run
  const [createCardOpen, setCreateCardOpen] = useState(false);
  const [createInitialStatus, setCreateInitialStatus] = useState<CardStatus>('todo');
  const [draftRun, setDraftRun] = useState<ProjectAssistantRun | null>(null);
  const [streamByRunId, setStreamByRunId] = useState<Record<string, AssistantStreamDelta>>({});

  const [projectModal, setProjectModal] = useState<'create' | 'edit' | null>(null);
  const [projName, setProjName] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [projRootPath, setProjRootPath] = useState('');
  const [projDefaultAgent, setProjDefaultAgent] = useState('');
  const [projParallelMode, setProjParallelMode] = useState<ParallelMode>('auto');
  const [projSaving, setProjSaving] = useState(false);
  const [projError, setProjError] = useState('');

  const currentProject = useMemo(
    () => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
    [projects, selectedProjectId],
  );

  const projectModalAgents = useMemo(() => {
    if (projectModal === 'edit' && currentProject) {
      return agents.filter(a => !a.projectId || a.projectId === currentProject.id);
    }
    return agents.filter(a => !a.projectId);
  }, [agents, projectModal, currentProject]);

  const closeProjectModal = useCallback(() => {
    if (projSaving) return;
    setProjectModal(null);
    setProjError('');
  }, [projSaving]);

  function preventImeEnterSubmit(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && e.nativeEvent.isComposing) {
      e.preventDefault();
    }
  }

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
      if (!signal.aborted && seq === loadSeqRef.current) {
        setInitialLoading(false);
      }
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
    const unsub = subscribeBoardStream(
      () => {
        void loadAllRef.current();
      },
      {
        onAssistantDelta: delta => {
          setStreamByRunId(prev => ({ ...prev, [delta.runId]: delta }));
        },
      },
    );
    return unsub;
  }, []);

  const showToast = useCallback((next: FloatingToastState) => {
    setToast(next);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  // Escape closes project modal unless Select dropdown is open, IME is composing, or submit is in flight
  useEffect(() => {
    if (!projectModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('.ui-select-menu')) return;
      e.preventDefault();
      if (projSaving) return;
      closeProjectModal();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [projectModal, projSaving, closeProjectModal]);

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

  const activeDraftRunId =
    draftRun && (draftRun.status === 'queued' || draftRun.status === 'running') ? draftRun.id : null;
  const draftSyncTickRef = useRef(refreshTick);

  // Keep active AI card draft run synced with SSE updates & short fallback poll
  useEffect(() => {
    if (!activeDraftRunId) return;
    const controller = new AbortController();
    const sync = async () => {
      try {
        const latest = await api<ProjectAssistantRun>(`/assistant/runs/${activeDraftRunId}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setDraftRun(latest);
      } catch {
        // Ignore transient or aborted fetch errors
      }
    };
    void sync();
    const timer = window.setInterval(() => {
      void sync();
    }, 3000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeDraftRunId]);

  useEffect(() => {
    if (draftSyncTickRef.current === refreshTick) return;
    draftSyncTickRef.current = refreshTick;
    if (!activeDraftRunId) return;
    const controller = new AbortController();
    void api<ProjectAssistantRun>(`/assistant/runs/${activeDraftRunId}`, { signal: controller.signal })
      .then(latest => {
        if (!controller.signal.aborted) setDraftRun(latest);
      })
      .catch(() => {
        // Ignore transient or aborted fetch errors
      });
    return () => controller.abort();
  }, [activeDraftRunId, refreshTick]);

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

  const closeQuickAdd = useCallback((restoreFocus = false) => {
    setQuickAddCol(null);
    setQuickError('');
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        quickAddTriggerRef.current?.focus();
      });
    }
  }, []);

  async function submitQuickAdd(e: FormEvent, status: CardStatus) {
    e.preventDefault();
    if (quickSaving || !currentProject) return;
    const title = quickTitle.trim();
    if (!title) {
      setQuickError('请输入任务标题');
      return;
    }
    const targetProjectId = currentProject.id;
    const wakeDefault = quickWakeDefault;
    const currentDefaultAgentId = currentProject.defaultAgentId;
    setQuickSaving(true);
    setQuickError('');
    try {
      await api('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: targetProjectId,
          title,
          status,
          skipDefaultAgent: !wakeDefault,
        }),
      });
      setQuickTitle('');
      setQuickError('');
      setQuickAddCol(null);
      await loadAll();
      const trimmedSearch = search.trim().toLowerCase();
      const hiddenBySearch = Boolean(trimmedSearch) && !title.toLowerCase().includes(trimmedSearch);
      const hiddenByAgent =
        Boolean(filterAgentId) && (!wakeDefault || !currentDefaultAgentId || filterAgentId !== currentDefaultAgentId);
      if (hiddenBySearch || hiddenByAgent) {
        showToast({
          message: '已创建卡片（可能被当前筛选隐藏）',
          actionLabel: '清空筛选查看',
          onAction: () => {
            setSearch('');
            setFilterAgentId('');
          },
        });
      }
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : '快速建卡失败');
    } finally {
      setQuickSaving(false);
    }
  }

  function openProjectModal(mode: 'create' | 'edit') {
    const eligible =
      mode === 'edit' && currentProject
        ? agents.filter(a => !a.projectId || a.projectId === currentProject.id)
        : agents.filter(a => !a.projectId);
    const fallbackAgentId = (eligible.find(a => a.online) ?? eligible[0])?.id ?? '';
    setProjError('');
    if (mode === 'edit' && currentProject) {
      const validDefaultAgentId =
        currentProject.defaultAgentId && eligible.some(a => a.id === currentProject.defaultAgentId)
          ? currentProject.defaultAgentId
          : '';
      setProjName(currentProject.name);
      setProjDesc(currentProject.description);
      setProjRootPath(currentProject.rootPath);
      setProjDefaultAgent(validDefaultAgentId);
      setProjParallelMode(currentProject.parallelMode === 'worktree' ? 'auto' : currentProject.parallelMode);
    } else {
      setProjName('');
      setProjDesc('');
      setProjRootPath('');
      setProjDefaultAgent(fallbackAgentId);
      setProjParallelMode('auto');
    }
    setProjectModal(mode);
  }

  async function submitProject(e: FormEvent) {
    e.preventDefault();
    if (projSaving) return;
    if (!projName.trim()) {
      setProjError('请输入项目名称');
      return;
    }
    setProjSaving(true);
    setProjError('');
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
      setProjError('');
      await loadAll();
    } catch (err) {
      setProjError(err instanceof Error ? err.message : '保存项目失败');
    } finally {
      setProjSaving(false);
    }
  }

  async function quickUpdateRootPath(rootPath: string) {
    if (!currentProject) return;
    await api(`/projects/${currentProject.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ rootPath }),
    });
    await loadAll();
    showToast({
      message: rootPath ? `工作目录已更新：${rootPath.split('/').slice(-2).join('/')}` : '已切换为默认沙箱目录',
    });
  }

  async function quickUpdateDefaultAgent(agentId: string | null) {
    if (!currentProject) return;
    await api(`/projects/${currentProject.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultAgentId: agentId }),
    });
    await loadAll();
    if (agentId === null) {
      showToast({ message: '已取消项目默认 Agent' });
      return;
    }
    const picked = agents.find(a => a.id === agentId);
    if (picked) {
      showToast({ message: `默认 Agent 已切换为 ${picked.name}` });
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
            <span className="brand-mark">
              <svg className="brand-slabs" width="18" height="20" viewBox="0 0 18 20" fill="none" aria-hidden="true">
                <g transform="translate(4.5 0) skewX(-14)">
                  <rect x="0.5" y="2" width="6.5" height="15" rx="2" fill="var(--citrus-cta)" />
                  <rect x="8.5" y="5.5" width="4.2" height="11.5" rx="1.5" fill="var(--accent)" />
                </g>
              </svg>
              <span className="brand-word">slate</span>
            </span>
            <span className="topbar-slash" aria-hidden="true">
              /
            </span>
            <ProjectMenu
              projects={projects}
              currentProject={currentProject}
              onSelectProject={id => {
                setSelectedProjectId(id);
                if (!quickSaving) {
                  setQuickAddCol(null);
                  setQuickError('');
                }
              }}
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

        {error && (
          <div className="banner danger mx banner-with-action" role="alert">
            <span>{error}</span>
            <div className="banner-actions">
              <button type="button" className="btn ghost xs" onClick={() => void loadAll()}>
                重试
              </button>
              <button type="button" className="icon-btn xs" aria-label="关闭错误提示" onClick={() => setError('')}>
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {!initialLoading && !error && cards.length === 0 && (search.trim() || filterAgentId) && (
          <div className="board-filter-empty mx" role="status">
            <span>当前搜索或筛选条件下没有匹配的任务。</span>
            <button
              type="button"
              className="btn ghost xs"
              onClick={() => {
                setSearch('');
                setFilterAgentId('');
              }}
            >
              清空筛选
            </button>
          </div>
        )}

        {/* Workspace Split: Full-Width 4-Column Kanban + Optional Docked Project Assistant */}
        <div className="workspace-split">
          <div className="kanban-board" aria-busy={initialLoading}>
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
                      <span className="col-count">{initialLoading ? '…' : colCards.length}</span>
                    </div>
                  </div>

                  <div className="col-cards">
                    {initialLoading ? (
                      <>
                        <div className="kanban-card-skeleton" aria-hidden="true">
                          <span className="skeleton-line w-75" />
                          <span className="skeleton-line w-100" />
                          <span className="skeleton-line w-45" />
                        </div>
                        <div className="kanban-card-skeleton" aria-hidden="true">
                          <span className="skeleton-line w-60" />
                          <span className="skeleton-line w-90" />
                        </div>
                      </>
                    ) : colCards.length === 0 && quickAddCol !== col.id ? (
                      <p className="col-empty-hint">
                        {search.trim() || filterAgentId ? '无匹配任务' : `暂无${col.label}任务`}
                      </p>
                    ) : null}

                    {!initialLoading &&
                      colCards.map(card => {
                        const hasRunning = card.participants.some(p => p.processing);
                        const needsDecision = card.pendingDecisionCount > 0;
                        const hasMeta =
                          card.priority !== 'medium' ||
                          card.checklistTotal > 0 ||
                          card.outputCount > 0 ||
                          card.commentCount > 0 ||
                          Boolean(card.archivedAt);
                        return (
                          <div
                            key={card.id}
                            role="button"
                            tabIndex={0}
                            draggable
                            onDragStart={e => onDragStart(e, card.id)}
                            onDragEnd={() => {
                              setDraggingId(null);
                              setDragOverCol(null);
                            }}
                            className={`kanban-card ${hasRunning ? 'is-running' : ''} ${needsDecision ? 'needs-decision' : ''} ${selectedCardId === card.id ? 'selected' : ''} ${draggingId === card.id ? 'dragging' : ''}`}
                            onClick={() => openCard(card.id)}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openCard(card.id);
                              }
                            }}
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
                          </div>
                        );
                      })}

                    {col.id === 'todo' &&
                      (quickAddCol === col.id ? (
                        <form
                          className={`quick-add-card ${quickError ? 'has-error' : ''}`}
                          onSubmit={e => void submitQuickAdd(e, col.id)}
                          onKeyDown={e => {
                            if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              if (!quickSaving) {
                                closeQuickAdd(true);
                              }
                            }
                          }}
                        >
                          <input
                            autoFocus
                            value={quickTitle}
                            disabled={quickSaving}
                            onChange={e => {
                              setQuickTitle(e.target.value);
                              if (quickError) setQuickError('');
                            }}
                            placeholder="输入一句话标题，回车建卡…"
                            aria-label="快速添加任务标题"
                            aria-invalid={Boolean(quickError)}
                            onKeyDown={preventImeEnterSubmit}
                          />
                          {defaultAgent && (
                            <label className={`quick-wake-toggle ${quickSaving ? 'disabled' : ''}`}>
                              <input
                                type="checkbox"
                                checked={quickWakeDefault}
                                disabled={quickSaving}
                                onChange={e => setQuickWakeDefault(e.target.checked)}
                              />
                              <span>自动唤醒默认 Agent：{defaultAgent.name}</span>
                            </label>
                          )}
                          {quickError && (
                            <div className="quick-add-error" role="alert">
                              {quickError}
                            </div>
                          )}
                          <div className="quick-add-actions">
                            <button
                              type="submit"
                              className="btn primary xs"
                              disabled={quickSaving || !quickTitle.trim()}
                            >
                              {quickSaving ? '创建中…' : '创建任务'}
                            </button>
                            <button
                              type="button"
                              className="btn ghost xs"
                              disabled={quickSaving}
                              onClick={() => closeQuickAdd(true)}
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      ) : (
                        <button
                          ref={quickAddTriggerRef}
                          type="button"
                          className="col-quick-add-btn"
                          disabled={initialLoading || !currentProject}
                          onClick={() => {
                            setQuickAddCol(col.id);
                            setQuickTitle('');
                            setQuickError('');
                            setQuickWakeDefault(Boolean(defaultAgent));
                          }}
                        >
                          <Plus size={14} /> 快速添加
                        </button>
                      ))}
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
            streamByRunId={streamByRunId}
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
            <StatusBarProjectControls
              key={currentProject.id}
              project={currentProject}
              agents={agents}
              defaultAgent={defaultAgent}
              onUpdateRootPath={quickUpdateRootPath}
              onUpdateDefaultAgent={quickUpdateDefaultAgent}
              onOpenAgents={() => setAgentDrawerOpen(true)}
            />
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
        streamState={draftRun ? streamByRunId[draftRun.id] : undefined}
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
        <div className="modal-overlay" onClick={closeProjectModal}>
          <form
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-label={projectModal === 'edit' ? '项目设置' : '新建项目'}
            onClick={e => e.stopPropagation()}
            onSubmit={e => void submitProject(e)}
          >
            <div className="modal-head">
              <h2>{projectModal === 'edit' ? '项目设置' : '新建项目'}</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭窗口"
                disabled={projSaving}
                onClick={closeProjectModal}
              >
                <X size={16} />
              </button>
            </div>
            {projError && (
              <div className="banner danger" role="alert">
                {projError}
              </div>
            )}
            <label className="field">
              <span>项目名称 *</span>
              <input
                autoFocus
                required
                disabled={projSaving}
                value={projName}
                onChange={e => {
                  setProjName(e.target.value);
                  if (projError) setProjError('');
                }}
                onKeyDown={preventImeEnterSubmit}
                placeholder="例如：Slate / 客户端重构"
              />
            </label>
            <label className="field">
              <span>项目说明</span>
              <input
                disabled={projSaving}
                value={projDesc}
                onChange={e => setProjDesc(e.target.value)}
                onKeyDown={preventImeEnterSubmit}
                placeholder="一句话描述协作范围"
              />
            </label>
            <label className="field">
              <span>本机工作目录 / Git 仓库路径（留空则使用默认沙箱）</span>
              <input
                disabled={projSaving}
                value={projRootPath}
                onChange={e => {
                  setProjRootPath(e.target.value);
                  if (projError) setProjError('');
                }}
                onKeyDown={preventImeEnterSubmit}
                placeholder="~/workspace/my-project"
              />
            </label>
            <div className="form-row">
              <div className="field">
                <span>默认 Agent</span>
                <Select
                  aria-label="默认 Agent"
                  value={projDefaultAgent}
                  onChange={v => {
                    setProjDefaultAgent(v);
                    if (projError) setProjError('');
                  }}
                  placeholder={projectModalAgents.length > 0 ? '不自动指派（手动 @ 指定）' : '暂无可用 Agent'}
                  disabled={projSaving || (projectModalAgents.length === 0 && !projDefaultAgent)}
                  options={[
                    { value: '', label: '不自动指派（手动 @ 指定）' },
                    ...projectModalAgents.map(a => {
                      const driverLabel = driverLabels[a.driver];
                      const label =
                        driverLabel.toLowerCase() === a.name.trim().toLowerCase()
                          ? a.name
                          : `${a.name} (${driverLabel})`;
                      return { value: a.id, label };
                    }),
                  ]}
                />
                <small className="field-hint">建卡未 @ 指定时自动接手</small>
              </div>
              <div className="field">
                <span>Agent 工作区</span>
                <Select
                  aria-label="Agent 工作区"
                  value={projParallelMode}
                  onChange={setProjParallelMode}
                  disabled={projSaving}
                  options={PARALLEL_MODE_OPTIONS}
                />
                <small className="field-hint">
                  {projRootPath.trim()
                    ? (PARALLEL_MODE_OPTIONS.find(o => o.value === projParallelMode)?.hint ?? '')
                    : '未填本机目录时默认在内置沙箱隔离运行'}
                </small>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={projSaving} onClick={closeProjectModal}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={projSaving || !projName.trim()}>
                {projSaving
                  ? projectModal === 'edit'
                    ? '保存中…'
                    : '创建中…'
                  : projectModal === 'edit'
                    ? '保存更改'
                    : '创建项目'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
