import { Code2, Eye, Maximize2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n';
import type { ThemeMode } from './theme';

type MermaidModule = typeof import('mermaid')['default'];

let mermaidPromise: Promise<MermaidModule> | null = null;
let lastInitializedTheme: ThemeMode | null = null;
let renderSeq = 0;

const MERMAID_THEME_VARIABLES: Record<ThemeMode, Record<string, string>> = {
  light: {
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
  dark: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
    fontSize: '13px',
    primaryColor: '#2b3446',
    primaryTextColor: '#f4efe7',
    primaryBorderColor: '#6b93d6',
    lineColor: '#bcb5a9',
    secondaryColor: '#3a2b25',
    secondaryTextColor: '#f4efe7',
    secondaryBorderColor: '#ff7649',
    tertiaryColor: '#2e2d2a',
    tertiaryTextColor: '#f4efe7',
    tertiaryBorderColor: '#524e47',
    clusterBkg: '#292825',
    clusterBorder: '#524e47',
    edgeLabelBackground: '#292825',
    background: '#201f1d',
  },
};

function readDocumentTheme(): ThemeMode {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function loadMermaid(theme: ThemeMode): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then(mod => mod.default)
      .catch(err => {
        mermaidPromise = null;
        throw err;
      });
  }
  return mermaidPromise.then(api => {
    if (lastInitializedTheme !== theme) {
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
        themeVariables: MERMAID_THEME_VARIABLES[theme],
      });
      lastInitializedTheme = theme;
    }
    return api;
  });
}

function sanitizeSvgTree(svg: SVGSVGElement) {
  for (const script of svg.querySelectorAll('script')) {
    script.remove();
  }
  for (const el of svg.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === 'href' || name === 'xlink:href' || name === 'src') &&
        /^\s*(?:javascript|vbscript):/i.test(attr.value)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

function parseMermaidSvg(svgMarkup: string): SVGSVGElement | null {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const xmlRoot = xmlDoc.documentElement;
  if (xmlRoot?.tagName.toLowerCase() === 'svg' && !xmlDoc.querySelector('parsererror')) {
    const svg = xmlRoot as unknown as SVGSVGElement;
    sanitizeSvgTree(svg);
    return svg;
  }

  // Mermaid v12 serializes HTML inside `<foreignObject>` with HTML5 void tags
  // (e.g. `<br>`), which strict `image/svg+xml` parsing rejects. Fall back to
  // the inert HTML5 parser, which natively handles both SVG and HTML namespaces.
  const htmlDoc = parser.parseFromString(svgMarkup, 'text/html');
  const htmlSvg = htmlDoc.body.querySelector('svg');
  if (!htmlSvg) return null;
  sanitizeSvgTree(htmlSvg);
  return htmlSvg;
}

function mountSvgSafely(container: HTMLElement | null, svgMarkup: string): boolean {
  if (!container) return false;
  const root = parseMermaidSvg(svgMarkup);
  if (!root) {
    container.replaceChildren();
    return false;
  }
  container.replaceChildren(document.importNode(root, true));
  return true;
}

interface MermaidBlockProps {
  code: string;
}

export function MermaidBlock({ code }: MermaidBlockProps) {
  const { t } = useI18n();
  const [theme, setTheme] = useState<ThemeMode>(readDocumentTheme);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  const inlineStageRef = useRef<HTMLDivElement>(null);
  const zoomStageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(readDocumentTheme());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setSvg('');

    void (async () => {
      try {
        const mermaid = await loadMermaid(theme);
        if (cancelled) return;
        renderSeq += 1;
        const { svg: rendered } = await mermaid.render(`slate-mermaid-${renderSeq}`, code);
        if (cancelled) return;
        if (!parseMermaidSvg(rendered)) {
          throw new Error(t('mermaid.renderFailed'));
        }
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
  }, [code, theme, t]);

  useEffect(() => {
    if (!loading && !showSource && svg) {
      mountSvgSafely(inlineStageRef.current, svg);
    }
  }, [svg, showSource, loading]);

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
