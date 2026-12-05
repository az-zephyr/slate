import type { CardAttachment, CardOutput, OutputPreview } from '@slate/contracts';
import { Download, ExternalLink, FileText, GitBranch, X, ZoomIn } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { formatFileSize } from '../attachments-utils';
import { DriverGlyph } from '../BrandMarks';
import { OutputPreviewModal } from './OutputPreviewModal';

const TEXT_PREVIEW_EXT_RE =
  /\.(md|markdown|txt|log|json|csv|ya?ml|xml|html?|svg|tsx?|jsx?|mjs|cjs|css|sql|sh|py|go|rs|toml)$/i;

function isTextPreviewableAttachment(att: CardAttachment): boolean {
  if (att.kind === 'image') return false;
  if (
    att.mimeType.startsWith('text/') ||
    att.mimeType === 'application/json' ||
    att.mimeType === 'application/xml' ||
    att.mimeType === 'application/yaml' ||
    att.mimeType === 'image/svg+xml'
  ) {
    return true;
  }
  return TEXT_PREVIEW_EXT_RE.test(att.filename);
}

export interface CardOutputsHandle {
  dismissLightbox: () => boolean;
  dismissPreview: () => boolean;
}

interface CardOutputsSectionProps {
  cardId: string;
  outputs: CardOutput[];
  onError: (message: string) => void;
}

export const CardOutputsSection = forwardRef<CardOutputsHandle, CardOutputsSectionProps>(function CardOutputsSection(
  { cardId, outputs, onError },
  ref,
) {
  const [preview, setPreview] = useState<OutputPreview | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [outputLightbox, setOutputLightbox] = useState<CardAttachment | null>(null);

  const mountedRef = useRef(true);
  const previewSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSeqRef.current += 1;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      dismissLightbox() {
        if (!outputLightbox) return false;
        setOutputLightbox(null);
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
      onError(err instanceof Error ? err.message : '无法预览文件');
    } finally {
      if (mountedRef.current && seq === previewSeqRef.current) {
        setPreviewLoadingId(null);
      }
    }
  }

  const matchedPreviewAttachment = preview ? outputs.find(o => o.id === preview.outputId)?.attachment : undefined;

  return (
    <section className="clean-section compact-block">
      <div className="section-row">
        <h3>产出 ({outputs.length})</h3>
      </div>
      {outputs.length === 0 ? (
        <p className="muted xs">Agent 生成的交付报告、文件、截图或分支会显示在这里。</p>
      ) : (
        <div className="outputs-list">
          {outputs.map(out => {
            const att = out.attachment;
            const canPreviewAtt = Boolean(att && isTextPreviewableAttachment(att));
            return (
              <div key={out.id} className="output-card">
                <div className="output-head">
                  <strong>{out.label}</strong>
                  <span className="driver-badge xs">
                    <DriverGlyph variant={out.driver ?? 'human'} size={11} />
                    {out.actorName}
                  </span>
                </div>
                {out.summary && <p className="output-summary">{out.summary}</p>}
                {att?.kind === 'image' && (
                  <button
                    type="button"
                    className="output-image-thumb"
                    onClick={() => setOutputLightbox(att)}
                    title={`点击放大查看 ${att.filename}`}
                  >
                    <img src={att.url} alt={att.filename} loading="lazy" />
                    <span className="output-image-zoom" aria-hidden="true">
                      <ZoomIn size={14} />
                    </span>
                  </button>
                )}
                <div className="output-links">
                  {out.branch && (
                    <span className="branch-chip">
                      <GitBranch size={11} /> {out.branch}
                    </span>
                  )}
                  {att && canPreviewAtt && (
                    <button
                      type="button"
                      className="text-link xs"
                      disabled={previewLoadingId === out.id}
                      onClick={() => void openPreview(out)}
                    >
                      <FileText size={12} />{' '}
                      {previewLoadingId === out.id
                        ? '加载中…'
                        : `预览：${att.filename} (${formatFileSize(att.sizeBytes)})`}
                    </button>
                  )}
                  {att && (
                    <a
                      href={`${att.url}?download=1`}
                      download={att.filename}
                      className="text-link xs"
                      title={`下载 ${att.filename}`}
                    >
                      <Download size={12} /> 下载
                      {att.kind === 'image' || !canPreviewAtt
                        ? `：${att.filename} (${formatFileSize(att.sizeBytes)})`
                        : ''}
                    </a>
                  )}
                  {!att && out.path && (
                    <button
                      type="button"
                      className="text-link xs"
                      disabled={previewLoadingId === out.id}
                      onClick={() => void openPreview(out)}
                    >
                      <FileText size={12} /> {previewLoadingId === out.id ? '加载中…' : `预览：${out.path}`}
                    </button>
                  )}
                  {out.url && (
                    <a href={out.url} target="_blank" rel="noreferrer" className="text-link xs">
                      <ExternalLink size={12} /> 打开链接
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {preview && (
        <OutputPreviewModal
          key={preview.outputId}
          preview={preview}
          downloadUrl={matchedPreviewAttachment ? `${matchedPreviewAttachment.url}?download=1` : undefined}
          downloadName={matchedPreviewAttachment?.filename}
          onClose={() => setPreview(null)}
        />
      )}

      {outputLightbox &&
        createPortal(
          <div
            className="lightbox-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`查看图片 ${outputLightbox.filename}`}
            onClick={() => setOutputLightbox(null)}
          >
            <div className="lightbox-shell" onClick={e => e.stopPropagation()}>
              <div className="lightbox-bar">
                <div className="lightbox-meta">
                  <strong>{outputLightbox.filename}</strong>
                  <span className="lightbox-size">{formatFileSize(outputLightbox.sizeBytes)}</span>
                </div>
                <div className="lightbox-actions">
                  <a
                    href={`${outputLightbox.url}?download=1`}
                    download={outputLightbox.filename}
                    className="lightbox-btn"
                  >
                    <Download size={13} /> 下载
                  </a>
                  <button
                    type="button"
                    className="lightbox-btn icon"
                    aria-label="关闭大图预览"
                    onClick={() => setOutputLightbox(null)}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
              <div className="lightbox-stage">
                <img src={outputLightbox.url} alt={outputLightbox.filename} className="lightbox-img" />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
});
