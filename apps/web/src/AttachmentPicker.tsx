import { CARD_MAX_ATTACHMENTS, type CardAttachment } from '@slate/contracts';
import { FileText, Loader2, Paperclip, X } from 'lucide-react';
import { type DragEvent, forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';
import { deleteAttachment, uploadAttachment } from './api';
import { formatFileSize, normalizeUploadFilename, validateAttachmentFiles } from './attachments-utils';
import { useI18n } from './i18n';

export interface AttachmentPickerHandle {
  uploadFiles: (files: readonly File[]) => Promise<void>;
  openFileDialog: () => void;
}

interface UploadingItem {
  tempId: string;
  filename: string;
}

interface AttachmentPickerProps {
  projectId: string | null;
  attachments: CardAttachment[];
  onChange: (updater: (prev: CardAttachment[]) => CardAttachment[]) => void;
  disabled?: boolean;
  maxCount?: number;
  compact?: boolean;
}

let tempUploadSeq = 0;

export const AttachmentPicker = forwardRef<AttachmentPickerHandle, AttachmentPickerProps>(function AttachmentPicker(
  { projectId, attachments, onChange, disabled = false, maxCount = CARD_MAX_ATTACHMENTS, compact = false },
  ref,
) {
  const { locale, t } = useI18n();
  const [uploading, setUploading] = useState<UploadingItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState('');
  const [removingIds, setRemovingIds] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const countRef = useRef(attachments.length + uploading.length);
  countRef.current = attachments.length + uploading.length;

  const uploadFiles = useCallback(
    async (files: readonly File[]) => {
      if (!projectId || disabled || files.length === 0) return;
      const { valid, error: validationErr } = validateAttachmentFiles(files, countRef.current, maxCount, undefined, {
        locale,
      });
      setError(validationErr ?? '');
      if (valid.length === 0) return;

      const batch = valid.map(file => {
        tempUploadSeq += 1;
        return {
          tempId: `up-${tempUploadSeq}`,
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
          onChange(prev => [...prev, uploaded]);
        } catch (err) {
          uploadErrors.push(
            `${item.filename}${locale === 'en' ? ': ' : '：'}${err instanceof Error ? err.message : t('attachment.addFailed')}`,
          );
        } finally {
          setUploading(prev => prev.filter(u => u.tempId !== item.tempId));
        }
      }

      if (uploadErrors.length > 0) {
        setError(prev => [prev, ...uploadErrors].filter(Boolean).join(locale === 'en' ? '; ' : '；'));
      }
    },
    [projectId, disabled, maxCount, onChange, locale, t],
  );

  useImperativeHandle(
    ref,
    () => ({
      uploadFiles,
      openFileDialog: () => {
        if (disabled || !projectId || countRef.current >= maxCount) return;
        fileInputRef.current?.click();
      },
    }),
    [uploadFiles, disabled, projectId, maxCount],
  );

  async function handleRemove(att: CardAttachment) {
    if (disabled || removingIds.has(att.id)) return;
    setRemovingIds(prev => new Set(prev).add(att.id));
    setError('');
    try {
      await deleteAttachment(att.id);
      onChange(prev => prev.filter(item => item.id !== att.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('attachment.removeFailed'));
    } finally {
      setRemovingIds(prev => {
        const next = new Set(prev);
        next.delete(att.id);
        return next;
      });
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (disabled || !projectId) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) void uploadFiles(files);
  }

  const totalCount = attachments.length + uploading.length;
  const atLimit = totalCount >= maxCount;

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      multiple
      hidden
      onChange={e => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length > 0) void uploadFiles(files);
      }}
    />
  );

  const chips = (
    <div className="attachment-chips">
      {attachments.map(att => {
        const removing = removingIds.has(att.id);
        return (
          <div key={att.id} className="attachment-chip" title={`${att.filename} (${formatFileSize(att.sizeBytes)})`}>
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
              disabled={disabled || removing}
              onClick={() => void handleRemove(att)}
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
  );

  if (compact) {
    return (
      <>
        {fileInput}
        {(totalCount > 0 || error) && (
          <div className="attachment-picker-compact">
            {totalCount > 0 && chips}
            {error && (
              <div className="inline-add-error" role="alert">
                {error}
              </div>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="field attachment-picker-field">
      <div className="attachment-picker-head">
        <span>
          {totalCount > 0
            ? t('attachment.labelWithCount', { count: totalCount, max: maxCount })
            : t('attachment.labelOptional')}
        </span>
        {totalCount > 0 && (
          <button
            type="button"
            className="btn ghost xs"
            disabled={disabled || !projectId || atLimit}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={12} /> {t('attachment.addButton')}
          </button>
        )}
      </div>

      {fileInput}

      <div
        className={`attachment-dropzone ${dragOver ? 'drag-over' : ''} ${totalCount > 0 ? 'has-items' : ''}`}
        onDragOver={e => {
          if (disabled || !projectId) return;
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
        {totalCount === 0 ? (
          <button
            type="button"
            className="attachment-dropzone-empty"
            disabled={disabled || !projectId}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={13} />
            <span>{t('attachment.dropzoneHint')}</span>
          </button>
        ) : (
          chips
        )}
      </div>

      {error && (
        <div className="inline-add-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
});
