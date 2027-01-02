import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Download, ExternalLink, Pencil, X } from 'lucide-react';
import { Spinner } from '../Spinner';
import { useModalFocusScope } from '../useModalFocusScope';
import { api } from '../../api';
import { isFetchableDesktopMediaUrl } from '../../attachments';
import {
  applyBrowserDownloadSizeCap,
  downloadDesktopMedia,
  downloadResolvedUrl,
  lookupSentMediaPreview,
} from '../../desktopMedia';
import { useI18n } from '../../i18n';
import { lazyView } from '../../lazyView';
import { trackPointerDrag } from '../../pointerDrag';
import type { LightboxImageTarget } from '../DesktopMediaViews';
import { canAnnotateImage, isAnimatedImage } from './imageAnnotation';

const ImageAnnotator = lazyView(
  () => import('./ImageAnnotator'),
  (mod) => mod.ImageAnnotator,
);

const DIRECT_BROWSER_IMAGE_URL_RE = /^(?:data:image\/|blob:|https?:\/\/|\/\/[^/\\])/i;
const EXTERNAL_WEB_URL_RE = /^(?:https?:\/\/|\/\/[^/\\])/i;
const HTTP_URL_RE = /^https?:\/\//i;
const SWIPE_MIN_PX = 56;

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function imageLoaded(url: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const image = new Image();
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      image.onload = null;
      image.onerror = null;
    };
    const onAbort = () => {
      cleanup();
      image.removeAttribute('src');
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      cleanup();
      resolve();
    };
    image.onerror = () => {
      cleanup();
      reject(new Error('IMAGE_LOAD_FAILED'));
    };
    image.src = url;
  });
}

async function readImage(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

export function ImageLightbox({
  target: opened,
  onClose,
  onAnnotated,
}: {
  target: LightboxImageTarget | null;
  onClose: () => void;
  /** Adds an annotated copy to the message being written; false when it has no room. */
  onAnnotated?: (file: File) => boolean;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const hadTargetRef = useRef(false);
  const [page, setPage] = useState<{ opened: LightboxImageTarget; target: LightboxImageTarget } | null>(null);
  const target = opened && page?.opened === opened ? page.target : opened;
  const gallery = opened?.gallery ?? [];
  const index = gallery.findIndex((image) => image.url === target?.url);
  const paged = gallery.length > 1 && index >= 0;
  const [drag, setDrag] = useState(0);
  const stopDragRef = useRef<(() => void) | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [fullResSrc, setFullResSrc] = useState<{ url: string; mimeType?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [refining, setRefining] = useState(false);
  const [failed, setFailed] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'downloading' | 'done' | 'error'>(
    'idle',
  );
  const downloadAbortRef = useRef<AbortController | null>(null);
  const downloadsRef = useRef(new Set<AbortController>());
  const downloadDoneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightFullResRef = useRef<Promise<{ url: string; mimeType?: string }> | null>(null);

  const abortDownloads = useCallback(() => {
    for (const download of downloadsRef.current) download.abort();
    downloadsRef.current.clear();
  }, []);
  useEffect(() => abortDownloads, [abortDownloads]);

  const [annotation, setAnnotation] = useState<
    { status: 'idle' | 'loading' | 'blocked' | 'failed' } | { status: 'open'; source: Blob }
  >({ status: 'idle' });
  const annotateAbortRef = useRef<AbortController | null>(null);
  const requestCloseRef = useRef<(() => void) | null>(null);

  // An open drawing asks before it goes.
  useModalFocusScope(dialogRef, () => (requestCloseRef.current ?? onClose)(), closeBtnRef, {
    enabled: target !== null,
    resetKey: opened,
    capture: false,
    ignoreDefaultPrevented: true,
    stopEscapePropagation: false,
  });

  useEffect(() => {
    if (!target) {
      if (hadTargetRef.current) {
        hadTargetRef.current = false;
        abortDownloads();
        downloadAbortRef.current = null;
        if (downloadDoneTimerRef.current !== null) {
          clearTimeout(downloadDoneTimerRef.current);
          downloadDoneTimerRef.current = null;
        }
        setPage(null);
        setSrc(null);
        setFullResSrc(null);
        setLoading(false);
        setRefining(false);
        setFailed(false);
        setDownloadStatus('idle');
      }
      return;
    }
    hadTargetRef.current = true;
    // A download goes on when another image is shown, but its outcome is not that image's.
    downloadAbortRef.current = null;
    if (downloadDoneTimerRef.current !== null) {
      clearTimeout(downloadDoneTimerRef.current);
      downloadDoneTimerRef.current = null;
    }
    setDownloadStatus('idle');
  }, [target, abortDownloads]);

  const goTo = (step: 1 | -1) => {
    if (annotation.status === 'open') return;
    const next = paged ? gallery[index + step] : undefined;
    if (opened && next) setPage({ opened, target: next });
  };
  const goToRef = useRef(goTo);
  goToRef.current = goTo;

  useEffect(() => {
    if (!paged) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && !dialogRef.current?.contains(focused)) return;
      event.preventDefault();
      goToRef.current(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paged]);

  // A page zoomed in with two fingers is moved around with one, so swiping rests meanwhile.
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!paged || !viewport) return;
    const measure = () => setZoomed(viewport.scale > 1.01);
    measure();
    viewport.addEventListener('resize', measure);
    return () => viewport.removeEventListener('resize', measure);
  }, [paged]);

  useEffect(() => () => stopDragRef.current?.(), []);
  const onSwipeStart = (event: ReactPointerEvent) => {
    stopDragRef.current?.();
    if (!paged || zoomed || event.pointerType !== 'touch' || !event.isPrimary) return;
    const { clientX, clientY } = event;
    let moved = 0;
    stopDragRef.current = trackPointerDrag(
      event.pointerId,
      (move) => {
        const x = move.clientX - clientX;
        moved = Math.abs(x) > Math.abs(move.clientY - clientY) ? x : 0;
        setDrag(gallery[index + (moved > 0 ? -1 : 1)] ? moved : moved / 4);
      },
      (committed) => {
        stopDragRef.current = null;
        setDrag(0);
        if (committed && Math.abs(moved) >= SWIPE_MIN_PX) goToRef.current(moved > 0 ? -1 : 1);
      },
    );
  };

  useEffect(() => {
    if (!target) return;
    setFullResSrc(null);
    setRefining(false);
    inFlightFullResRef.current = null;

    const cached = lookupSentMediaPreview(target.url, target.sha256);
    if (cached) {
      setSrc(cached.url);
      setFullResSrc({ url: cached.url, mimeType: cached.mimeType });
      setLoading(false);
      setFailed(false);
      return;
    }

    const isDirectBrowserUrl = DIRECT_BROWSER_IMAGE_URL_RE.test(target.url);
    if (target.isLocalPreview || isDirectBrowserUrl) {
      const displayUrl = target.previewUrl || (isDirectBrowserUrl ? target.url : null);
      const downloadableUrl = isDirectBrowserUrl ? target.url : displayUrl;
      setSrc(displayUrl);
      setFullResSrc(downloadableUrl ? { url: downloadableUrl } : null);
      setLoading(false);
      setFailed(!displayUrl);
      return;
    }

    const hasPreview = Boolean(target.previewUrl);
    if (hasPreview) {
      setSrc(target.previewUrl!);
      setLoading(false);
      setFailed(false);
    }

    if (!target.executorId || !isFetchableDesktopMediaUrl(target.url)) {
      if (!hasPreview) {
        setSrc(null);
        setLoading(false);
        setFailed(true);
      }
      return;
    }

    if (target.executorOnline === false) {
      if (!hasPreview) {
        setSrc(null);
        setLoading(false);
        setFailed(true);
      }
      return;
    }

    const controller = new AbortController();
    const previewController = new AbortController();
    let revoke: (() => void) | undefined;
    let revokeThumbnail: (() => void) | undefined;
    let active = true;
    if (!hasPreview) {
      setLoading(true);
      setFailed(false);
    }

    const fullResWork = api
      .fetchRemoteMedia(target.executorId, applyBrowserDownloadSizeCap(target.url), {
        thumbnail: false,
        sha256: target.sha256,
        signal: controller.signal,
      })
      .then(async (res) => {
        if (!active || controller.signal.aborted) {
          res.revoke?.();
          throw new DOMException('Aborted', 'AbortError');
        }
        try {
          await imageLoaded(res.url, controller.signal);
        } catch (error) {
          res.revoke?.();
          throw error;
        }
        if (!active || controller.signal.aborted) {
          res.revoke?.();
          throw new DOMException('Aborted', 'AbortError');
        }
        revoke = res.revoke;
        const resolved = { url: res.url, mimeType: res.mimeType };
        previewController.abort();
        setFullResSrc(resolved);
        setSrc(resolved.url);
        setLoading(false);
        setFailed(false);
        return resolved;
      });

    inFlightFullResRef.current = fullResWork;

    const thumbnailWork = hasPreview
      ? Promise.resolve(true)
      : api
          .fetchRemoteMedia(target.executorId, applyBrowserDownloadSizeCap(target.url), {
            thumbnail: true,
            previewOnly: true,
            sha256: target.sha256,
            signal: previewController.signal,
          })
          .then(async (thumb) => {
            if (!active || previewController.signal.aborted) {
              thumb.revoke?.();
              return false;
            }
            try {
              await imageLoaded(thumb.url, previewController.signal);
            } catch (error) {
              thumb.revoke?.();
              throw error;
            }
            if (!active || previewController.signal.aborted) {
              thumb.revoke?.();
              return false;
            }
            revokeThumbnail = thumb.revoke;
            setSrc(thumb.url);
            setLoading(false);
            setFailed(false);
            return true;
          })
          .catch(() => false);
    setRefining(true);

    void fullResWork
      .catch(async () => {
        if (!active || controller.signal.aborted) return;
        if ((await thumbnailWork) || !active) return;
        setLoading(false);
        setFailed(true);
      })
      .finally(() => {
        if (active) setRefining(false);
      });
    void fullResWork
      .catch(() => undefined)
      .finally(() => {
        if (inFlightFullResRef.current === fullResWork) {
          inFlightFullResRef.current = null;
        }
      });

    return () => {
      active = false;
      if (inFlightFullResRef.current === fullResWork) {
        inFlightFullResRef.current = null;
      }
      controller.abort();
      previewController.abort();
      revoke?.();
      revokeThumbnail?.();
    };
  }, [target]);

  useEffect(
    () => () => {
      annotateAbortRef.current?.abort();
      setAnnotation({ status: 'idle' });
    },
    [target],
  );

  // The bytes are read first: a picture this page may not read is refused before anything is drawn.
  const startAnnotation = async () => {
    if (!target || !fullResSrc) return;
    annotateAbortRef.current?.abort();
    const controller = new AbortController();
    annotateAbortRef.current = controller;
    const { signal } = controller;
    setAnnotation({ status: 'loading' });
    const fromComputer = Boolean(target.executorId && isFetchableDesktopMediaUrl(target.url));
    try {
      const source = await readImage(fullResSrc.url, signal).catch(async (err) => {
        // A link to a copy of the computer's file may have run out; ask the computer once more.
        if (signal.aborted || !fromComputer || target.executorOnline === false) throw err;
        const fetched = await api.fetchRemoteMedia(
          target.executorId!,
          applyBrowserDownloadSizeCap(target.url),
          { thumbnail: false, sha256: target.sha256, signal },
        );
        try {
          return await readImage(fetched.url, signal);
        } finally {
          fetched.revoke?.();
        }
      });
      const mimeType = source.type.startsWith('image/') ? source.type : fullResSrc.mimeType;
      if (!canAnnotateImage(target.name, mimeType) || (await isAnimatedImage(source))) {
        throw new Error('Unsupported picture');
      }
      // The picture and its buttons stay until there is something to take their place.
      await ImageAnnotator.preload();
      if (signal.aborted) return;
      setAnnotation({ status: 'open', source });
    } catch (err) {
      if (signal.aborted) return;
      // The browser gives no more reason than this for a site that keeps its pictures to itself.
      const refused =
        err instanceof TypeError && navigator.onLine && EXTERNAL_WEB_URL_RE.test(target.url);
      setAnnotation({ status: refused ? 'blocked' : 'failed' });
    }
  };

  const handleDownload = useCallback(() => {
    if (!target || downloadStatus === 'downloading') return;
    downloadAbortRef.current?.abort();
    if (downloadDoneTimerRef.current !== null) {
      clearTimeout(downloadDoneTimerRef.current);
      downloadDoneTimerRef.current = null;
    }

    const controller = new AbortController();
    downloadAbortRef.current = controller;
    downloadsRef.current.add(controller);
    setDownloadStatus('downloading');

    const isRemoteDesktopSource = Boolean(
      target.executorId && isFetchableDesktopMediaUrl(target.url),
    );
    const canFetchOriginalFromDesktop = isRemoteDesktopSource && target.executorOnline !== false;

    const work = fullResSrc
      ? downloadResolvedUrl(fullResSrc.url, target.name, {
          mimeType: fullResSrc.mimeType,
          signal: controller.signal,
        }).catch((err) => {
          if (
            !controller.signal.aborted &&
            canFetchOriginalFromDesktop &&
            HTTP_URL_RE.test(fullResSrc.url)
          ) {
            if (downloadAbortRef.current === controller) setFullResSrc(null);
            return downloadDesktopMedia({
              executorId: target.executorId!,
              fetchUrl: target.url,
              fileName: target.name,
              sha256: target.sha256,
              signal: controller.signal,
            });
          }
          throw err;
        })
      : inFlightFullResRef.current
        ? awaitWithAbort(inFlightFullResRef.current, controller.signal).then((resolved) =>
            downloadResolvedUrl(resolved.url, target.name, {
              mimeType: resolved.mimeType,
              signal: controller.signal,
            }),
          ).catch((err) => {
            // Showing another image gave up the transfer this download was waiting for.
            if (controller.signal.aborted || !canFetchOriginalFromDesktop || err?.name !== 'AbortError') throw err;
            return downloadDesktopMedia({
              executorId: target.executorId!,
              fetchUrl: target.url,
              fileName: target.name,
              sha256: target.sha256,
              signal: controller.signal,
            });
          })
        : canFetchOriginalFromDesktop
          ? downloadDesktopMedia({
              executorId: target.executorId!,
              fetchUrl: target.url,
              fileName: target.name,
              sha256: target.sha256,
              signal: controller.signal,
            })
          : !isRemoteDesktopSource && src
            ? downloadResolvedUrl(src, target.name, { signal: controller.signal })
            : Promise.reject(new Error('Original image unavailable'));

    void work
      .then(() => {
        if (downloadAbortRef.current !== controller || controller.signal.aborted) return;
        setDownloadStatus('done');
        downloadDoneTimerRef.current = setTimeout(() => {
          downloadDoneTimerRef.current = null;
          setDownloadStatus('idle');
        }, 1800);
      })
      .catch(() => {
        if (downloadAbortRef.current !== controller || controller.signal.aborted) return;
        setDownloadStatus('error');
      })
      .finally(() => downloadsRef.current.delete(controller));
  }, [target, fullResSrc, src, downloadStatus]);

  if (!target) return null;

  const isRemoteDesktopSource = Boolean(
    target.executorId && isFetchableDesktopMediaUrl(target.url),
  );
  const isExternalWebSource = EXTERNAL_WEB_URL_RE.test(target.url);
  const canDownload = Boolean(
    fullResSrc || (isRemoteDesktopSource ? target.executorOnline !== false : src),
  );
  const downloadLabel =
    downloadStatus === 'downloading'
      ? t('composer.attachDownloading')
      : downloadStatus === 'error'
        ? t('composer.attachDownloadFailed')
        : isRemoteDesktopSource && !fullResSrc && target.executorOnline === false
          ? t('composer.attachOffline')
          : t('composer.imageDownload');

  const canAnnotate = Boolean(onAnnotated) && canAnnotateImage(target.name, fullResSrc?.mimeType);

  if (annotation.status === 'open') {
    return (
      <div
        ref={dialogRef}
        className="nara-lightbox-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={target.name}
      >
        <ImageAnnotator
          name={target.name}
          source={annotation.source}
          requestCloseRef={requestCloseRef}
          onCancel={() => {
            setAnnotation({ status: 'idle' });
            window.requestAnimationFrame(() => closeBtnRef.current?.focus());
          }}
          onSubmit={
            onAnnotated &&
            ((file) => {
              const added = onAnnotated(file);
              if (added) onClose();
              return added;
            })
          }
        />
      </div>
    );
  }

  return (
    <div
      ref={dialogRef}
      className="nara-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={target.name}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="nara-lightbox-header">
        <span className="nara-lightbox-title" aria-live="polite">{target.name}</span>
        {paged && <span className="nara-lightbox-position">{`${index + 1} / ${gallery.length}`}</span>}
        <div className="nara-lightbox-actions">
          {isExternalWebSource && (
            <a
              href={target.url}
              target="_blank"
              rel="noreferrer noopener"
              className="nara-lightbox-action"
              title={t('composer.imageOpenOriginal')}
              aria-label={t('composer.imageOpenOriginal')}
            >
              <ExternalLink size={15} />
            </a>
          )}
          {canAnnotate && (
            <button
              type="button"
              className="nara-lightbox-action"
              disabled={!fullResSrc || failed || annotation.status === 'loading'}
              onClick={() => void startAnnotation()}
              title={t('composer.imageAnnotate')}
              aria-label={t('composer.imageAnnotate')}
            >
              {annotation.status === 'loading' ? <Spinner size={15} /> : <Pencil size={15} />}
            </button>
          )}
          <button
            type="button"
            className={`nara-lightbox-action ${downloadStatus === 'error' ? 'is-error' : ''}`}
            disabled={!canDownload || downloadStatus === 'downloading'}
            onClick={handleDownload}
            title={downloadLabel}
            aria-label={downloadLabel}
          >
            {downloadStatus === 'downloading' ? (
              <Spinner size={15} />
            ) : downloadStatus === 'done' ? (
              <Check size={15} />
            ) : downloadStatus === 'error' ? (
              <AlertCircle size={15} />
            ) : (
              <Download size={15} />
            )}
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            className="nara-lightbox-close"
            onClick={onClose}
            title={t('composer.imagePreviewClose')}
            aria-label={t('composer.imagePreviewClose')}
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div
        className={`nara-lightbox-stage${paged ? ' is-paged' : ''}${paged && !zoomed ? ' is-swipable' : ''}`}
        data-owns-horizontal-swipe=""
        onPointerDown={onSwipeStart}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {loading ? (
          <div className="nara-lightbox-status">
            <Spinner size={20} />
          </div>
        ) : failed || !src ? (
          <div className="nara-lightbox-status">{t('composer.imageLoadFailed')}</div>
        ) : (
          <img
            src={src}
            alt={target.name}
            className="nara-lightbox-img"
            style={drag ? { translate: `${drag}px 0`, transition: 'none' } : undefined}
            referrerPolicy={HTTP_URL_RE.test(src) ? 'no-referrer' : undefined}
            onError={() => setFailed(true)}
          />
        )}
        {refining && !loading && !failed && (
          <span className="nara-lightbox-refining" role="status" aria-label={t('composer.imageLoading')}>
            <Spinner size={14} />
          </span>
        )}
        {paged && (
          <>
            <button
              type="button"
              className="nara-lightbox-page is-previous"
              disabled={index === 0}
              onClick={() => goTo(-1)}
              title={t('composer.imagePrevious')}
              aria-label={t('composer.imagePrevious')}
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              className="nara-lightbox-page is-next"
              disabled={index === gallery.length - 1}
              onClick={() => goTo(1)}
              title={t('composer.imageNext')}
              aria-label={t('composer.imageNext')}
            >
              <ChevronRight size={20} />
            </button>
          </>
        )}
      </div>
      {(annotation.status === 'failed' || annotation.status === 'blocked') && (
        <p className="nara-lightbox-note" role="alert">
          {t(
            annotation.status === 'blocked'
              ? 'composer.imageAnnotateBlocked'
              : 'composer.imageAnnotateUnavailable',
          )}
        </p>
      )}
    </div>
  );
}
