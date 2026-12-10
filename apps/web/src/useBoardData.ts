import type { AgentInfo, AssistantStreamDelta, CardRunStepStreamEvent, CardSummary, Project } from '@slate/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, subscribeBoardStream } from './api';
import {
  buildCardsQueryString,
  buildProjectUrl,
  resolveInitialProjectId,
  SELECTED_PROJECT_STORAGE_KEY,
} from './board-state';
import { translate } from './i18n';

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

export interface BoardDataFilters {
  debouncedSearch: string;
  filterAgentId: string;
  includeArchived: boolean;
}

export function useBoardData({ debouncedSearch, filterAgentId, includeArchived }: BoardDataFilters) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() =>
    resolveInitialProjectId(location.search, readStoredProjectId()),
  );
  const selectedProjectIdRef = useRef(selectedProjectId);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const [streamByRunId, setStreamByRunId] = useState<Record<string, AssistantStreamDelta>>({});

  const retryingRef = useRef(false);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const cardsSeqRef = useRef(0);
  const cardsAbortRef = useRef<AbortController | null>(null);
  const hasLoadedMetaRef = useRef(false);

  const currentProject = useMemo(
    () => projects.find(p => p.id === selectedProjectId) ?? projects[0] ?? null,
    [projects, selectedProjectId],
  );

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

  const applySelectedProject = useCallback((projectId: string) => {
    selectedProjectIdRef.current = projectId;
    setSelectedProjectId(projectId);
    writeStoredProjectId(projectId);
    syncProjectUrl(projectId);
  }, []);

  const fetchCardsForProject = useCallback(async (projectId: string, parentSignal?: AbortSignal): Promise<boolean> => {
    const seq = ++cardsSeqRef.current;
    cardsAbortRef.current?.abort();
    const controller = new AbortController();
    cardsAbortRef.current = controller;
    const abortCards = () => controller.abort();
    parentSignal?.addEventListener('abort', abortCards, { once: true });

    try {
      const qs = buildCardsQueryString({
        projectId,
        search: filtersRef.current.search,
        agentId: filtersRef.current.filterAgentId,
        includeArchived: filtersRef.current.includeArchived,
      });
      const cardList = await api<CardSummary[]>(`/cards?${qs}`, { signal: controller.signal });
      if (controller.signal.aborted || seq !== cardsSeqRef.current) return false;
      setCards(cardList);
      return true;
    } catch (err) {
      if (controller.signal.aborted || seq !== cardsSeqRef.current) return false;
      throw err;
    } finally {
      parentSignal?.removeEventListener('abort', abortCards);
      if (cardsAbortRef.current === controller) {
        cardsAbortRef.current = null;
      }
    }
  }, []);

  const loadCards = useCallback(
    async (projectIdOverride?: string) => {
      if (!hasLoadedMetaRef.current) return;
      const targetProjectId = projectIdOverride ?? selectedProjectIdRef.current;
      try {
        const applied = await fetchCardsForProject(targetProjectId);
        if (applied) setError('');
      } catch (err) {
        setError(err instanceof Error ? err.message : translate('app.loadBoardFailed'));
      }
    },
    [fetchCardsForProject],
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

      const isFirstMetaLoad = !hasLoadedMetaRef.current;
      hasLoadedMetaRef.current = true;
      setProjects(projList);
      setAgents(agentRes.agents);

      const requestedProjId = selectedProjectIdRef.current;
      const activeProjId = projList.find(p => p.id === requestedProjId)?.id ?? projList[0]?.id ?? '';
      if (activeProjId !== requestedProjId) {
        selectedProjectIdRef.current = activeProjId;
        setSelectedProjectId(activeProjId);
      }
      if (isFirstMetaLoad || activeProjId !== requestedProjId) {
        writeStoredProjectId(activeProjId);
      }
      syncProjectUrl(activeProjId);

      const cardsApplied = await fetchCardsForProject(activeProjId, signal);

      if (signal.aborted || seq !== loadSeqRef.current) return;
      if (cardsApplied) setError('');
      setRefreshTick(t => t + 1);
    } catch (err) {
      if (signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : translate('app.loadBoardFailed'));
    } finally {
      if (!signal.aborted && seq === loadSeqRef.current) {
        setInitialLoading(false);
      }
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [fetchCardsForProject]);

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

  const selectProject = useCallback(
    (projectId: string) => {
      if (projectId === selectedProjectIdRef.current) return;
      applySelectedProject(projectId);
      void loadCards(projectId);
    },
    [applySelectedProject, loadCards],
  );

  useEffect(() => {
    void loadAll();
    return () => {
      loadAbortRef.current?.abort();
      cardsAbortRef.current?.abort();
    };
  }, [loadAll]);

  const filterQueryKey = `${debouncedSearch}\0${filterAgentId}\0${includeArchived ? '1' : '0'}`;
  const lastFilterQueryKeyRef = useRef(filterQueryKey);

  useEffect(() => {
    if (lastFilterQueryKeyRef.current === filterQueryKey) return;
    lastFilterQueryKeyRef.current = filterQueryKey;
    void loadCards();
  }, [filterQueryKey, loadCards]);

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
        void loadAll();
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
  }, [loadAll]);

  return {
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
  };
}
