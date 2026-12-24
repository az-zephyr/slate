import type { CardStatus, CardSummary } from '@slate/contracts';

export const SEARCH_DEBOUNCE_MS = 220;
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

export function buildRemoteAccessUrl(
  publicUrl: string,
  projectId?: string | null,
  accessToken?: string | null,
): string {
  const base = publicUrl.replace(/\/+$/, '');
  const normalizedProjectId = normalizeProjectId(projectId);
  const query = normalizedProjectId ? `?${PROJECT_QUERY_PARAM}=${normalizedProjectId}` : '';
  const hash = accessToken ? `#access-token=${encodeURIComponent(accessToken)}` : '';
  if (!query && !hash) return base;
  return `${base}/${query}${hash}`;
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

export type CardWallView = CardStatus;

export interface CardWallSignalFilters {
  running: boolean;
  pendingDecision: boolean;
  unread: boolean;
}

export interface CardWallSignalCounts {
  running: number;
  pendingDecision: number;
  unread: number;
}

export const EMPTY_WALL_SIGNALS: CardWallSignalFilters = {
  running: false,
  pendingDecision: false,
  unread: false,
};

export function hasActiveWallSignals(signals: CardWallSignalFilters): boolean {
  return signals.running || signals.pendingDecision || signals.unread;
}

export function hasRunningParticipants(card: Pick<CardSummary, 'participants'>): boolean {
  return card.participants.some(p => p.processing);
}

export function sortWallCards(cards: readonly CardSummary[], view: CardWallView): CardSummary[] {
  return [...cards].sort((a, b) => {
    if (view === 'done') {
      const aTime = a.completedAt ?? a.updatedAt;
      const bTime = b.completedAt ?? b.updatedAt;
      const diff = bTime.localeCompare(aTime);
      if (diff !== 0) return diff;
    }
    const createdDiff = b.createdAt.localeCompare(a.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return a.id.localeCompare(b.id);
  });
}

export function countWallSignals(
  cards: readonly CardSummary[],
  unreadCounts: Readonly<Record<string, number>>,
): CardWallSignalCounts {
  let running = 0;
  let pendingDecision = 0;
  let unread = 0;
  for (const card of cards) {
    if (hasRunningParticipants(card)) running += 1;
    if (card.pendingDecisionCount > 0) pendingDecision += 1;
    if ((unreadCounts[card.id] ?? 0) > 0) unread += 1;
  }
  return { running, pendingDecision, unread };
}

export function filterAndSortWallCards(
  cards: readonly CardSummary[],
  view: CardWallView,
  signals: CardWallSignalFilters,
  unreadCounts: Readonly<Record<string, number>>,
): CardSummary[] {
  const matched = cards.filter(card => {
    if (card.status !== view) return false;
    if (signals.running && !hasRunningParticipants(card)) return false;
    if (signals.pendingDecision && card.pendingDecisionCount <= 0) return false;
    if (signals.unread && (unreadCounts[card.id] ?? 0) <= 0) return false;
    return true;
  });
  return sortWallCards(matched, view);
}
