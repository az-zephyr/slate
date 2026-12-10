import { Check, Code2, Copy, Eye, FileText, FolderOpen, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { MarkdownContent } from '../MarkdownContent';

export interface PreviewDocument {
  label: string;
  path: string;
  filename?: string;
  mimeType?: string;
  localPath?: string;
  content: string;
  truncated: boolean;
}

function isMarkdownPreview(preview: PreviewDocument): boolean {
  if (preview.mimeType === 'text/markdown') return true;
  return /\.(md|markdown)$/i.test(preview.filename ?? preview.path);
}

interface OutputPreviewModalProps {
  preview: PreviewDocument;
  localPath?: string;
  onReveal?: () => Promise<void>;
  onClose: () => void;
}

export function OutputPreviewModal({ preview, localPath, onReveal, onClose }: OutputPreviewModalProps) {
  const { t } = useI18n();
  const isMarkdown = isMarkdownPreview(preview);
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState('');
  const copyTimerRef = useRef<number | undefined>(undefined);
  const pathTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
      window.clearTimeout(pathTimerRef.current);
    },
    [],
  );

  const effectiveLocalPath = localPath ?? preview.localPath;

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(preview.content);
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore clipboard failure */
    }
  }

  async function copyLocalPath() {
    if (!effectiveLocalPath) return;
    try {
      await navigator.clipboard.writeText(effectiveLocalPath);
      setCopiedPath(true);
      window.clearTimeout(pathTimerRef.current);
      pathTimerRef.current = window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      /* ignore clipboard failure */
    }
  }

  async function handleReveal() {
    if (!onReveal || revealing) return;
    setRevealing(true);
    setRevealError('');
    try {
      await onReveal();
    } catch (err) {
      setRevealError(err instanceof Error ? err.message : t('card.attachments.revealFailed'));
    } finally {
      setRevealing(false);
    }
  }

  const displayName = preview.filename ?? preview.path;
  const title = displayName || preview.label;
  const showLegacyLabel = Boolean(preview.label && preview.label !== title);
  const showSub = showLegacyLabel || preview.truncated || Boolean(effectiveLocalPath);
  const showRenderedMarkdown = isMarkdown && !raw;

  return createPortal(
    <div className="output-preview-overlay" onClick={onClose}>
      <div
        className="output-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('preview.dialogAria', { title })}
        onClick={e => e.stopPropagation()}
      >
        <header className="output-preview-head">
          <div className="output-preview-title">
            <span className="output-preview-icon" aria-hidden="true">
              <FileText size={16} />
            </span>
            <div className="output-preview-heading">
              <h3 title={title}>{title}</h3>
              {showSub && (
                <div className="output-preview-sub">
                  {showLegacyLabel && (
                    <span className="output-preview-path" title={preview.label}>
                      {preview.label}
                    </span>
                  )}
                  {effectiveLocalPath && (
                    <button
                      type="button"
                      className="output-preview-path-btn"
                      title={t('preview.copyPathTitle', { path: effectiveLocalPath })}
                      onClick={() => void copyLocalPath()}
                    >
                      {copiedPath ? (
                        <>
                          <Check size={11} /> {t('card.attachments.copiedPath')}
                        </>
                      ) : (
                        <>
                          <Copy size={11} /> {t('card.attachments.copyPath')}
                        </>
                      )}
                    </button>
                  )}
                  {preview.truncated && <span className="output-preview-badge">{t('preview.truncatedBadge')}</span>}
                </div>
              )}
            </div>
          </div>

          <div className="output-preview-actions">
            {isMarkdown && (
              <div className="output-preview-switch" role="group" aria-label={t('preview.viewModeAria')}>
                <button
                  type="button"
                  className={`output-preview-switch-btn${!raw ? ' active' : ''}`}
                  aria-pressed={!raw}
                  onClick={() => setRaw(false)}
                >
                  <Eye size={12} /> {t('preview.rendered')}
                </button>
                <button
                  type="button"
                  className={`output-preview-switch-btn${raw ? ' active' : ''}`}
                  aria-pressed={raw}
                  onClick={() => setRaw(true)}
                >
                  <Code2 size={12} /> {t('preview.raw')}
                </button>
              </div>
            )}
            <button type="button" className="btn ghost xs" onClick={() => void copyContent()}>
              {copied ? (
                <>
                  <Check size={12} /> {t('common.copied')}
                </>
              ) : (
                <>
                  <Copy size={12} /> {t('common.copy')}
                </>
              )}
            </button>
            {onReveal && (
              <button
                type="button"
                className="btn ghost xs"
                disabled={revealing}
                onClick={() => void handleReveal()}
                title={
                  effectiveLocalPath
                    ? t('card.attachments.revealTooltip', { path: effectiveLocalPath })
                    : t('card.attachments.revealFull')
                }
              >
                <FolderOpen size={12} /> {revealing ? t('card.attachments.opening') : t('card.attachments.revealFull')}
              </button>
            )}
            <button
              type="button"
              className="icon-btn sm has-tooltip tooltip-right"
              data-tooltip={t('preview.closeTooltip')}
              aria-label={t('preview.closeAria')}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {revealError && (
          <div className="banner danger output-preview-error" role="alert">
            {revealError}
          </div>
        )}

        <div className={`output-preview-body${showRenderedMarkdown ? ' is-markdown' : ' is-code'}`}>
          {showRenderedMarkdown ? (
            <MarkdownContent content={preview.content} />
          ) : (
            <pre className="output-preview-code">{preview.content}</pre>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
