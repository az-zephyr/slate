import type { AssistantRunStatus, AssistantStreamDelta, ProjectAssistantRun } from '@slate/contracts';

export const SEARCH_DEBOUNCE_MS = 220;
export const MAX_ASSISTANT_STREAM_CACHE_ENTRIES = 12;
export const SELECTED_PROJECT_STORAGE_KEY = 'slate.selectedProjectId';
export const PROJECT_QUERY_PARAM = 'project';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeProjectId(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? '';
  return UUID_PATTERN.test(trimmed) ? trimmed : '';
}

export function parseProjectIdFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  return normalizeProjectId(params.get(PROJECT_QUERY_PARAM));
}

export function resolveInitialProjectId(search: string, storedProjectId: string | null | undefined): string {
  return parseProjectIdFromSearch(search) || normalizeProjectId(storedProjectId);
}

export function buildProjectUrl(pathname: string, search: string, hash: string, projectId: string): string {
  const params = new URLSearchParams(search);
  const normalized = normalizeProjectId(projectId);
  if (normalized) {
    params.set(PROJECT_QUERY_PARAM, normalized);
  } else {
    params.delete(PROJECT_QUERY_PARAM);
  }
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ''}${hash}`;
}

export function buildCardUrl(pathname: string, search: string, cardId: string | null): string {
  return `${pathname}${search}${cardId ? `#card=${cardId}` : ''}`;
}

export interface BoardCardFilterParams {
  projectId?: string;
  search?: string;
  agentId?: string;
  includeArchived?: boolean;
}

export function buildCardsQueryString(filters: BoardCardFilterParams): string {
  const qs = new URLSearchParams();
  if (filters.projectId) qs.set('projectId', filters.projectId);
  const trimmedSearch = filters.search?.trim();
  if (trimmedSearch) qs.set('search', trimmedSearch);
  if (filters.agentId) qs.set('agentId', filters.agentId);
  if (filters.includeArchived) qs.set('includeArchived', 'true');
  return qs.toString();
}

export function isTerminalAssistantRunStatus(status: AssistantRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

export function collectTerminalRunIds(runs: readonly Pick<ProjectAssistantRun, 'id' | 'status'>[]): string[] {
  const ids: string[] = [];
  for (const run of runs) {
    if (isTerminalAssistantRunStatus(run.status)) {
      ids.push(run.id);
    }
  }
  return ids;
}

export function upsertAssistantStreamDelta(
  cache: Record<string, AssistantStreamDelta>,
  delta: AssistantStreamDelta,
  maxEntries = MAX_ASSISTANT_STREAM_CACHE_ENTRIES,
): Record<string, AssistantStreamDelta> {
  const existing = cache[delta.runId];
  if (
    existing &&
    existing.text === delta.text &&
    existing.stage === delta.stage &&
    existing.activityText === delta.activityText
  ) {
    return cache;
  }

  const next: Record<string, AssistantStreamDelta> = {};
  for (const [runId, entry] of Object.entries(cache)) {
    if (runId !== delta.runId) {
      next[runId] = entry;
    }
  }
  next[delta.runId] = delta;

  const limit = Math.max(1, maxEntries);
  const keys = Object.keys(next);
  if (keys.length > limit) {
    const excess = keys.length - limit;
    for (let i = 0; i < excess; i += 1) {
      const oldestKey = keys[i];
      if (oldestKey) delete next[oldestKey];
    }
  }
  return next;
}

export function pruneAssistantStreamCache(
  cache: Record<string, AssistantStreamDelta>,
  runIds: Iterable<string>,
): Record<string, AssistantStreamDelta> {
  let next: Record<string, AssistantStreamDelta> | null = null;
  for (const runId of runIds) {
    if (!Object.hasOwn(cache, runId)) continue;
    if (!next) next = { ...cache };
    delete next[runId];
  }
  return next ?? cache;
}
