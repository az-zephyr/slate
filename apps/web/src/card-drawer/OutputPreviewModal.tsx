import type { OutputPreview } from '@slate/contracts';
import { Check, Code2, Copy, Download, Eye, FileText, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MarkdownContent } from '../MarkdownContent';

function isMarkdownPreview(preview: OutputPreview): boolean {
  if (preview.mimeType === 'text/markdown') return true;
  return /\.(md|markdown)$/i.test(preview.filename ?? preview.path);
}

interface OutputPreviewModalProps {
  preview: OutputPreview;
  downloadUrl?: string;
  downloadName?: string;
  onClose: () => void;
}

export function OutputPreviewModal({ preview, downloadUrl, downloadName, onClose }: OutputPreviewModalProps) {
  const isMarkdown = isMarkdownPreview(preview);
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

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

  const displayName = preview.filename ?? preview.path;
  const showRenderedMarkdown = isMarkdown && !raw;

  return createPortal(
    <div className="output-preview-overlay" onClick={onClose}>
      <div
        className="output-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`预览 ${preview.label}`}
        onClick={e => e.stopPropagation()}
      >
        <header className="output-preview-head">
          <div className="output-preview-title">
            <span className="output-preview-icon" aria-hidden="true">
              <FileText size={16} />
            </span>
            <div className="output-preview-heading">
              <h3>{preview.label}</h3>
              <div className="output-preview-sub">
                <span className="output-preview-path" title={displayName}>
                  {displayName}
                </span>
                {preview.truncated && <span className="output-preview-badge">内容过长已截断</span>}
              </div>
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
            {downloadUrl && (
              <a href={downloadUrl} download={downloadName ?? displayName} className="btn ghost xs">
                <Download size={12} /> 下载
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
