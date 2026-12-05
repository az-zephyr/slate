import type {
  AgentInfo,
  AssistantStreamDelta,
  CardRunStepStreamEvent,
  CardStatus,
  CardSummary,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import { Plus, Search, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentDrawer } from './AgentDrawer';
import { api, subscribeBoardStream } from './api';
import {
  buildCardsQueryString,
  buildCardUrl,
  buildProjectUrl,
  resolveInitialProjectId,
  SEARCH_DEBOUNCE_MS,
  SELECTED_PROJECT_STORAGE_KEY,
} from './board-state';
import { CardDrawer } from './CardDrawer';
import { CreateCardModal } from './CreateCardModal';
import { getEffectiveDefaultAgent } from './card-drawer/utils';
import { FilterPopover } from './FilterPopover';
import { BOARD_COLUMNS, KanbanBoard, type QuickCardCreatedInfo } from './KanbanBoard';
import { ProjectAssistantPanel } from './ProjectAssistantPanel';
import { ProjectMenu } from './ProjectMenu';
import { ProjectModal } from './ProjectModal';
import { StatusBarProjectControls } from './StatusBarProjectControls';

interface FloatingToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

function readStoredProjectId(): string | null {
  try {
    return window.localStorage.getItem(SELECTED_PROJECT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredProjectId(projectId: string) {
  try {
    if (projectId) window.localStorage.setItem(SELECTED_PROJECT_STORAGE_KEY, projectId);
    else window.localStorage.removeItem(SELECTED_PROJECT_STORAGE_KEY);
  } catch {
    // Ignore storage quota or restricted browser context errors
  }
}

function syncProjectUrl(projectId: string) {
  const nextUrl = buildProjectUrl(location.pathname, location.search, location.hash, projectId);
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  if (nextUrl !== currentUrl) {
    history.replaceState(null, '', nextUrl);
  }
}

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() =>
    resolveInitialProjectId(location.search, readStoredProjectId()),
  );
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() =>
    /^#card=[0-9a-f-]{36}$/.test(location.hash) ? location.hash.slice(6) : null,
  );
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterAgentId, setFilterAgentId] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<FloatingToastState | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const retryingRef = useRef(false);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const cardsSeqRef = useRef(0);
  const cardsAbortRef = useRef<AbortController | null>(null);
  const hasLoadedMetaRef = useRef(false);

  // Full modals & background AI draft run
  const [createCardOpen, setCreateCardOpen] = useState(false);
  const [createInitialStatus, setCreateInitialStatus] = useState<CardStatus>('todo');
  const [draftRun, setDraftRun] = useState<ProjectAssistantRun | null>(null);
  const [streamByRunId, setStreamByRunId] = useState<Record<string, AssistantStreamDelta>>({});
  const [projectModal, setProjectModal] = useState<'create' | 'edit' | null>(null);

  const currentProject = useMemo(
    () => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
    [projects, selectedProjectId],
  );

  const closeProjectModal = useCallback(() => {
    setProjectModal(null);
  }, []);

  const clearFilters = useCallback(() => {
    setSearch('');
    setDebouncedSearch('');
    setFilterAgentId('');
  }, []);

  useEffect(() => {
    const normalized = search.trim();
    if (!normalized) {
      setDebouncedSearch('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(normalized);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const filtersRef = useRef({
    search: debouncedSearch,
    filterAgentId,
    includeArchived,
  });
  filtersRef.current = {
    search: debouncedSearch,
    filterAgentId,
    includeArchived,
  };

  const activeProjectIdRef = useRef('');
  activeProjectIdRef.current = currentProject?.id ?? selectedProjectId;

  const loadCards = useCallback(async () => {
    if (!hasLoadedMetaRef.current) return;
    const seq = ++cardsSeqRef.current;
    cardsAbortRef.current?.abort();
    const controller = new AbortController();
    cardsAbortRef.current = controller;
    const { signal } = controller;

    try {
      const qs = buildCardsQueryString({
        projectId: activeProjectIdRef.current,
        search: filtersRef.current.search,
        agentId: filtersRef.current.filterAgentId,
        includeArchived: filtersRef.current.includeArchived,
      });
      const cardList = await api<CardSummary[]>(`/cards?${qs}`, { signal });
      if (signal.aborted || seq !== cardsSeqRef.current) return;

      setCards(cardList);
      setError('');
    } catch (err) {
      if (signal.aborted || seq !== cardsSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载看板数据失败');
    } finally {
      if (cardsAbortRef.current === controller) {
        cardsAbortRef.current = null;
      }
    }
  }, []);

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

      const isFirstMetaLoad = !hasLoadedMetaRef.current;
      hasLoadedMetaRef.current = true;
      setProjects(projList);
      setAgents(agentRes.agents);
      const activeProjId = projList.find(p => p.id === selectedProjectId)?.id ?? projList[0]?.id ?? '';
      if (activeProjId !== selectedProjectId) {
        setSelectedProjectId(activeProjId);
      }
      if (isFirstMetaLoad || activeProjId !== selectedProjectId) {
        writeStoredProjectId(activeProjId);
      }
      syncProjectUrl(activeProjId);

      const cardsSeq = ++cardsSeqRef.current;
      cardsAbortRef.current?.abort();
      const cardsController = new AbortController();
      cardsAbortRef.current = cardsController;
      const abortCards = () => cardsController.abort();
      signal.addEventListener('abort', abortCards, { once: true });

      try {
        const qs = buildCardsQueryString({
          projectId: activeProjId,
          search: filtersRef.current.search,
          agentId: filtersRef.current.filterAgentId,
          includeArchived: filtersRef.current.includeArchived,
        });
        const cardList = await api<CardSummary[]>(`/cards?${qs}`, { signal: cardsController.signal });
        if (!cardsController.signal.aborted && cardsSeq === cardsSeqRef.current) {
          setCards(cardList);
        }
      } catch (cardErr) {
        if (!cardsController.signal.aborted && cardsSeq === cardsSeqRef.current) {
          throw cardErr;
        }
      } finally {
        signal.removeEventListener('abort', abortCards);
        if (cardsAbortRef.current === cardsController) {
          cardsAbortRef.current = null;
        }
      }

      if (signal.aborted || seq !== loadSeqRef.current) return;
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
  }, [selectedProjectId]);

  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  const handleRetryLoad = useCallback(async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    try {
      await loadAll();
    } finally {
      retryingRef.current = false;
      setRetrying(false);
    }
  }, [loadAll]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filterQueryKey = `${debouncedSearch}\0${filterAgentId}\0${includeArchived ? '1' : '0'}`;
  const lastFilterQueryKeyRef = useRef(filterQueryKey);

  useEffect(() => {
    if (lastFilterQueryKeyRef.current === filterQueryKey) return;
    lastFilterQueryKeyRef.current = filterQueryKey;
    void loadCards();
  }, [filterQueryKey, loadCards]);

  useEffect(
    () => () => {
      loadAbortRef.current?.abort();
      cardsAbortRef.current?.abort();
    },
    [],
  );

  const runStepListenersRef = useRef(new Set<(event: CardRunStepStreamEvent) => void>());
  const subscribeRunSteps = useCallback((listener: (event: CardRunStepStreamEvent) => void) => {
    runStepListenersRef.current.add(listener);
    return () => {
      runStepListenersRef.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    const unsub = subscribeBoardStream(
      () => {
        void loadAllRef.current();
      },
      {
        onAssistantDelta: delta => {
          setStreamByRunId(prev => {
            const cur = prev[delta.runId];
            if (
              cur &&
              cur.text === delta.text &&
              cur.stage === delta.stage &&
              cur.activityText === delta.activityText
            ) {
              return prev;
            }
            const recent = Object.entries(prev)
              .filter(([id]) => id !== delta.runId)
              .slice(-5);
            return Object.fromEntries([...recent, [delta.runId, delta]]);
          });
        },
        onCardRunStep: event => {
          for (const listener of runStepListenersRef.current) {
            listener(event);
          }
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

  const openCard = useCallback((id: string | null) => {
    setSelectedCardId(id);
    history.replaceState(null, '', buildCardUrl(location.pathname, location.search, id));
  }, []);

  const selectProject = useCallback((projectId: string) => {
    setSelectedProjectId(projectId);
    writeStoredProjectId(projectId);
    syncProjectUrl(projectId);
  }, []);

  function openCreateCardModal(status: CardStatus = 'todo') {
    setCreateInitialStatus(status);
    setCreateCardOpen(true);
  }

  async function handleCardsCreated(createdList: { id: string; defaultAgentId: string | null }[]) {
    setCreateCardOpen(false);
    await loadAll();
    const activeSearch = debouncedSearch || search.trim();
    const hasFilter = Boolean(activeSearch || filterAgentId);
    if (hasFilter) {
      const hiddenLikely =
        Boolean(activeSearch) || createdList.some(c => filterAgentId && c.defaultAgentId !== filterAgentId);
      if (hiddenLikely) {
        showToast({
          message: `已创建 ${createdList.length} 张卡片（可能被当前筛选隐藏）`,
          actionLabel: '清空筛选查看',
          onAction: clearFilters,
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

  const handleQuickCardCreated = useCallback(
    async ({ title }: QuickCardCreatedInfo) => {
      await loadAll();
      const trimmedSearch = debouncedSearch.toLowerCase();
      const hiddenBySearch = Boolean(trimmedSearch) && !title.toLowerCase().includes(trimmedSearch);
      const hiddenByAgent = Boolean(filterAgentId);
      if (hiddenBySearch || hiddenByAgent) {
        showToast({
          message: '已创建卡片（可能被当前筛选隐藏）',
          actionLabel: '清空筛选查看',
          onAction: clearFilters,
        });
      }
    },
    [loadAll, debouncedSearch, filterAgentId, showToast, clearFilters],
  );

  const handleProjectSaved = useCallback(
    (createdProjectId?: string) => {
      setProjectModal(null);
      if (createdProjectId) {
        selectProject(createdProjectId);
        return;
      }
      void loadAll();
    },
    [loadAll, selectProject],
  );

  async function quickUpdateRootPath(rootPath: string) {
    if (!currentProject) return;
    await api(`/projects/${currentProject.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ rootPath }),
    });
    await loadAll();
    showToast({
      message: rootPath ? `本机目录已更新：${rootPath.split('/').slice(-2).join('/')}` : '已切换为临时目录',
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
      showToast({ message: '已取消默认 Agent' });
      return;
    }
    const picked = agents.find(a => a.id === agentId);
    if (picked) {
      showToast({ message: `默认 Agent 已切换为 ${picked.name}` });
    }
  }

  const moveCard = useCallback(
    async (cardId: string, status: CardStatus) => {
      const targetCard = cards.find(c => c.id === cardId);
      if (targetCard && targetCard.status === status) return;

      const startingFromTodo = targetCard?.status === 'todo' && status === 'doing';
      const stoppingToTodo =
        Boolean(targetCard) &&
        targetCard!.status !== 'todo' &&
        status === 'todo' &&
        targetCard!.participants.some(p => p.processing || p.state === 'running');
      const projectId = targetCard?.projectId ?? currentProject?.id ?? '';
      const cardDefaultAgent = targetCard?.defaultAgentId
        ? (agents.find(a => a.id === targetCard.defaultAgentId) ?? null)
        : null;
      const projectDefaultAgent = currentProject?.defaultAgentId
        ? (agents.find(a => a.id === currentProject.defaultAgentId) ?? null)
        : null;
      const effectiveAgent = projectId
        ? getEffectiveDefaultAgent(cardDefaultAgent, projectDefaultAgent, projectId)
        : null;

      setCards(prev => prev.map(c => (c.id === cardId ? { ...c, status } : c)));
      try {
        await api(`/cards/${cardId}/status`, { method: 'POST', body: JSON.stringify({ status }) });
        await loadAll();
        if (startingFromTodo) {
          showToast({
            message: effectiveAgent ? `已开始执行，正在唤醒 ${effectiveAgent.name}` : '已移入进行中',
          });
        } else if (stoppingToTodo) {
          showToast({ message: '已移回待办，并自动停止正在执行的 Agent' });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '移动卡片失败');
        await loadAll();
      }
    },
    [cards, currentProject, agents, loadAll, showToast],
  );

  const cardsByColumn = useMemo(() => {
    const grouped: Record<CardStatus, CardSummary[]> = { todo: [], doing: [], review: [], done: [] };
    for (const c of cards) grouped[c.status].push(c);
    for (const col of BOARD_COLUMNS) {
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
              <svg className="brand-slabs" width="11" height="22" viewBox="0 0 11 22" fill="none" aria-hidden="true">
                <rect x="0" y="4" width="6.5" height="14" rx="2" transform="skewX(-14)" fill="var(--citrus-cta)" />
                <rect x="7.5" y="7" width="4" height="11" rx="1.5" transform="skewX(-14)" fill="var(--accent)" />
              </svg>
              <span className="brand-word">slate</span>
            </span>
            <span className="topbar-slash" aria-hidden="true">
              /
            </span>
            <ProjectMenu
              projects={projects}
              currentProject={currentProject}
              onSelectProject={selectProject}
              onCreateProject={() => setProjectModal('create')}
              onEditProject={() => setProjectModal('edit')}
            />
          </div>

          <div className="topbar-right">
            <div className="topbar-filters">
              <div className="search-box compact">
                <Search size={13} />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  onKeyDown={e => {
                    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                    if (search || debouncedSearch) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearch('');
                      setDebouncedSearch('');
                    } else {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="搜索任务…"
                  aria-label="搜索标题、正文或标签"
                />
                {search && (
                  <button
                    type="button"
                    className="search-clear"
                    aria-label="清空搜索"
                    onClick={() => {
                      setSearch('');
                      setDebouncedSearch('');
                    }}
                  >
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
                data-tooltip="管理本机 Agent"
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
                data-tooltip="空间助手 (⌘K)"
                aria-pressed={assistantOpen}
                onClick={() => setAssistantOpen(v => !v)}
              >
                <SquareTerminal size={14} />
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
              <button
                type="button"
                className="btn ghost xs"
                disabled={retrying}
                aria-busy={retrying}
                onClick={() => void handleRetryLoad()}
              >
                {retrying ? '重试中…' : '重试'}
              </button>
              <button type="button" className="icon-btn xs" aria-label="关闭错误提示" onClick={() => setError('')}>
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {!initialLoading && !error && cards.length === 0 && (debouncedSearch || filterAgentId) && (
          <div className="board-filter-empty mx" role="status">
            <span>没有匹配的任务</span>
            <button type="button" className="btn ghost xs" onClick={clearFilters}>
              清空筛选
            </button>
          </div>
        )}

        {/* Workspace Split: Full-Width 4-Column Kanban + Optional Docked Project Assistant */}
        <div className="workspace-split">
          <KanbanBoard
            cardsByColumn={cardsByColumn}
            initialLoading={initialLoading}
            hasActiveFilter={Boolean(debouncedSearch || filterAgentId)}
            selectedCardId={selectedCardId}
            currentProject={currentProject}
            agents={agents}
            defaultAgent={defaultAgent}
            onOpenCard={openCard}
            onMoveCard={moveCard}
            onQuickCardCreated={handleQuickCardCreated}
          />

          {/* Docked Right Split Panel: Project Assistant */}
          <ProjectAssistantPanel
            key={currentProject?.id ?? 'none'}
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
      <footer className="status-bar" role="contentinfo" aria-label="工作空间与看板状态栏">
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
            {BOARD_COLUMNS.map(col => (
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
            {debouncedSearch || filterAgentId
              ? `筛选 ${cards.length} 项`
              : includeArchived
                ? `共 ${cards.length} 项（含归档）`
                : `共 ${cards.length} 项任务`}
          </span>
        </div>
      </footer>

      {/* Card Detail Drawer (keyed by cardId so switching cards resets all local state cleanly) */}
      {selectedCardId && (
        <CardDrawer
          key={selectedCardId}
          cardId={selectedCardId}
          project={currentProject}
          agents={agents}
          refreshTick={refreshTick}
          subscribeRunSteps={subscribeRunSteps}
          onClose={() => openCard(null)}
          onChanged={loadAll}
          onSelectCard={id => openCard(id)}
        />
      )}

      {/* Agent Management Drawer */}
      {agentDrawerOpen && (
        <AgentDrawer
          open
          onClose={() => setAgentDrawerOpen(false)}
          agents={agents}
          currentProject={currentProject}
          onRefresh={loadAll}
          onOpenCard={id => openCard(id)}
        />
      )}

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
      <ProjectModal
        mode={projectModal}
        project={currentProject}
        agents={agents}
        onClose={closeProjectModal}
        onSaved={handleProjectSaved}
      />
    </div>
  );
}
