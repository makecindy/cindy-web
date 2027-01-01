import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Minus, Plus, X } from 'lucide-react';
import { downloadResolvedUrl } from '../desktopMedia';
import { useI18n, type MessageKey } from '../i18n';
import { useModalFocusScope } from './useModalFocusScope';

export type VectorLightboxBackdrop = 'light' | 'dark' | 'checker';

export interface VectorLightboxViewport {
  scale: number;
  tx: number;
  ty: number;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 8;
export const ZOOM_STEP = 1.2;
const WHEEL_SENSITIVITY = 0.01;
const WHEEL_DELTA_CLAMP = 40;
const WHEEL_IDLE_MS = 120;
const KEYBOARD_PAN_STEP = 48;
const KEYBOARD_PAN_FAST_STEP = 160;
const COPY_FEEDBACK_MS = 1600;
export const INITIAL_VIEWPORT: VectorLightboxViewport = { scale: 1, tx: 0, ty: 0 };

const BACKDROP_KEYS: Readonly<Record<VectorLightboxBackdrop, MessageKey>> = {
  light: 'svgBlock.backgroundLight',
  dark: 'svgBlock.backgroundDark',
  checker: 'svgBlock.backgroundChecker',
};

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * 800;
  return delta;
}

function zoomAtPoint(
  viewport: VectorLightboxViewport,
  cx: number,
  cy: number,
  factor: number,
): VectorLightboxViewport {
  const nextScale = clampScale(viewport.scale * factor);
  if (nextScale === viewport.scale) return viewport;
  const ratio = nextScale / viewport.scale;
  return {
    scale: nextScale,
    tx: cx - (cx - viewport.tx) * ratio,
    ty: cy - (cy - viewport.ty) * ratio,
  };
}

export function downloadSvgMarkup(svgMarkup: string, filename: string): void {
  const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  void downloadResolvedUrl(url, filename, { mimeType: 'image/svg+xml' })
    .catch(() => {})
    .finally(() => {
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    });
}

export function useLightboxCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const copyText = useCallback((text: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, COPY_FEEDBACK_MS);
      })
      .catch(() => {});
  }, []);

  return { copied, copyText };
}

export function usePanZoomViewport({
  stageEnabled,
  canPan,
}: {
  stageEnabled: boolean;
  canPan: boolean;
}) {
  const [viewport, setViewport] = useState<VectorLightboxViewport>(INITIAL_VIEWPORT);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const [wheeling, setWheeling] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<VectorLightboxViewport>(INITIAL_VIEWPORT);
  const dragRef = useRef<{ pointerId: number; x: number; y: number; tx: number; ty: number } | null>(
    null,
  );
  const wheelTimerRef = useRef<number | null>(null);

  const applyViewport = useCallback((next: VectorLightboxViewport) => {
    viewportRef.current = next;
    setViewport(next);
  }, []);

  const resetViewport = useCallback(() => {
    applyViewport(INITIAL_VIEWPORT);
  }, [applyViewport]);

  const zoomBy = useCallback(
    (factor: number) => {
      const current = viewportRef.current;
      const scale = clampScale(current.scale * factor);
      if (scale !== current.scale) applyViewport({ ...current, scale });
    },
    [applyViewport],
  );

  useEffect(
    () => () => {
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !stageEnabled) return;
    const measure = () => setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stageEnabled]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !stageEnabled) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      event.preventDefault();
      const current = viewportRef.current;
      setWheeling(true);
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => {
        setWheeling(false);
        wheelTimerRef.current = null;
      }, WHEEL_IDLE_MS);
      if (event.ctrlKey || event.metaKey) {
        const rect = stage.getBoundingClientRect();
        const deltaY = Math.min(
          WHEEL_DELTA_CLAMP,
          Math.max(-WHEEL_DELTA_CLAMP, normalizeWheelDelta(event.deltaY, event.deltaMode)),
        );
        const factor = Math.exp(-deltaY * WHEEL_SENSITIVITY);
        const next = zoomAtPoint(
          current,
          event.clientX - rect.left - rect.width / 2,
          event.clientY - rect.top - rect.height / 2,
          factor,
        );
        if (next !== current) applyViewport(next);
        return;
      }
      if (event.deltaX === 0 && event.deltaY === 0) return;
      applyViewport({
        ...current,
        tx: current.tx - normalizeWheelDelta(event.deltaX, event.deltaMode),
        ty: current.ty - normalizeWheelDelta(event.deltaY, event.deltaMode),
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [applyViewport, stageEnabled]);

  const endDrag = (pointerId: number, element: HTMLDivElement) => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (element.hasPointerCapture?.(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  };

  const stageHandlers = {
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (
        !canPan ||
        event.target !== event.currentTarget ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.nativeEvent.isComposing
      ) {
        return;
      }
      const step = event.shiftKey ? KEYBOARD_PAN_FAST_STEP : KEYBOARD_PAN_STEP;
      const current = viewportRef.current;
      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          applyViewport({ ...current, tx: current.tx + step });
          return;
        case 'ArrowRight':
          event.preventDefault();
          applyViewport({ ...current, tx: current.tx - step });
          return;
        case 'ArrowUp':
          event.preventDefault();
          applyViewport({ ...current, ty: current.ty + step });
          return;
        case 'ArrowDown':
          event.preventDefault();
          applyViewport({ ...current, ty: current.ty - step });
          return;
        default:
          return;
      }
    },
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !canPan) return;
      event.preventDefault();
      const current = viewportRef.current;
      dragRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        tx: current.tx,
        ty: current.ty,
      };
      setDragging(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      applyViewport({
        scale: viewportRef.current.scale,
        tx: drag.tx + event.clientX - drag.x,
        ty: drag.ty + event.clientY - drag.y,
      });
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) =>
      endDrag(event.pointerId, event.currentTarget),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) =>
      endDrag(event.pointerId, event.currentTarget),
    onDoubleClick: resetViewport,
  };

  return {
    viewport,
    stageRef,
    stageSize,
    dragging,
    wheeling,
    applyViewport,
    resetViewport,
    zoomBy,
    stageHandlers,
  };
}

export function VectorLightboxShell<TBackdrop extends VectorLightboxBackdrop>({
  lightboxAttr,
  title,
  detail,
  extraHeaderActions,
  copied,
  onCopy,
  downloadDisabled = false,
  onDownload,
  onClose,
  showToolbar = true,
  backdrops,
  backdrop,
  onBackdropChange,
  modeControls,
  zoomPercent,
  onZoomOut,
  onZoomIn,
  children,
}: {
  lightboxAttr: 'data-mermaid-lightbox' | 'data-svg-original-lightbox';
  title: string;
  detail?: string | null;
  extraHeaderActions?: ReactNode;
  copied: boolean;
  onCopy: () => void;
  downloadDisabled?: boolean;
  onDownload: () => void;
  onClose: () => void;
  showToolbar?: boolean;
  backdrops: readonly TBackdrop[];
  backdrop: TBackdrop;
  onBackdropChange: (next: TBackdrop) => void;
  modeControls: ReactNode;
  zoomPercent: number;
  onZoomOut: () => void;
  onZoomIn: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalFocusScope(dialogRef, onClose, closeBtnRef, {
    containFocus: true,
  });

  const closeOnBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const copyLabel = copied ? t('codeBlock.copied') : t('codeBlock.copy');
  const rootAttr = { [lightboxAttr]: '' };

  return createPortal(
    <div
      ref={dialogRef}
      {...rootAttr}
      className="nara-lightbox-backdrop nara-svg-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      onClick={closeOnBackdrop}
    >
      <div className="nara-lightbox-header" onClick={closeOnBackdrop}>
        <div className="nara-svg-lightbox-heading">
          <span className="nara-lightbox-title">{title}</span>
          {detail && <span className="nara-svg-lightbox-detail">{detail}</span>}
        </div>
        <div className="nara-lightbox-actions">
          {extraHeaderActions}
          <button
            type="button"
            className="nara-svg-lightbox-btn"
            onClick={onCopy}
            title={copyLabel}
            aria-label={copyLabel}
          >
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="nara-svg-lightbox-btn"
            disabled={downloadDisabled}
            onClick={onDownload}
            title={t('svgBlock.download')}
            aria-label={t('svgBlock.download')}
          >
            <Download size={15} aria-hidden="true" />
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            className="nara-svg-lightbox-btn"
            onClick={onClose}
            title={t('richAnswer.close')}
            aria-label={t('richAnswer.close')}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="nara-svg-lightbox-frame" onClick={closeOnBackdrop}>
        {children}
      </div>

      {showToolbar && (
        <div className="nara-svg-lightbox-footer-wrap" onClick={closeOnBackdrop}>
          <div className="nara-svg-lightbox-toolbar">
            <div role="group" aria-label={t('svgBlock.background')} className="nara-svg-lightbox-swatches">
              {backdrops.map((value) => {
                const label = t(BACKDROP_KEYS[value]);
                return (
                  <button
                    key={value}
                    type="button"
                    data-backdrop-choice={value}
                    className="nara-svg-lightbox-swatch-btn"
                    aria-pressed={backdrop === value}
                    aria-label={label}
                    title={label}
                    onClick={() => onBackdropChange(value)}
                  >
                    <span className={`nara-svg-lightbox-swatch is-${value}`} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
            <span className="nara-svg-lightbox-divider" aria-hidden="true" />
            {modeControls}
            <span className="nara-svg-lightbox-divider" aria-hidden="true" />
            <button
              type="button"
              className="nara-svg-lightbox-tool"
              aria-label={t('svgBlock.zoomOut')}
              title={t('svgBlock.zoomOut')}
              onClick={onZoomOut}
            >
              <Minus size={13} aria-hidden="true" />
            </button>
            <span className="nara-svg-lightbox-zoom">{zoomPercent}%</span>
            <button
              type="button"
              className="nara-svg-lightbox-tool"
              aria-label={t('svgBlock.zoomIn')}
              title={t('svgBlock.zoomIn')}
              onClick={onZoomIn}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
