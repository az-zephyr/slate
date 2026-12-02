import { CARD_MAX_ATTACHMENTS, type CardAttachment } from '@slate/contracts';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  Paperclip,
  Plus,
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
import { deleteAttachment, uploadAttachment } from '../api';
import { formatFileSize, normalizeUploadFilename, validateAttachmentFiles } from '../attachments-utils';
import { ConfirmDialog } from '../ConfirmDialog';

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
    const [confirmDelete, setConfirmDelete] = useState<CardAttachment | null>(null);
    const [deleting, setDeleting] = useState(false);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const countRef = useRef(attachments.length + uploadingNames.length);
    countRef.current = attachments.length + uploadingNames.length;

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
      }
    }, [images, lightboxId]);

    useEffect(() => {
      if (!activeLightboxImage || images.length <= 1) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prevIdx = (lightboxIndex - 1 + images.length) % images.length;
          setLightboxId(images[prevIdx]!.id);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          const nextIdx = (lightboxIndex + 1) % images.length;
          setLightboxId(images[nextIdx]!.id);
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
            uploadErrors.push(`${item.filename}：${err instanceof Error ? err.message : '上传失败'}`);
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
          if (lightboxId) {
            setLightboxId(null);
            return true;
          }
          return false;
        },
      }),
      [uploadFiles, lightboxId, confirmDelete],
    );

    async function handleConfirmDelete() {
      if (!confirmDelete || deleting) return;
      setDeleting(true);
      setError('');
      try {
        await deleteAttachment(confirmDelete.id);
        setConfirmDelete(null);
        await onChanged();
      } catch (err) {
        setError(err instanceof Error ? err.message : '删除附件失败');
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
          <h3>附件与资料 ({attachments.length})</h3>
          <button
            type="button"
            className="btn ghost xs has-tooltip tooltip-right"
            data-tooltip={
              atLimit ? `单张卡片最多 ${CARD_MAX_ATTACHMENTS} 个附件` : '上传图片或参考文件（支持 ⌘V 粘贴）'
            }
            disabled={pending || atLimit}
            onClick={() => fileInputRef.current?.click()}
          >
            <Plus size={12} /> 上传附件
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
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
            <Paperclip size={13} />
            <span>拖拽、⌘V 粘贴截图或点击上传，Agent 执行时将自动读取</span>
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
                      onClick={() => setLightboxId(img.id)}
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
                      data-tooltip="删除附件"
                      aria-label={`删除附件 ${img.filename}`}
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
                {files.map(file => (
                  <div key={file.id} className="attachment-file-row">
                    <div className="attachment-file-info">
                      <FileText size={15} className="muted" aria-hidden="true" />
                      <span className="attachment-file-name" title={file.filename}>
                        {file.filename}
                      </span>
                      <small className="muted xs">{formatFileSize(file.sizeBytes)}</small>
                    </div>
                    <div className="attachment-file-actions">
                      <a
                        href={`${file.url}?download=1`}
                        download={file.filename}
                        className="btn ghost xs"
                        aria-label={`下载 ${file.filename}`}
                      >
                        <Download size={12} /> 下载
                      </a>
                      <button
                        type="button"
                        className="icon-btn xs danger has-tooltip tooltip-right"
                        data-tooltip="删除附件"
                        aria-label={`删除附件 ${file.filename}`}
                        disabled={pending || deleting}
                        onClick={() => setConfirmDelete(file)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {uploadingNames.length > 0 && (
              <div className="attachment-uploading-list" aria-busy="true">
                {uploadingNames.map(item => (
                  <div key={item.tempId} className="attachment-uploading-row">
                    <Loader2 size={13} className="spin" />
                    <span>正在上传「{item.filename}」…</span>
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
            onClick={() => setLightboxId(null)}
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
                  <a
                    href={`${activeLightboxImage.url}?download=1`}
                    download={activeLightboxImage.filename}
                    className="lightbox-btn"
                  >
                    <Download size={14} /> 下载原图
                  </a>
                  <button
                    type="button"
                    className="lightbox-btn icon"
                    aria-label="关闭大图预览"
                    onClick={() => setLightboxId(null)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <div className="lightbox-stage">
                {images.length > 1 && (
                  <button
                    type="button"
                    className="lightbox-nav prev"
                    aria-label="上一张"
                    onClick={() => {
                      const prevIdx = (lightboxIndex - 1 + images.length) % images.length;
                      setLightboxId(images[prevIdx]!.id);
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
                    }}
                  >
                    <ChevronRight size={20} />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <ConfirmDialog
          open={Boolean(confirmDelete)}
          title="删除附件"
          description={confirmDelete ? `确定删除附件「${confirmDelete.filename}」吗？删除后将无法恢复。` : ''}
          confirmLabel="删除附件"
          tone="danger"
          pending={deleting}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      </section>
    );
  },
);
