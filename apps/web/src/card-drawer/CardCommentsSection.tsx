import {
  type ActorResponseStatus,
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  type CommentCreateInput,
  driverLabels,
} from '@slate/contracts';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownRight,
  Download,
  FileText,
  FolderOpen,
  Reply,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  memo,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { isLocalHostClient, previewAttachment, revealAttachment } from '../api';
import { formatFileSize, isTextPreviewableAttachment } from '../attachments-utils';
import { DriverGlyph, shouldShowDriverBadge } from '../BrandMarks';
import { copyTextToClipboard } from '../clipboard';
import { type TranslateFn, useI18n } from '../i18n';
import { type InlineCommentRef, MarkdownContent } from '../MarkdownContent';
import {
  CardCommentComposer,
  type CardCommentComposerHandle,
  type CommentDrafts,
  emptyCommentDraft,
} from './CardCommentComposer';
import {
  buildCommentRefMap,
  COMMENT_COLLAPSE_THRESHOLD_PX,
  getCommentThreads,
  normalizeQuoteSelection,
  REPLY_PREVIEW_SIZE,
} from './comment-display-utils';
import { appendCommentSnippet } from './git-diff-utils';
import { OutputPreviewModal, type PreviewDocument } from './OutputPreviewModal';
import { formatEventTime, isAgentEligibleForProject } from './utils';

function responseDotClass(status: ActorResponseStatus): string {
  if (status === 'processing') return 'pulse-dot';
  if (status === 'responded') return 'dot tiny success';
  if (status === 'failed') return 'dot tiny danger';
  if (status === 'stopped') return 'dot tiny muted';
  return 'dot tiny warning';
}

function responseTooltip(status: ActorResponseStatus, t: TranslateFn, summary?: string): string | undefined {
  if (summary) return summary;
  if (status === 'no_write') return t('card.comments.tooltip.no_write');
  if (status === 'failed') return t('card.comments.tooltip.failed');
  if (status === 'stopped') return t('card.comments.tooltip.stopped');
  return undefined;
}

const CommentMarkdown = memo(MarkdownContent);

interface CollapsibleCommentMarkdownProps {
  text: string;
  mentionNames?: string[];
  commentRefs?: ReadonlyMap<string, InlineCommentRef>;
  onCommentRefClick?: (rootId: string, commentId: string) => void;
}

function CollapsibleCommentMarkdown({
  text,
  mentionNames,
  commentRefs,
  onCommentRefClick,
}: CollapsibleCommentMarkdownProps) {
  const { t } = useI18n();
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > COMMENT_COLLAPSE_THRESHOLD_PX);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el.firstElementChild ?? el);
    return () => observer.disconnect();
  }, []);

  const isCollapsed = overflows && !expanded;

  return (
    <div className="comment-md-block">
      <div ref={contentRef} className={`comment-md-clip${isCollapsed ? ' is-collapsed' : ''}`}>
        <CommentMarkdown
          content={text}
          compact
          mentionNames={mentionNames}
          commentRefs={commentRefs}
          onCommentRefClick={onCommentRefClick}
          className="comment-md"
        />
      </div>
      {overflows && (
        <button
          type="button"
          className="comment-expand-btn"
          aria-expanded={!isCollapsed}
          onClick={() => setExpanded(prev => !prev)}
        >
          {isCollapsed ? t('card.comments.expandFull') : t('card.comments.collapse')}
        </button>
      )}
    </div>
  );
}

interface QuotePopoverState {
  commentId: string;
  text: string;
  left: number;
  top: number;
  placement: 'above' | 'below';
}

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function resolveSelectionQuote(listEl: HTMLElement | null): QuotePopoverState | null {
  if (!listEl) return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

  const text = selection.toString().trim();
  if (!text) return null;

  const anchorEl = nodeToElement(selection.anchorNode);
  const focusEl = nodeToElement(selection.focusNode);
  if (!anchorEl || !focusEl) return null;
  if (!listEl.contains(anchorEl) || !listEl.contains(focusEl)) return null;
  if (anchorEl.closest('.issue-composer, input, textarea') || focusEl.closest('.issue-composer, input, textarea')) {
    return null;
  }

  const anchorMd = anchorEl.closest('.comment-md-block');
  const focusMd = focusEl.closest('.comment-md-block');
  if (!anchorMd || anchorMd !== focusMd) return null;

  const article = anchorMd.closest<HTMLElement>('article[data-comment-id]');
  const commentId = article?.dataset.commentId;
  if (!commentId) return null;

  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  const edgePadding = 92;
  const rawLeft = rect.left + rect.width / 2;
  const left = Math.min(Math.max(rawLeft, edgePadding), Math.max(edgePadding, window.innerWidth - edgePadding));
  const placement: 'above' | 'below' = rect.top < 52 ? 'below' : 'above';
  const top = placement === 'above' ? rect.top - 8 : rect.bottom + 8;

  return { commentId, text, left, top, placement };
}

export interface CardCommentsHandle {
  jumpToComposer: () => void;
  insertSnippet: (snippet: string) => void;
  dismissMentionPopover: () => boolean;
  dismissLightbox: () => boolean;
}

interface CardCommentsSectionProps {
  ref?: Ref<CardCommentsHandle>;
  cardId: string;
  projectId: string;
  comments: CardEvent[];
  agents: AgentInfo[];
  projectAgents: AgentInfo[];
  participantIds: string[];
  effectiveDefaultAgent: AgentInfo | null;
  pending: boolean;
  onSubmitComment: (payload: CommentCreateInput) => Promise<string | null>;
}

export function CardCommentsSection({
  ref,
  cardId,
  projectId,
  comments,
  agents,
  projectAgents,
  participantIds,
  effectiveDefaultAgent,
  pending,
  onSubmitComment,
}: CardCommentsSectionProps) {
  const { locale, t } = useI18n();
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<CommentDrafts>({});
  const [expandedThreads, setExpandedThreads] = useState<Set<string>>(() => new Set());
  const [feedError, setFeedError] = useState('');
  const [lightbox, setLightbox] = useState<{ images: CardAttachment[]; index: number } | null>(null);
  const [lightboxError, setLightboxError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{ attachmentId: string; doc: PreviewDocument } | null>(null);

  const [showAllComments, setShowAllComments] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [openResponseDetailKey, setOpenResponseDetailKey] = useState<string | null>(null);
  const [quotePopover, setQuotePopover] = useState<QuotePopoverState | null>(null);
  const [quoteCopied, setQuoteCopied] = useState(false);

  const composerRef = useRef<CardCommentComposerHandle>(null);
  const commentsListRef = useRef<HTMLDivElement>(null);
  const quotePopoverRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const quoteCopyTimerRef = useRef<number | undefined>(undefined);
  const highlightTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
      window.clearTimeout(quoteCopyTimerRef.current);
      window.clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!lightbox || lightbox.images.length <= 1) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setLightbox(prev =>
          prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null,
        );
        setLightboxError('');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setLightbox(prev => (prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null));
        setLightboxError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  const agentById = useMemo(() => {
    const map = new Map<string, AgentInfo>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const { visibleThreads, hiddenCount } = useMemo(
    () => getCommentThreads(comments, showAllComments, expandedThreads, replyingToId),
    [comments, showAllComments, expandedThreads, replyingToId],
  );

  const inlineCommentRefs = useMemo(() => {
    const rawRefs = buildCommentRefMap(comments);
    const map = new Map<string, InlineCommentRef>();
    for (const [seq, target] of rawRefs) {
      map.set(seq, {
        id: target.id,
        rootId: target.rootId,
        label: `↩ ${target.actorName}`,
        title: target.excerpt
          ? t('card.comments.jumpToRefTooltip', { name: target.actorName, excerpt: target.excerpt })
          : t('card.comments.jumpToRefFallback', { name: target.actorName }),
      });
    }
    return map;
  }, [comments, t]);

  const setThreadExpanded = useCallback((rootId: string, expanded: boolean) => {
    setExpandedThreads(prev => {
      const next = new Set(prev);
      if (expanded) next.add(rootId);
      else next.delete(rootId);
      return next;
    });
  }, []);

  const scrollAndHighlightComment = useCallback((targetId: string) => {
    const el = document.getElementById(`comment-${targetId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(targetId);
    window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId(prev => (prev === targetId ? null : prev));
    }, 1800);
  }, []);

  const jumpToReply = useCallback(
    (rootId: string, targetId: string) => {
      if (document.getElementById(`comment-${targetId}`)) {
        scrollAndHighlightComment(targetId);
        return;
      }
      setThreadExpanded(rootId, true);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => scrollAndHighlightComment(targetId));
      });
    },
    [scrollAndHighlightComment, setThreadExpanded],
  );

  const syncQuotePopover = useCallback(() => {
    if (pending || lightbox || filePreview) {
      setQuotePopover(null);
      setQuoteCopied(false);
      return;
    }
    setQuoteCopied(false);
    setQuotePopover(resolveSelectionQuote(commentsListRef.current));
  }, [pending, lightbox, filePreview]);

  useEffect(() => {
    const onPointerUp = () => window.requestAnimationFrame(syncQuotePopover);
    const onKeyUp = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Shift' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
        window.requestAnimationFrame(syncQuotePopover);
      }
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setQuotePopover(null);
      }
    };
    document.addEventListener('mouseup', onPointerUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('mouseup', onPointerUp);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [syncQuotePopover]);

  useEffect(() => {
    if (!quotePopover) return;
    const clear = () => setQuotePopover(null);
    const onMouseDown = (e: MouseEvent) => {
      if (quotePopoverRef.current?.contains(e.target as Node)) return;
      setQuotePopover(null);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      setQuotePopover(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
    };
  }, [quotePopover]);

  function applyQuoteReply() {
    if (!quotePopover || pending) return;
    const { commentId, text } = quotePopover;
    const normalizedQuote = normalizeQuoteSelection(text);
    if (!normalizedQuote) return;
    setDrafts(prev => {
      const current = prev[commentId] ?? emptyCommentDraft;
      return {
        ...prev,
        [commentId]: {
          ...current,
          quote: normalizedQuote,
        },
      };
    });
    setReplyingToId(commentId);
    setQuotePopover(null);
    setQuoteCopied(false);
    window.getSelection()?.removeAllRanges();
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        composerRef.current?.focusEnd();
      });
    });
  }

  async function copyQuotedSelection() {
    if (!quotePopover) return;
    if (!(await copyTextToClipboard(quotePopover.text))) return;
    setQuoteCopied(true);
    window.clearTimeout(quoteCopyTimerRef.current);
    quoteCopyTimerRef.current = window.setTimeout(() => {
      setQuoteCopied(false);
      setQuotePopover(null);
      window.getSelection()?.removeAllRanges();
    }, 650);
  }

  useImperativeHandle(ref, () => ({
    jumpToComposer: () => {
      composerRef.current?.jumpToComposer();
    },
    insertSnippet: (snippet: string) => {
      const targetDraftId = replyingToId ?? 'new';
      setDrafts(prev => {
        const current = prev[targetDraftId] ?? emptyCommentDraft;
        return {
          ...prev,
          [targetDraftId]: {
            ...current,
            text: appendCommentSnippet(current.text, snippet),
          },
        };
      });
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          composerRef.current?.focusEnd();
        });
      });
    },
    dismissMentionPopover: () => composerRef.current?.dismissMentionPopover() ?? false,
    dismissLightbox: () => {
      if (filePreview) {
        setFilePreview(null);
        return true;
      }
      if (lightbox) {
        setLightbox(null);
        setLightboxError('');
        return true;
      }
      return false;
    },
  }));

  async function copyText(id: string, value: string) {
    if (!(await copyTextToClipboard(value))) return;
    setCopiedId(id);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
  }

  async function handleReveal(att: CardAttachment, inLightbox = false) {
    if (revealingId === att.id) return;
    setRevealingId(att.id);
    if (inLightbox) setLightboxError('');
    else setFeedError('');
    try {
      await revealAttachment(att.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('card.attachments.revealFailed');
      if (inLightbox) setLightboxError(message);
      else setFeedError(message);
    } finally {
      setRevealingId(prev => (prev === att.id ? null : prev));
    }
  }

  async function openCommentFilePreview(file: CardAttachment) {
    if (previewLoadingId === file.id) return;
    setPreviewLoadingId(file.id);
    setFeedError('');
    try {
      const data = await previewAttachment(file.id);
      setFilePreview({
        attachmentId: file.id,
        doc: {
          label: data.filename,
          path: data.filename,
          filename: data.filename,
          mimeType: data.mimeType,
          localPath: data.localPath,
          content: data.content,
          truncated: data.truncated,
        },
      });
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : t('card.attachments.previewFailed'));
    } finally {
      setPreviewLoadingId(prev => (prev === file.id ? null : prev));
    }
  }

  function renderComposer(replyTo: CardEvent | null) {
    return (
      <CardCommentComposer
        ref={composerRef}
        cardId={cardId}
        projectId={projectId}
        projectAgents={projectAgents}
        participantIds={participantIds}
        agentById={agentById}
        effectiveDefaultAgent={effectiveDefaultAgent}
        pending={pending}
        drafts={drafts}
        setDrafts={setDrafts}
        replyTo={replyTo}
        onClearReply={() => setReplyingToId(null)}
        onSubmitComment={async payload => {
          const id = await onSubmitComment(payload);
          if (!id) return false;
          setReplyingToId(null);
          window.requestAnimationFrame(() => scrollAndHighlightComment(id));
          return true;
        }}
      />
    );
  }

  function renderComment(ev: CardEvent, rootId: string, target: CardEvent | null = null) {
    const isReply = ev.id !== rootId;
    const editing = replyingToId === ev.id;
    const mentionNames = Array.isArray(ev.data.mentionNames) ? (ev.data.mentionNames as string[]) : undefined;
    const driver = ev.actorKind === 'agent' ? agentById.get(ev.actorId)?.driver : undefined;
    const text = String(ev.data.text ?? '');
    const extraMentions = mentionNames?.filter(n => !text.includes(`@${n}`));
    const evAttachments = ev.attachments ?? [];
    const evImages = evAttachments.filter(a => a.kind === 'image');
    const evFiles = evAttachments.filter(a => a.kind === 'file');

    const responses = ev.responses ?? [];
    const isCommentCopied = copiedId === `comment:${ev.id}`;

    const activeDetailResponse = responses.find(r => r.summary && openResponseDetailKey === `${ev.id}:${r.agentId}`);

    let replyTooltip = t('card.comments.replyTooltip');
    if (ev.actorKind === 'agent') {
      replyTooltip = isAgentEligibleForProject(agentById.get(ev.actorId), projectId)
        ? t('card.comments.replyDirectTooltip', { name: ev.actorName })
        : t('card.comments.replyPausedTooltip', { name: ev.actorName });
    }

    return (
      <article
        key={ev.id}
        id={`comment-${ev.id}`}
        data-comment-id={ev.id}
        className={`issue-comment-card ${ev.actorKind}${highlightedId === ev.id ? ' is-highlighted' : ''}`}
      >
        <div className="comment-avatar" aria-hidden="true">
          <DriverGlyph variant={ev.actorKind === 'agent' ? (driver ?? 'agents') : 'human'} size={isReply ? 14 : 18} />
        </div>
        <div className="issue-comment-body">
          <header className="comment-meta">
            <span className="issue-comment-author">
              <strong>{ev.actorName}</strong>
              {shouldShowDriverBadge(ev.actorName, driver) && (
                <span className="driver-badge xs">{driverLabels[driver]}</span>
              )}
              {extraMentions?.map(n => (
                <span key={n} className="mention-chip">
                  @{n}
                </span>
              ))}

              {target && (
                <button
                  type="button"
                  className="comment-reply-target"
                  onClick={() => jumpToReply(rootId, target.id)}
                  title={t('card.comments.jumpToReplyTooltip', { name: target.actorName })}
                >
                  {t('card.comments.replyPrefix')} <span>@{target.actorName}</span>
                </button>
              )}
              <time className="comment-time" dateTime={ev.createdAt}>
                {formatEventTime(ev.createdAt, locale)}
              </time>
            </span>
            {responses.length > 0 && (
              <div className="response-pills">
                {responses.map(r => {
                  const tooltip = responseTooltip(r.status, t, r.summary);
                  const detailKey = `${ev.id}:${r.agentId}`;
                  const canExpandDetail =
                    Boolean(r.summary) && (r.status === 'failed' || r.status === 'no_write' || r.status === 'stopped');

                  if (canExpandDetail) {
                    const isOpen = openResponseDetailKey === detailKey;
                    return (
                      <button
                        key={r.agentId}
                        type="button"
                        className={`resp-status ${r.status} is-expandable${isOpen ? ' is-open' : ''}`}
                        aria-expanded={isOpen}
                        title={r.summary}
                        onClick={() => setOpenResponseDetailKey(prev => (prev === detailKey ? null : detailKey))}
                      >
                        <span className={responseDotClass(r.status)} />
                        <span>
                          {r.agentName} · {t(`card.comments.response.${r.status}`)}
                        </span>
                      </button>
                    );
                  }

                  return (
                    <span
                      key={r.agentId}
                      className={`resp-status ${r.status}${tooltip ? ' has-tooltip tooltip-right' : ''}`}
                      {...(tooltip ? { 'data-tooltip': tooltip } : {})}
                    >
                      <span className={responseDotClass(r.status)} />
                      <span>
                        {r.agentName} · {t(`card.comments.response.${r.status}`)}
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
            <div className="comment-actions">
              {text.trim().length > 0 && (
                <button
                  type="button"
                  className="comment-action-btn comment-copy"
                  title={isCommentCopied ? t('card.comments.copied') : t('card.comments.copyTooltip')}
                  aria-label={isCommentCopied ? t('card.comments.copied') : t('card.comments.copyTooltip')}
                  onClick={() => void copyText(`comment:${ev.id}`, text)}
                >
                  {isCommentCopied ? <Check size={12} /> : <Copy size={12} />}
                </button>
              )}
              <button
                type="button"
                className="comment-action-btn has-tooltip tooltip-top tooltip-right"
                data-tooltip={replyTooltip}
                aria-expanded={editing}
                disabled={pending}
                onClick={() => setReplyingToId(editing ? null : ev.id)}
              >
                <Reply size={12} aria-hidden="true" />
                <span>{t('card.comments.reply')}</span>
              </button>
            </div>
          </header>
          {activeDetailResponse?.summary && (
            <div className={`comment-response-detail ${activeDetailResponse.status}`} role="status">
              <strong>{activeDetailResponse.agentName}：</strong>
              <span>{activeDetailResponse.summary}</span>
            </div>
          )}
          {text && (
            <CollapsibleCommentMarkdown
              text={text}
              mentionNames={mentionNames}
              commentRefs={inlineCommentRefs}
              onCommentRefClick={jumpToReply}
            />
          )}
          {evImages.length > 0 && (
            <div className={`comment-image-grid${evImages.length === 1 ? ' is-single' : ''}`}>
              {evImages.map((img, idx) => (
                <button
                  key={img.id}
                  type="button"
                  className="comment-image-btn"
                  onClick={() => {
                    setLightboxError('');
                    setLightbox({ images: evImages, index: idx });
                  }}
                  aria-label={t('card.attachments.previewImageAria', { filename: img.filename })}
                  title={`${img.filename} (${formatFileSize(img.sizeBytes)})`}
                >
                  <img src={img.url} alt={img.filename} loading="lazy" />
                  <span className="attachment-image-zoom" aria-hidden="true">
                    <ZoomIn size={14} />
                  </span>
                </button>
              ))}
            </div>
          )}

          {evFiles.length > 0 && (
            <div className="comment-file-list">
              {evFiles.map(file => {
                const canPreview = isTextPreviewableAttachment(file);
                const isCopied = copiedId === file.id;
                const isLocalHost = isLocalHostClient();
                return (
                  <div key={file.id} className="comment-file-chip">
                    {canPreview || isLocalHost ? (
                      <button
                        type="button"
                        className="comment-file-main"
                        disabled={previewLoadingId === file.id || revealingId === file.id}
                        title={
                          canPreview
                            ? t('card.attachments.previewTitle', { filename: file.filename })
                            : t('card.comments.revealFileTitle', { filename: file.filename })
                        }
                        onClick={() => {
                          if (canPreview) void openCommentFilePreview(file);
                          else void handleReveal(file);
                        }}
                      >
                        <FileText size={13} aria-hidden="true" />
                        <span className="comment-file-name">
                          {previewLoadingId === file.id ? t('common.loading') : file.filename}
                        </span>
                        <small className="muted xs comment-file-size">{formatFileSize(file.sizeBytes)}</small>
                      </button>
                    ) : (
                      <a
                        href={file.url}
                        download={file.filename}
                        className="comment-file-main"
                        title={t('common.download')}
                      >
                        <FileText size={13} aria-hidden="true" />
                        <span className="comment-file-name">{file.filename}</span>
                        <small className="muted xs comment-file-size">{formatFileSize(file.sizeBytes)}</small>
                      </a>
                    )}
                    <div className="comment-file-tools">
                      {isLocalHost ? (
                        <button
                          type="button"
                          className="comment-file-tool"
                          disabled={revealingId === file.id}
                          title={t('card.attachments.revealTooltip', { path: file.localPath })}
                          aria-label={t('card.comments.revealFileTitle', { filename: file.filename })}
                          onClick={() => void handleReveal(file)}
                        >
                          <FolderOpen size={12} />
                        </button>
                      ) : (
                        <a
                          href={file.url}
                          download={file.filename}
                          className="comment-file-tool"
                          title={t('common.download')}
                          aria-label={t('common.download')}
                        >
                          <Download size={12} />
                        </a>
                      )}
                      <button
                        type="button"
                        className="comment-file-tool"
                        title={
                          isCopied
                            ? t('card.attachments.copiedPath')
                            : t('card.comments.copyPathTooltip', { path: file.localPath })
                        }
                        aria-label={t('card.attachments.copyPathAria', { filename: file.filename })}
                        onClick={() => void copyText(file.id, file.localPath)}
                      >
                        {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {editing && renderComposer(ev)}
      </article>
    );
  }

  const activeLightboxImage = lightbox ? (lightbox.images[lightbox.index] ?? null) : null;

  return (
    <section className="issue-comments-area" aria-label={t('card.comments.areaAria')}>
      <div className="issue-comments-head">
        <div className="issue-comments-title">
          <h3>{t('card.commentsLabel')}</h3>
          <span className="pill-count">{comments.length}</span>
        </div>
      </div>

      {!replyingToId && renderComposer(null)}

      {feedError && (
        <div className="inline-add-error" role="alert">
          {feedError}
        </div>
      )}

      {comments.length === 0 && <p className="comments-empty-hint">{t('card.comments.emptyHint')}</p>}

      {comments.length > 0 && (
        <div ref={commentsListRef} className="pure-comments-list">
          {visibleThreads.map(({ root, replies, replyCount, expanded, editingEarlierReply }) => (
            <div className="comment-thread" key={root.id}>
              {renderComment(root, root.id)}
              {replyCount > 0 && (
                <div className="comment-replies">
                  {replies.map(({ event, target }) => renderComment(event, root.id, target))}
                  {replyCount > REPLY_PREVIEW_SIZE && (
                    <div className="thread-fold-row">
                      {!expanded ? (
                        <>
                          <span className="thread-fold-summary">
                            {t('card.comments.repliesSummary', { count: replyCount })}
                          </span>
                          <button
                            type="button"
                            className="thread-toggle"
                            aria-expanded={false}
                            onClick={() => setThreadExpanded(root.id, true)}
                          >
                            {t('card.comments.viewMoreReplies')}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="thread-toggle is-collapse"
                          aria-expanded={true}
                          onClick={() => {
                            if (editingEarlierReply) setReplyingToId(null);
                            setThreadExpanded(root.id, false);
                          }}
                        >
                          {t('card.comments.collapseReplies')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {hiddenCount > 0 && (
            <button type="button" className="comments-load-earlier" onClick={() => setShowAllComments(true)}>
              {t('card.comments.loadEarlier', { count: hiddenCount })}
            </button>
          )}
        </div>
      )}

      {activeLightboxImage && lightbox && (
        <div
          className="lightbox-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={t('card.attachments.previewImageAria', { filename: activeLightboxImage.filename })}
          onClick={() => {
            setLightbox(null);
            setLightboxError('');
          }}
        >
          <div className="lightbox-shell" onClick={e => e.stopPropagation()}>
            <div className="lightbox-bar">
              <div className="lightbox-meta">
                <strong>{activeLightboxImage.filename}</strong>
                <span className="lightbox-size">
                  {formatFileSize(activeLightboxImage.sizeBytes)}
                  {lightbox.images.length > 1 ? ` · ${lightbox.index + 1} / ${lightbox.images.length}` : ''}
                </span>
              </div>
              <div className="lightbox-actions">
                {isLocalHostClient() ? (
                  <button
                    type="button"
                    className="lightbox-btn"
                    disabled={revealingId === activeLightboxImage.id}
                    onClick={() => void handleReveal(activeLightboxImage, true)}
                  >
                    <FolderOpen size={14} />{' '}
                    {revealingId === activeLightboxImage.id
                      ? t('card.attachments.opening')
                      : t('card.attachments.revealFull')}
                  </button>
                ) : (
                  <a href={activeLightboxImage.url} download={activeLightboxImage.filename} className="lightbox-btn">
                    <Download size={14} /> {t('common.download')}
                  </a>
                )}
                <button
                  type="button"
                  className="lightbox-btn"
                  onClick={() => void copyText(activeLightboxImage.id, activeLightboxImage.localPath)}
                >
                  {copiedId === activeLightboxImage.id ? (
                    <>
                      <Check size={14} /> {t('card.attachments.copiedPath')}
                    </>
                  ) : (
                    <>
                      <Copy size={14} /> {t('card.attachments.copyPath')}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="lightbox-btn icon"
                  aria-label={t('card.attachments.closeLightboxAria')}
                  onClick={() => {
                    setLightbox(null);
                    setLightboxError('');
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            {lightboxError && (
              <div className="lightbox-error" role="alert">
                {lightboxError}
              </div>
            )}
            <div className="lightbox-stage">
              {lightbox.images.length > 1 && (
                <button
                  type="button"
                  className="lightbox-nav prev"
                  aria-label={t('card.attachments.prevImageAria')}
                  onClick={() => {
                    setLightbox(prev =>
                      prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null,
                    );
                    setLightboxError('');
                  }}
                >
                  <ChevronLeft size={20} />
                </button>
              )}
              <img src={activeLightboxImage.url} alt={activeLightboxImage.filename} className="lightbox-img" />
              {lightbox.images.length > 1 && (
                <button
                  type="button"
                  className="lightbox-nav next"
                  aria-label={t('card.attachments.nextImageAria')}
                  onClick={() => {
                    setLightbox(prev => (prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null));
                    setLightboxError('');
                  }}
                >
                  <ChevronRight size={20} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {quotePopover &&
        createPortal(
          <div
            ref={quotePopoverRef}
            className={`comment-quote-popover is-${quotePopover.placement}`}
            role="toolbar"
            aria-label={t('card.comments.quotePopoverAria')}
            style={{ left: `${quotePopover.left}px`, top: `${quotePopover.top}px` }}
          >
            <button
              type="button"
              className="comment-quote-btn is-primary"
              onMouseDown={e => e.preventDefault()}
              onClick={applyQuoteReply}
            >
              <CornerDownRight size={13} className="comment-quote-glyph" aria-hidden="true" />
              <span>{t('card.comments.quoteReply')}</span>
            </button>
            <span className="comment-quote-divider" aria-hidden="true" />
            <button
              type="button"
              className={`comment-quote-btn is-secondary${quoteCopied ? ' is-copied' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => void copyQuotedSelection()}
            >
              {quoteCopied ? (
                <>
                  <Check size={12.5} aria-hidden="true" />
                  <span>{t('common.copied')}</span>
                </>
              ) : (
                <>
                  <Copy size={12.5} aria-hidden="true" />
                  <span>{t('common.copy')}</span>
                </>
              )}
            </button>
          </div>,
          document.body,
        )}

      {filePreview && (
        <OutputPreviewModal
          key={filePreview.attachmentId}
          preview={filePreview.doc}
          localPath={filePreview.doc.localPath}
          onReveal={
            isLocalHostClient()
              ? async () => {
                  await revealAttachment(filePreview.attachmentId);
                }
              : undefined
          }
          onClose={() => setFilePreview(null)}
        />
      )}
    </section>
  );
}
