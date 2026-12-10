import {
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  COMMENT_MAX_ATTACHMENTS,
  driverLabels,
} from '@slate/contracts';
import { AtSign, FileText, Loader2, Paperclip, Reply, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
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
import { filterMentionCandidates, getCommentRoutingHint, isAgentEligibleForProject } from './utils';

export interface CardCommentComposerHandle {
  jumpToComposer: () => void;
  dismissMentionPopover: () => boolean;
}

interface CardCommentComposerProps {
  ref?: Ref<CardCommentComposerHandle>;
  projectId: string;
  projectAgents: AgentInfo[];
  agentById: ReadonlyMap<string, AgentInfo>;
  effectiveDefaultAgent: AgentInfo | null;
  pending: boolean;
  replyTo: CardEvent | null;
  onClearReply: () => void;
  onSubmitComment: (payload: {
    text: string;
    mentions: string[];
    attachmentIds?: string[];
    replyTo?: string;
  }) => Promise<boolean>;
}

let commentUploadSeq = 0;

/**
 * Self-contained comment composer with @-mention popover, reply context,
 * paste/drop/file-picker attachment uploads, and routing hints.
 */
export function CardCommentComposer({
  ref,
  projectId,
  projectAgents,
  agentById,
  effectiveDefaultAgent,
  pending,
  replyTo,
  onClearReply,
  onSubmitComment,
}: CardCommentComposerProps) {
  const { locale, t } = useI18n();
  const [commentText, setCommentText] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);

  const [draftAttachments, setDraftAttachments] = useState<CardAttachment[]>([]);
  const [uploading, setUploading] = useState<Array<{ tempId: string; filename: string }>>([]);
  const [removingIds, setRemovingIds] = useState<Set<string>>(() => new Set());
  const [attachError, setAttachError] = useState('');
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

  const mentionCandidates = useMemo(
    () => filterMentionCandidates(projectAgents, mentionQuery),
    [projectAgents, mentionQuery],
  );
  const activeMentionIdx = mentionIdx < mentionCandidates.length ? mentionIdx : 0;

  function jumpToCommentBox() {
    commentBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => textareaRef.current?.focus(), 200);
  }

  function assignAgent(agent: AgentInfo) {
    if (!agent.enabled) return;
    setMentions(prev => (prev.includes(agent.id) ? prev : [...prev, agent.id]));
    if (mentionQuery !== null) {
      setCommentText(prev => prev.replace(/(^|\n)[ \t]*@[^\s@]*$|([ \t]+)@[^\s@]*$/, '$1'));
    }
    setMentionQuery(null);
    setMentionIdx(0);
    textareaRef.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    jumpToComposer: jumpToCommentBox,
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
      setAttachError(validationErr ?? '');
      if (valid.length === 0) return;

      const batch = valid.map(file => {
        commentUploadSeq += 1;
        return {
          tempId: `cmt-up-${commentUploadSeq}`,
          file,
          filename: normalizeUploadFilename(file),
        };
      });

      setUploading(prev => [...prev, ...batch.map(b => ({ tempId: b.tempId, filename: b.filename }))]);
      countRef.current += batch.length;

      const uploadErrors: string[] = [];
      for (const item of batch) {
        try {
          const uploaded = await uploadAttachment({
            projectId,
            file: item.file,
            filename: item.filename,
          });
          setDraftAttachments(prev => [...prev, uploaded]);
        } catch (err) {
          uploadErrors.push(
            `${item.filename}${locale === 'en' ? ': ' : '：'}${err instanceof Error ? err.message : t('attachment.addFailed')}`,
          );
        } finally {
          setUploading(prev => prev.filter(u => u.tempId !== item.tempId));
        }
      }

      if (uploadErrors.length > 0) {
        setAttachError(prev => [prev, ...uploadErrors].filter(Boolean).join(locale === 'en' ? '; ' : '；'));
      }
    },
    [pending, projectId, locale, t],
  );

  async function handleRemoveDraftAttachment(att: CardAttachment) {
    if (pending || removingIds.has(att.id)) return;
    setRemovingIds(prev => new Set(prev).add(att.id));
    setAttachError('');
    try {
      await deleteAttachment(att.id);
      setDraftAttachments(prev => prev.filter(item => item.id !== att.id));
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : t('attachment.removeFailed'));
    } finally {
      setRemovingIds(prev => {
        const next = new Set(prev);
        next.delete(att.id);
        return next;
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
    setCommentText(val);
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
    if (mentionQuery !== null && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx(i => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionCandidates[activeMentionIdx] ?? mentionCandidates[0];
        if (chosen) assignAgent(chosen);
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

  const canSubmit =
    !pending &&
    uploading.length === 0 &&
    !routing.blockedByDisabledMention &&
    (Boolean(commentText.trim()) || draftAttachments.length > 0);

  async function sendComment(e?: FormEvent) {
    e?.preventDefault();
    if (!canSubmit) return;
    const text = commentText.trim();
    const attachmentIds = draftAttachments.map(a => a.id);
    const ok = await onSubmitComment({
      text,
      mentions,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(replyTo ? { replyTo: replyTo.id } : {}),
    });
    if (ok) {
      setCommentText('');
      setMentions([]);
      onClearReply();
      setMentionQuery(null);
      setDraftAttachments([]);
      setAttachError('');
    }
  }

  const totalDraftCount = draftAttachments.length + uploading.length;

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
      {(replyTo || mentions.length > 0) && (
        <div className="issue-composer-context">
          {replyTo && (
            <div className="reply-pill">
              <Reply size={11} aria-hidden="true" />
              <span>{t('card.comments.replyingTo', { name: replyTo.actorName })}</span>
              <button
                type="button"
                className="icon-btn xs"
                onClick={onClearReply}
                aria-label={t('card.comments.cancelReplyAria')}
              >
                <X size={11} />
              </button>
            </div>
          )}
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
                  onClick={() => setMentions(prev => prev.filter(x => x !== id))}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="composer-input-wrap">
        {mentionQuery !== null && mentionCandidates.length > 0 && (
          <div className="mention-popover" role="listbox" aria-label={t('card.comments.mentionListAria')}>
            {mentionCandidates.map((a, idx) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={idx === activeMentionIdx}
                className={`mention-option ${idx === activeMentionIdx ? 'active' : ''}`}
                onMouseDown={e => e.preventDefault()}
                onClick={() => assignAgent(a)}
              >
                <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                <DriverGlyph variant={a.driver} size={13} />
                <strong>{a.name}</strong>
                {shouldShowDriverBadge(a.name, a.driver) && (
                  <span className="driver-badge xs">{driverLabels[a.driver]}</span>
                )}
                <span className="muted xs">
                  {a.online
                    ? a.activeCards.length
                      ? t('card.comments.agentBusy')
                      : t('card.comments.agentIdle')
                    : t('common.offline')}
                </span>
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          rows={3}
          value={commentText}
          onChange={e => handleComposerChange(e.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder={t('card.comments.placeholder')}
          disabled={pending}
        />
      </div>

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

      <div className="composer-footer">
        <div className="composer-hint">
          <button
            type="button"
            className={`btn ghost xs has-tooltip ${mentionQuery !== null ? 'active' : ''}`}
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
            className="btn ghost xs has-tooltip"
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
          {routing.text && (
            <span
              className={`composer-route-hint${routing.blockedByDisabledMention ? ' is-warning' : ''}`}
              title={routing.text}
              role={routing.blockedByDisabledMention ? 'alert' : undefined}
            >
              {routing.text}
            </span>
          )}
        </div>
        <button type="submit" className="btn primary small composer-submit" disabled={!canSubmit}>
          {uploading.length > 0 ? t('attachment.uploading') : t('card.comments.submit')}
        </button>
      </div>
    </form>
  );
}
