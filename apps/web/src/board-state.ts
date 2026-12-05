export const SEARCH_DEBOUNCE_MS = 220;
export const SELECTED_PROJECT_STORAGE_KEY = 'slate.selectedProjectId';
export const CREATE_CARD_MODE_STORAGE_KEY = 'slate.createCardMode';
export const PROJECT_QUERY_PARAM = 'project';

export type CreateCardMode = 'ai' | 'manual';

export function resolveCreateCardInitialMode(options: {
  storedMode: string | null | undefined;
  hasActiveDraftRun: boolean;
  hasOnlineAgent: boolean;
}): CreateCardMode {
  if (options.hasActiveDraftRun) return 'ai';
  if (options.storedMode === 'manual') return 'manual';
  return options.hasOnlineAgent ? 'ai' : 'manual';
}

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
