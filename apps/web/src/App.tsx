import type { CardStatus, CardSummary, ProjectAssistantRun } from '@slate/contracts';
import { RotateCcw, SearchX, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentDrawer } from './AgentDrawer';
import { api } from './api';
import { BoardStatusBar } from './BoardStatusBar';
import { BoardTopbar } from './BoardTopbar';
import {
  buildCardUrl,
  getUnreadAgentCommentCount,
  parseSeenAgentComments,
  SEARCH_DEBOUNCE_MS,
  SEEN_AGENT_COMMENTS_STORAGE_KEY,
  type SeenAgentCommentsState,
  syncSeenAgentComments,
} from './board-state';
import { CardDrawer } from './CardDrawer';
import { CreateCardModal } from './CreateCardModal';
import { getEffectiveDefaultAgent } from './card-drawer/utils';
import { useI18n } from './i18n';
import { BOARD_COLUMNS, KanbanBoard, type QuickCardCreatedInfo } from './KanbanBoard';
import { ProjectAssistantPanel } from './ProjectAssistantPanel';
import { ProjectModal } from './ProjectModal';
import { useBoardData } from './useBoardData';

interface FloatingToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function App() {
  const { t } = useI18n();
  const [selectedCardId, setSelectedCardId] = useState<string | null>(() =>
    /^#card=[0-9a-f-]{36}$/.test(location.hash) ? location.hash.slice(6) : null,
  );
  const [agentDrawerOpen, setAgentDrawerOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterAgentId, setFilterAgentId] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [toast, setToast] = useState<FloatingToastState | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [seenAgentComments, setSeenAgentComments] = useState<SeenAgentCommentsState | null>(() => {
    try {
      return parseSeenAgentComments(window.localStorage.getItem(SEEN_AGENT_COMMENTS_STORAGE_KEY));
    } catch {
      return null;
    }
  });

  // Full modals & background AI draft run
  const [createCardOpen, setCreateCardOpen] = useState(false);
  const [createInitialStatus, setCreateInitialStatus] = useState<CardStatus>('todo');
  const [draftRun, setDraftRun] = useState<ProjectAssistantRun | null>(null);
  const [projectModal, setProjectModal] = useState<'create' | 'edit' | null>(null);

  const {
    projects,
    currentProject,
    cards,
    setCards,
    agents,
    initialLoading,
    retrying,
    error,
    setError,
    refreshTick,
    streamByRunId,
    subscribeRunSteps,
    applySelectedProject,
    selectProject,
    loadAll,
    handleRetryLoad,
  } = useBoardData({ debouncedSearch, filterAgentId, includeArchived });

  const closeProjectModal = useCallback(() => {
    setProjectModal(null);
  }, []);

  const clearSearch = useCallback(() => {
    setSearch('');
    setDebouncedSearch('');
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
          message: t('app.cardsCreatedHidden', { count: createdList.length }),
          actionLabel: t('app.clearFiltersToView'),
          onAction: clearFilters,
        });
        return;
      }
    }
    if (createdList.length === 1) {
      openCard(createdList[0]!.id);
    } else if (createdList.length > 1) {
      showToast({ message: t('app.cardsCreated', { count: createdList.length }) });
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
          message: t('app.cardCreatedHidden'),
          actionLabel: t('app.clearFiltersToView'),
          onAction: clearFilters,
        });
      }
    },
    [loadAll, debouncedSearch, filterAgentId, showToast, clearFilters, t],
  );

  const handleProjectSaved = useCallback(
    (createdProjectId?: string) => {
      setProjectModal(null);
      if (createdProjectId) {
        applySelectedProject(createdProjectId);
      }
      void loadAll();
    },
    [applySelectedProject, loadAll],
  );

  async function quickUpdateRootPath(rootPath: string) {
    if (!currentProject) return;
    await api(`/projects/${currentProject.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ rootPath }),
    });
    await loadAll();
    showToast({
      message: rootPath
        ? t('app.rootPathUpdated', {
            path: rootPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || rootPath,
          })
        : t('app.rootPathTemp'),
    });
  }

  async function quickUpdateDefaultAgent(agentId: string) {
    if (!currentProject) return;
    await api(`/projects/${currentProject.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ defaultAgentId: agentId }),
    });
    await loadAll();
    const picked = agents.find(a => a.id === agentId);
    if (picked) {
      showToast({ message: t('app.defaultAgentSwitched', { name: picked.name }) });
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
        targetCard!.participants.some(p => p.processing);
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
            message: effectiveAgent ? t('app.cardStartedWake', { name: effectiveAgent.name }) : t('app.cardMovedDoing'),
          });
        } else if (stoppingToTodo) {
          showToast({ message: t('app.cardStoppedToTodo') });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t('app.moveCardFailed'));
        await loadAll();
      }
    },
    [cards, currentProject, agents, setCards, setError, loadAll, showToast, t],
  );

  useEffect(() => {
    if (initialLoading || error) return;
    setSeenAgentComments(prev => {
      const next = syncSeenAgentComments(prev, cards, selectedCardId);
      if (next === prev) return prev;
      try {
        window.localStorage.setItem(SEEN_AGENT_COMMENTS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota / privacy mode errors
      }
      return next;
    });
  }, [cards, error, initialLoading, selectedCardId]);

  const unreadAgentCommentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of cards) {
      if (c.id === selectedCardId) continue;
      const unread = getUnreadAgentCommentCount(c, seenAgentComments);
      if (unread > 0) counts[c.id] = unread;
    }
    return counts;
  }, [cards, seenAgentComments, selectedCardId]);

  const cardsByColumn = useMemo(() => {
    const grouped: Record<CardStatus, CardSummary[]> = { todo: [], doing: [], review: [], done: [] };
    for (const c of cards) grouped[c.status].push(c);
    for (const col of BOARD_COLUMNS) {
      grouped[col.id].sort((a, b) => Number(b.pendingDecisionCount > 0) - Number(a.pendingDecisionCount > 0));
    }
    return grouped;
  }, [cards]);

  const hasActiveFilter = Boolean(debouncedSearch || filterAgentId);
  const filteredAgentName = filterAgentId ? (agents.find(a => a.id === filterAgentId)?.name ?? null) : null;
  const defaultAgent = currentProject?.defaultAgentId
    ? (agents.find(a => a.id === currentProject.defaultAgentId) ?? null)
    : null;

  return (
    <div className="app-shell">
      <div className="main-area">
        <BoardTopbar
          projects={projects}
          currentProject={currentProject}
          agents={agents}
          search={search}
          debouncedSearch={debouncedSearch}
          filterAgentId={filterAgentId}
          includeArchived={includeArchived}
          assistantOpen={assistantOpen}
          onSelectProject={selectProject}
          onCreateProject={() => setProjectModal('create')}
          onEditProject={() => setProjectModal('edit')}
          onSearchChange={setSearch}
          onClearSearch={clearSearch}
          onChangeFilterAgentId={setFilterAgentId}
          onToggleArchived={() => setIncludeArchived(v => !v)}
          onResetFilters={() => {
            setFilterAgentId('');
            setIncludeArchived(false);
          }}
          onOpenAgents={() => setAgentDrawerOpen(true)}
          onToggleAssistant={() => setAssistantOpen(v => !v)}
          onCreateCard={() => openCreateCardModal('todo')}
        />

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
                {retrying ? t('app.retrying') : t('common.retry')}
              </button>
              <button
                type="button"
                className="icon-btn xs"
                aria-label={t('app.dismissError')}
                onClick={() => setError('')}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {!initialLoading && !error && cards.length === 0 && hasActiveFilter && (
          <div className="board-filter-empty" role="status">
            <span className="board-filter-empty-icon" aria-hidden="true">
              <SearchX size={15} />
            </span>
            <div className="board-filter-empty-body">
              <span className="board-filter-empty-title">{t('app.noMatchingTasks')}</span>
              <div className="board-filter-empty-chips">
                {debouncedSearch && (
                  <span className="board-filter-empty-chip" title={debouncedSearch}>
                    “{debouncedSearch}”
                  </span>
                )}
                {filterAgentId && (
                  <span className="board-filter-empty-chip is-agent">
                    @{filteredAgentName ?? t('app.collaborator')}
                  </span>
                )}
              </div>
            </div>
            <button type="button" className="board-filter-empty-clear" onClick={clearFilters}>
              <RotateCcw size={12} />
              <span>{t('app.clearFilters')}</span>
            </button>
          </div>
        )}

        {/* Workspace Split: Full-Width 4-Column Kanban + Optional Docked Project Assistant */}
        <div className="workspace-split">
          <KanbanBoard
            cardsByColumn={cardsByColumn}
            unreadAgentCommentCounts={unreadAgentCommentCounts}
            initialLoading={initialLoading}
            hasActiveFilter={hasActiveFilter}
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
            onOpenCard={openCard}
            onOpenAgents={() => setAgentDrawerOpen(true)}
            onBoardChanged={loadAll}
            onToast={message => showToast({ message })}
          />
        </div>
      </div>

      <BoardStatusBar
        currentProject={currentProject}
        agents={agents}
        defaultAgent={defaultAgent}
        cards={cards}
        cardsByColumn={cardsByColumn}
        hasActiveFilter={hasActiveFilter}
        includeArchived={includeArchived}
        createCardOpen={createCardOpen}
        draftRun={draftRun}
        onUpdateRootPath={quickUpdateRootPath}
        onUpdateDefaultAgent={quickUpdateDefaultAgent}
        onOpenAgents={() => setAgentDrawerOpen(true)}
        onOpenCard={openCard}
        onOpenCreateCard={() => setCreateCardOpen(true)}
      />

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
          onSelectCard={openCard}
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
          onOpenCard={openCard}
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
          <button
            type="button"
            className="icon-btn xs"
            aria-label={t('app.dismissToast')}
            onClick={() => setToast(null)}
          >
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
        onOpenCard={openCard}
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
