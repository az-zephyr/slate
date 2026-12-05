import { CARD_MAX_ATTACHMENTS, type CardAttachment, IMAGE_ATTACHMENT_ACCEPT } from '@slate/contracts';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  ImagePlus,
  Loader2,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  type DragEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { deleteAttachment, previewAttachment, revealAttachment, uploadAttachment } from '../api';
import {
  formatFileSize,
  isTextPreviewableAttachment,
  normalizeUploadFilename,
  validateAttachmentFiles,
} from '../attachments-utils';
import { ConfirmDialog } from '../ConfirmDialog';
import { OutputPreviewModal, type PreviewDocument } from './OutputPreviewModal';

export interface CardAttachmentsHandle {
  uploadFiles: (files: readonly File[]) => Promise<void>;
  dismissLightbox: () => boolean;
}

interface CardAttachmentsSectionProps {
  projectId: string;
  cardId: string;
  attachments: CardAttachment[];
  pending: boolean;
  onChanged: () => Promise<void>;
}

let drawerUploadSeq = 0;

export const CardAttachmentsSection = forwardRef<CardAttachmentsHandle, CardAttachmentsSectionProps>(
  function CardAttachmentsSection({ projectId, cardId, attachments, pending, onChanged }, ref) {
    const [uploadingNames, setUploadingNames] = useState<Array<{ tempId: string; filename: string }>>([]);
    const [dragOver, setDragOver] = useState(false);
    const [error, setError] = useState('');
    const [lightboxId, setLightboxId] = useState<string | null>(null);
    const [lightboxError, setLightboxError] = useState('');
    const [confirmDelete, setConfirmDelete] = useState<CardAttachment | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [revealingId, setRevealingId] = useState<string | null>(null);
    const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
    const [filePreview, setFilePreview] = useState<{ attachmentId: string; doc: PreviewDocument } | null>(null);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const copyTimerRef = useRef<number | undefined>(undefined);
    const countRef = useRef(attachments.length + uploadingNames.length);
    countRef.current = attachments.length + uploadingNames.length;

    useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

    const images = useMemo(() => attachments.filter(a => a.kind === 'image'), [attachments]);
    const files = useMemo(() => attachments.filter(a => a.kind === 'file'), [attachments]);
    const lightboxIndex = useMemo(
      () => (lightboxId ? images.findIndex(img => img.id === lightboxId) : -1),
      [images, lightboxId],
    );
    const activeLightboxImage = lightboxIndex >= 0 ? images[lightboxIndex]! : null;

    useEffect(() => {
      if (lightboxId && !images.some(img => img.id === lightboxId)) {
        setLightboxId(null);
        setLightboxError('');
      }
    }, [images, lightboxId]);

    useEffect(() => {
      if (!activeLightboxImage || images.length <= 1) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prevIdx = (lightboxIndex - 1 + images.length) % images.length;
          setLightboxId(images[prevIdx]!.id);
          setLightboxError('');
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          const nextIdx = (lightboxIndex + 1) % images.length;
          setLightboxId(images[nextIdx]!.id);
          setLightboxError('');
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [activeLightboxImage, images, lightboxIndex]);

    const uploadFiles = useCallback(
      async (incoming: readonly File[]) => {
        if (incoming.length === 0) return;
        const { valid, error: validationErr } = validateAttachmentFiles(
          incoming,
          countRef.current,
          CARD_MAX_ATTACHMENTS,
        );
        setError(validationErr ?? '');
        if (valid.length === 0) return;

        const batch = valid.map(file => {
          drawerUploadSeq += 1;
          return {
            tempId: `drawer-up-${drawerUploadSeq}`,
            file,
            filename: normalizeUploadFilename(file),
          };
        });
        setUploadingNames(prev => [...prev, ...batch.map(b => ({ tempId: b.tempId, filename: b.filename }))]);
        countRef.current += batch.length;

        let anySucceeded = false;
        const uploadErrors: string[] = [];
        for (const item of batch) {
          try {
            await uploadAttachment({
              projectId,
              cardId,
              file: item.file,
              filename: item.filename,
            });
            anySucceeded = true;
          } catch (err) {
            uploadErrors.push(`${item.filename}：${err instanceof Error ? err.message : '添加失败'}`);
          } finally {
            setUploadingNames(prev => prev.filter(u => u.tempId !== item.tempId));
          }
        }

        if (uploadErrors.length > 0) {
          setError(prev => [prev, ...uploadErrors].filter(Boolean).join('；'));
        }
        if (anySucceeded) {
          await onChanged();
        }
      },
      [projectId, cardId, onChanged],
    );

    useImperativeHandle(
      ref,
      () => ({
        uploadFiles,
        dismissLightbox: () => {
          if (confirmDelete) {
            setConfirmDelete(null);
            return true;
          }
          if (filePreview) {
            setFilePreview(null);
            return true;
          }
          if (lightboxId) {
            setLightboxId(null);
            setLightboxError('');
            return true;
          }
          return false;
        },
      }),
      [uploadFiles, lightboxId, confirmDelete, filePreview],
    );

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
      else setError('');
      try {
        await revealAttachment(att.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : '无法在访达中显示该文件';
        if (inLightbox) setLightboxError(message);
        else setError(message);
      } finally {
        setRevealingId(prev => (prev === att.id ? null : prev));
      }
    }

    async function openFilePreview(file: CardAttachment) {
      if (previewLoadingId === file.id) return;
      setPreviewLoadingId(file.id);
      setError('');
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
        setError(err instanceof Error ? err.message : '无法预览文件内容');
      } finally {
        setPreviewLoadingId(prev => (prev === file.id ? null : prev));
      }
    }

    async function handleConfirmDelete() {
      if (!confirmDelete || deleting) return;
      setDeleting(true);
      setError('');
      try {
        await deleteAttachment(confirmDelete.id);
        setConfirmDelete(null);
        await onChanged();
      } catch (err) {
        setError(err instanceof Error ? err.message : '删除失败');
        setConfirmDelete(null);
      } finally {
        setDeleting(false);
      }
    }

    function handleDrop(e: DragEvent<HTMLElement>) {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      if (pending) return;
      const dropped = Array.from(e.dataTransfer.files ?? []);
      if (dropped.length > 0) void uploadFiles(dropped);
    }

    const totalCount = attachments.length + uploadingNames.length;
    const atLimit = totalCount >= CARD_MAX_ATTACHMENTS;
    const headingLabel = files.length > 0 ? '参考图与文件' : '参考图';

    return (
      <section
        className={`clean-section attachments-section ${dragOver ? 'drag-over' : ''}`}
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
        onDrop={handleDrop}
      >
        <div className="section-row">
          <h3>
            {headingLabel} ({attachments.length})
          </h3>
          <button
            type="button"
            className="btn ghost xs has-tooltip tooltip-right"
            data-tooltip={
              atLimit ? `单张卡片最多 ${CARD_MAX_ATTACHMENTS} 张图片` : '添加截图或参考图（支持拖拽或 ⌘V 粘贴）'
            }
            disabled={pending || atLimit}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={12} /> 添加截图
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_ATTACHMENT_ACCEPT}
          multiple
          hidden
          onChange={e => {
            const selected = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (selected.length > 0) void uploadFiles(selected);
          }}
        />

        {error && (
          <div className="inline-add-error" role="alert">
            {error}
          </div>
        )}

        {totalCount === 0 ? (
          <button
            type="button"
            className="attachment-drawer-empty"
            disabled={pending}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={13} />
            <span>拖拽、⌘V 粘贴或点击添加截图（Agent 可直接看图；仓库文档直接引用路径即可）</span>
          </button>
        ) : (
          <div className="attachments-content">
            {images.length > 0 && (
              <div className="attachment-image-grid">
                {images.map(img => (
                  <div key={img.id} className="attachment-image-card">
                    <button
                      type="button"
                      className="attachment-image-trigger"
                      onClick={() => {
                        setLightboxError('');
                        setLightboxId(img.id);
                      }}
                      aria-label={`预览图片 ${img.filename}`}
                    >
                      <img src={img.url} alt={img.filename} loading="lazy" />
                      <span className="attachment-image-zoom" aria-hidden="true">
                        <ZoomIn size={14} />
                      </span>
                    </button>
                    <div className="attachment-image-foot">
                      <span className="attachment-image-name" title={img.filename}>
                        {img.filename}
                      </span>
                      <small className="muted xs">{formatFileSize(img.sizeBytes)}</small>
                    </div>
                    <button
                      type="button"
                      className="icon-btn xs danger attachment-image-del has-tooltip tooltip-right"
                      data-tooltip="删除参考图"
                      aria-label={`删除参考图 ${img.filename}`}
                      disabled={pending || deleting}
                      onClick={() => setConfirmDelete(img)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {files.length > 0 && (
              <div className="attachment-file-list">
                {files.map(file => {
                  const canPreview = isTextPreviewableAttachment(file);
                  const isCopied = copiedId === file.id;
                  return (
                    <div key={file.id} className="attachment-file-row">
                      <div className="attachment-file-info">
                        <FileText size={15} className="muted" aria-hidden="true" />
                        {canPreview ? (
                          <button
                            type="button"
                            className="attachment-file-name-btn"
                            title={`预览 ${file.filename}`}
                            disabled={previewLoadingId === file.id}
                            onClick={() => void openFilePreview(file)}
                          >
                            {file.filename}
                          </button>
                        ) : (
                          <span className="attachment-file-name" title={file.filename}>
                            {file.filename}
                          </span>
                        )}
                        <small className="muted xs">{formatFileSize(file.sizeBytes)}</small>
                      </div>
                      <div className="attachment-file-actions">
                        {canPreview && (
                          <button
                            type="button"
                            className="btn ghost xs"
                            disabled={previewLoadingId === file.id}
                            onClick={() => void openFilePreview(file)}
                          >
                            <Eye size={12} /> {previewLoadingId === file.id ? '加载中…' : '预览'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn ghost xs"
                          disabled={revealingId === file.id}
                          onClick={() => void handleReveal(file)}
                          title={`在访达中显示：${file.localPath}`}
                        >
                          <FolderOpen size={12} /> {revealingId === file.id ? '打开中…' : '访达显示'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn xs has-tooltip tooltip-right"
                          data-tooltip={isCopied ? '已复制路径' : '复制本机路径'}
                          aria-label={`复制路径 ${file.filename}`}
                          onClick={() => void copyLocalPath(file)}
                        >
                          {isCopied ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                        <button
                          type="button"
                          className="icon-btn xs danger has-tooltip tooltip-right"
                          data-tooltip="删除文件"
                          aria-label={`删除文件 ${file.filename}`}
                          disabled={pending || deleting}
                          onClick={() => setConfirmDelete(file)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {uploadingNames.length > 0 && (
              <div className="attachment-uploading-list" aria-busy="true">
                {uploadingNames.map(item => (
                  <div key={item.tempId} className="attachment-uploading-row">
                    <Loader2 size={13} className="spin" />
                    <span>正在添加「{item.filename}」…</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Full-screen Image Lightbox */}
        {activeLightboxImage && (
          <div
            className="lightbox-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`预览图片 ${activeLightboxImage.filename}`}
            onClick={() => {
              setLightboxId(null);
              setLightboxError('');
            }}
          >
            <div className="lightbox-shell" onClick={e => e.stopPropagation()}>
              <div className="lightbox-bar">
                <div className="lightbox-meta">
                  <strong>{activeLightboxImage.filename}</strong>
                  <span className="lightbox-size">
                    {formatFileSize(activeLightboxImage.sizeBytes)}
                    {images.length > 1 ? ` · ${lightboxIndex + 1} / ${images.length}` : ''}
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
                  <button
                    type="button"
                    className="lightbox-btn"
                    onClick={() => void copyLocalPath(activeLightboxImage)}
                  >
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
                      setLightboxId(null);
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
                {images.length > 1 && (
                  <button
                    type="button"
                    className="lightbox-nav prev"
                    aria-label="上一张"
                    onClick={() => {
                      const prevIdx = (lightboxIndex - 1 + images.length) % images.length;
                      setLightboxId(images[prevIdx]!.id);
                      setLightboxError('');
                    }}
                  >
                    <ChevronLeft size={20} />
                  </button>
                )}
                <img src={activeLightboxImage.url} alt={activeLightboxImage.filename} className="lightbox-img" />
                {images.length > 1 && (
                  <button
                    type="button"
                    className="lightbox-nav next"
                    aria-label="下一张"
                    onClick={() => {
                      const nextIdx = (lightboxIndex + 1) % images.length;
                      setLightboxId(images[nextIdx]!.id);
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

        <ConfirmDialog
          open={Boolean(confirmDelete)}
          title={confirmDelete?.kind === 'image' ? '删除参考图' : '删除文件'}
          description={confirmDelete ? `确定删除「${confirmDelete.filename}」吗？删除后将无法恢复。` : ''}
          confirmLabel={confirmDelete?.kind === 'image' ? '删除参考图' : '删除文件'}
          tone="danger"
          pending={deleting}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      </section>
    );
  },
);
