import type { AgentInfo, CardDetail, CardStatus, CardSummary, Project } from '@slate/contracts';
import {
  Bookmark,
  Check,
  CheckSquare,
  CircleCheckBig,
  FileCheck2,
  MessageSquare,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from './api';
import { DriverGlyph } from './BrandMarks';
import {
  type CardWallSignalCounts,
  type CardWallSignalFilters,
  type CardWallView,
  hasActiveWallSignals,
} from './board-state';
import { getEffectiveDefaultAgent } from './card-drawer/utils';
import { getCardStatusLabel, getPriorityLabel, useI18n } from './i18n';
import { getCardTiltVariant } from './theme';

export const BOARD_COLUMNS: { id: CardStatus; dotColor: string }[] = [
  { id: 'open', dotColor: '#2563eb' },
  { id: 'done', dotColor: '#06d6a0' },
];

export interface QuickCardCreatedInfo {
  id: string;
  title: string;
}

export interface KanbanBoardProps {
  cards: CardSummary[];
  wallView: CardWallView;
  openCount: number;
  doneCount: number;
  signalFilters: CardWallSignalFilters;
  signalCounts: CardWallSignalCounts;
  unreadAgentCommentCounts?: Record<string, number>;
  initialLoading: boolean;
  hasActiveFilter: boolean;
  selectedCardId: string | null;
  currentProject: Project | null;
  agents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  onChangeWallView: (view: CardWallView) => void;
  onToggleSignalFilter: (key: keyof CardWallSignalFilters) => void;
  onClearWallSignals: () => void;
  onClearAllFilters: () => void;
  onOpenCard: (cardId: string) => void;
  onToggleStatus: (cardId: string, status: CardStatus) => Promise<void>;
  onStartCard: (cardId: string) => Promise<void>;
  onStopCard: (cardId: string, agentIds: string[]) => Promise<void>;
  onQuickCardCreated: (info: QuickCardCreatedInfo) => Promise<void>;
}

interface KanbanCardProps {
  card: CardSummary;
  unreadAgentComments: number;
  selected: boolean;
  cardDefaultAgent: AgentInfo | null;
  workspaceDefaultAgentId: string | null;
  effectiveAgent: AgentInfo | null;
  onOpen: (cardId: string) => void;
  onStart: (cardId: string) => void;
  onStop: (cardId: string, agentIds: string[]) => void;
  onToggleStatus: (cardId: string, status: CardStatus) => void;
}

function preventImeEnterSubmit(e: ReactKeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter' && e.nativeEvent.isComposing) {
    e.preventDefault();
  }
}

const KanbanCard = memo(function KanbanCard({
  card,
  unreadAgentComments,
  selected,
  cardDefaultAgent,
  workspaceDefaultAgentId,
  effectiveAgent,
  onOpen,
  onStart,
  onStop,
  onToggleStatus,
}: KanbanCardProps) {
  const { t } = useI18n();
  const runningParticipants = card.participants.filter(p => p.processing);
  const runningCount = runningParticipants.length;
  const hasRunning = runningCount > 0;
  const needsDecision = card.pendingDecisionCount > 0;
  const hasUnreadComments = unreadAgentComments > 0;
  const showCardDefaultPill = Boolean(
    cardDefaultAgent &&
      cardDefaultAgent.id !== workspaceDefaultAgentId &&
      !card.participants.some(p => p.agentId === cardDefaultAgent.id),
  );
  const canStart = card.status === 'open' && !hasRunning;
  const maxVisibleParticipants = 2;
  const orderedParticipants =
    card.participants.length > maxVisibleParticipants
      ? [...runningParticipants, ...card.participants.filter(p => !p.processing)]
      : card.participants;
  const visibleParticipants = orderedParticipants.slice(0, maxVisibleParticipants);
  const overflowParticipants = orderedParticipants.slice(maxVisibleParticipants);
  const overflowHasRunning = overflowParticipants.some(p => p.processing);
  const tiltVariant = getCardTiltVariant(card.id);

  return (
    <div
      role="button"
      tabIndex={0}
      className={`kanban-card tilt-${tiltVariant} ${card.color ? `has-color color-${card.color}` : ''} ${hasRunning ? 'is-running' : ''} ${needsDecision ? 'needs-decision' : ''} ${hasUnreadComments ? 'has-unread-comments' : ''} ${selected ? 'selected' : ''}`}
      onClick={() => onOpen(card.id)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(card.id);
        }
      }}
    >
      {hasRunning && <span className="running-orbit-ring is-card" aria-hidden="true" />}
      {needsDecision && <Bookmark className="note-bookmark" size={19} aria-hidden="true" />}
      {!needsDecision && card.status === 'done' && (
        <CircleCheckBig className="note-stamp" size={18} aria-hidden="true" />
      )}
      {hasUnreadComments && (
        <span
          className="card-unread-badge"
          title={t('board.unreadAgentCommentsTooltip', { count: unreadAgentComments })}
        >
          {unreadAgentComments > 99 ? '99+' : unreadAgentComments}
        </span>
      )}
      <div className="card-content">
        <div className="card-head-row">
          <h3 className="card-title">{card.title}</h3>
          {(needsDecision || card.priority === 'high') && (
            <div className="card-head-badges">
              {needsDecision && (
                <span className="decision-pill">
                  {t('board.pendingDecision')}
                  {card.pendingDecisionCount > 1 ? ` · ${card.pendingDecisionCount}` : ''}
                </span>
              )}
              {card.priority === 'high' && <span className="prio-pill high">{t('board.priorityHighShort')}</span>}
            </div>
          )}
        </div>
        {card.bodyPreview && <p className="card-preview">{card.bodyPreview}</p>}
      </div>

      {card.tags.length > 0 && (
        <div className="card-tags">
          {card.tags.map(tag => (
            <span key={tag} className="tag-chip">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="card-foot">
        <div className="card-foot-meta">
          {card.priority === 'low' && <span className="prio-pill low">{getPriorityLabel(t, 'low')}</span>}
          {card.archivedAt && <span className="tag-chip muted">{t('status.archived')}</span>}
          {showCardDefaultPill && cardDefaultAgent && (
            <span
              className="card-default-agent-pill"
              title={
                cardDefaultAgent.enabled
                  ? t('board.cardDefaultAgent', { name: cardDefaultAgent.name })
                  : t('board.cardDefaultAgentPaused', { name: cardDefaultAgent.name })
              }
            >
              <span
                className={`dot tiny ${!cardDefaultAgent.enabled ? 'muted' : cardDefaultAgent.online ? 'success' : 'warning'}`}
              />
              {cardDefaultAgent.name}
            </span>
          )}
          {card.checklistTotal > 0 && (
            <span
              className={card.checklistDone === card.checklistTotal ? 'card-metric-done' : undefined}
              title={t('board.checklistMetric', { done: card.checklistDone, total: card.checklistTotal })}
            >
              <CheckSquare size={12} /> {card.checklistDone}/{card.checklistTotal}
            </span>
          )}
          {card.attachmentCount > 0 && (
            <span title={t('board.attachmentsMetric', { count: card.attachmentCount })}>
              <Paperclip size={12} /> {card.attachmentCount}
            </span>
          )}
          {card.outputCount > 0 && (
            <span title={t('board.outputsMetric', { count: card.outputCount })}>
              <FileCheck2 size={12} /> {card.outputCount}
            </span>
          )}
          {card.commentCount > 0 && (
            <span
              className={hasUnreadComments ? 'card-metric-unread' : undefined}
              title={
                hasUnreadComments
                  ? t('board.commentsUnreadMetric', { count: card.commentCount, unread: unreadAgentComments })
                  : t('board.commentsMetric', { count: card.commentCount })
              }
            >
              <MessageSquare size={12} /> {card.commentCount}
            </span>
          )}
        </div>

        <div className="card-foot-right">
          {visibleParticipants.map(p => (
            <span
              key={p.agentId}
              className={`participant-pill ${p.processing ? 'running' : ''}`}
              title={p.activityText || p.agentName}
            >
              {p.processing ? <span className="pulse-dot" /> : <DriverGlyph variant={p.driver} size={12} />}
              <span className="participant-pill-name">{p.agentName}</span>
            </span>
          ))}
          {overflowParticipants.length > 0 && (
            <span
              className={`participant-pill participant-pill-more ${overflowHasRunning ? 'running' : ''}`}
              title={t('board.moreParticipantsTooltip', {
                count: card.participants.length,
                names: [...visibleParticipants, ...overflowParticipants].map(p => p.agentName).join(' · '),
              })}
            >
              {overflowHasRunning && <span className="pulse-dot" />}+{overflowParticipants.length}
            </span>
          )}

          {hasRunning && (
            <button
              type="button"
              className="card-stop-btn"
              aria-label={t('board.stopCardAria', { title: card.title })}
              onClick={e => {
                e.stopPropagation();
                onStop(
                  card.id,
                  runningParticipants.map(p => p.agentId),
                );
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
              }}
            >
              <Square size={10} fill="currentColor" />{' '}
              {runningCount > 1 ? t('board.stopAllAction', { count: runningCount }) : t('board.stopAction')}
            </button>
          )}

          {canStart && (
            <button
              type="button"
              className="card-start-btn"
              title={
                effectiveAgent
                  ? t('board.startCardWakeTooltip', { name: effectiveAgent.name })
                  : t('board.startCardTooltip')
              }
              aria-label={t('board.startCardAria', { title: card.title })}
              onClick={e => {
                e.stopPropagation();
                onStart(card.id);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
              }}
            >
              <Play size={11} fill="currentColor" /> {t('board.startAction')}
            </button>
          )}

          {card.status === 'open' ? (
            <button
              type="button"
              className="card-status-btn"
              title={t('board.completeCardAria', { title: card.title })}
              aria-label={t('board.completeCardAria', { title: card.title })}
              onClick={e => {
                e.stopPropagation();
                onToggleStatus(card.id, 'done');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
              }}
            >
              <Check size={12} /> {t('board.completeAction')}
            </button>
          ) : (
            <button
              type="button"
              className="card-status-btn"
              title={t('board.reopenCardAria', { title: card.title })}
              aria-label={t('board.reopenCardAria', { title: card.title })}
              onClick={e => {
                e.stopPropagation();
                onToggleStatus(card.id, 'open');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
              }}
            >
              <RotateCcw size={11} /> {t('board.reopenAction')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export const KanbanBoard = memo(function KanbanBoard({
  cards,
  wallView,
  openCount,
  doneCount,
  signalFilters,
  signalCounts,
  unreadAgentCommentCounts,
  initialLoading,
  hasActiveFilter,
  selectedCardId,
  currentProject,
  agents,
  defaultAgent,
  onChangeWallView,
  onToggleSignalFilter,
  onClearWallSignals,
  onClearAllFilters,
  onOpenCard,
  onToggleStatus,
  onStartCard,
  onStopCard,
  onQuickCardCreated,
}: KanbanBoardProps) {
  const { t } = useI18n();
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');
  const quickAddTriggerRef = useRef<HTMLButtonElement>(null);

  const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);

  const currentProjectId = currentProject?.id ?? '';
  const prevProjectIdRef = useRef(currentProjectId);
  const quickSavingRef = useRef(quickSaving);
  quickSavingRef.current = quickSaving;

  useEffect(() => {
    if (prevProjectIdRef.current === currentProjectId) return;
    prevProjectIdRef.current = currentProjectId;
    if (!quickSavingRef.current) {
      setQuickAddOpen(false);
      setQuickError('');
    }
  }, [currentProjectId]);

  useEffect(() => {
    if (wallView === 'done' && !quickSavingRef.current) {
      setQuickAddOpen(false);
      setQuickError('');
    }
  }, [wallView]);

  const handleStart = useCallback(
    (cardId: string) => {
      void onStartCard(cardId);
    },
    [onStartCard],
  );

  const handleStop = useCallback(
    (cardId: string, agentIds: string[]) => {
      void onStopCard(cardId, agentIds);
    },
    [onStopCard],
  );

  const handleToggleStatus = useCallback(
    (cardId: string, status: CardStatus) => {
      void onToggleStatus(cardId, status);
    },
    [onToggleStatus],
  );

  const closeQuickAdd = useCallback((restoreFocus = false) => {
    setQuickAddOpen(false);
    setQuickError('');
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        quickAddTriggerRef.current?.focus();
      });
    }
  }, []);

  async function submitQuickAdd(e: FormEvent) {
    e.preventDefault();
    if (quickSaving || !currentProject) return;
    const title = quickTitle.trim();
    if (!title) {
      setQuickError(t('board.enterTitleError'));
      return;
    }
    const targetProjectId = currentProject.id;
    setQuickSaving(true);
    setQuickError('');
    try {
      const created = await api<CardDetail>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: targetProjectId,
          title,
          status: 'open',
        }),
      });
      setQuickTitle('');
      setQuickError('');
      setQuickAddOpen(false);
      await onQuickCardCreated({ id: created.id, title: created.title });
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : t('board.quickAddFailed'));
    } finally {
      setQuickSaving(false);
    }
  }

  const wallSignalsActive = hasActiveWallSignals(signalFilters);
  const showEmptyFiltered = cards.length === 0 && (wallSignalsActive || hasActiveFilter);

  return (
    <section className="card-wall-shell" aria-busy={initialLoading} aria-label={t('board.wallAriaLabel')}>
      <div className="card-wall-toolbar">
        <div className="wall-view-tabs" role="tablist" aria-label={t('board.wallAriaLabel')}>
          <button
            type="button"
            role="tab"
            aria-selected={wallView === 'open'}
            className={`wall-view-tab ${wallView === 'open' ? 'active' : ''}`}
            onClick={() => onChangeWallView('open')}
          >
            <span className="status-dot tiny open" aria-hidden="true" />
            <span>{getCardStatusLabel(t, 'open')}</span>
            <span className="wall-tab-count">{openCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={wallView === 'done'}
            className={`wall-view-tab ${wallView === 'done' ? 'active' : ''}`}
            onClick={() => onChangeWallView('done')}
          >
            <span className="status-dot tiny done" aria-hidden="true" />
            <span>{getCardStatusLabel(t, 'done')}</span>
            <span className="wall-tab-count">{doneCount}</span>
          </button>
        </div>

        <div className="wall-toolbar-right">
          <div className="wall-signal-chips">
            <button
              type="button"
              aria-pressed={signalFilters.running}
              className={`wall-signal-chip ${signalFilters.running ? 'active' : ''} ${signalCounts.running > 0 ? 'has-count' : 'is-zero'}`}
              onClick={() => onToggleSignalFilter('running')}
            >
              <span
                className={`wall-signal-dot running ${signalCounts.running > 0 ? 'pulse' : ''}`}
                aria-hidden="true"
              />
              <span>{t('board.signalRunning')}</span>
              <span className="wall-signal-count">{signalCounts.running}</span>
            </button>
            <button
              type="button"
              aria-pressed={signalFilters.pendingDecision}
              className={`wall-signal-chip decision ${signalFilters.pendingDecision ? 'active' : ''} ${signalCounts.pendingDecision > 0 ? 'has-alert' : 'is-zero'}`}
              onClick={() => onToggleSignalFilter('pendingDecision')}
            >
              <span className="wall-signal-dot decision" aria-hidden="true" />
              <span>{t('board.signalPendingDecision')}</span>
              <span className="wall-signal-count">{signalCounts.pendingDecision}</span>
            </button>
            <button
              type="button"
              aria-pressed={signalFilters.unread}
              className={`wall-signal-chip unread ${signalFilters.unread ? 'active' : ''} ${signalCounts.unread > 0 ? 'has-count' : 'is-zero'}`}
              onClick={() => onToggleSignalFilter('unread')}
            >
              <span className="wall-signal-dot unread" aria-hidden="true" />
              <span>{t('board.signalUnread')}</span>
              <span className="wall-signal-count">{signalCounts.unread}</span>
            </button>
            {wallSignalsActive && (
              <button type="button" className="wall-signal-clear" onClick={onClearWallSignals}>
                <X size={12} /> {t('board.clearWallFilters')}
              </button>
            )}
          </div>

          {wallView === 'open' && !quickAddOpen && (
            <button
              ref={quickAddTriggerRef}
              type="button"
              className="btn ghost xs wall-quick-add-trigger"
              disabled={initialLoading || !currentProject}
              onClick={() => {
                setQuickAddOpen(true);
                setQuickTitle('');
                setQuickError('');
              }}
            >
              <Plus size={14} /> {t('board.quickAddButton')}
            </button>
          )}
        </div>
      </div>

      {wallView === 'open' && quickAddOpen && (
        <form
          className={`quick-add-card wall-quick-add-bar ${quickError ? 'has-error' : ''}`}
          onSubmit={e => void submitQuickAdd(e)}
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
            placeholder={t('board.quickAddPlaceholder')}
            aria-label={t('board.quickAddAria')}
            aria-invalid={Boolean(quickError)}
            onKeyDown={preventImeEnterSubmit}
          />
          {quickError && (
            <div className="quick-add-error" role="alert">
              {quickError}
            </div>
          )}
          <div className="quick-add-actions">
            <button type="submit" className="btn primary xs" disabled={quickSaving || !quickTitle.trim()}>
              {quickSaving ? t('common.creating') : t('board.createTask')}
            </button>
            <button type="button" className="btn ghost xs" disabled={quickSaving} onClick={() => closeQuickAdd(true)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}

      {initialLoading ? (
        <div className="card-wall-grid">
          {['s1', 's2', 's3', 's4', 's5', 's6'].map(id => (
            <div key={id} className="kanban-card-skeleton" aria-hidden="true">
              <span className="skeleton-line w-75" />
              <span className="skeleton-line w-100" />
              <span className="skeleton-line w-45" />
            </div>
          ))}
        </div>
      ) : cards.length === 0 ? (
        <div className="wall-empty-state">
          <p className="wall-empty-text">
            {showEmptyFiltered
              ? t('board.emptyFilteredWall')
              : wallView === 'open'
                ? t('board.emptyOpenWall')
                : t('board.emptyDoneWall')}
          </p>
          {wallSignalsActive ? (
            <button type="button" className="btn ghost sm" onClick={onClearWallSignals}>
              <RotateCcw size={13} /> {t('board.clearWallFilters')}
            </button>
          ) : hasActiveFilter ? (
            <button type="button" className="btn ghost sm" onClick={onClearAllFilters}>
              <RotateCcw size={13} /> {t('app.clearFilters')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="card-wall-grid">
          {cards.map(card => {
            const cardDefaultAgent = card.defaultAgentId ? (agentById.get(card.defaultAgentId) ?? null) : null;
            const effectiveAgent = currentProject
              ? getEffectiveDefaultAgent(cardDefaultAgent, defaultAgent, currentProject.id)
              : null;
            return (
              <KanbanCard
                key={card.id}
                card={card}
                unreadAgentComments={unreadAgentCommentCounts?.[card.id] ?? 0}
                selected={selectedCardId === card.id}
                cardDefaultAgent={cardDefaultAgent}
                workspaceDefaultAgentId={defaultAgent?.id ?? null}
                effectiveAgent={effectiveAgent}
                onOpen={onOpenCard}
                onStart={handleStart}
                onStop={handleStop}
                onToggleStatus={handleToggleStatus}
              />
            );
          })}
        </div>
      )}
    </section>
  );
});
