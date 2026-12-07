import {
  type ActorResponseStatus,
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  driverLabels,
} from '@slate/contracts';
import { Check, ChevronLeft, ChevronRight, Copy, FileText, FolderOpen, Reply, X, ZoomIn } from 'lucide-react';
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { previewAttachment, revealAttachment } from '../api';
import { formatFileSize, isTextPreviewableAttachment } from '../attachments-utils';
import { ActorMark, shouldShowDriverBadge } from '../BrandMarks';
import { MarkdownContent } from '../MarkdownContent';
import { CardCommentComposer, type CardCommentComposerHandle } from './CardCommentComposer';
import { OutputPreviewModal, type PreviewDocument } from './OutputPreviewModal';
import { formatEventTime, isAgentEligibleForProject } from './utils';

const RESPONSE_LABELS: Record<ActorResponseStatus, string> = {
  pending: '等待响应',
  processing: '正在处理',
  responded: '已响应',
  no_write: '已结束 · 未写入卡片',
  failed: '执行失败',
  stopped: '已停止',
};

function responseDotClass(status: ActorResponseStatus): string {
  if (status === 'processing') return 'pulse-dot';
  if (status === 'responded') return 'dot tiny success';
  if (status === 'failed') return 'dot tiny danger';
  if (status === 'stopped') return 'dot tiny muted';
  return 'dot tiny warning';
}

function responseTooltip(status: ActorResponseStatus, summary?: string): string | undefined {
  if (summary) return summary;
  if (status === 'no_write') return '执行已结束但未写入更新，可重新 @ 重试';
  if (status === 'failed') return '本轮执行未正常完成';
  if (status === 'stopped') return '本轮执行已停止';
  return undefined;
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
 * Issue comments feed with inline image/file attachments, lightbox/file preview,
 * and a decoupled composer for replies, @-mentions, and attachment uploads.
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
  const [replyTo, setReplyTo] = useState<CardEvent | null>(null);
  const [feedError, setFeedError] = useState('');
  const [lightbox, setLightbox] = useState<{ images: CardAttachment[]; index: number } | null>(null);
  const [lightboxError, setLightboxError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{ attachmentId: string; doc: PreviewDocument } | null>(null);

  const composerRef = useRef<CardCommentComposerHandle>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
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

  async function copyLocalPath(att: CardAttachment) {
    try {
      await navigator.clipboard.writeText(att.localPath);
      setCopiedId(att.id);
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
      const message = err instanceof Error ? err.message : '无法在访达中显示该文件';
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
      setFeedError(err instanceof Error ? err.message : '无法预览文件内容');
    } finally {
      setPreviewLoadingId(prev => (prev === file.id ? null : prev));
    }
  }

  const activeLightboxImage = lightbox ? (lightbox.images[lightbox.index] ?? null) : null;

  return (
    <section className="issue-comments-area" aria-label="评论区">
      <div className="issue-comments-head">
        <div className="issue-comments-title">
          <h3>评论</h3>
          <span className="pill-count">{comments.length}</span>
        </div>
      </div>

      {comments.length > 0 && (
        <div className="pure-comments-list">
          {comments.map(ev => {
            const mentionNames = Array.isArray(ev.data.mentionNames) ? (ev.data.mentionNames as string[]) : [];
            const driver = ev.actorKind === 'agent' ? agentById.get(ev.actorId)?.driver : undefined;
            const text = String(ev.data.text ?? '');
            const extraMentions = mentionNames.filter(n => !text.includes(`@${n}`));
            const evAttachments = ev.attachments ?? [];
            const evImages = evAttachments.filter(a => a.kind === 'image');
            const evFiles = evAttachments.filter(a => a.kind === 'file');

            return (
              <article key={ev.id} className={`issue-comment-card ${ev.actorKind}`}>
                <header className="issue-comment-head">
                  <div className="issue-comment-author">
                    <ActorMark variant={ev.actorKind === 'agent' ? (driver ?? 'agents') : 'human'} />
                    <strong>{ev.actorName}</strong>
                    {shouldShowDriverBadge(ev.actorName, driver) && (
                      <span className="driver-badge xs">{driverLabels[driver]}</span>
                    )}
                    <time className="comment-time">{formatEventTime(ev.createdAt)}</time>
                  </div>
                  <div className="issue-comment-head-right">
                    {ev.responses && ev.responses.length > 0 && (
                      <div className="response-pills">
                        {ev.responses.map(r => {
                          const tooltip = responseTooltip(r.status, r.summary);
                          return (
                            <span
                              key={r.agentId}
                              className={`resp-status ${r.status}${tooltip ? ' has-tooltip tooltip-right' : ''}`}
                              {...(tooltip ? { 'data-tooltip': tooltip } : {})}
                            >
                              <span className={responseDotClass(r.status)} />
                              <span>
                                {r.agentName} · {RESPONSE_LABELS[r.status]}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {ev.actorKind === 'agent' && (
                      <button
                        type="button"
                        className="reply-btn has-tooltip tooltip-right"
                        data-tooltip={
                          isAgentEligibleForProject(agentById.get(ev.actorId), projectId)
                            ? `定向回复 ${ev.actorName}`
                            : `回复 ${ev.actorName}（已暂停，仅记录评论）`
                        }
                        onClick={() => {
                          setReplyTo(ev);
                          composerRef.current?.jumpToComposer();
                        }}
                      >
                        <Reply size={12} /> 回复
                      </button>
                    )}
                  </div>
                </header>
                <div className="issue-comment-body">
                  {extraMentions.length > 0 && (
                    <div className="mention-chips">
                      {extraMentions.map(n => (
                        <span key={n} className="mention-chip">
                          @{n}
                        </span>
                      ))}
                    </div>
                  )}
                  {text && (
                    <MarkdownContent content={text} compact mentionNames={mentionNames} className="comment-md" />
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
                          aria-label={`预览图片 ${img.filename}`}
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
                              title={canPreview ? `预览 ${file.filename}` : `在访达中显示 ${file.filename}`}
                              onClick={() => {
                                if (canPreview) void openCommentFilePreview(file);
                                else void handleReveal(file);
                              }}
                            >
                              <FileText size={13} aria-hidden="true" />
                              <span className="comment-file-name">
                                {previewLoadingId === file.id ? '加载中…' : file.filename}
                              </span>
                              <small className="muted xs">{formatFileSize(file.sizeBytes)}</small>
                            </button>
                            <div className="comment-file-tools">
                              <button
                                type="button"
                                className="comment-file-tool"
                                disabled={revealingId === file.id}
                                title={`在访达中显示：${file.localPath}`}
                                aria-label={`在访达中显示 ${file.filename}`}
                                onClick={() => void handleReveal(file)}
                              >
                                <FolderOpen size={12} />
                              </button>
                              <button
                                type="button"
                                className="comment-file-tool"
                                title={isCopied ? '已复制路径' : `复制路径：${file.localPath}`}
                                aria-label={`复制路径 ${file.filename}`}
                                onClick={() => void copyLocalPath(file)}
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
          aria-label={`预览图片 ${activeLightboxImage.filename}`}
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
                  <FolderOpen size={14} /> {revealingId === activeLightboxImage.id ? '打开中…' : '在访达中显示'}
                </button>
                <button type="button" className="lightbox-btn" onClick={() => void copyLocalPath(activeLightboxImage)}>
                  {copiedId === activeLightboxImage.id ? (
                    <>
                      <Check size={14} /> 已复制路径
                    </>
                  ) : (
                    <>
                      <Copy size={14} /> 复制路径
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="lightbox-btn icon"
                  aria-label="关闭大图预览"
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
                  aria-label="上一张"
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
                  aria-label="下一张"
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
