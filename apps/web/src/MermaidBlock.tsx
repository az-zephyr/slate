import { Code2, Eye, Maximize2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n';

type MermaidModule = typeof import('mermaid')['default'];

let mermaidPromise: Promise<MermaidModule> | null = null;
let renderSeq = 0;

function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then(mod => {
        const api = mod.default;
        api.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          theme: 'base',
          flowchart: {
            htmlLabels: false,
            useMaxWidth: true,
            curve: 'basis',
          },
          themeVariables: {
            fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
            fontSize: '13px',
            primaryColor: '#eff6ff',
            primaryTextColor: '#172554',
            primaryBorderColor: '#93c5fd',
            lineColor: '#697596',
            secondaryColor: '#fff1eb',
            secondaryTextColor: '#172554',
            secondaryBorderColor: '#ffd8c7',
            tertiaryColor: '#fcf8ef',
            tertiaryTextColor: '#172554',
            tertiaryBorderColor: '#dfd3bc',
            clusterBkg: '#fcf8ef',
            clusterBorder: '#dfd3bc',
            edgeLabelBackground: '#ffffff',
            background: '#ffffff',
          },
        });
        return api;
      })
      .catch(err => {
        mermaidPromise = null;
        throw err;
      });
  }
  return mermaidPromise;
}

function mountSvgSafely(container: HTMLElement | null, svgMarkup: string) {
  if (!container) return;
  const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root?.tagName.toLowerCase() !== 'svg' || parsed.querySelector('parsererror')) {
    container.replaceChildren();
    return;
  }
  container.replaceChildren(document.importNode(root, true));
}

interface MermaidBlockProps {
  code: string;
}

export function MermaidBlock({ code }: MermaidBlockProps) {
  const { t } = useI18n();
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const inlineStageRef = useRef<HTMLDivElement>(null);
  const zoomStageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setSvg('');

    void (async () => {
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        renderSeq += 1;
        const { svg: rendered } = await mermaid.render(`slate-mermaid-${renderSeq}`, code);
        if (cancelled) return;
        setSvg(rendered);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : t('mermaid.renderFailed'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, t]);

  useEffect(() => {
    if (!showSource && svg) {
      mountSvgSafely(inlineStageRef.current, svg);
    }
  }, [svg, showSource]);

  useEffect(() => {
    if (zoomed && svg) {
      mountSvgSafely(zoomStageRef.current, svg);
    }
  }, [zoomed, svg]);

  useEffect(() => {
    if (!zoomed) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setZoomed(false);
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [zoomed]);

  return (
    <div className="mermaid-card" onClick={e => e.stopPropagation()}>
      <div className="mermaid-bar">
        <span className="mermaid-label">Mermaid</span>
        <div className="mermaid-actions">
          {svg && !showSource && (
            <button
              type="button"
              className="btn ghost xs"
              onClick={() => setZoomed(true)}
              aria-label={t('mermaid.zoomAria')}
            >
              <Maximize2 size={12} /> {t('mermaid.zoom')}
            </button>
          )}
          {svg && (
            <button
              type="button"
              className="btn ghost xs"
              onClick={() => setShowSource(v => !v)}
              aria-label={showSource ? t('mermaid.viewDiagramAria') : t('mermaid.viewSourceAria')}
            >
              {showSource ? (
                <>
                  <Eye size={12} /> {t('mermaid.diagram')}
                </>
              ) : (
                <>
                  <Code2 size={12} /> {t('mermaid.source')}
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="mermaid-loading" role="status">
          {t('mermaid.rendering')}
        </div>
      ) : error ? (
        <div className="mermaid-fallback">
          <p className="mermaid-fallback-hint">{t('mermaid.fallbackHint')}</p>
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      ) : showSource ? (
        <pre className="mermaid-source">
          <code>{code}</code>
        </pre>
      ) : (
        <div ref={inlineStageRef} className="mermaid-stage" />
      )}

      {zoomed &&
        svg &&
        createPortal(
          <div
            className="lightbox-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={t('mermaid.lightboxAria')}
            onClick={e => {
              e.stopPropagation();
              setZoomed(false);
            }}
          >
            <div className="lightbox-shell mermaid-lightbox-shell" onClick={e => e.stopPropagation()}>
              <div className="lightbox-bar">
                <div className="lightbox-meta">
                  <strong>{t('mermaid.lightboxTitle')}</strong>
                </div>
                <div className="lightbox-actions">
                  <button
                    type="button"
                    className="lightbox-btn icon"
                    aria-label={t('mermaid.closePreviewAria')}
                    onClick={() => setZoomed(false)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
              <div className="mermaid-lightbox-stage">
                <div ref={zoomStageRef} className="mermaid-stage zoomed" />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
