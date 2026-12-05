import {
  type ActorResponseStatus,
  type AgentInfo,
  type CardAttachment,
  type CardEvent,
  COMMENT_MAX_ATTACHMENTS,
  driverLabels,
} from '@slate/contracts';
import {
  AtSign,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  Loader2,
  Paperclip,
  Reply,
  X,
  ZoomIn,
} from 'lucide-react';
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
import { deleteAttachment, previewAttachment, revealAttachment, uploadAttachment } from '../api';
import {
  extractClipboardFiles,
  formatFileSize,
  isTextPreviewableAttachment,
  normalizeUploadFilename,
  validateAttachmentFiles,
} from '../attachments-utils';
import { ActorMark, DriverGlyph, shouldShowDriverBadge } from '../BrandMarks';
import { MarkdownContent } from '../MarkdownContent';
import { OutputPreviewModal, type PreviewDocument } from './OutputPreviewModal';
import { filterMentionCandidates, formatEventTime, getCommentRoutingHint, isAgentEligibleForProject } from './utils';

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
  insertMention: (agent: AgentInfo, scroll?: boolean) => void;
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

let commentUploadSeq = 0;

/**
 * Pure issue comments feed and composer with isolated @-mention popover,
 * reply target, inline image/file attachments, lightbox preview, and draft state.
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
  const [commentText, setCommentText] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<CardEvent | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);

  // Comment attachment composer, preview & lightbox states
  const [draftAttachments, setDraftAttachments] = useState<CardAttachment[]>([]);
  const [uploading, setUploading] = useState<Array<{ tempId: string; filename: string }>>([]);
  const [removingIds, setRemovingIds] = useState<Set<string>>(() => new Set());
  const [attachError, setAttachError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<{ images: CardAttachment[]; index: number } | null>(null);
  const [lightboxError, setLightboxError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{ attachmentId: string; doc: PreviewDocument } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commentBoxRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const jumpTimerRef = useRef<number | undefined>(undefined);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const countRef = useRef(draftAttachments.length + uploading.length);
  countRef.current = draftAttachments.length + uploading.length;

  useEffect(
    () => () => {
      window.clearTimeout(jumpTimerRef.current);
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

  function insertMention(agent: AgentInfo, scroll = false) {
    if (!agent.enabled) return;
    setMentions(prev => (prev.includes(agent.id) ? prev : [...prev, agent.id]));
    if (mentionQuery !== null) {
      setCommentText(prev => prev.replace(/@[^\s@]*$/, `@${agent.name} `));
    } else if (!commentText.includes(`@${agent.name}`)) {
      setCommentText(prev => `${prev ? `${prev} ` : ''}@${agent.name} `);
    }
    setMentionQuery(null);
    setMentionIdx(0);
    if (scroll) jumpToCommentBox();
    else textareaRef.current?.focus();
  }

  useImperativeHandle(ref, () => ({
    jumpToComposer: jumpToCommentBox,
    insertMention,
    dismissMentionPopover: () => {
      if (mentionQuery === null) return false;
      setMentionQuery(null);
      return true;
    },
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
    else setAttachError('');
    try {
      await revealAttachment(att.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : '无法在访达中显示该文件';
      if (inLightbox) setLightboxError(message);
      else setAttachError(message);
    } finally {
      setRevealingId(prev => (prev === att.id ? null : prev));
    }
  }

  async function openCommentFilePreview(file: CardAttachment) {
    if (previewLoadingId === file.id) return;
    setPreviewLoadingId(file.id);
    setAttachError('');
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
      setAttachError(err instanceof Error ? err.message : '无法预览文件内容');
    } finally {
      setPreviewLoadingId(prev => (prev === file.id ? null : prev));
    }
  }

  const uploadCommentFiles = useCallback(
    async (files: readonly File[]) => {
      if (pending || files.length === 0) return;
      const { valid, error: validationErr } = validateAttachmentFiles(files, countRef.current, COMMENT_MAX_ATTACHMENTS);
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
          uploadErrors.push(`${item.filename}：${err instanceof Error ? err.message : '添加失败'}`);
        } finally {
          setUploading(prev => prev.filter(u => u.tempId !== item.tempId));
        }
      }

      if (uploadErrors.length > 0) {
        setAttachError(prev => [prev, ...uploadErrors].filter(Boolean).join('；'));
      }
    },
    [pending, projectId],
  );

  async function handleRemoveDraftAttachment(att: CardAttachment) {
    if (pending || removingIds.has(att.id)) return;
    setRemovingIds(prev => new Set(prev).add(att.id));
    setAttachError('');
    try {
      await deleteAttachment(att.id);
      setDraftAttachments(prev => prev.filter(item => item.id !== att.id));
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : '移除附件失败');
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
        if (chosen) insertMention(chosen);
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
      setReplyTo(null);
      setMentionQuery(null);
      setDraftAttachments([]);
      setAttachError('');
    }
  }

  const totalDraftCount = draftAttachments.length + uploading.length;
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
                          jumpToCommentBox();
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

      {/* Unified Single-Container Comment Composer */}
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
                <span>回复 {replyTo.actorName}</span>
                <button type="button" className="icon-btn xs" onClick={() => setReplyTo(null)} aria-label="取消回复">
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
                  {unavailable ? '（已暂停）' : ''}
                  <button
                    type="button"
                    aria-label={`取消提及 ${ag?.name ?? 'Agent'}`}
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
            <div className="mention-popover" role="listbox" aria-label="选择要 @ 的 Agent">
              {mentionCandidates.map((a, idx) => (
                <button
                  key={a.id}
                  type="button"
                  className={`mention-option ${idx === activeMentionIdx ? 'active' : ''}`}
                  onMouseDown={e => {
                    e.preventDefault();
                    insertMention(a);
                  }}
                >
                  <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                  <DriverGlyph variant={a.driver} size={13} />
                  <strong>{a.name}</strong>
                  {shouldShowDriverBadge(a.name, a.driver) && (
                    <span className="driver-badge xs">{driverLabels[a.driver]}</span>
                  )}
                  <span className="muted xs">{a.online ? (a.activeCards.length ? '忙碌中' : '空闲') : '离线'}</span>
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
            placeholder="写下评论（⌘↵ 发送）"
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
                    aria-label={`移除附件 ${att.filename}`}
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
                  <small className="muted xs">添加中…</small>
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
              className="btn ghost xs has-tooltip"
              data-tooltip={enabledProjectAgents.length > 0 ? '插入 @Agent 唤起执行' : '暂无可唤起的启用中 Agent'}
              disabled={pending || enabledProjectAgents.length === 0}
              onClick={() => {
                setMentionQuery('');
                textareaRef.current?.focus();
              }}
            >
              <AtSign size={12} /> 提及 Agent
            </button>
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip={
                totalDraftCount >= COMMENT_MAX_ATTACHMENTS
                  ? `单条评论最多 ${COMMENT_MAX_ATTACHMENTS} 个附件`
                  : '添加截图或文件（支持 ⌘V 粘贴或拖拽）'
              }
              disabled={pending || totalDraftCount >= COMMENT_MAX_ATTACHMENTS}
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip size={12} /> {totalDraftCount > 0 ? `附件 (${totalDraftCount})` : '附件'}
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
            {uploading.length > 0 ? '添加中…' : '发表评论'}
          </button>
        </div>
      </form>

      {/* Comment Image Lightbox */}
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
