import type { CardStatus, CardSummary } from '@slate/contracts';

export const SEARCH_DEBOUNCE_MS = 220;
export const SELECTED_PROJECT_STORAGE_KEY = 'slate.selectedProjectId';
export const SEEN_AGENT_COMMENTS_STORAGE_KEY = 'slate.seenAgentComments';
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

export interface SeenCardAgentComment {
  seq: number;
  count: number;
}

export interface SeenAgentCommentsState {
  baselineSeq: number;
  cards: Record<string, SeenCardAgentComment>;
}

export interface CardAgentCommentCursor {
  id: string;
  agentCommentCount?: number;
  latestAgentCommentSeq?: string | null;
}

function parseNonNegativeInt(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

export function parseSeenAgentComments(raw: string | null | undefined): SeenAgentCommentsState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.baselineSeq !== 'number' || !Number.isSafeInteger(record.baselineSeq) || record.baselineSeq < 0) {
      return null;
    }
    const cards: Record<string, SeenCardAgentComment> = {};
    if (record.cards && typeof record.cards === 'object' && !Array.isArray(record.cards)) {
      for (const [cardId, val] of Object.entries(record.cards as Record<string, unknown>)) {
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const entry = val as Record<string, unknown>;
        const seq = parseNonNegativeInt(entry.seq);
        const count = parseNonNegativeInt(entry.count);
        if (seq > 0 || count > 0) {
          cards[cardId] = { seq, count };
        }
      }
    }
    return { baselineSeq: record.baselineSeq, cards };
  } catch {
    return null;
  }
}

/**
 * Initializes or reconciles local seen cursors for agent comments:
 * - First run seeds existing cards as read so historical cards never flash unread badges.
 * - Cross-project cards at or below baselineSeq record their baseline count on sight.
 * - The currently opened card (if any) is immediately marked read.
 */
export function syncSeenAgentComments(
  current: SeenAgentCommentsState | null,
  cards: readonly CardAgentCommentCursor[],
  openedCardId: string | null,
): SeenAgentCommentsState {
  if (!current) {
    let baselineSeq = 0;
    const seeded: Record<string, SeenCardAgentComment> = {};
    for (const card of cards) {
      const seq = parseNonNegativeInt(card.latestAgentCommentSeq);
      const count = parseNonNegativeInt(card.agentCommentCount);
      if (seq > baselineSeq) baselineSeq = seq;
      if (seq > 0 || count > 0) {
        seeded[card.id] = { seq, count };
      }
    }
    return { baselineSeq, cards: seeded };
  }

  let nextCards: Record<string, SeenCardAgentComment> | null = null;
  for (const card of cards) {
    const seq = parseNonNegativeInt(card.latestAgentCommentSeq);
    const count = parseNonNegativeInt(card.agentCommentCount);
    if (seq === 0 && count === 0) continue;

    const existing = current.cards[card.id];
    const shouldMarkOpened = openedCardId === card.id;
    const shouldSeedBaselineCard = !existing && seq <= current.baselineSeq;
    if (!shouldMarkOpened && !shouldSeedBaselineCard) continue;

    const nextSeq = Math.max(existing?.seq ?? 0, seq);
    const nextCount = Math.max(existing?.count ?? 0, count);
    if (existing && existing.seq === nextSeq && existing.count === nextCount) continue;

    if (!nextCards) nextCards = { ...current.cards };
    nextCards[card.id] = { seq: nextSeq, count: nextCount };
  }

  return nextCards ? { baselineSeq: current.baselineSeq, cards: nextCards } : current;
}

export function getUnreadAgentCommentCount(card: CardAgentCommentCursor, state: SeenAgentCommentsState | null): number {
  if (!state) return 0;
  const latestSeq = parseNonNegativeInt(card.latestAgentCommentSeq);
  if (latestSeq <= 0) return 0;

  const entry = state.cards[card.id];
  const seenSeq = Math.max(entry?.seq ?? 0, state.baselineSeq);
  if (latestSeq <= seenSeq) return 0;

  const agentCount = parseNonNegativeInt(card.agentCommentCount);
  const seenCount = entry?.count ?? 0;
  return Math.max(1, agentCount - seenCount);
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
