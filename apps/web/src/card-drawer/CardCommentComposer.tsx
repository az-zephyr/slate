import {
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  COMMENT_MAX_ATTACHMENTS,
  COMMENT_MAX_MENTIONS,
  type CommentCreateInput,
  driverLabels,
} from '@slate/contracts';
import { AtSign, CornerDownRight, FileText, Loader2, Paperclip, Reply, Users, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type Dispatch,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  type SetStateAction,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { deleteAttachment, uploadAttachment } from '../api';
import {
  extractClipboardFiles,
  formatFileSize,
  normalizeUploadFilename,
  validateAttachmentFiles,
} from '../attachments-utils';
import { DriverGlyph, shouldShowDriverBadge } from '../BrandMarks';
import { useI18n } from '../i18n';
import { formatQuotedCommentText } from './comment-display-utils';
import {
  buildMentionOptions,
  getCommentRoutingHint,
  isAgentBusyOnCard,
  isAgentEligibleForProject,
  type MentionOption,
  mergeMentionIds,
} from './utils';

export interface CardCommentComposerHandle {
  jumpToComposer: () => void;
  focusEnd: () => void;
  dismissMentionPopover: () => boolean;
}

interface CommentDraft {
  text: string;
  quote: string;
  mentions: string[];
  attachments: CardAttachment[];
  uploading: { tempId: string; filename: string }[];
  removingIds: Set<string>;
  attachError: string;
}

export const emptyCommentDraft: CommentDraft = {
  text: '',
  quote: '',
  mentions: [],
  attachments: [],
  uploading: [],
  removingIds: new Set(),
  attachError: '',
};

export type CommentDrafts = Record<string, CommentDraft>;

interface CardCommentComposerProps {
  ref?: Ref<CardCommentComposerHandle>;
  cardId: string;
  projectId: string;
  projectAgents: AgentInfo[];
  participantIds: string[];
  agentById: ReadonlyMap<string, AgentInfo>;
  effectiveDefaultAgent: AgentInfo | null;
  pending: boolean;
  replyTo: CardEvent | null;
  onClearReply: () => void;
  drafts: CommentDrafts;
  setDrafts: Dispatch<SetStateAction<CommentDrafts>>;
  onSubmitComment: (payload: CommentCreateInput) => Promise<boolean>;
}

const sendShortcut = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ ↵' : 'Ctrl ↵';
let commentUploadSeq = 0;

/**
 * Self-contained comment composer with @-mention popover, reply context,
 * paste/drop/file-picker attachment uploads, and routing hints.
 */
export function CardCommentComposer({
  ref,
  cardId,
  projectId,
  projectAgents,
  participantIds,
  agentById,
  effectiveDefaultAgent,
  pending,
  replyTo,
  drafts,
  setDrafts,
  onClearReply,
  onSubmitComment,
}: CardCommentComposerProps) {
  const { locale, t } = useI18n();
  // Uploads and edits belong to the original target even if the user switches replies.
  const draftId = replyTo?.id ?? 'new';
  const draft = drafts[draftId] ?? emptyCommentDraft;
  const {
    text: commentText,
    quote: commentQuote,
    mentions,
    attachments: draftAttachments,
    uploading,
    removingIds,
    attachError,
  } = draft;
  const updateDraft = useCallback(
    (change: (current: CommentDraft) => Partial<CommentDraft>) => {
      setDrafts(prev => {
        const current = prev[draftId] ?? emptyCommentDraft;
        return { ...prev, [draftId]: { ...current, ...change(current) } };
      });
    },
    [draftId, setDrafts],
  );
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commentBoxRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const jumpTimerRef = useRef<number | undefined>(undefined);
  const countRef = useRef(draftAttachments.length + uploading.length);
  countRef.current = draftAttachments.length + uploading.length;

  useEffect(
    () => () => {
      window.clearTimeout(jumpTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (mentionQuery === null) return;
    const onPointerDown = (e: PointerEvent) => {
      if (commentBoxRef.current && !commentBoxRef.current.contains(e.target as Node)) {
        setMentionQuery(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [mentionQuery]);

  const enabledProjectAgents = useMemo(() => projectAgents.filter(a => a.enabled), [projectAgents]);

  const mentionOptions = useMemo(
    () => buildMentionOptions(projectAgents, mentionQuery, COMMENT_MAX_MENTIONS, participantIds),
    [projectAgents, mentionQuery, participantIds],
  );
  const activeMentionIdx = mentionIdx < mentionOptions.length ? mentionIdx : 0;

  function jumpToCommentBox() {
    commentBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => textareaRef.current?.focus(), 200);
  }

  function selectMentionOption(option: MentionOption) {
    let addedIds: string[] = [];
    if (option.kind === 'all') {
      addedIds = option.agents.map(a => a.id);
    } else if (option.agent.enabled) {
      addedIds = [option.agent.id];
    }
    if (addedIds.length === 0) return;
    updateDraft(current => ({
      mentions: mergeMentionIds(current.mentions, addedIds, COMMENT_MAX_MENTIONS),
      text:
        mentionQuery === null ? current.text : current.text.replace(/(^|\n)[ \t]*@[^\s@]*$|([ \t]+)@[^\s@]*$/, '$1'),
    }));
    setMentionQuery(null);
    setMentionIdx(0);
    textareaRef.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    jumpToComposer: jumpToCommentBox,
    focusEnd: () => {
      commentBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
      el.scrollTop = el.scrollHeight;
    },
    dismissMentionPopover: () => {
      if (mentionQuery === null) return false;
      setMentionQuery(null);
      return true;
    },
  }));

  const uploadCommentFiles = useCallback(
    async (files: readonly File[]) => {
      if (pending || files.length === 0) return;
      const { valid, error: validationErr } = validateAttachmentFiles(
        files,
        countRef.current,
        COMMENT_MAX_ATTACHMENTS,
        undefined,
        { locale },
      );
      updateDraft(() => ({ attachError: validationErr ?? '' }));
      if (valid.length === 0) return;

      const batch = valid.map(file => {
        commentUploadSeq += 1;
        return {
          tempId: `cmt-up-${commentUploadSeq}`,
          file,
          filename: normalizeUploadFilename(file),
        };
      });

      updateDraft(current => ({
        uploading: [...current.uploading, ...batch.map(b => ({ tempId: b.tempId, filename: b.filename }))],
      }));
      countRef.current += batch.length;

      const uploadErrors: string[] = [];
      for (const item of batch) {
        try {
          const uploaded = await uploadAttachment({
            projectId,
            file: item.file,
            filename: item.filename,
          });
          updateDraft(current => ({ attachments: [...current.attachments, uploaded] }));
        } catch (err) {
          uploadErrors.push(
            `${item.filename}${locale === 'en' ? ': ' : '：'}${err instanceof Error ? err.message : t('attachment.addFailed')}`,
          );
        } finally {
          updateDraft(current => ({ uploading: current.uploading.filter(u => u.tempId !== item.tempId) }));
        }
      }

      if (uploadErrors.length > 0) {
        updateDraft(current => ({
          attachError: [current.attachError, ...uploadErrors].filter(Boolean).join(locale === 'en' ? '; ' : '；'),
        }));
      }
    },
    [pending, projectId, locale, t, updateDraft],
  );

  async function handleRemoveDraftAttachment(att: CardAttachment) {
    if (pending || removingIds.has(att.id)) return;
    updateDraft(current => ({ removingIds: new Set(current.removingIds).add(att.id), attachError: '' }));
    try {
      await deleteAttachment(att.id);
      updateDraft(current => ({ attachments: current.attachments.filter(item => item.id !== att.id) }));
    } catch (err) {
      updateDraft(() => ({ attachError: err instanceof Error ? err.message : t('attachment.removeFailed') }));
    } finally {
      updateDraft(current => {
        const next = new Set(current.removingIds);
        next.delete(att.id);
        return { removingIds: next };
      });
    }
  }

  function handleComposerPaste(e: ClipboardEvent<HTMLFormElement>) {
    if (pending) return;
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void uploadCommentFiles(pastedFiles);
  }

  function handleComposerDrop(e: DragEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (pending) return;
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) void uploadCommentFiles(dropped);
  }

  function handleComposerChange(val: string) {
    updateDraft(() => ({ text: val }));
    const match = /(?:^|\s)@([^\s@]*)$/.exec(val);
    if (match) {
      setMentionQuery(match[1]!);
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (mentionQuery !== null && mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx(i => (i + 1) % mentionOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(i => (i - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionOptions[activeMentionIdx] ?? mentionOptions[0];
        if (chosen) selectMentionOption(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMentionQuery(null);
        return;
      }
    } else if (mentionQuery !== null && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMentionQuery(null);
      return;
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault();
      e.stopPropagation();
      onClearReply();
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void sendComment();
    }
  }

  const routing = getCommentRoutingHint({
    mentions,
    replyTo,
    effectiveDefaultAgent,
    hasEnabledAgent: enabledProjectAgents.length > 0,
    projectId,
    agentById,
    locale,
  });

  const replyingToAgent =
    replyTo?.actorKind === 'agent' && isAgentEligibleForProject(agentById.get(replyTo.actorId), projectId);
  const canSubmit =
    !pending &&
    uploading.length === 0 &&
    removingIds.size === 0 &&
    !routing.blockedByDisabledMention &&
    (Boolean(commentText.trim()) || draftAttachments.length > 0);

  async function sendComment(e?: FormEvent) {
    e?.preventDefault();
    if (!canSubmit) return;
    const text = formatQuotedCommentText(commentQuote, commentText);
    const attachmentIds = draftAttachments.map(a => a.id);
    const ok = await onSubmitComment({
      text,
      mentions,
      attachmentIds,
      ...(replyTo ? { replyTo: replyTo.id } : {}),
    });
    if (ok) {
      setDrafts(prev => {
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
      setMentionQuery(null);
    }
  }

  const totalDraftCount = draftAttachments.length + uploading.length;
  const placeholder = replyTo ? t('card.comments.replyPlaceholder') : t('card.comments.placeholder');
  const submitLabel = replyTo ? t('card.comments.submitReply') : t('card.comments.submit');

  return (
    <form
      ref={commentBoxRef}
      className={`issue-composer ${dragOver ? 'drag-over' : ''}`}
      onSubmit={e => void sendComment(e)}
      onPaste={handleComposerPaste}
      onDragOver={e => {
        if (pending) return;
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleComposerDrop}
    >
      {replyTo && (
        <div className="comment-reply-context">
          <Reply size={13} aria-hidden="true" />
          <span>{t('card.comments.replyingTo', { name: replyTo.actorName })}</span>
          <button type="button" className="comment-action-btn" onClick={onClearReply} disabled={pending}>
            {t('card.comments.cancelReplyAria')}
          </button>
        </div>
      )}
      {commentQuote && (
        <div className="composer-quote-card">
          <CornerDownRight size={13} className="composer-quote-mark" aria-hidden="true" />
          <p className="composer-quote-text" title={commentQuote}>
            {commentQuote}
          </p>
          <button
            type="button"
            className="composer-quote-remove"
            aria-label={t('card.comments.removeQuoteAria')}
            title={t('card.comments.removeQuoteAria')}
            disabled={pending}
            onClick={() => updateDraft(() => ({ quote: '' }))}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
      {mentions.length > 0 && (
        <div className="issue-composer-context">
          {mentions.map(id => {
            const ag = agentById.get(id);
            const unavailable = !isAgentEligibleForProject(ag, projectId);
            return (
              <span key={id} className={`mention-chip removable ${unavailable ? 'is-disabled' : ''}`}>
                @{ag?.name ?? id.slice(0, 6)}
                {unavailable ? t('card.comments.pausedSuffix') : ''}
                <button
                  type="button"
                  aria-label={t('card.comments.removeMentionAria', { name: ag?.name ?? 'Agent' })}
                  onClick={() => updateDraft(current => ({ mentions: current.mentions.filter(x => x !== id) }))}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            );
          })}
          {mentions.length >= 2 && (
            <button
              type="button"
              className="comment-action-btn"
              disabled={pending}
              onClick={() => updateDraft(() => ({ mentions: [] }))}
            >
              {t('card.comments.clearAllMentions')}
            </button>
          )}
        </div>
      )}

      <div className="composer-input-wrap">
        {mentionQuery !== null && mentionOptions.length > 0 && (
          <div className="mention-popover" role="listbox" aria-label={t('card.comments.mentionListAria')}>
            {mentionOptions.map((option, idx) =>
              option.kind === 'all' ? (
                <button
                  key="__all__"
                  type="button"
                  role="option"
                  aria-selected={idx === activeMentionIdx}
                  className={`mention-option mention-option-all ${idx === activeMentionIdx ? 'active' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => selectMentionOption(option)}
                >
                  <span className="mention-all-badge" aria-hidden="true">
                    <Users size={12} />
                  </span>
                  <strong>@All</strong>
                  <span className="driver-badge xs">{t('card.comments.mentionAllBadge')}</span>
                  <span className="muted xs">
                    {t('card.comments.mentionAllCount', { count: option.agents.length })}
                  </span>
                </button>
              ) : (
                <button
                  key={option.agent.id}
                  type="button"
                  role="option"
                  aria-selected={idx === activeMentionIdx}
                  className={`mention-option ${idx === activeMentionIdx ? 'active' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => selectMentionOption(option)}
                >
                  <span className={`dot tiny ${option.agent.online ? 'success' : 'warning'}`} />
                  <DriverGlyph variant={option.agent.driver} size={13} />
                  <strong>{option.agent.name}</strong>
                  {shouldShowDriverBadge(option.agent.name, option.agent.driver) && (
                    <span className="driver-badge xs">{driverLabels[option.agent.driver]}</span>
                  )}
                  <span className="muted xs">
                    {option.agent.online
                      ? isAgentBusyOnCard(option.agent, cardId)
                        ? t('card.comments.agentBusy')
                        : t('card.comments.agentIdle')
                      : t('common.offline')}
                  </span>
                </button>
              ),
            )}
          </div>
        )}
        <textarea
          ref={textareaRef}
          rows={1}
          autoFocus={Boolean(replyTo)}
          value={commentText}
          onChange={e => handleComposerChange(e.target.value)}
          onKeyDown={handleComposerKeyDown}
          aria-label={replyTo ? t('card.comments.replyingTo', { name: replyTo.actorName }) : placeholder}
          placeholder={placeholder}
          disabled={pending}
        />
      </div>

      <button
        type="submit"
        className="btn primary small composer-submit has-tooltip tooltip-top"
        data-tooltip={sendShortcut}
        aria-keyshortcuts="Meta+Enter Control+Enter"
        disabled={!canSubmit}
      >
        {uploading.length > 0 ? t('attachment.uploading') : submitLabel}
      </button>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={e => {
          const selected = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (selected.length > 0) void uploadCommentFiles(selected);
        }}
      />

      {totalDraftCount > 0 && (
        <div className="attachment-chips composer-attachments">
          {draftAttachments.map(att => {
            const removing = removingIds.has(att.id);
            return (
              <div
                key={att.id}
                className="attachment-chip"
                title={`${att.filename} (${formatFileSize(att.sizeBytes)})`}
              >
                {att.kind === 'image' ? (
                  <img src={att.url} alt={att.filename} className="attachment-chip-thumb" />
                ) : (
                  <span className="attachment-chip-icon" aria-hidden="true">
                    <FileText size={15} />
                  </span>
                )}
                <div className="attachment-chip-meta">
                  <span className="attachment-chip-name">{att.filename}</span>
                  <small className="muted xs">{formatFileSize(att.sizeBytes)}</small>
                </div>
                <button
                  type="button"
                  className="icon-btn xs attachment-chip-remove"
                  aria-label={t('attachment.removeAria', { filename: att.filename })}
                  disabled={pending || removing}
                  onClick={() => void handleRemoveDraftAttachment(att)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {uploading.map(item => (
            <div key={item.tempId} className="attachment-chip uploading" aria-busy="true">
              <span className="attachment-chip-icon" aria-hidden="true">
                <Loader2 size={14} className="spin" />
              </span>
              <div className="attachment-chip-meta">
                <span className="attachment-chip-name">{item.filename}</span>
                <small className="muted xs">{t('attachment.uploading')}</small>
              </div>
            </div>
          ))}
        </div>
      )}

      {attachError && (
        <div className="inline-add-error" role="alert">
          {attachError}
        </div>
      )}

      <div className="composer-hint">
        <button
          type="button"
          className={`btn ghost xs has-tooltip tooltip-top tooltip-left ${mentionQuery !== null ? 'active' : ''}`}
          data-tooltip={
            enabledProjectAgents.length > 0 ? t('card.comments.assignTooltip') : t('card.comments.noAssignableAgent')
          }
          aria-expanded={mentionQuery !== null}
          disabled={pending || enabledProjectAgents.length === 0}
          onClick={() => {
            setMentionQuery(prev => (prev === null ? '' : null));
            setMentionIdx(0);
            textareaRef.current?.focus();
          }}
        >
          <AtSign size={12} /> {t('card.comments.assignAgent')}
        </button>
        <button
          type="button"
          className="btn ghost xs has-tooltip tooltip-top tooltip-right"
          data-tooltip={
            totalDraftCount >= COMMENT_MAX_ATTACHMENTS
              ? t('card.comments.attachLimitTooltip', { max: COMMENT_MAX_ATTACHMENTS })
              : t('card.comments.attachTooltip')
          }
          disabled={pending || totalDraftCount >= COMMENT_MAX_ATTACHMENTS}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={12} />{' '}
          {totalDraftCount > 0
            ? t('card.comments.attachWithCount', { count: totalDraftCount })
            : t('card.comments.attach')}
        </button>
        {routing.text && (!replyingToAgent || mentions.length > 0) && (
          <span
            className={`composer-route-hint${routing.blockedByDisabledMention ? ' is-warning' : ''}`}
            title={routing.text}
            role={routing.blockedByDisabledMention ? 'alert' : undefined}
          >
            {routing.text}
          </span>
        )}
      </div>
    </form>
  );
}
