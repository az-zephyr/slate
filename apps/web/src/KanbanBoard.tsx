import type { AgentInfo, CardStatus, CardSummary, Project } from '@slate/contracts';
import { Bookmark, CheckSquare, CircleCheckBig, FileCheck2, MessageSquare, Paperclip, Play, Plus } from 'lucide-react';
import {
  type DragEvent,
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
import { getEffectiveDefaultAgent } from './card-drawer/utils';
import { getCardStatusLabel, getPriorityLabel, useI18n } from './i18n';
import { getCardTiltVariant } from './theme';

export const BOARD_COLUMNS: { id: CardStatus; dotColor: string }[] = [
  { id: 'todo', dotColor: '#2563eb' },
  { id: 'doing', dotColor: '#ff6b35' },
  { id: 'review', dotColor: '#eab308' },
  { id: 'done', dotColor: '#06d6a0' },
];

export interface QuickCardCreatedInfo {
  title: string;
}

export interface KanbanBoardProps {
  cardsByColumn: Record<CardStatus, CardSummary[]>;
  unreadAgentCommentCounts?: Record<string, number>;
  initialLoading: boolean;
  hasActiveFilter: boolean;
  selectedCardId: string | null;
  currentProject: Project | null;
  agents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  onOpenCard: (cardId: string) => void;
  onMoveCard: (cardId: string, status: CardStatus) => Promise<void>;
  onQuickCardCreated: (info: QuickCardCreatedInfo) => Promise<void>;
}

interface KanbanCardProps {
  card: CardSummary;
  unreadAgentComments: number;
  selected: boolean;
  dragging: boolean;
  cardDefaultAgent: AgentInfo | null;
  workspaceDefaultAgentId: string | null;
  effectiveAgent: AgentInfo | null;
  onDragStart: (e: DragEvent, cardId: string, status: CardStatus) => void;
  onDragEnd: () => void;
  onOpen: (cardId: string) => void;
  onStart: (cardId: string) => void;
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
  dragging,
  cardDefaultAgent,
  workspaceDefaultAgentId,
  effectiveAgent,
  onDragStart,
  onDragEnd,
  onOpen,
  onStart,
}: KanbanCardProps) {
  const { t } = useI18n();
  const hasRunning = card.participants.some(p => p.processing);
  const needsDecision = card.pendingDecisionCount > 0;
  const hasUnreadComments = unreadAgentComments > 0;
  const showCardDefaultPill = Boolean(
    cardDefaultAgent &&
      cardDefaultAgent.id !== workspaceDefaultAgentId &&
      !card.participants.some(p => p.agentId === cardDefaultAgent.id),
  );
  const canStart = card.status === 'todo';
  const maxVisibleParticipants = canStart ? 1 : 2;
  const orderedParticipants =
    card.participants.length > maxVisibleParticipants
      ? [...card.participants.filter(p => p.processing), ...card.participants.filter(p => !p.processing)]
      : card.participants;
  const visibleParticipants = orderedParticipants.slice(0, maxVisibleParticipants);
  const overflowParticipants = orderedParticipants.slice(maxVisibleParticipants);
  const overflowHasRunning = overflowParticipants.some(p => p.processing);
  const hasFoot =
    card.priority === 'low' ||
    card.checklistTotal > 0 ||
    card.attachmentCount > 0 ||
    card.outputCount > 0 ||
    card.commentCount > 0 ||
    card.participants.length > 0 ||
    Boolean(card.archivedAt) ||
    showCardDefaultPill ||
    canStart;

  const tiltVariant = getCardTiltVariant(card.id);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={e => onDragStart(e, card.id, card.status)}
      onDragEnd={onDragEnd}
      className={`kanban-card tilt-${tiltVariant} ${card.color ? `has-color color-${card.color}` : ''} ${hasRunning ? 'is-running' : ''} ${needsDecision ? 'needs-decision' : ''} ${hasUnreadComments ? 'has-unread-comments' : ''} ${selected ? 'selected' : ''} ${dragging ? 'dragging' : ''}`}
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
          {card.tags.map(t => (
            <span key={t} className="tag-chip">
              {t}
            </span>
          ))}
        </div>
      )}

      {hasFoot && (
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
          {(card.participants.length > 0 || canStart) && (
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
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.stopPropagation();
                    }
                  }}
                >
                  <Play size={11} fill="currentColor" /> {t('board.startAction')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export const KanbanBoard = memo(function KanbanBoard({
  cardsByColumn,
  unreadAgentCommentCounts,
  initialLoading,
  hasActiveFilter,
  selectedCardId,
  currentProject,
  agents,
  defaultAgent,
  onOpenCard,
  onMoveCard,
  onQuickCardCreated,
}: KanbanBoardProps) {
  const { t } = useI18n();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingFromCol, setDraggingFromCol] = useState<CardStatus | null>(null);
  const [dragOverCol, setDragOverCol] = useState<CardStatus | null>(null);

  const [quickAddCol, setQuickAddCol] = useState<CardStatus | null>(null);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');
  const quickAddTriggerRef = useRef<HTMLButtonElement>(null);

  const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);

  const handleStartCard = useCallback(
    (cardId: string) => {
      void onMoveCard(cardId, 'doing');
    },
    [onMoveCard],
  );

  const currentProjectId = currentProject?.id ?? '';
  const prevProjectIdRef = useRef(currentProjectId);
  const quickSavingRef = useRef(quickSaving);
  quickSavingRef.current = quickSaving;

  useEffect(() => {
    if (prevProjectIdRef.current === currentProjectId) return;
    prevProjectIdRef.current = currentProjectId;
    if (!quickSavingRef.current) {
      setQuickAddCol(null);
      setQuickError('');
    }
  }, [currentProjectId]);

  const handleDragStart = useCallback((e: DragEvent, cardId: string, sourceStatus: CardStatus) => {
    setDraggingId(cardId);
    setDraggingFromCol(sourceStatus);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', cardId);
  }, []);

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDraggingFromCol(null);
    setDragOverCol(null);
  }, []);

  function onDropColumn(e: DragEvent, status: CardStatus) {
    e.preventDefault();
    const cardId = e.dataTransfer.getData('text/plain') || draggingId;
    const sourceStatus = draggingFromCol;
    setDraggingId(null);
    setDraggingFromCol(null);
    setDragOverCol(null);
    if (!cardId || sourceStatus === status) return;
    void onMoveCard(cardId, status);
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
      setQuickError(t('board.enterTitleError'));
      return;
    }
    const targetProjectId = currentProject.id;
    setQuickSaving(true);
    setQuickError('');
    try {
      await api('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: targetProjectId,
          defaultAgentId: currentProject.defaultAgentId,
          title,
          status,
        }),
      });
      setQuickTitle('');
      setQuickError('');
      setQuickAddCol(null);
      await onQuickCardCreated({ title });
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : t('board.quickAddFailed'));
    } finally {
      setQuickSaving(false);
    }
  }

  return (
    <div className="kanban-board" aria-busy={initialLoading}>
      {BOARD_COLUMNS.map(col => {
        const colCards = cardsByColumn[col.id];
        const isOver = dragOverCol === col.id;
        return (
          <section
            key={col.id}
            className={`kanban-col col-${col.id} ${isOver ? 'drag-over' : ''}`}
            onDragOver={e => {
              e.preventDefault();
              if (draggingFromCol === col.id) {
                if (dragOverCol !== null) setDragOverCol(null);
                return;
              }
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
                <h2>{getCardStatusLabel(t, col.id)}</h2>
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
                  {hasActiveFilter
                    ? t('board.noMatchingTasksShort')
                    : t('board.emptyColumn', { status: getCardStatusLabel(t, col.id) })}
                </p>
              ) : null}

              {!initialLoading &&
                colCards.map(card => {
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
                      dragging={draggingId === card.id}
                      cardDefaultAgent={cardDefaultAgent}
                      workspaceDefaultAgentId={defaultAgent?.id ?? null}
                      effectiveAgent={effectiveAgent}
                      onDragStart={handleDragStart}
                      onDragEnd={handleDragEnd}
                      onOpen={onOpenCard}
                      onStart={handleStartCard}
                    />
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
                      <button
                        type="button"
                        className="btn ghost xs"
                        disabled={quickSaving}
                        onClick={() => closeQuickAdd(true)}
                      >
                        {t('common.cancel')}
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
                    }}
                  >
                    <Plus size={14} /> {t('board.quickAddButton')}
                  </button>
                ))}
            </div>
          </section>
        );
      })}
    </div>
  );
});
