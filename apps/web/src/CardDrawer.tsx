import type {
  AgentInfo,
  CardDetail,
  CardEvent,
  CardRunStepStreamEvent,
  CardStatus,
  CommentCreateInput,
  Priority,
  Project,
} from '@slate/contracts';
import {
  Archive,
  ArchiveRestore,
  CornerLeftUp,
  History,
  ListTree,
  MessageSquare,
  Play,
  StopCircle,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { type ClipboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from './api';
import { extractClipboardFiles } from './attachments-utils';
import { ActorMark } from './BrandMarks';
import { CardColorPopover } from './CardColorPicker';
import { ConfirmDialog } from './ConfirmDialog';
import { type CardAttachmentsHandle, CardAttachmentsSection } from './card-drawer/CardAttachmentsSection';
import { CardAuditModal } from './card-drawer/CardAuditModal';
import { type CardBodyHandle, CardBodySection } from './card-drawer/CardBodySection';
import { CardChecklistSection } from './card-drawer/CardChecklistSection';
import { CardCollaboratorsSection } from './card-drawer/CardCollaboratorsSection';
import { type CardCommentsHandle, CardCommentsSection } from './card-drawer/CardCommentsSection';
import { CardDecisionsSection, CardResolvedDecisionsSection } from './card-drawer/CardDecisionsSection';
import { type CardGitHandle, CardGitSection } from './card-drawer/CardGitSection';
import { type CardOutputsHandle, CardOutputsSection } from './card-drawer/CardOutputsSection';
import { type CardSubcardsHandle, CardSubcardsSection } from './card-drawer/CardSubcardsSection';
import { CardTagsSection } from './card-drawer/CardTagsSection';
import { getEffectiveDefaultAgent, type PatchCardFn } from './card-drawer/utils';
import { getCardStatusLabel, getPriorityLabel, useI18n } from './i18n';
import { Select } from './Select';

const STATUS_DOTS: Record<CardStatus, string> = {
  open: 'var(--accent)',
  done: 'var(--mint)',
};

const PRIORITY_DOTS: Record<Priority, string> = {
  high: 'var(--citrus-cta)',
  medium: 'var(--accent)',
  low: 'var(--mint)',
};

interface CardDrawerProps {
  cardId: string | null;
  project: Project | null;
  agents: AgentInfo[];
  refreshTick: number;
  subscribeRunSteps: (listener: (event: CardRunStepStreamEvent) => void) => () => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onSelectCard: (cardId: string) => void;
}

export function CardDrawer({
  cardId,
  project,
  agents,
  refreshTick,
  subscribeRunSteps,
  onClose,
  onChanged,
  onSelectCard,
}: CardDrawerProps) {
  const { t } = useI18n();
  const [card, setCard] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  // Title editing & body-editing pause flag for SSE refresh
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [titleError, setTitleError] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [editingBody, setEditingBody] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmUnlinkParentOpen, setConfirmUnlinkParentOpen] = useState(false);

  const attachmentsRef = useRef<CardAttachmentsHandle>(null);
  const bodyRef = useRef<CardBodyHandle>(null);
  const subcardsRef = useRef<CardSubcardsHandle>(null);
  const gitRef = useRef<CardGitHandle>(null);
  const outputsRef = useRef<CardOutputsHandle>(null);
  const commentsRef = useRef<CardCommentsHandle>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const lastRefreshTickRef = useRef(refreshTick);
  const skipTitleBlurRef = useRef(false);
  const savingTitleRef = useRef(false);

  const load = useCallback(
    async (id: string, showLoader = false) => {
      const seq = ++loadSeqRef.current;
      if (showLoader) {
        setLoading(true);
        setError('');
      }
      try {
        const detail = await api<CardDetail>(`/cards/${id}`);
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setCard(detail);
        setError('');
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : t('card.loadFailed'));
      } finally {
        if (mountedRef.current && seq === loadSeqRef.current) setLoading(false);
      }
    },
    [t],
  );

  async function runCardMutation(
    action: (targetCardId: string) => Promise<void>,
    fallbackMessage: string,
    options?: { onError?: (message: string) => void },
  ): Promise<boolean> {
    if (!card) return false;
    const targetCardId = card.id;
    setPending(true);
    if (!options?.onError) setError('');
    try {
      await action(targetCardId);
      if (mountedRef.current) await load(targetCardId);
      await onChanged();
      return mountedRef.current;
    } catch (err) {
      if (mountedRef.current) {
        const message = err instanceof Error ? err.message : fallbackMessage;
        if (options?.onError) options.onError(message);
        else setError(message);
      }
      return false;
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    if (cardId) void load(cardId, true);
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
    };
  }, [cardId, load]);

  useEffect(() => {
    if (lastRefreshTickRef.current === refreshTick) return;
    if (!cardId || editingBody || editingTitle) return;
    lastRefreshTickRef.current = refreshTick;
    void load(cardId);
  }, [refreshTick, cardId, editingBody, editingTitle, load]);

  useEffect(() => {
    if (!cardId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (outputsRef.current?.dismissLightbox()) {
        return;
      }
      if (attachmentsRef.current?.dismissLightbox() || commentsRef.current?.dismissLightbox()) {
        return;
      }
      if (auditOpen) {
        setAuditOpen(false);
        return;
      }
      if (gitRef.current?.dismissDiff()) {
        return;
      }
      if (outputsRef.current?.dismissPreview()) {
        return;
      }
      if (commentsRef.current?.dismissMentionPopover()) {
        return;
      }
      if (editingTitle) {
        if (!savingTitle) {
          skipTitleBlurRef.current = true;
          setTitleError('');
          setEditingTitle(false);
        }
        return;
      }
      if (bodyRef.current?.dismissEditing()) {
        return;
      }
      if (subcardsRef.current?.dismissAdding()) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cardId, auditOpen, editingTitle, savingTitle, onClose]);

  const projectAgents = useMemo(
    () => agents.filter(a => !card || !a.projectId || a.projectId === card.projectId),
    [agents, card],
  );

  const enabledProjectAgents = useMemo(() => projectAgents.filter(a => a.enabled), [projectAgents]);

  const defaultAgent = useMemo(
    () => (project?.defaultAgentId ? (agents.find(a => a.id === project.defaultAgentId) ?? null) : null),
    [project?.defaultAgentId, agents],
  );

  const cardDefaultAgent = useMemo(
    () => (card?.defaultAgentId ? (agents.find(a => a.id === card.defaultAgentId) ?? null) : null),
    [card?.defaultAgentId, agents],
  );

  const selectableDefaultAgents = useMemo(() => {
    if (!cardDefaultAgent || cardDefaultAgent.enabled) return enabledProjectAgents;
    if (enabledProjectAgents.some(a => a.id === cardDefaultAgent.id)) return enabledProjectAgents;
    return [...enabledProjectAgents, cardDefaultAgent];
  }, [enabledProjectAgents, cardDefaultAgent]);

  const effectiveDefaultAgent = card ? getEffectiveDefaultAgent(cardDefaultAgent, defaultAgent, card.projectId) : null;

  const { comments, auditEvents } = useMemo(() => {
    const commentList: CardEvent[] = [];
    const auditList: CardEvent[] = [];
    for (const ev of card?.events ?? []) {
      if (ev.type === 'comment') commentList.push(ev);
      else auditList.push(ev);
    }
    auditList.reverse();
    return { comments: commentList, auditEvents: auditList };
  }, [card]);

  if (!cardId) return null;

  const patchCard: PatchCardFn = async (body, options) => {
    if (!card) return false;
    const targetCardId = card.id;
    setPending(true);
    if (!options?.onError) setError('');
    try {
      const next = await api<CardDetail>(`/cards/${targetCardId}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (mountedRef.current) {
        loadSeqRef.current += 1;
        setCard(next);
      }
      await onChanged();
      return mountedRef.current;
    } catch (err) {
      if (options?.refreshOnConflict && err instanceof ApiError && err.status === 409) {
        if (mountedRef.current) await load(targetCardId);
        await onChanged().catch(() => {});
      }
      if (mountedRef.current) {
        const message = err instanceof Error ? err.message : t('card.updateFailed');
        if (options?.onError) options.onError(message, err);
        else setError(message);
      }
      return false;
    } finally {
      if (mountedRef.current) setPending(false);
    }
  };

  function changeStatus(status: CardStatus) {
    return runCardMutation(
      id => api(`/cards/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }).then(() => undefined),
      t('card.changeStatusFailed'),
    );
  }

  function startCard(agentId?: string) {
    return runCardMutation(
      id =>
        api(`/cards/${id}/start`, {
          method: 'POST',
          body: JSON.stringify(agentId ? { agentId } : {}),
        }).then(() => undefined),
      t('app.startCardFailed'),
    );
  }

  async function addCollaborator(agentId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/participants`, { method: 'POST', body: JSON.stringify({ agentId }) }).then(() => undefined),
      t('card.addCollaboratorFailed'),
    );
  }

  async function stopAllAgents() {
    await runCardMutation(
      id => api(`/cards/${id}/stop`, { method: 'POST', body: JSON.stringify({}) }).then(() => undefined),
      t('card.stopAllAgentsFailed'),
    );
  }

  function clarifyCard() {
    return runCardMutation(
      id => api(`/cards/${id}/clarify`, { method: 'POST', body: JSON.stringify({}) }).then(() => undefined),
      t('card.clarifyFailed'),
    );
  }

  function resolveDecision(decisionId: string, payload: { optionId?: string; note?: string }) {
    return runCardMutation(
      id =>
        api(`/cards/${id}/decisions/${decisionId}/resolve`, {
          method: 'POST',
          body: JSON.stringify({ ...payload, wakeAgent: true }),
        }).then(() => undefined),
      t('card.resolveDecisionFailed'),
    );
  }

  async function dismissDecision(decisionId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/decisions/${decisionId}/dismiss`, {
          method: 'POST',
          body: JSON.stringify({}),
        }).then(() => undefined),
      t('card.dismissDecisionFailed'),
    );
  }

  async function submitComment(payload: CommentCreateInput): Promise<string | null> {
    let commentId: string | null = null;
    const ok = await runCardMutation(async id => {
      const event = await api<CardEvent>(`/cards/${id}/comments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      commentId = event.id;
    }, t('card.submitCommentFailed'));
    return ok ? commentId : null;
  }

  async function saveTitle() {
    if (!card || pending || savingTitleRef.current) return;
    const title = titleDraft.trim();
    if (!title || title === card.title) {
      setTitleError('');
      setEditingTitle(false);
      return;
    }
    savingTitleRef.current = true;
    setSavingTitle(true);
    setTitleError('');
    try {
      const ok = await patchCard(
        { title },
        { onError: message => setTitleError(message || t('card.updateTitleFailed')) },
      );
      if (ok && mountedRef.current) {
        setTitleError('');
        setEditingTitle(false);
      }
    } finally {
      savingTitleRef.current = false;
      if (mountedRef.current) setSavingTitle(false);
    }
  }

  function createChildCard(title: string, onError: (message: string) => void): Promise<boolean> {
    if (!card) return Promise.resolve(false);
    const projectId = card.projectId;
    return runCardMutation(
      async id => {
        await api('/cards', {
          method: 'POST',
          body: JSON.stringify({ projectId, parentId: id, title }),
        });
      },
      t('card.createSubcardFailed'),
      { onError },
    );
  }

  async function stopAgent(agentId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/agents/${agentId}/stop`, { method: 'POST', body: JSON.stringify({}) }).then(() => undefined),
      t('card.stopAgentFailed'),
    );
  }

  async function retryAgent(agentId: string) {
    await runCardMutation(
      id =>
        api(`/cards/${id}/agents/${agentId}/retry`, { method: 'POST', body: JSON.stringify({}) }).then(() => undefined),
      t('card.retryAgentFailed'),
    );
  }

  async function toggleArchive() {
    if (!card) return;
    const targetCardId = card.id;
    const archived = !card.archivedAt;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${targetCardId}/archive`, { method: 'POST', body: JSON.stringify({ archived }) });
      if (archived) {
        await onChanged();
        if (mountedRef.current) onClose();
      } else {
        await Promise.all([load(targetCardId, true), onChanged()]);
      }
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : t('card.archiveFailed'));
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  function handleDelete() {
    if (!card) return;
    setConfirmDeleteOpen(true);
  }

  async function confirmDelete() {
    if (!card) return;
    const targetCardId = card.id;
    setPending(true);
    setError('');
    try {
      await api(`/cards/${targetCardId}`, { method: 'DELETE' });
      if (mountedRef.current) setConfirmDeleteOpen(false);
      await onChanged();
      if (mountedRef.current) onClose();
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : t('card.deleteFailed'));
        setConfirmDeleteOpen(false);
      }
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  async function confirmUnlinkParent() {
    if (!card?.parentId) return;
    const ok = await patchCard(
      { parentId: null },
      { onError: message => setError(message || t('card.unlinkParentFailed')) },
    );
    if (mountedRef.current) setConfirmUnlinkParentOpen(false);
    return ok;
  }

  function handleDrawerPaste(e: ClipboardEvent<HTMLElement>) {
    if (!card || pending) return;
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    void attachmentsRef.current?.uploadFiles(pastedFiles);
  }

  const canShowClarify = Boolean(card && !card.archivedAt && card.status !== 'done');
  const isAnyAgentRunning = Boolean(card?.participants.some(p => p.processing));
  const enabledProjectAgentIds = new Set(enabledProjectAgents.map(a => a.id));
  const enabledCardCollaborators = card ? card.participants.filter(p => enabledProjectAgentIds.has(p.agentId)) : [];
  const startCardTooltip =
    enabledCardCollaborators.length > 1
      ? t('board.startCardWakeAllTooltip', {
          count: enabledCardCollaborators.length,
          names: enabledCardCollaborators.map(p => p.agentName).join('、'),
        })
      : enabledCardCollaborators.length === 1
        ? t('board.startCardWakeTooltip', { name: enabledCardCollaborators[0]!.agentName })
        : effectiveDefaultAgent
          ? t('board.startCardWakeTooltip', { name: effectiveDefaultAgent.name })
          : t('board.startCardTooltip');
  const clarifyDisabled = pending || !effectiveDefaultAgent || isAnyAgentRunning;
  const clarifyTooltip = !effectiveDefaultAgent
    ? t('card.clarifyNoAgentTooltip')
    : isAnyAgentRunning
      ? t('card.clarifyBusyTooltip')
      : t('card.clarifyTooltip', { name: effectiveDefaultAgent.name });

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <aside
        className="drawer-panel issue-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('card.drawerAria')}
        onClick={e => e.stopPropagation()}
        onPaste={handleDrawerPaste}
      >
        <header className={`drawer-header ${card?.color ? `has-color color-${card.color}` : ''}`}>
          <div className="drawer-header-meta">
            {card && (
              <>
                <Select
                  aria-label={t('card.statusAria')}
                  className={`status-select ${card.status}`}
                  value={card.status}
                  disabled={pending || Boolean(card.archivedAt)}
                  onChange={s => void changeStatus(s)}
                  options={(['open', 'done'] as const).map(s => ({
                    value: s,
                    label: getCardStatusLabel(t, s),
                    dotColor: STATUS_DOTS[s],
                  }))}
                />
                <Select
                  aria-label={t('createCard.priority')}
                  className="meta-select priority-select"
                  value={card.priority}
                  disabled={pending}
                  onChange={p => void patchCard({ priority: p })}
                  options={(['high', 'medium', 'low'] as const).map(p => ({
                    value: p,
                    label: getPriorityLabel(t, p),
                    dotColor: PRIORITY_DOTS[p],
                  }))}
                />
                {(selectableDefaultAgents.length > 0 || Boolean(card.defaultAgentId)) && (
                  <Select
                    aria-label={t('createCard.cardDefaultAgent')}
                    className="meta-select agent-select"
                    value={card.defaultAgentId ?? defaultAgent?.id ?? ''}
                    placeholder={t('card.defaultAgentUnset')}
                    disabled={pending}
                    onChange={v => void patchCard({ defaultAgentId: v || null })}
                    options={selectableDefaultAgents.map(a => ({
                      value: a.id,
                      label: a.enabled ? a.name : t('card.pausedAgentLabel', { name: a.name }),
                      icon: (
                        <span className="agent-select-avatar">
                          <ActorMark variant={a.driver} size="sm" />
                          <span
                            className="dot tiny"
                            style={{ backgroundColor: !a.enabled ? '#a8b0c4' : a.online ? '#06d6a0' : '#eab308' }}
                          />
                        </span>
                      ),
                    }))}
                  />
                )}
              </>
            )}
          </div>
          <div className="drawer-header-actions">
            {card && (
              <>
                {canShowClarify && (
                  <button
                    type="button"
                    className="btn xs clarify-btn has-tooltip"
                    data-tooltip={clarifyTooltip}
                    disabled={clarifyDisabled}
                    onClick={() => void clarifyCard()}
                  >
                    <ListTree size={13} aria-hidden="true" />
                    {t('card.clarifyAction')}
                  </button>
                )}
                {card.status === 'open' && !card.archivedAt && !isAnyAgentRunning && (
                  <button
                    type="button"
                    className="btn primary xs has-tooltip"
                    data-tooltip={startCardTooltip}
                    disabled={pending}
                    onClick={() => void startCard()}
                  >
                    <Play size={12} fill="currentColor" /> {t('board.startAction')}
                  </button>
                )}
                {isAnyAgentRunning && (
                  <button
                    type="button"
                    className="btn ghost xs danger has-tooltip"
                    data-tooltip={t('card.runs.stopAllTooltip', {
                      count: card.participants.filter(p => p.processing).length,
                    })}
                    disabled={pending}
                    onClick={() => void stopAllAgents()}
                  >
                    <StopCircle size={12} aria-hidden="true" /> {t('card.runs.stopAll')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost xs has-tooltip"
                  data-tooltip={t('card.jumpToCommentsTooltip')}
                  onClick={() => commentsRef.current?.jumpToComposer()}
                >
                  <MessageSquare size={14} /> {comments.length > 0 ? comments.length : t('card.commentsLabel')}
                </button>
                <CardColorPopover
                  key={`color-${card.id}`}
                  value={card.color}
                  disabled={pending}
                  onChange={color => void patchCard({ color })}
                />
                <button
                  type="button"
                  className={`icon-btn has-tooltip ${auditOpen ? 'active' : ''}`}
                  data-tooltip={t('card.auditTooltip', { count: auditEvents.length })}
                  aria-label={t('card.auditAria')}
                  onClick={() => setAuditOpen(true)}
                >
                  <History size={15} />
                </button>
                {(card.status === 'done' || Boolean(card.archivedAt)) && (
                  <button
                    type="button"
                    className={`icon-btn has-tooltip ${card.archivedAt ? 'active' : ''}`}
                    data-tooltip={card.archivedAt ? t('card.unarchive') : t('card.archive')}
                    aria-label={card.archivedAt ? t('card.unarchive') : t('card.archive')}
                    disabled={pending}
                    onClick={() => void toggleArchive()}
                  >
                    {card.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn danger has-tooltip"
                  data-tooltip={t('card.deleteCard')}
                  aria-label={t('card.deleteCard')}
                  disabled={pending}
                  onClick={() => void handleDelete()}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              className="icon-btn drawer-close-btn has-tooltip tooltip-right"
              data-tooltip={t('agent.closeTooltip')}
              aria-label={t('common.close')}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="issue-scroll">
          {error && <div className="banner danger">{error}</div>}
          {card?.archivedAt && (
            <div className="archived-card-banner" role="status">
              <div className="archived-card-banner-text">
                <Archive size={14} aria-hidden="true" />
                <span>{t('card.archivedBanner')}</span>
              </div>
              <button type="button" className="btn ghost xs" disabled={pending} onClick={() => void toggleArchive()}>
                <ArchiveRestore size={13} /> {t('card.unarchive')}
              </button>
            </div>
          )}
          {!card ? (
            error && !loading ? (
              <div className="empty-state">
                <p>{t('card.loadDetailEmpty')}</p>
                {cardId && (
                  <button type="button" className="btn ghost xs" onClick={() => void load(cardId, true)}>
                    {t('common.retry')}
                  </button>
                )}
              </div>
            ) : (
              <div className="drawer-skeleton" role="status" aria-busy="true" aria-label={t('card.loadingDetailAria')}>
                <span className="skeleton-line h-lg w-60" />
                <div className="drawer-skeleton-pills">
                  <span className="skeleton-pill" />
                  <span className="skeleton-pill" />
                </div>
                <div className="drawer-skeleton-card">
                  <span className="skeleton-line w-100" />
                  <span className="skeleton-line w-90" />
                  <span className="skeleton-line w-75" />
                </div>
                <div className="drawer-skeleton-card">
                  <span className="skeleton-line w-45" />
                  <span className="skeleton-line w-90" />
                </div>
              </div>
            )
          ) : (
            <>
              {/* UPPER: Clean Live Task Document */}
              <div className="issue-doc">
                <div className="card-title-block">
                  {card.parentId && (
                    <div className="parent-card-bar">
                      <button
                        type="button"
                        className="parent-card-link"
                        title={
                          card.parent
                            ? t('card.parentOpenTooltip', { title: card.parent.title })
                            : t('card.backToParent')
                        }
                        onClick={() => onSelectCard(card.parentId!)}
                      >
                        <span className="parent-card-prefix">
                          <CornerLeftUp size={12} className="parent-card-arrow" aria-hidden="true" />
                          <span className="parent-card-label">{t('card.parentLabel')}</span>
                        </span>
                        <span className="parent-card-divider" aria-hidden="true" />
                        {card.parent ? (
                          <span className="parent-card-target">
                            <span className={`status-dot tiny ${card.parent.status}`} aria-hidden="true" />
                            <span className="parent-card-title">{card.parent.title}</span>
                          </span>
                        ) : (
                          <span className="parent-card-title">{t('card.backToParent')}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="parent-card-unlink has-tooltip"
                        data-tooltip={t('card.unlinkParentTooltip')}
                        aria-label={t('card.unlinkParentAria')}
                        disabled={pending}
                        onClick={() => setConfirmUnlinkParentOpen(true)}
                      >
                        <Unlink size={12} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  {editingTitle ? (
                    <>
                      <input
                        className="title-input"
                        value={titleDraft}
                        maxLength={200}
                        readOnly={savingTitle}
                        autoFocus
                        aria-label={t('card.titleInputAria')}
                        aria-busy={savingTitle}
                        aria-invalid={Boolean(titleError)}
                        aria-describedby={titleError ? 'title-inline-error' : undefined}
                        onChange={e => {
                          setTitleDraft(e.target.value);
                          if (titleError) setTitleError('');
                        }}
                        onBlur={() => {
                          if (skipTitleBlurRef.current) {
                            skipTitleBlurRef.current = false;
                            return;
                          }
                          if (titleError) return;
                          void saveTitle();
                        }}
                        onKeyDown={e => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void saveTitle();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!savingTitle) {
                              skipTitleBlurRef.current = true;
                              setTitleError('');
                              setEditingTitle(false);
                            }
                          }
                        }}
                      />
                      {titleError && (
                        <div id="title-inline-error" className="inline-add-error" role="alert">
                          {titleError}
                        </div>
                      )}
                    </>
                  ) : (
                    <h2 className="editable-title">
                      <button
                        type="button"
                        className="editable-title-btn"
                        aria-label={t('card.titleInputAria')}
                        onClick={() => {
                          skipTitleBlurRef.current = false;
                          setTitleDraft(card.title);
                          setTitleError('');
                          setEditingTitle(true);
                        }}
                      >
                        {card.title}
                      </button>
                    </h2>
                  )}
                </div>

                {/* Compact Tags Bar */}
                <CardTagsSection key={`tags-${card.id}`} tags={card.tags} pending={pending} onPatchCard={patchCard} />

                {/* Pinned Human Decision Cards */}
                <CardDecisionsSection
                  key={`decisions-${card.id}`}
                  projectId={card.projectId}
                  agents={agents}
                  decisions={card.decisions}
                  pending={pending}
                  onResolve={resolveDecision}
                  onDismiss={dismissDecision}
                />

                {/* Unified Collaborators & Collapsible Execution Steps */}
                <CardCollaboratorsSection
                  key={`collaborators-${card.id}`}
                  cardId={card.id}
                  agents={agents}
                  availableAgents={enabledProjectAgents}
                  participants={card.participants}
                  decisions={card.decisions}
                  canManage={!card.archivedAt && card.status !== 'done'}
                  pending={pending}
                  subscribeRunSteps={subscribeRunSteps}
                  onAddCollaborator={addCollaborator}
                  onStartAgent={async agentId => {
                    await startCard(agentId);
                  }}
                  onStopAgent={stopAgent}
                  onRetryAgent={retryAgent}
                />

                {/* Markdown Document Body */}
                <CardBodySection
                  key={`body-${card.id}`}
                  ref={bodyRef}
                  body={card.body}
                  pending={pending}
                  onPatchCard={patchCard}
                  onEditingChange={setEditingBody}
                  showClarifyAction={canShowClarify}
                  clarifyDisabled={clarifyDisabled}
                  clarifyRunning={isAnyAgentRunning}
                  clarifyTooltip={clarifyTooltip}
                  onClarify={() => void clarifyCard()}
                />

                {/* Input Attachments (Images + Files + Lightbox) */}
                <CardAttachmentsSection
                  key={`attachments-${card.id}`}
                  ref={attachmentsRef}
                  projectId={card.projectId}
                  cardId={card.id}
                  attachments={card.attachments}
                  pending={pending}
                  onChanged={async () => {
                    if (mountedRef.current) await load(card.id);
                    await onChanged();
                  }}
                />

                {/* Checklist with Progress Bar */}
                <CardChecklistSection
                  key={`checklist-${card.id}`}
                  version={card.version}
                  checklist={card.checklist}
                  checklistDone={card.checklistDone}
                  checklistTotal={card.checklistTotal}
                  pending={pending}
                  onPatchCard={patchCard}
                />

                {/* Compact Sub-cards */}
                <CardSubcardsSection
                  key={`subcards-${card.id}`}
                  ref={subcardsRef}
                  childrenCards={card.children}
                  pending={pending}
                  onSelectCard={onSelectCard}
                  onCreateChild={createChildCard}
                />

                {/* Read-only Git Diff & Branch Changes (auto-hidden when card has no branch/worktree) */}
                <CardGitSection
                  key={`git-${card.id}`}
                  ref={gitRef}
                  cardId={card.id}
                  refreshTick={refreshTick}
                  onQuoteFile={snippet => commentsRef.current?.insertSnippet(snippet)}
                />

                {/* Outputs List + Preview Modal + Image Lightbox */}
                <CardOutputsSection
                  key={`outputs-${card.id}`}
                  ref={outputsRef}
                  cardId={card.id}
                  outputs={card.outputs}
                  onChanged={async () => {
                    if (mountedRef.current) await load(card.id);
                    await onChanged();
                  }}
                  onError={setError}
                />

                {/* Resolved Decisions Archive (right above comments) */}
                <CardResolvedDecisionsSection key={`resolved-decisions-${card.id}`} decisions={card.decisions} />
              </div>

              {/* LOWER: Pure Issue Comments Section */}
              <CardCommentsSection
                key={`comments-${card.id}`}
                ref={commentsRef}
                cardId={card.id}
                projectId={card.projectId}
                comments={comments}
                agents={agents}
                projectAgents={projectAgents}
                participantIds={card.participants.map(p => p.agentId)}
                effectiveDefaultAgent={effectiveDefaultAgent}
                pending={pending}
                onSubmitComment={submitComment}
              />
            </>
          )}
        </div>

        {/* Dedicated Read-Only Audit Modal */}
        {card && (
          <CardAuditModal
            key={`audit-${card.id}`}
            open={auditOpen}
            auditEvents={auditEvents}
            revisions={card.revisions}
            onClose={() => setAuditOpen(false)}
          />
        )}

        <ConfirmDialog
          open={confirmDeleteOpen && Boolean(card)}
          title={t('card.deleteConfirmTitle')}
          description={card ? t('card.deleteConfirmDesc', { title: card.title }) : ''}
          confirmLabel={t('card.deleteConfirmTitle')}
          tone="danger"
          pending={pending}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setConfirmDeleteOpen(false)}
        />

        <ConfirmDialog
          open={confirmUnlinkParentOpen && Boolean(card?.parentId)}
          title={t('card.unlinkParentConfirmTitle')}
          description={t('card.unlinkParentConfirmDesc', {
            title: card?.parent?.title ?? t('card.parentLabel'),
          })}
          confirmLabel={t('card.unlinkParentConfirmAction')}
          tone="danger"
          pending={pending}
          onConfirm={() => void confirmUnlinkParent()}
          onCancel={() => setConfirmUnlinkParentOpen(false)}
        />
      </aside>
    </div>
  );
}
