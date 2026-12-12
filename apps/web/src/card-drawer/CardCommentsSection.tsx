import {
  type ActorResponseStatus,
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  driverLabels,
} from '@slate/contracts';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  CornerDownRight,
  FileText,
  FolderOpen,
  Reply,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { previewAttachment, revealAttachment } from '../api';
import { formatFileSize, isTextPreviewableAttachment } from '../attachments-utils';
import { ActorMark, shouldShowDriverBadge } from '../BrandMarks';
import { type TranslateFn, useI18n } from '../i18n';
import { MarkdownContent } from '../MarkdownContent';
import { CardCommentComposer, type CardCommentComposerHandle } from './CardCommentComposer';
import {
  COMMENT_COLLAPSE_THRESHOLD_PX,
  formatCommentExcerpt,
  getCommentReplyToId,
  getDefaultExpandedCommentIds,
  getVisibleCommentResponses,
  sliceVisibleComments,
} from './comment-display-utils';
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

interface CollapsibleCommentMarkdownProps {
  commentId: string;
  text: string;
  mentionNames: string[];
  expanded: boolean;
  onOverflowChange: (id: string, overflows: boolean) => void;
  onToggle: (id: string) => void;
}

function CollapsibleCommentMarkdown({
  commentId,
  text,
  mentionNames,
  expanded,
  onOverflowChange,
  onToggle,
}: CollapsibleCommentMarkdownProps) {
  const { t } = useI18n();
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const measure = () => {
      const next = el.scrollHeight > COMMENT_COLLAPSE_THRESHOLD_PX;
      setOverflows(prev => (prev === next ? prev : next));
      onOverflowChange(commentId, next);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [commentId, onOverflowChange]);

  const isCollapsed = overflows && !expanded;

  return (
    <div className="comment-md-block">
      <div ref={contentRef} className={`comment-md-clip${isCollapsed ? ' is-collapsed' : ''}`}>
        <MarkdownContent content={text} compact mentionNames={mentionNames} className="comment-md" />
      </div>
      {overflows && (
        <button
          type="button"
          className="comment-expand-btn"
          aria-expanded={!isCollapsed}
          onClick={() => onToggle(commentId)}
        >
          {isCollapsed ? (
            <>
              <span>{t('card.comments.expandFull')}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </>
          ) : (
            <>
              <span>{t('card.comments.collapse')}</span>
              <ChevronUp size={13} aria-hidden="true" />
            </>
          )}
        </button>
      )}
    </div>
  );
}

export interface CardCommentsHandle {
  jumpToComposer: () => void;
  dismissMentionPopover: () => boolean;
  dismissLightbox: () => boolean;
}

interface CardCommentsSectionProps {
  ref?: Ref<CardCommentsHandle>;
  projectId: string;
  comments: CardEvent[];
  agents: AgentInfo[];
  projectAgents: AgentInfo[];
  effectiveDefaultAgent: AgentInfo | null;
  pending: boolean;
  onSubmitComment: (payload: {
    text: string;
    mentions: string[];
    attachmentIds?: string[];
    replyTo?: string;
  }) => Promise<boolean>;
}

/**
 * Collaborative comments timeline with reply-based indentation, smart long-comment
 * collapsing, inline quote navigation, simplified response status, and attachment preview.
 */
export function CardCommentsSection({
  ref,
  projectId,
  comments,
  agents,
  projectAgents,
  effectiveDefaultAgent,
  pending,
  onSubmitComment,
}: CardCommentsSectionProps) {
  const { locale, t } = useI18n();
  const [replyTo, setReplyTo] = useState<CardEvent | null>(null);
  const [feedError, setFeedError] = useState('');
  const [lightbox, setLightbox] = useState<{ images: CardAttachment[]; index: number } | null>(null);
  const [lightboxError, setLightboxError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{ attachmentId: string; doc: PreviewDocument } | null>(null);

  const [showAllComments, setShowAllComments] = useState(false);
  const [expandAllMode, setExpandAllMode] = useState<'auto' | 'all' | 'none'>('auto');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [collapsibleIds, setCollapsibleIds] = useState<Set<string>>(() => new Set());
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [openResponseDetailKey, setOpenResponseDetailKey] = useState<string | null>(null);

  const composerRef = useRef<CardCommentComposerHandle>(null);
  const commentElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const pendingJumpIdRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const highlightTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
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

  const commentById = useMemo(() => {
    const map = new Map<string, CardEvent>();
    for (const c of comments) map.set(c.id, c);
    return map;
  }, [comments]);

  const defaultExpandedIds = useMemo(() => getDefaultExpandedCommentIds(comments), [comments]);

  const { visibleComments, hiddenCount } = useMemo(
    () => sliceVisibleComments(comments, showAllComments),
    [comments, showAllComments],
  );

  const isCommentExpanded = useCallback(
    (id: string): boolean => {
      if (id in expandedOverrides) return Boolean(expandedOverrides[id]);
      if (expandAllMode === 'all') return true;
      if (expandAllMode === 'none') return false;
      return defaultExpandedIds.has(id);
    },
    [defaultExpandedIds, expandAllMode, expandedOverrides],
  );

  const handleOverflowChange = useCallback((id: string, overflows: boolean) => {
    setCollapsibleIds(prev => {
      const has = prev.has(id);
      if (has === overflows) return prev;
      const next = new Set(prev);
      if (overflows) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleToggleComment = useCallback(
    (id: string) => {
      const currentlyExpanded = isCommentExpanded(id);
      setExpandedOverrides(prev => ({ ...prev, [id]: !currentlyExpanded }));
    },
    [isCommentExpanded],
  );

  const visibleCollapsibleIds = useMemo(() => {
    const ids: string[] = [];
    for (const c of visibleComments) {
      if (collapsibleIds.has(c.id)) ids.push(c.id);
    }
    return ids;
  }, [visibleComments, collapsibleIds]);

  const allCollapsibleExpanded =
    visibleCollapsibleIds.length > 0 && visibleCollapsibleIds.every(id => isCommentExpanded(id));

  const scrollAndHighlightComment = useCallback((targetId: string) => {
    const el = commentElsRef.current.get(targetId);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(targetId);
    window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId(prev => (prev === targetId ? null : prev));
    }, 1800);
  }, []);

  useEffect(() => {
    if (!showAllComments || !pendingJumpIdRef.current) return;
    const targetId = pendingJumpIdRef.current;
    pendingJumpIdRef.current = null;
    scrollAndHighlightComment(targetId);
  }, [showAllComments, scrollAndHighlightComment]);

  const jumpToComment = useCallback(
    (targetId: string) => {
      const el = commentElsRef.current.get(targetId);
      if (el) {
        scrollAndHighlightComment(targetId);
        return;
      }
      if (!showAllComments && commentById.has(targetId)) {
        pendingJumpIdRef.current = targetId;
        setShowAllComments(true);
      }
    },
    [commentById, scrollAndHighlightComment, showAllComments],
  );

  useImperativeHandle(ref, () => ({
    jumpToComposer: () => {
      composerRef.current?.jumpToComposer();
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
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      /* ignore clipboard failure */
    }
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

  const activeLightboxImage = lightbox ? (lightbox.images[lightbox.index] ?? null) : null;

  return (
    <section className="issue-comments-area" aria-label={t('card.comments.areaAria')}>
      <div className="issue-comments-head">
        <div className="issue-comments-title">
          <h3>{t('card.commentsLabel')}</h3>
          <span className="pill-count">{comments.length}</span>
        </div>
        {comments.length > 0 && (
          <div className="issue-comments-controls">
            {visibleCollapsibleIds.length > 0 && (
              <button
                type="button"
                className="comments-head-btn"
                onClick={() => {
                  setExpandAllMode(allCollapsibleExpanded ? 'none' : 'all');
                  setExpandedOverrides({});
                }}
              >
                {allCollapsibleExpanded ? t('card.comments.collapseAll') : t('card.comments.expandAll')}
              </button>
            )}
            {comments.length >= 3 && (
              <button type="button" className="comments-head-btn" onClick={() => composerRef.current?.jumpToComposer()}>
                <ArrowDown size={12} aria-hidden="true" />
                <span>{t('card.comments.jumpLatest')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {comments.length === 0 && <p className="comments-empty-hint">{t('card.comments.emptyHint')}</p>}

      {comments.length > 0 && (
        <div className="pure-comments-list">
          {hiddenCount > 0 && (
            <button type="button" className="comments-load-earlier" onClick={() => setShowAllComments(true)}>
              {t('card.comments.loadEarlier', { count: hiddenCount })}
            </button>
          )}

          {visibleComments.map((ev, visibleIdx) => {
            const fullIndex = hiddenCount + visibleIdx;
            const mentionNames = Array.isArray(ev.data.mentionNames) ? (ev.data.mentionNames as string[]) : [];
            const driver = ev.actorKind === 'agent' ? agentById.get(ev.actorId)?.driver : undefined;
            const text = String(ev.data.text ?? '');
            const extraMentions = mentionNames.filter(n => !text.includes(`@${n}`));
            const evAttachments = ev.attachments ?? [];
            const evImages = evAttachments.filter(a => a.kind === 'image');
            const evFiles = evAttachments.filter(a => a.kind === 'file');

            const replyToId = getCommentReplyToId(ev);
            const replyTarget = replyToId ? commentById.get(replyToId) : undefined;
            const visibleResponses = getVisibleCommentResponses(comments, fullIndex);
            const isCommentCopied = copiedId === `comment:${ev.id}`;

            const activeDetailBadge = visibleResponses.find(
              item =>
                item.kind === 'status' &&
                item.response.summary &&
                openResponseDetailKey === `${ev.id}:${item.response.agentId}`,
            );

            return (
              <article
                key={ev.id}
                id={`comment-${ev.id}`}
                ref={el => {
                  if (el) commentElsRef.current.set(ev.id, el);
                  else commentElsRef.current.delete(ev.id);
                }}
                className={`issue-comment-card ${ev.actorKind}${replyToId ? ' is-reply' : ''}${
                  highlightedId === ev.id ? ' is-highlighted' : ''
                }`}
              >
                <header className="issue-comment-head">
                  <div className="issue-comment-author">
                    <ActorMark variant={ev.actorKind === 'agent' ? (driver ?? 'agents') : 'human'} />
                    <strong>{ev.actorName}</strong>
                    {shouldShowDriverBadge(ev.actorName, driver) && (
                      <span className="driver-badge xs">{driverLabels[driver]}</span>
                    )}
                    {extraMentions.map(n => (
                      <span key={n} className="mention-chip">
                        @{n}
                      </span>
                    ))}
                    <time className="comment-time">{formatEventTime(ev.createdAt, locale)}</time>
                  </div>
                  <div className="issue-comment-head-right">
                    {visibleResponses.length > 0 && (
                      <div className="response-pills">
                        {visibleResponses.map(({ response: r, kind }) => {
                          if (kind === 'updated') {
                            return (
                              <span key={r.agentId} className="resp-status updated">
                                <span className="dot tiny muted" />
                                <span>
                                  {r.agentName} · {t('card.comments.response.updatedCard')}
                                </span>
                              </span>
                            );
                          }
                          const tooltip = responseTooltip(r.status, t, r.summary);
                          const detailKey = `${ev.id}:${r.agentId}`;
                          const canExpandDetail =
                            Boolean(r.summary) &&
                            (r.status === 'failed' || r.status === 'no_write' || r.status === 'stopped');

                          if (canExpandDetail) {
                            const isOpen = openResponseDetailKey === detailKey;
                            return (
                              <button
                                key={r.agentId}
                                type="button"
                                className={`resp-status ${r.status} is-expandable${isOpen ? ' is-open' : ''}`}
                                aria-expanded={isOpen}
                                title={r.summary}
                                onClick={() =>
                                  setOpenResponseDetailKey(prev => (prev === detailKey ? null : detailKey))
                                }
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
                    <div className="issue-comment-actions">
                      {text.trim().length > 0 && (
                        <button
                          type="button"
                          className="comment-action-btn"
                          title={isCommentCopied ? t('card.comments.copied') : t('card.comments.copyTooltip')}
                          aria-label={isCommentCopied ? t('card.comments.copied') : t('card.comments.copyTooltip')}
                          onClick={() => void copyText(`comment:${ev.id}`, text)}
                        >
                          {isCommentCopied ? <Check size={12} /> : <Copy size={12} />}
                          <span>{isCommentCopied ? t('card.comments.copied') : t('card.comments.copy')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="comment-action-btn has-tooltip tooltip-right"
                        data-tooltip={
                          ev.actorKind === 'agent'
                            ? isAgentEligibleForProject(agentById.get(ev.actorId), projectId)
                              ? t('card.comments.replyDirectTooltip', { name: ev.actorName })
                              : t('card.comments.replyPausedTooltip', { name: ev.actorName })
                            : t('card.comments.replyQuoteTooltip')
                        }
                        onClick={() => {
                          setReplyTo(ev);
                          composerRef.current?.jumpToComposer();
                        }}
                      >
                        <Reply size={12} />
                        <span>{t('card.comments.reply')}</span>
                      </button>
                    </div>
                  </div>
                </header>

                <div className="issue-comment-body">
                  {activeDetailBadge?.response.summary && (
                    <div className={`comment-response-detail ${activeDetailBadge.response.status}`} role="status">
                      <strong>{activeDetailBadge.response.agentName}：</strong>
                      <span>{activeDetailBadge.response.summary}</span>
                    </div>
                  )}

                  {replyTarget && (
                    <button
                      type="button"
                      className="comment-reply-quote"
                      onClick={() => jumpToComment(replyTarget.id)}
                      title={t('card.comments.jumpToQuotedTooltip')}
                    >
                      <CornerDownRight size={12} aria-hidden="true" />
                      <span className="comment-reply-quote-author">
                        {t('card.comments.replyQuotePrefix', { name: replyTarget.actorName })}
                      </span>
                      <span className="comment-reply-quote-text">
                        {formatCommentExcerpt(replyTarget, t('card.comments.attachmentExcerpt'))}
                      </span>
                    </button>
                  )}

                  {text && (
                    <CollapsibleCommentMarkdown
                      commentId={ev.id}
                      text={text}
                      mentionNames={mentionNames}
                      expanded={isCommentExpanded(ev.id)}
                      onOverflowChange={handleOverflowChange}
                      onToggle={handleToggleComment}
                    />
                  )}

                  {evImages.length > 0 && (
                    <div className="comment-image-grid">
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
                        return (
                          <div key={file.id} className="comment-file-chip">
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
                              <small className="muted xs">{formatFileSize(file.sizeBytes)}</small>
                            </button>
                            <div className="comment-file-tools">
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
              </article>
            );
          })}
        </div>
      )}

      {feedError && (
        <div className="inline-add-error" role="alert">
          {feedError}
        </div>
      )}

      <CardCommentComposer
        ref={composerRef}
        projectId={projectId}
        projectAgents={projectAgents}
        agentById={agentById}
        effectiveDefaultAgent={effectiveDefaultAgent}
        pending={pending}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        onSubmitComment={onSubmitComment}
      />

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

      {filePreview && (
        <OutputPreviewModal
          key={filePreview.attachmentId}
          preview={filePreview.doc}
          localPath={filePreview.doc.localPath}
          onReveal={async () => {
            await revealAttachment(filePreview.attachmentId);
          }}
          onClose={() => setFilePreview(null)}
        />
      )}
    </section>
  );
}
