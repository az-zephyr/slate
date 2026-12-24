import type { CardAttachment, CardOutput, OutputPreview } from '@slate/contracts';
import { Check, Copy, Download, ExternalLink, FileText, FolderOpen, GitBranch, Trash2, X, ZoomIn } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, deleteCardOutput, isLocalHostClient, revealAttachment, revealCardOutput } from '../api';
import { formatFileSize, isTextPreviewableAttachment } from '../attachments-utils';
import { DriverGlyph } from '../BrandMarks';
import { ConfirmDialog } from '../ConfirmDialog';
import { copyTextToClipboard } from '../clipboard';
import { useI18n } from '../i18n';
import { OutputPreviewModal } from './OutputPreviewModal';

export interface CardOutputsHandle {
  dismissLightbox: () => boolean;
  dismissPreview: () => boolean;
}

interface CardOutputsSectionProps {
  cardId: string;
  outputs: CardOutput[];
  onChanged: () => Promise<void> | void;
  onError: (message: string) => void;
}

export const CardOutputsSection = forwardRef<CardOutputsHandle, CardOutputsSectionProps>(function CardOutputsSection(
  { cardId, outputs, onChanged, onError },
  ref,
) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<OutputPreview | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [revealingOutputId, setRevealingOutputId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [outputLightbox, setOutputLightbox] = useState<CardAttachment | null>(null);
  const [outputLightboxError, setOutputLightboxError] = useState('');
  const [copiedLightboxPath, setCopiedLightboxPath] = useState(false);

  const lightboxCopyTimerRef = useRef<number | undefined>(undefined);
  const mountedRef = useRef(true);
  const previewSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSeqRef.current += 1;
      window.clearTimeout(lightboxCopyTimerRef.current);
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      dismissLightbox() {
        if (!outputLightbox) return false;
        setOutputLightbox(null);
        setOutputLightboxError('');
        return true;
      },
      dismissPreview() {
        if (!preview) return false;
        setPreview(null);
        return true;
      },
    }),
    [outputLightbox, preview],
  );

  async function openPreview(output: CardOutput) {
    if (!output.path && !output.attachmentId) return;
    const seq = ++previewSeqRef.current;
    setPreviewLoadingId(output.id);
    onError('');
    try {
      const data = await api<OutputPreview>(`/cards/${cardId}/outputs/${output.id}/preview`);
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      setPreview(data);
    } catch (err) {
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      onError(err instanceof Error ? err.message : t('card.outputs.previewFailed'));
    } finally {
      if (mountedRef.current && seq === previewSeqRef.current) {
        setPreviewLoadingId(null);
      }
    }
  }

  async function revealOutputStrict(output: CardOutput) {
    if (output.attachment) {
      await revealAttachment(output.attachment.id);
      return;
    }
    if (output.path) {
      await revealCardOutput(cardId, output.id);
    }
  }

  async function handleRevealOutput(output: CardOutput) {
    if (revealingOutputId === output.id) return;
    setRevealingOutputId(output.id);
    onError('');
    try {
      await revealOutputStrict(output);
    } catch (err) {
      if (mountedRef.current) {
        onError(err instanceof Error ? err.message : t('card.attachments.revealFailed'));
      }
    } finally {
      if (mountedRef.current) {
        setRevealingOutputId(prev => (prev === output.id ? null : prev));
      }
    }
  }

  async function handleRevealOutputLightbox(att: CardAttachment) {
    if (revealingOutputId === att.id) return;
    setRevealingOutputId(att.id);
    setOutputLightboxError('');
    try {
      await revealAttachment(att.id);
    } catch (err) {
      if (mountedRef.current) {
        setOutputLightboxError(err instanceof Error ? err.message : t('card.attachments.revealFailed'));
      }
    } finally {
      if (mountedRef.current) {
        setRevealingOutputId(prev => (prev === att.id ? null : prev));
      }
    }
  }

  async function copyOutputLightboxPath(att: CardAttachment) {
    if (!(await copyTextToClipboard(att.localPath))) return;
    setCopiedLightboxPath(true);
    window.clearTimeout(lightboxCopyTimerRef.current);
    lightboxCopyTimerRef.current = window.setTimeout(() => setCopiedLightboxPath(false), 1800);
  }

  function openLightbox(att: CardAttachment) {
    setOutputLightboxError('');
    setCopiedLightboxPath(false);
    setOutputLightbox(att);
  }

  function closeLightbox() {
    setOutputLightbox(null);
    setOutputLightboxError('');
  }

  async function handleConfirmDelete() {
    if (!confirmDelete || deleting) return;
    const targetId = confirmDelete.id;
    setDeleting(true);
    onError('');
    try {
      await deleteCardOutput(cardId, targetId);
      if (mountedRef.current) {
        setConfirmDelete(null);
        if (preview?.outputId === targetId) setPreview(null);
        const removedOut = outputs.find(o => o.id === targetId);
        if (removedOut?.attachment && outputLightbox?.id === removedOut.attachment.id) {
          closeLightbox();
        }
      }
      await onChanged();
    } catch (err) {
      if (mountedRef.current) {
        onError(err instanceof Error ? err.message : t('card.outputs.deleteFailed'));
        setConfirmDelete(null);
      }
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  }

  if (outputs.length === 0 && !preview && !outputLightbox && !confirmDelete) return null;

  const matchedPreviewOut = preview ? outputs.find(o => o.id === preview.outputId) : undefined;
  const matchedPreviewAtt = matchedPreviewOut?.attachment;

  return (
    <>
      {outputs.length > 0 && (
        <section className="clean-section compact-block">
          <div className="section-row">
            <h3>{t('card.outputs.title', { count: outputs.length })}</h3>
          </div>
          <div className="outputs-list">
            {outputs.map(out => {
              const att = out.attachment;
              const isImage = att?.kind === 'image';
              const canPreviewAtt = Boolean(att && isTextPreviewableAttachment(att));
              const canOpenPreview = Boolean(canPreviewAtt || (!att && out.path));
              const canReveal = Boolean(att || out.path);
              const displayName = att?.filename ?? out.path ?? out.label;
              const showBranchChip = Boolean(out.branch && out.branch !== displayName);
              const isLoading = previewLoadingId === out.id;
              const isRevealing = revealingOutputId === out.id;
              return (
                <div key={out.id} className="output-card">
                  {isImage && att ? (
                    <button
                      type="button"
                      className="output-image-thumb"
                      onClick={() => openLightbox(att)}
                      title={t('card.outputs.zoomImageTitle', { filename: att.filename })}
                    >
                      <img src={att.url} alt={att.filename} loading="lazy" />
                      <span className="output-image-zoom" aria-hidden="true">
                        <ZoomIn size={13} />
                      </span>
                    </button>
                  ) : (
                    <span className="output-icon-box" aria-hidden="true">
                      {!att && !out.path && out.url ? (
                        <ExternalLink size={15} />
                      ) : !att && !out.path && out.branch ? (
                        <GitBranch size={15} />
                      ) : (
                        <FileText size={16} />
                      )}
                    </span>
                  )}
                  <div className="output-main">
                    <div className="output-title-row">
                      {canOpenPreview ? (
                        <button
                          type="button"
                          className="output-title-btn"
                          disabled={isLoading}
                          onClick={() => void openPreview(out)}
                          title={displayName}
                        >
                          {displayName}
                        </button>
                      ) : isImage && att ? (
                        <button
                          type="button"
                          className="output-title-btn"
                          onClick={() => openLightbox(att)}
                          title={displayName}
                        >
                          {displayName}
                        </button>
                      ) : att ? (
                        isLocalHostClient() ? (
                          <button
                            type="button"
                            className="output-title-btn"
                            disabled={isRevealing}
                            onClick={() => void handleRevealOutput(out)}
                            title={t('card.comments.revealFileTitle', { filename: att.filename })}
                          >
                            {displayName}
                          </button>
                        ) : (
                          <a href={att.url} download={att.filename} className="output-title-btn" title={displayName}>
                            {displayName}
                          </a>
                        )
                      ) : out.url ? (
                        <a href={out.url} target="_blank" rel="noreferrer" className="output-title-btn" title={out.url}>
                          {displayName}
                        </a>
                      ) : (
                        <strong className="output-title" title={displayName}>
                          {displayName}
                        </strong>
                      )}
                      <div className="output-inline-meta">
                        {att && <span className="output-size">{formatFileSize(att.sizeBytes)}</span>}
                        <span className="output-actor-pill">
                          <DriverGlyph variant={out.driver ?? 'human'} size={11} />
                          {out.actorName}
                        </span>
                        {showBranchChip && (
                          <span className="branch-chip">
                            <GitBranch size={11} /> {out.branch}
                          </span>
                        )}
                      </div>
                    </div>
                    {out.summary && (
                      <p className="output-summary" title={out.summary}>
                        {out.summary}
                      </p>
                    )}
                  </div>
                  <div className="output-actions">
                    {canOpenPreview && (
                      <button
                        type="button"
                        className="output-preview-btn"
                        disabled={isLoading}
                        onClick={() => void openPreview(out)}
                      >
                        {isLoading ? t('common.loading') : t('common.preview')}
                      </button>
                    )}
                    {isImage && att && (
                      <button type="button" className="output-preview-btn" onClick={() => openLightbox(att)}>
                        {t('card.outputs.view')}
                      </button>
                    )}
                    {att &&
                      !canPreviewAtt &&
                      !isImage &&
                      (isLocalHostClient() ? (
                        <button
                          type="button"
                          className="output-preview-btn"
                          disabled={isRevealing}
                          onClick={() => void handleRevealOutput(out)}
                          title={t('card.attachments.revealTooltip', { path: att.localPath })}
                        >
                          <FolderOpen size={12} />{' '}
                          {isRevealing ? t('card.attachments.opening') : t('card.attachments.revealShort')}
                        </button>
                      ) : (
                        <a href={att.url} download={att.filename} className="output-preview-btn">
                          <Download size={12} /> {t('common.download')}
                        </a>
                      ))}
                    {out.url && (
                      <a href={out.url} target="_blank" rel="noreferrer" className="output-preview-btn">
                        <ExternalLink size={12} /> {t('card.outputs.open')}
                      </a>
                    )}
                    {canReveal &&
                      (canOpenPreview || isImage) &&
                      (isLocalHostClient() ? (
                        <button
                          type="button"
                          className="output-icon-action has-tooltip tooltip-right"
                          data-tooltip={t('card.attachments.revealFull')}
                          disabled={isRevealing}
                          onClick={() => void handleRevealOutput(out)}
                          aria-label={t('card.comments.revealFileTitle', { filename: displayName })}
                        >
                          <FolderOpen size={14} />
                        </button>
                      ) : att ? (
                        <a
                          href={att.url}
                          download={att.filename}
                          className="output-icon-action has-tooltip tooltip-right"
                          data-tooltip={t('common.download')}
                          aria-label={t('common.download')}
                        >
                          <Download size={14} />
                        </a>
                      ) : null)}
                    <button
                      type="button"
                      className="output-icon-action danger has-tooltip tooltip-right"
                      data-tooltip={t('card.outputs.deleteTitle')}
                      disabled={deleting}
                      onClick={() => setConfirmDelete({ id: out.id, label: displayName })}
                      aria-label={t('card.outputs.deleteAria', { label: displayName })}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {preview && (
        <OutputPreviewModal
          key={preview.outputId}
          preview={preview}
          localPath={preview.localPath ?? matchedPreviewAtt?.localPath}
          onReveal={isLocalHostClient() && matchedPreviewOut ? () => revealOutputStrict(matchedPreviewOut) : undefined}
          onClose={() => setPreview(null)}
        />
      )}

      {outputLightbox &&
        createPortal(
          <div
            className="lightbox-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={t('card.outputs.viewImageAria', { filename: outputLightbox.filename })}
            onClick={closeLightbox}
          >
            <div className="lightbox-shell" onClick={e => e.stopPropagation()}>
              <div className="lightbox-bar">
                <div className="lightbox-meta">
                  <strong>{outputLightbox.filename}</strong>
                  <span className="lightbox-size">{formatFileSize(outputLightbox.sizeBytes)}</span>
                </div>
                <div className="lightbox-actions">
                  {isLocalHostClient() ? (
                    <button
                      type="button"
                      className="lightbox-btn"
                      disabled={revealingOutputId === outputLightbox.id}
                      onClick={() => void handleRevealOutputLightbox(outputLightbox)}
                    >
                      <FolderOpen size={13} />{' '}
                      {revealingOutputId === outputLightbox.id
                        ? t('card.attachments.opening')
                        : t('card.attachments.revealFull')}
                    </button>
                  ) : (
                    <a href={outputLightbox.url} download={outputLightbox.filename} className="lightbox-btn">
                      <Download size={13} /> {t('common.download')}
                    </a>
                  )}
                  <button
                    type="button"
                    className="lightbox-btn"
                    onClick={() => void copyOutputLightboxPath(outputLightbox)}
                  >
                    {copiedLightboxPath ? (
                      <>
                        <Check size={13} /> {t('card.attachments.copiedPath')}
                      </>
                    ) : (
                      <>
                        <Copy size={13} /> {t('card.attachments.copyPath')}
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="lightbox-btn icon"
                    aria-label={t('card.attachments.closeLightboxAria')}
                    onClick={closeLightbox}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
              {outputLightboxError && (
                <div className="lightbox-error" role="alert">
                  {outputLightboxError}
                </div>
              )}
              <div className="lightbox-stage">
                <img src={outputLightbox.url} alt={outputLightbox.filename} className="lightbox-img" />
              </div>
            </div>
          </div>,
          document.body,
        )}
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t('card.outputs.deleteTitle')}
        description={confirmDelete ? t('card.outputs.deleteConfirmDesc', { label: confirmDelete.label }) : ''}
        confirmLabel={t('card.outputs.deleteTitle')}
        tone="danger"
        pending={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmDelete(null)}
      />
    </>
  );
});
