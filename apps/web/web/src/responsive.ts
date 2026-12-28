import { useEffect, useState } from 'react';
import type { NaraRoute } from './router';

/**
 * Responsive layout breakpoint:
 * - `<= 767px`: mobile / narrow split-window layout (floating slide-over drawer, no left rail, full-bleed canvas)
 * - `>= 768px`: desktop / tablet layout (left rail + collapsible resizable sidebar + inset rounded card)
 */
export const MOBILE_BREAKPOINT_PX = 767;
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT_PX}px)`;
export const COARSE_TOUCH_MEDIA_QUERY = '(hover: none) and (pointer: coarse)';
export const MOBILE_KEYBOARD_THRESHOLD_PX = 24;
export const MOBILE_FOCUSOUT_SYNC_DELAY_MS = 150;

export const SIDEBAR_DEFAULT_WIDTH = 268;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_WIDTH_STORAGE_KEY = 'nara_sidebar_width';

export const RIGHT_SIDEBAR_DEFAULT_WIDTH = 300;
export const RIGHT_SIDEBAR_MIN_WIDTH = 240;
export const RIGHT_SIDEBAR_MAX_WIDTH = 480;
export const RIGHT_SIDEBAR_MIN_CHAT_WIDTH = 360;
export const RIGHT_SIDEBAR_WIDTH_STORAGE_KEY = 'nara_right_sidebar_width';

export function isMobileViewportWidth(width: number): boolean {
  return Number.isFinite(width) && width <= MOBILE_BREAKPOINT_PX;
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

export function clampRightSidebarWidth(width: number, maxWidth = RIGHT_SIDEBAR_MAX_WIDTH): number {
  const effectiveMax = Number.isFinite(maxWidth)
    ? Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(RIGHT_SIDEBAR_MAX_WIDTH, maxWidth))
    : RIGHT_SIDEBAR_MAX_WIDTH;
  if (!Number.isFinite(width)) return Math.min(RIGHT_SIDEBAR_DEFAULT_WIDTH, effectiveMax);
  return Math.round(Math.min(effectiveMax, Math.max(RIGHT_SIDEBAR_MIN_WIDTH, width)));
}

export function computeNextSidebarWidthForKey(
  currentWidth: number,
  key: string,
  shiftKey = false,
): number | null {
  const step = shiftKey ? 32 : 16;
  switch (key) {
    case 'ArrowLeft':
      return clampSidebarWidth(currentWidth - step);
    case 'ArrowRight':
      return clampSidebarWidth(currentWidth + step);
    case 'Home':
      return SIDEBAR_MIN_WIDTH;
    case 'End':
      return SIDEBAR_MAX_WIDTH;
    case 'Enter':
    case '0':
      return SIDEBAR_DEFAULT_WIDTH;
    default:
      return null;
  }
}

export function computeNextRightSidebarWidthForKey(
  currentWidth: number,
  key: string,
  shiftKey = false,
  maxWidth = RIGHT_SIDEBAR_MAX_WIDTH,
): number | null {
  const step = shiftKey ? 32 : 16;
  const displayedWidth = clampRightSidebarWidth(currentWidth, maxWidth);
  switch (key) {
    case 'ArrowLeft':
      return clampRightSidebarWidth(displayedWidth + step, maxWidth);
    case 'ArrowRight':
      return clampRightSidebarWidth(displayedWidth - step, maxWidth);
    case 'Home':
      return RIGHT_SIDEBAR_MIN_WIDTH;
    case 'End':
      return clampRightSidebarWidth(RIGHT_SIDEBAR_MAX_WIDTH, maxWidth);
    case 'Enter':
    case '0':
      return clampRightSidebarWidth(RIGHT_SIDEBAR_DEFAULT_WIDTH, maxWidth);
    default:
      return null;
  }
}

export function loadSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

export function saveSidebarWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(width)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadRightSidebarWidth(): number {
  if (typeof window === 'undefined') return RIGHT_SIDEBAR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(RIGHT_SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return RIGHT_SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampRightSidebarWidth(parsed)
      : RIGHT_SIDEBAR_DEFAULT_WIDTH;
  } catch {
    return RIGHT_SIDEBAR_DEFAULT_WIDTH;
  }
}

export function saveRightSidebarWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      RIGHT_SIDEBAR_WIDTH_STORAGE_KEY,
      String(clampRightSidebarWidth(width)),
    );
  } catch {
    return;
  }
}

/**
 * On mobile viewports, open the floating thread drawer automatically when landing
 * on an empty threads home route so switching threads takes a single tap.
 * When opening a concrete thread, buddy, status, or settings route, show content immediately.
 */
export function shouldAutoOpenMobileDrawer(route: NaraRoute): boolean {
  if (route.kind === 'root') return true;
  if (route.kind === 'threads' && !route.threadId) return true;
  if (route.kind === 'automations' && !route.scheduleId && !route.view) return true;
  return false;
}

export interface HorizontalSwipeInput {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  drawerOpen: boolean;
}

/**
 * Classifies touch swipes for the mobile drawer without hijacking vertical scrolls:
 * - Left-edge swipe right (`startX <= 28`, `dx >= 48`) opens the closed drawer.
 * - Swipe left (`dx <= -56`) closes an open drawer.
 */
export function classifyDrawerSwipe(input: HorizontalSwipeInput): 'open' | 'close' | null {
  const dx = input.endX - input.startX;
  const dy = input.endY - input.startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX <= absY * 1.5) return null;

  if (!input.drawerOpen) {
    if (input.startX <= 28 && dx >= 48) return 'open';
    return null;
  }
  if (dx <= -56) return 'close';
  return null;
}

export interface HorizontalScrollEdges {
  left: boolean;
  right: boolean;
}

export function resolveHorizontalScrollEdges(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  threshold = 2,
): HorizontalScrollEdges {
  if (
    !Number.isFinite(scrollLeft) ||
    !Number.isFinite(clientWidth) ||
    !Number.isFinite(scrollWidth) ||
    scrollWidth <= clientWidth + threshold
  ) {
    return { left: false, right: false };
  }
  return {
    left: scrollLeft > threshold,
    right: scrollLeft + clientWidth < scrollWidth - threshold,
  };
}

export function hasScrollableHorizontalOverflow(
  scrollWidth: number,
  clientWidth: number,
  overflowX: string,
): boolean {
  if (scrollWidth <= clientWidth + 1) return false;
  return overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay';
}

/**
 * Checks whether a touch started inside a horizontally scrollable ancestor (e.g. Buddy strip,
 * tables, code blocks, scrollable tab bars) so drawer swipe gestures do not hijack horizontal scrolling.
 */
export function isInsideHorizontalScroller(
  target: EventTarget | null,
  stopAt?: EventTarget | null,
): boolean {
  if (typeof window === 'undefined' || typeof HTMLElement === 'undefined') return false;
  let node: HTMLElement | null =
    target instanceof HTMLElement
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  while (node && node !== stopAt) {
    if (node.hasAttribute('data-owns-horizontal-swipe')) {
      return true;
    }
    const overflowX = window.getComputedStyle(node).overflowX;
    if (hasScrollableHorizontalOverflow(node.scrollWidth, node.clientWidth, overflowX)) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

export const OLDER_LOAD_THRESHOLD_PX = 480;
export const TRANSCRIPT_TRIM_MIN_MESSAGES = 200;
export const TRANSCRIPT_TRIM_KEEP_MESSAGES = 120;
export const TRANSCRIPT_TRIM_LOAD_HYSTERESIS_PX = 240;
export const NON_OVERFLOW_TOLERANCE_PX = 2;

export function computeOlderLoadThreshold(clientHeight: number): number {
  const safeHeight = Number.isFinite(clientHeight) && clientHeight > 0 ? clientHeight : 0;
  return Math.max(240, Math.min(OLDER_LOAD_THRESHOLD_PX, Math.round(safeHeight * 0.75)));
}

export function isNearScrollBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 80,
): boolean {
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

export interface ScrollBaseline {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export function readScrollBaseline(el: ScrollBaseline, scrollTop = el.scrollTop): ScrollBaseline {
  return { scrollTop, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight };
}

/**
 * Returns true when the scroll container changed height since `prev` and `scrollTop` is no lower
 * than where the browser itself would have clamped it, so the move is layout rather than the user.
 * The clamp can predate content growth, hence the bound on the previous `scrollHeight` as well.
 */
export function isViewportResizeClamp(
  prev: Partial<ScrollBaseline>,
  next: ScrollBaseline,
): boolean {
  if (!prev.clientHeight || prev.scrollHeight === undefined || next.clientHeight <= 0) return false;
  if (prev.clientHeight === next.clientHeight) return false;
  const clampFloor = Math.min(
    prev.scrollTop ?? 0,
    Math.max(0, prev.scrollHeight - next.clientHeight),
    Math.max(0, next.scrollHeight - next.clientHeight),
  );
  return next.scrollTop >= clampFloor - 1.5;
}

/**
 * Updates follow-bottom state on a user scroll event.
 * Disengages immediately when the user scrolls upward away from the bottom (including
 * consecutive <=1px trackpad steps via `upwardTravelPx`) so streaming updates do not snap
 * them back down, while ignoring bottom rubber-band bounce settling back at `maxScrollTop`.
 * With the previous heights supplied, a viewport resize (`viewportClamped`) or content growing
 * below an unmoved reader never disengages.
 */
export function resolveNextNearBottom(input: {
  prevNearBottom: boolean;
  prevScrollTop: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  prevClientHeight?: number;
  prevScrollHeight?: number;
  prevUpwardTravelPx?: number;
  threshold?: number;
}): {
  nearBottom: boolean;
  scrolledUp: boolean;
  atBottom: boolean;
  upwardTravelPx: number;
  viewportClamped?: true;
} {
  const maxScrollTop = Math.max(0, input.scrollHeight - input.clientHeight);
  const distanceFromBottom = Math.max(0, maxScrollTop - input.scrollTop);
  const atBottom = distanceFromBottom <= 2;
  if (
    input.prevNearBottom &&
    isViewportResizeClamp(
      {
        scrollTop: input.prevScrollTop,
        clientHeight: input.prevClientHeight,
        scrollHeight: input.prevScrollHeight,
      },
      input,
    )
  ) {
    return {
      nearBottom: true,
      scrolledUp: false,
      atBottom,
      upwardTravelPx: 0,
      viewportClamped: true,
    };
  }
  if (maxScrollTop <= NON_OVERFLOW_TOLERANCE_PX) {
    return { nearBottom: true, scrolledUp: false, atBottom: true, upwardTravelPx: 0 };
  }
  const effectivePrevTop = Math.min(input.prevScrollTop, maxScrollTop);
  const prevUpward = Math.max(0, input.prevUpwardTravelPx ?? 0);
  const upwardStep = input.scrollTop < effectivePrevTop ? effectivePrevTop - input.scrollTop : 0;
  const scrolledDown = input.scrollTop > input.prevScrollTop + 1;
  const upwardTravelPx =
    input.scrollTop > input.prevScrollTop || (atBottom && upwardStep === 0)
      ? 0
      : upwardStep > 0
        ? prevUpward + upwardStep
        : prevUpward;
  const scrolledUp =
    (upwardStep >= 2 && distanceFromBottom > 1.5) ||
    (upwardTravelPx > 1 && distanceFromBottom > 4);
  if (scrolledUp) {
    return { nearBottom: false, scrolledUp: true, atBottom: false, upwardTravelPx };
  }
  const near = isNearScrollBottom(
    input.scrollTop,
    input.clientHeight,
    input.prevNearBottom && input.prevClientHeight && input.prevScrollHeight
      ? Math.min(input.scrollHeight, input.prevScrollHeight)
      : input.scrollHeight,
    input.threshold,
  );
  if (!input.prevNearBottom) {
    // Stay detached unless the user explicitly scrolled downward — layout shrinkage or
    // viewport growth clamping `scrollTop` to `maxScrollTop` must not silently re-attach.
    const movedDown = input.scrollTop > input.prevScrollTop + 0.5;
    return {
      nearBottom: (atBottom && movedDown) || (scrolledDown && near),
      scrolledUp: false,
      atBottom,
      upwardTravelPx,
    };
  }
  return { nearBottom: near, scrolledUp: false, atBottom, upwardTravelPx };
}

/**
 * Guards trimming older messages when returning to the bottom so compact, tool-heavy threads
 * (many raw messages collapsed into few activity rows) do not trim into the older-load trigger
 * zone and enter a trim <-> reload oscillation loop.
 */
export function shouldTrimTranscriptToRecentWindow(input: {
  messageCount: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  retainedTailHeight: number;
  nearBottom: boolean;
  scrolledUp: boolean;
  olderLoadInFlight: boolean;
}): boolean {
  if (input.olderLoadInFlight || !input.nearBottom || input.scrolledUp) return false;
  if (input.messageCount <= TRANSCRIPT_TRIM_MIN_MESSAGES) return false;
  if (!Number.isFinite(input.retainedTailHeight) || input.retainedTailHeight <= 0) return false;
  const minSafeScrollTop =
    computeOlderLoadThreshold(input.clientHeight) + TRANSCRIPT_TRIM_LOAD_HYSTERESIS_PX;
  if (input.scrollTop <= minSafeScrollTop) return false;
  const projectedBottomScrollTop = input.retainedTailHeight - input.clientHeight;
  return projectedBottomScrollTop > minSafeScrollTop;
}

export function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
    }
    return isMobileViewportWidth(window.innerWidth);
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setIsMobile(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  return isMobile;
}

export interface MobileViewportMetricsInput {
  innerHeight: number;
  viewportTop: number;
  viewportHeight: number;
  viewportScale?: number;
  hasEditableFocus: boolean;
}

export interface MobileViewportMetrics {
  shellTop: string | null;
  shellHeight: string | null;
  keyboardOpen: boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

export function isEditableElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const inputType = (el.getAttribute('type') ?? 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  if ('isContentEditable' in el && Boolean((el as HTMLElement).isContentEditable)) {
    return true;
  }
  const contentEditable = el.getAttribute?.('contenteditable');
  return contentEditable === '' || contentEditable === 'true' || contentEditable === 'plaintext-only';
}

/**
 * Computes mobile shell viewport bounds and software-keyboard state from `visualViewport`,
 * so fixed mobile layouts track keyboard/toolbar insets
 * without leaking stray root scroll.
 */
export function computeMobileViewportMetrics(
  input: MobileViewportMetricsInput,
): MobileViewportMetrics {
  const scale =
    typeof input.viewportScale === 'number' && Number.isFinite(input.viewportScale)
      ? input.viewportScale
      : 1;
  // When pinch-zoomed, keep the full layout height and let the browser pan the magnified view.
  if (scale > 1.01) {
    return { shellTop: null, shellHeight: null, keyboardOpen: false };
  }
  const innerHeight =
    Number.isFinite(input.innerHeight) && input.innerHeight > 0 ? input.innerHeight : 0;
  const top = Number.isFinite(input.viewportTop) ? Math.max(0, Math.round(input.viewportTop)) : 0;
  const height =
    Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
      ? Math.round(input.viewportHeight)
      : 0;
  const heightLoss = innerHeight > 0 && height > 0 ? Math.max(0, Math.round(innerHeight) - height) : 0;
  const keyboardOpen = input.hasEditableFocus && heightLoss > MOBILE_KEYBOARD_THRESHOLD_PX;

  if (height === 0 || (top === 0 && innerHeight > 0 && Math.abs(height - innerHeight) < 1)) {
    return { shellTop: null, shellHeight: null, keyboardOpen };
  }
  return {
    shellTop: `${top}px`,
    shellHeight: `${height}px`,
    keyboardOpen,
  };
}

export interface MobileViewportLockWindow {
  innerHeight: number;
  scrollX: number;
  scrollY: number;
  scrollTo: (x: number, y: number) => void;
  matchMedia?: (query: string) => { matches: boolean };
  visualViewport?: {
    offsetTop: number;
    height: number;
    scale?: number;
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
  } | null;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  addEventListener: (
    type: string,
    listener: () => void,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: string,
    listener: () => void,
    options?: EventListenerOptions | boolean,
  ) => void;
}

export interface MobileViewportLockDocument {
  activeElement: Element | null;
  visibilityState?: string;
  documentElement: {
    style: {
      getPropertyValue: (prop: string) => string;
      setProperty: (prop: string, value: string) => void;
      removeProperty: (prop: string) => void;
    };
    setAttribute: (name: string, value: string) => void;
    removeAttribute: (name: string) => void;
    getAttribute: (name: string) => string | null;
  };
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

const SHELL_TOP_VAR = '--nara-shell-top';
const SHELL_HEIGHT_VAR = '--nara-shell-height';
const MOBILE_KEYBOARD_ATTR = 'data-nara-mobile-keyboard';
const RECENT_KEYBOARD_MS = 400;

let keyboardLeftAt = Number.NEGATIVE_INFINITY;

function isPinchZoomed(vv: { scale?: number } | null | undefined): boolean {
  const scale = vv?.scale;
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 1.01;
}

function visualViewportHeightLoss(win: Pick<MobileViewportLockWindow, 'innerHeight' | 'visualViewport'>) {
  const vv = win.visualViewport;
  if (!vv || !Number.isFinite(win.innerHeight) || win.innerHeight <= 0 || vv.height <= 0) {
    return 0;
  }
  return Math.max(0, Math.round(win.innerHeight) - Math.round(vv.height));
}

export function isMobileKeyboardOpen(): boolean {
  if (document.documentElement.getAttribute(MOBILE_KEYBOARD_ATTR) === 'open') return true;
  return (
    Boolean(window.matchMedia?.(COARSE_TOUCH_MEDIA_QUERY)?.matches) &&
    !isPinchZoomed(window.visualViewport) &&
    visualViewportHeightLoss(window) > MOBILE_KEYBOARD_THRESHOLD_PX
  );
}

/**
 * Whether a message is being sent from the software keyboard: it is open, a touch device has the
 * composer focused, or either was true moments ago, before a blur let the IME commit.
 */
export function isMobileKeyboardSend(): boolean {
  if (isMobileKeyboardOpen()) return true;
  if (Date.now() - keyboardLeftAt < RECENT_KEYBOARD_MS) return true;
  return (
    Boolean(window.matchMedia?.(COARSE_TOUCH_MEDIA_QUERY)?.matches) &&
    isEditableElement(document.activeElement)
  );
}

/**
 * Installs mobile viewport locking:
 * - Syncs `--nara-shell-top` / `--nara-shell-height` with `visualViewport` (including touch devices
 *   that report `pointer: fine` or `hover: hover`)
 * - Toggles `data-nara-mobile-keyboard="open"|"closed"` so bottom safe-area collapses while typing
 * - On coarse-pointer touch devices, resets stray root document scroll (`scrollX`/`scrollY !== 0`) back to `(0, 0)`
 */
export function installMobileViewportLock(
  win: MobileViewportLockWindow | null = typeof window !== 'undefined' ? window : null,
  doc: MobileViewportLockDocument | null = typeof document !== 'undefined' ? document : null,
): () => void {
  if (!win || !doc) return () => {};

  const isCoarseTouch = () => Boolean(win.matchMedia?.(COARSE_TOUCH_MEDIA_QUERY).matches);
  const root = doc.documentElement;
  const setOrRemoveVar = (prop: string, value: string | null) => {
    if (value === null) {
      if (root.style.getPropertyValue(prop) !== '') {
        root.style.removeProperty(prop);
      }
      return;
    }
    if (root.style.getPropertyValue(prop) !== value) {
      root.style.setProperty(prop, value);
    }
  };

  const resetRootScroll = () => {
    if (!isCoarseTouch() || isPinchZoomed(win.visualViewport)) return;
    if (win.scrollX !== 0 || win.scrollY !== 0) {
      win.scrollTo(0, 0);
    }
  };

  let rafPending = false;
  let rafId = 0;
  let focusOutTimerId: ReturnType<typeof setTimeout> | null = null;

  const clearFocusOutTimer = () => {
    if (focusOutTimerId !== null) {
      clearTimeout(focusOutTimerId);
      focusOutTimerId = null;
    }
  };

  const syncViewport = () => {
    const vv = win.visualViewport;
    if (!vv) {
      clearFocusOutTimer();
      setOrRemoveVar(SHELL_TOP_VAR, null);
      setOrRemoveVar(SHELL_HEIGHT_VAR, null);
      if (root.getAttribute(MOBILE_KEYBOARD_ATTR) !== 'closed') {
        root.setAttribute(MOBILE_KEYBOARD_ATTR, 'closed');
      }
      return;
    }
    const hasEditableFocus = isEditableElement(doc.activeElement);
    const metrics = computeMobileViewportMetrics({
      innerHeight: win.innerHeight,
      viewportTop: vv.offsetTop,
      viewportHeight: vv.height,
      viewportScale: vv.scale,
      hasEditableFocus,
    });
    const heightLoss = visualViewportHeightLoss(win);
    if (hasEditableFocus || heightLoss <= MOBILE_KEYBOARD_THRESHOLD_PX) {
      clearFocusOutTimer();
    }
    setOrRemoveVar(SHELL_TOP_VAR, metrics.shellTop);
    setOrRemoveVar(SHELL_HEIGHT_VAR, metrics.shellHeight);
    const holdKeyboardOpen =
      focusOutTimerId !== null &&
      !hasEditableFocus &&
      !isPinchZoomed(win.visualViewport) &&
      heightLoss > MOBILE_KEYBOARD_THRESHOLD_PX;
    const nextKb = metrics.keyboardOpen || holdKeyboardOpen ? 'open' : 'closed';
    const currentKb = root.getAttribute(MOBILE_KEYBOARD_ATTR);
    if (currentKb !== nextKb) {
      if (currentKb === 'open') keyboardLeftAt = Date.now();
      root.setAttribute(MOBILE_KEYBOARD_ATTR, nextKb);
    }
  };

  const scheduleSync = () => {
    if (rafPending) return;
    if (typeof win.requestAnimationFrame === 'function') {
      rafPending = true;
      rafId = win.requestAnimationFrame(() => {
        rafPending = false;
        syncViewport();
        resetRootScroll();
      });
    } else {
      syncViewport();
      resetRootScroll();
    }
  };

  const onImmediate = () => {
    syncViewport();
    resetRootScroll();
    scheduleSync();
  };

  const onFocusOut = (event?: Event) => {
    if (isCoarseTouch() && isEditableElement(event?.target as Element | null | undefined)) {
      keyboardLeftAt = Date.now();
    }
    // On mobile WebKit, tapping a button outside the focused composer fires `focusout` while the
    // software keyboard is still on screen and before synthetic `click` completes. Hold the open
    // safe-area state briefly until `visualViewport` actually grows back or the timer expires so
    // `--nara-safe-bottom` does not shift the composer upward mid-tap.
    if (
      root.getAttribute(MOBILE_KEYBOARD_ATTR) === 'open' &&
      !isPinchZoomed(win.visualViewport) &&
      visualViewportHeightLoss(win) > MOBILE_KEYBOARD_THRESHOLD_PX
    ) {
      clearFocusOutTimer();
      focusOutTimerId = setTimeout(() => {
        focusOutTimerId = null;
        scheduleSync();
      }, MOBILE_FOCUSOUT_SYNC_DELAY_MS);
      return;
    }
    scheduleSync();
  };

  const onVisibility = () => {
    if (doc.visibilityState === 'visible') {
      clearFocusOutTimer();
      onImmediate();
    }
  };

  syncViewport();
  resetRootScroll();

  const vv = win.visualViewport;
  win.addEventListener('resize', onImmediate);
  win.addEventListener('scroll', resetRootScroll, { passive: true });
  win.addEventListener('touchend', scheduleSync, { passive: true });
  win.addEventListener('touchcancel', scheduleSync, { passive: true });
  win.addEventListener('pageshow', onVisibility);
  doc.addEventListener('visibilitychange', onVisibility);
  doc.addEventListener('focusin', onImmediate);
  doc.addEventListener('focusout', onFocusOut);
  vv?.addEventListener('resize', onImmediate);
  vv?.addEventListener('scroll', onImmediate);

  return () => {
    win.removeEventListener('resize', onImmediate);
    win.removeEventListener('scroll', resetRootScroll);
    win.removeEventListener('touchend', scheduleSync);
    win.removeEventListener('touchcancel', scheduleSync);
    win.removeEventListener('pageshow', onVisibility);
    doc.removeEventListener('visibilitychange', onVisibility);
    doc.removeEventListener('focusin', onImmediate);
    doc.removeEventListener('focusout', onFocusOut);
    vv?.removeEventListener('resize', onImmediate);
    vv?.removeEventListener('scroll', onImmediate);
    clearFocusOutTimer();
    if (rafPending && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafPending = false;
    setOrRemoveVar(SHELL_TOP_VAR, null);
    setOrRemoveVar(SHELL_HEIGHT_VAR, null);
    root.removeAttribute(MOBILE_KEYBOARD_ATTR);
  };
}

export function useMobileViewportLock(): void {
  useEffect(() => installMobileViewportLock(), []);
}
