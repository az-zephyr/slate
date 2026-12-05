import { Check, Code2, Copy, Download, Eye, FileText, FolderOpen, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  exportUrl?: string;
  exportName?: string;
  onClose: () => void;
}

export function OutputPreviewModal({
  preview,
  localPath,
  onReveal,
  exportUrl,
  exportName,
  onClose,
}: OutputPreviewModalProps) {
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
      setRevealError(err instanceof Error ? err.message : '无法在访达中显示该文件');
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
        aria-label={`预览 ${title}`}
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
                      title={`点击复制本机路径：${effectiveLocalPath}`}
                      onClick={() => void copyLocalPath()}
                    >
                      {copiedPath ? (
                        <>
                          <Check size={11} /> 已复制路径
                        </>
                      ) : (
                        <>
                          <Copy size={11} /> 复制路径
                        </>
                      )}
                    </button>
                  )}
                  {preview.truncated && <span className="output-preview-badge">内容过长已截断</span>}
                </div>
              )}
            </div>
          </div>

          <div className="output-preview-actions">
            {isMarkdown && (
              <div className="output-preview-switch" role="group" aria-label="视图模式">
                <button
                  type="button"
                  className={`output-preview-switch-btn${!raw ? ' active' : ''}`}
                  aria-pressed={!raw}
                  onClick={() => setRaw(false)}
                >
                  <Eye size={12} /> 渲染
                </button>
                <button
                  type="button"
                  className={`output-preview-switch-btn${raw ? ' active' : ''}`}
                  aria-pressed={raw}
                  onClick={() => setRaw(true)}
                >
                  <Code2 size={12} /> 原文
                </button>
              </div>
            )}
            <button type="button" className="btn ghost xs" onClick={() => void copyContent()}>
              {copied ? (
                <>
                  <Check size={12} /> 已复制
                </>
              ) : (
                <>
                  <Copy size={12} /> 复制
                </>
              )}
            </button>
            {onReveal && (
              <button
                type="button"
                className="btn ghost xs"
                disabled={revealing}
                onClick={() => void handleReveal()}
                title={effectiveLocalPath ? `在访达中显示：${effectiveLocalPath}` : '在访达中显示'}
              >
                <FolderOpen size={12} /> {revealing ? '打开中…' : '在访达中显示'}
              </button>
            )}
            {exportUrl && (
              <a href={exportUrl} download={exportName ?? displayName} className="btn ghost xs">
                <Download size={12} /> 导出
              </a>
            )}
            <button
              type="button"
              className="icon-btn sm has-tooltip tooltip-right"
              data-tooltip="关闭预览 (Esc)"
              aria-label="关闭预览"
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
