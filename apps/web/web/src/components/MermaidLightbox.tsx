import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Code2, Eye, Maximize } from 'lucide-react';
import { useI18n } from '../i18n';
import { DRAWN_SURFACE_ATTR, inlineFlowchartColors, mermaidNaturalWidth, useDarkTheme } from '../mermaidDiagram';
import {
  VectorLightboxShell,
  ZOOM_STEP,
  downloadSvgMarkup,
  useLightboxCopyFeedback,
  usePanZoomViewport,
} from './VectorLightbox';

type Backdrop = 'light' | 'dark';

const STAGE_INSET = 48;
const MAX_INITIAL_FIT_SCALE = 2;

const BACKDROPS: readonly Backdrop[] = ['light', 'dark'];
const BACKDROP_TOKENS: Readonly<Record<Backdrop, Readonly<Record<string, string>>>> = {
  light: {
    '--nara-elevated': '#fffffc',
    '--nara-fg': '#1f1f1e',
    '--nara-fg-secondary': '#454543',
    '--nara-border': 'rgba(0, 0, 0, 0.1)',
    '--nara-blue': '#1d59b9',
  },
  dark: {
    '--nara-elevated': '#181818',
    '--nara-fg': '#dcdcdc',
    '--nara-fg-secondary': '#b8b8b8',
    '--nara-border': 'rgba(255, 255, 255, 0.11)',
    '--nara-blue': '#86b6f7',
  },
};

function parseMermaidSvgSize(svg: string): { width: number; height: number } | null {
  const openTag = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const vbMatch = /\bviewBox=["']\s*-?[\d.]+[\s,]+-?[\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(openTag);
  if (vbMatch) {
    const width = Number(vbMatch[1]);
    const height = Number(vbMatch[2]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }
  const wAttr = /\bwidth=["']([\d.]+)(?:px)?["']/i.exec(openTag)?.[1];
  const hAttr = /\bheight=["']([\d.]+)(?:px)?["']/i.exec(openTag)?.[1];
  const width = wAttr ? Number(wAttr) : mermaidNaturalWidth(svg) ?? Number.NaN;
  const height = hAttr ? Number(hAttr) : Number.NaN;
  if (Number.isFinite(width) && width > 0) {
    return { width, height: Number.isFinite(height) && height > 0 ? height : Math.round(width * 0.6) };
  }
  return null;
}

function scopeMermaidSvgIds(svg: string, suffix: string): string {
  const rootId = /^<svg\b[^>]*\bid=["']([^"']+)["']/i.exec(svg)?.[1];
  if (!rootId) return svg;
  return svg.split(rootId).join(`${rootId}-${suffix}`);
}

function addDrawnSurface(svg: SVGSVGElement): void {
  const drawn = svg.getAttribute(DRAWN_SURFACE_ATTR);
  svg.removeAttribute(DRAWN_SURFACE_ATTR);
  if (drawn !== 'light' && drawn !== 'dark') return;
  if (svg.style.background || svg.style.backgroundColor || svg.style.backgroundImage) return;
  const [x, y, width, height] = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/);
  if (!(Number(width) > 0 && Number(height) > 0)) return;
  const tokens = BACKDROP_TOKENS[drawn];
  const surface = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  for (const [name, value] of Object.entries({ x, y, width, height, fill: tokens['--nara-elevated'] })) {
    surface.setAttribute(name, value!);
  }
  svg.prepend(surface);
  svg.style.color = tokens['--nara-fg']!;
}

function serializeStandaloneSvg(
  svgMarkup: string,
  liveContainer: HTMLElement | null,
  fallbackTokens?: Readonly<Record<string, string>>,
): string {
  let svgEl: SVGSVGElement | null = null;
  let liveSvg: SVGSVGElement | null = null;
  if (liveContainer) {
    liveSvg = liveContainer.querySelector('svg');
    if (liveSvg) svgEl = liveSvg.cloneNode(true) as SVGSVGElement;
  }
  if (!svgEl && typeof document !== 'undefined') {
    const tmp = document.createElement('div');
    tmp.innerHTML = svgMarkup;
    const parsedSvg = tmp.querySelector('svg');
    if (parsedSvg) svgEl = parsedSvg.cloneNode(true) as SVGSVGElement;
  }
  if (!svgEl || typeof XMLSerializer === 'undefined') return svgMarkup;
  addDrawnSurface(svgEl);
  inlineFlowchartColors(svgEl, liveSvg, fallbackTokens);
  if (!svgEl.style.fontFamily || svgEl.style.fontFamily === 'inherit') {
    const embeddedRootFont = svgEl
      .querySelector('style')
      ?.textContent?.match(/font-family\s*:\s*([^;}\n]+)/i)?.[1]
      ?.trim();
    const inheritsFont = !embeddedRootFont || embeddedRootFont === 'inherit';
    if (liveSvg || inheritsFont) {
      const fontSource = liveSvg ?? (typeof document !== 'undefined' ? document.body : null);
      const fontFamily = fontSource ? getComputedStyle(fontSource).fontFamily.trim() : '';
      if (fontFamily && fontFamily !== 'inherit') {
        svgEl.style.fontFamily = fontFamily;
      }
    }
  }
  const nodes: Element[] = [svgEl, ...Array.from(svgEl.querySelectorAll('*'))];
  for (const node of nodes) {
    if (node.namespaceURI && node.getAttribute('xmlns') === node.namespaceURI) {
      node.removeAttribute('xmlns');
    }
  }
  if (!svgEl.namespaceURI && !svgEl.getAttribute('xmlns')) {
    svgEl.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns', 'http://www.w3.org/2000/svg');
  }
  return new XMLSerializer().serializeToString(svgEl);
}

export function MermaidLightbox({
  svg,
  source,
  onClose,
}: {
  svg: string;
  source?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dark = useDarkTheme();
  const scopeSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [backdrop, setBackdrop] = useState<Backdrop>(() => (dark ? 'dark' : 'light'));
  const [showSource, setShowSource] = useState(false);
  const svgWrapRef = useRef<HTMLDivElement | null>(null);
  const { copied, copyText } = useLightboxCopyFeedback();
  const { viewport, stageRef, stageSize, dragging, wheeling, resetViewport, zoomBy, stageHandlers } =
    usePanZoomViewport({ stageEnabled: !showSource, canPan: true });

  const scopedSvg = useMemo(() => scopeMermaidSvgIds(svg, `lb${scopeSuffix}`), [svg, scopeSuffix]);
  const naturalSize = useMemo(() => parseMermaidSvgSize(svg), [svg]);

  useEffect(() => {
    resetViewport();
  }, [svg, resetViewport]);

  const handleDownload = () => {
    const standalone = serializeStandaloneSvg(svg, svgWrapRef.current, BACKDROP_TOKENS[backdrop]);
    downloadSvgMarkup(standalone, 'diagram.svg');
  };

  const toggleSourceLabel = showSource ? t('filePreview.viewRendered') : t('filePreview.viewSource');

  const fittedStyle = useMemo(() => {
    const transform = `translate(${viewport.tx}px, ${viewport.ty}px) scale(${viewport.scale})`;
    if (!naturalSize) {
      return { width: 'min(760px, calc(100% - 48px))', height: 'min(520px, calc(100% - 48px))', transform };
    }
    const availW = stageSize.width - STAGE_INSET;
    const availH = stageSize.height - STAGE_INSET;
    if (availW > 0 && availH > 0) {
      const fitScale = Math.min(availW / naturalSize.width, availH / naturalSize.height, MAX_INITIAL_FIT_SCALE);
      return {
        width: `${Math.max(1, Math.round(naturalSize.width * fitScale))}px`,
        height: `${Math.max(1, Math.round(naturalSize.height * fitScale))}px`,
        transform,
      };
    }
    return {
      width: `${Math.round(naturalSize.width)}px`,
      height: `${Math.round(naturalSize.height)}px`,
      transform,
    };
  }, [naturalSize, stageSize.width, stageSize.height, viewport.tx, viewport.ty, viewport.scale]);

  return (
    <VectorLightboxShell
      lightboxAttr="data-mermaid-lightbox"
      title="Mermaid"
      extraHeaderActions={
        source ? (
          <button
            type="button"
            className="nara-svg-lightbox-btn"
            onClick={() => setShowSource((v) => !v)}
            title={toggleSourceLabel}
            aria-label={toggleSourceLabel}
            aria-pressed={showSource}
          >
            {showSource ? <Eye size={15} aria-hidden="true" /> : <Code2 size={15} aria-hidden="true" />}
          </button>
        ) : undefined
      }
      copied={copied}
      onCopy={() => copyText(source ?? svg)}
      onDownload={handleDownload}
      onClose={onClose}
      showToolbar={!showSource}
      backdrops={BACKDROPS}
      backdrop={backdrop}
      onBackdropChange={setBackdrop}
      modeControls={
        <button
          type="button"
          className="nara-svg-lightbox-mode"
          aria-label={t('svgBlock.fit')}
          title={t('svgBlock.fit')}
          onClick={resetViewport}
        >
          <Maximize size={13} aria-hidden="true" />
        </button>
      }
      zoomPercent={Math.round(viewport.scale * 100)}
      onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
      onZoomIn={() => zoomBy(ZOOM_STEP)}
    >
      {showSource ? (
        <div className="nara-mermaid-lightbox-source" tabIndex={0}>
          <pre>
            <code>{source ?? svg}</code>
          </pre>
        </div>
      ) : (
        <div
          ref={stageRef}
          data-mermaid-lightbox-stage
          data-backdrop={backdrop}
          role="region"
          aria-label="Mermaid"
          tabIndex={0}
          className={`nara-svg-lightbox-stage ${dragging ? 'is-dragging' : ''}`}
          {...stageHandlers}
        >
          <div
            ref={svgWrapRef}
            className={`nara-mermaid-lightbox-svg ${dragging || wheeling ? 'is-moving' : ''}`}
            style={fittedStyle}
            dangerouslySetInnerHTML={{ __html: scopedSvg }}
          />
        </div>
      )}
    </VectorLightboxShell>
  );
}
