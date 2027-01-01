import { useEffect, useMemo, useState } from 'react';
import { Maximize } from 'lucide-react';
import { formatLocalizedBytes, useI18n } from '../i18n';
import { loadSvgTools, type SvgTools } from '../svgDiagram';
import {
  VectorLightboxShell,
  ZOOM_STEP,
  downloadSvgMarkup,
  useLightboxCopyFeedback,
  usePanZoomViewport,
  type VectorLightboxBackdrop,
} from './VectorLightbox';

type SizeMode = 'fit' | 'actual';

const STAGE_INSET = { x: 32, y: 32 };
const BACKDROPS: readonly VectorLightboxBackdrop[] = ['light', 'dark', 'checker'];

function svgDownloadName(title: string | undefined): string {
  const cleaned = (title ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned) return 'image.svg';
  return /\.svg$/i.test(cleaned) ? cleaned : `${cleaned}.svg`;
}

export function SvgOriginalLightbox({
  source,
  title,
  initialTools,
  onClose,
}: {
  source: string;
  title?: string;
  initialTools: SvgTools | null;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [tools, setTools] = useState<SvgTools | null>(initialTools);
  const [loadFailed, setLoadFailed] = useState(false);
  const [backdrop, setBackdrop] = useState<VectorLightboxBackdrop>('light');
  const [mode, setMode] = useState<SizeMode>('fit');
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    if (initialTools && !tools) {
      setTools(initialTools);
      return;
    }
    if (tools) return;
    let alive = true;
    void loadSvgTools().then(
      (resolved) => {
        if (alive) setTools(resolved);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [initialTools, tools]);

  const srcState = useMemo<{ url: string | null; invalid: boolean }>(() => {
    if (!tools) return { url: null, invalid: false };
    try {
      return { url: tools.svgDataUrl(source), invalid: false };
    } catch {
      return { url: null, invalid: true };
    }
  }, [tools, source]);
  const src = srcState.url;
  const failed = loadFailed || imgFailed || srcState.invalid;
  const canPan = Boolean(src) && !failed;
  const info = useMemo(() => (tools ? tools.svgSourceInfo(source) : null), [tools, source]);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(() =>
    info?.width && info?.height ? { width: info.width, height: info.height } : null,
  );
  const { copied, copyText } = useLightboxCopyFeedback();
  const { viewport, stageRef, stageSize, dragging, wheeling, resetViewport, zoomBy, stageHandlers } =
    usePanZoomViewport({ stageEnabled: true, canPan });

  useEffect(() => {
    setNatural(info?.width && info?.height ? { width: info.width, height: info.height } : null);
    setImgFailed(false);
    setMode('fit');
    resetViewport();
  }, [source, info?.width, info?.height, resetViewport]);

  const showMode = (next: SizeMode) => {
    setMode(next);
    resetViewport();
  };

  const handleDownload = () => {
    if (!src) return;
    const comma = src.indexOf(',');
    const standalone = comma >= 0 ? decodeURIComponent(src.slice(comma + 1)) : source;
    downloadSvgMarkup(standalone, svgDownloadName(title));
  };

  const hasStage = stageSize.width > STAGE_INSET.x && stageSize.height > STAGE_INSET.y;
  const baseRatio =
    mode === 'actual' || !natural || !hasStage
      ? 1
      : Math.min(
          (stageSize.width - STAGE_INSET.x) / natural.width,
          (stageSize.height - STAGE_INSET.y) / natural.height,
        );
  const base =
    natural && (mode === 'actual' || hasStage)
      ? { width: natural.width * baseRatio, height: natural.height * baseRatio }
      : null;

  const dimensions = natural ? `${natural.width} × ${natural.height}` : null;
  const byteLabel = info ? formatLocalizedBytes(info.bytes, locale) : null;
  const detail = [dimensions, byteLabel].filter(Boolean).join(' · ');
  const displayTitle = title || 'SVG';

  return (
    <VectorLightboxShell
      lightboxAttr="data-svg-original-lightbox"
      title={displayTitle}
      detail={detail}
      copied={copied}
      onCopy={() => copyText(source)}
      downloadDisabled={!canPan}
      onDownload={handleDownload}
      onClose={onClose}
      backdrops={BACKDROPS}
      backdrop={backdrop}
      onBackdropChange={setBackdrop}
      modeControls={
        <>
          <button
            type="button"
            className="nara-svg-lightbox-mode"
            aria-pressed={mode === 'fit'}
            aria-label={t('svgBlock.fit')}
            title={t('svgBlock.fit')}
            onClick={() => showMode('fit')}
          >
            <Maximize size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="nara-svg-lightbox-mode is-text"
            aria-pressed={mode === 'actual'}
            aria-label={t('svgBlock.actualSize')}
            title={t('svgBlock.actualSize')}
            onClick={() => showMode('actual')}
          >
            {t('svgBlock.actualSize')}
          </button>
        </>
      }
      zoomPercent={Math.round(baseRatio * viewport.scale * 100)}
      onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
      onZoomIn={() => zoomBy(ZOOM_STEP)}
    >
      <div
        ref={stageRef}
        data-svg-original-stage
        data-backdrop={backdrop}
        role={canPan ? 'region' : undefined}
        aria-label={canPan ? displayTitle : undefined}
        tabIndex={canPan ? 0 : undefined}
        className={`nara-svg-lightbox-stage ${dragging ? 'is-dragging' : ''}`}
        {...stageHandlers}
      >
        {failed ? (
          <div className="nara-svg-lightbox-status">{t('svgBlock.unsupported')}</div>
        ) : !src ? (
          <span className="nara-svg-loading-dot" aria-hidden="true" />
        ) : (
          <img
            src={src}
            alt={title ?? ''}
            draggable={false}
            className={`nara-svg-lightbox-img ${dragging || wheeling ? 'is-moving' : ''}`}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (!natural && img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNatural({ width: img.naturalWidth, height: img.naturalHeight });
              }
            }}
            onError={() => setImgFailed(true)}
            style={{
              width: base ? `${base.width}px` : undefined,
              height: base ? `${base.height}px` : undefined,
              maxWidth: base ? 'none' : '100%',
              maxHeight: base ? 'none' : '100%',
              transform: `translate(${viewport.tx}px, ${viewport.ty}px) scale(${viewport.scale})`,
            }}
          />
        )}
      </div>
    </VectorLightboxShell>
  );
}
