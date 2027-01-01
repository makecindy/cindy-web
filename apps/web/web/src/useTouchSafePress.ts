import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { isEditableElement } from './responsive';

const TOUCH_TAP_SLOP_PX = 14;
const TOUCH_HIT_SLOP_PX = 10;
const SYNTHETIC_CLICK_GUARD_MS = 500;
const IME_SETTLE_POLL_MS = 10;
export const IME_SETTLE_MAX_WAIT_MS = 150;

interface TrackedTouch {
  id: number;
  startX: number;
  startY: number;
  moved: boolean;
  contextKey: string | undefined;
  imeRecoveryVersion: number;
}

interface SuppressedTouchClick {
  until: number;
  clientX: number;
  clientY: number;
}

export interface UseTouchSafePressOptions {
  disabled?: boolean;
  /**
   * Identifies the logical submission context (e.g. thread/group/modal + draft revision/target).
   * Any in-flight touch gesture or deferred IME submission is cancelled if this changes.
   */
  contextKey?: string;
  /**
   * Stable composer identity used to guard post-async blur dismissal (defaults to `contextKey`).
   * Keep this independent of draft revisions so an async send that clears the draft still
   * dismisses the keyboard cleanly while switching threads/groups cancels the pending blur.
   */
  blurContextKey?: string;
  /**
   * Returns whether the associated composer currently has an uncommitted IME composition.
   * When true on a touch tap, the active editable element is blurred first so WebKit/IME
   * commits its marked text before `onPress` reads and submits the draft.
   */
  isComposing?: () => boolean;
  /**
   * Optional monotonic token incremented when the composer clears a stuck IME state via a
   * timeout fallback (without receiving `compositionend`). If this token changes while a touch
   * tap is waiting for IME settlement, that pending tap is cancelled instead of sending
   * potentially uncommitted text, while subsequent taps can submit normally.
   */
  getImeRecoveryVersion?: () => number;
  /**
   * After a touch-activated press finishes, blur the previously focused editable element
   * so the mobile software keyboard dismisses cleanly. Returning false keeps focus intact
   * (for example, when a stashed draft was restored into the composer).
   */
  shouldBlurEditableAfterPress?: () => boolean;
}

export interface TouchSafePressHandlers<T extends HTMLElement = HTMLButtonElement> {
  onPointerDown: (event: ReactPointerEvent<T>) => void;
  onPointerCancel: (event: ReactPointerEvent<T>) => void;
  onTouchStart: (event: ReactTouchEvent<T>) => void;
  onTouchMove: (event: ReactTouchEvent<T>) => void;
  onTouchCancel: () => void;
  onTouchEnd: (event: ReactTouchEvent<T>) => void;
  onKeyDown: (event: ReactKeyboardEvent<T>) => void;
  onClick: (event: ReactMouseEvent<T>) => void;
}

function findTouchById(
  list: ReactTouchEvent['touches'] | ReactTouchEvent['changedTouches'],
  id: number,
) {
  for (let i = 0; i < list.length; i += 1) {
    const item = typeof list.item === 'function' ? list.item(i) : list[i];
    if (item && item.identifier === id) return item;
  }
  return null;
}

function getActiveEditable(doc: Document | null | undefined): HTMLElement | null {
  const active = doc?.activeElement;
  if (!active || !isEditableElement(active)) return null;
  return typeof (active as HTMLElement).blur === 'function' ? (active as HTMLElement) : null;
}

function isTargetRenderedAndHit(
  el: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert]') !== null) return false;
  const win = el.ownerDocument?.defaultView;
  if (win && typeof win.getComputedStyle === 'function') {
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    clientX >= rect.left - TOUCH_HIT_SLOP_PX &&
    clientX <= rect.right + TOUCH_HIT_SLOP_PX &&
    clientY >= rect.top - TOUCH_HIT_SLOP_PX &&
    clientY <= rect.bottom + TOUCH_HIT_SLOP_PX
  );
}

function isLikelyTouchSynthesizedClick(
  event: ReactMouseEvent<HTMLElement>,
  guard: SuppressedTouchClick,
): boolean {
  const nativeEvent = event.nativeEvent as MouseEvent & { pointerType?: string };
  const pointerType =
    typeof nativeEvent.pointerType === 'string' && nativeEvent.pointerType.length > 0
      ? nativeEvent.pointerType
      : null;
  if (pointerType !== null) {
    return pointerType === 'touch';
  }
  // Fallback when click has no known PointerEvent.pointerType (plain MouseEvent or empty ''):
  // keyboard, screen-reader / assistive-tech, and programmatic clicks dispatch detail === 0,
  // whereas touch-synthesized compatibility clicks dispatch detail >= 1.
  if (event.detail === 0) return false;
  if (event.clientX !== 0 || event.clientY !== 0) {
    const dist = Math.hypot(event.clientX - guard.clientX, event.clientY - guard.clientY);
    if (
      dist > TOUCH_TAP_SLOP_PX + TOUCH_HIT_SLOP_PX &&
      !isTargetRenderedAndHit(event.currentTarget, event.clientX, event.clientY)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Reliable press handlers for composer action buttons (Send / Stop) across desktop and mobile WebKit.
 *
 * On iOS Safari, tapping a button outside a focused `contenteditable` or `<textarea>` while the
 * software keyboard is open blurs the input and resizes `visualViewport` before synthetic `click`
 * dispatch completes, causing the first tap to only dismiss the keyboard without firing `onClick`.
 * Handling confirmed single-finger taps directly on `touchend` (while suppressing the trailing
 * synthetic `click` and letting active IME compositions commit on blur first) makes the first tap
 * execute immediately without affecting desktop mouse, keyboard, or assistive-tech `click` flows.
 */
export function useTouchSafePress<T extends HTMLElement = HTMLButtonElement>(
  onPress: () => unknown,
  options: UseTouchSafePressOptions = {},
): TouchSafePressHandlers<T> {
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const disabledRef = useRef(Boolean(options.disabled));
  disabledRef.current = Boolean(options.disabled);
  const contextKeyRef = useRef(options.contextKey);
  contextKeyRef.current = options.contextKey;
  const effectiveBlurContextKey = options.blurContextKey ?? options.contextKey;
  const blurContextKeyRef = useRef(effectiveBlurContextKey);
  blurContextKeyRef.current = effectiveBlurContextKey;
  const isComposingRef = useRef(options.isComposing);
  isComposingRef.current = options.isComposing;
  const getImeRecoveryVersionRef = useRef(options.getImeRecoveryVersion);
  getImeRecoveryVersionRef.current = options.getImeRecoveryVersion;
  const shouldBlurRef = useRef(options.shouldBlurEditableAfterPress);
  shouldBlurRef.current = options.shouldBlurEditableAfterPress;

  const touchRef = useRef<TrackedTouch | null>(null);
  const suppressedTouchClickRef = useRef<SuppressedTouchClick | null>(null);
  const cleanupMultiTouchRef = useRef<(() => void) | null>(null);
  const cancelPendingImeSubmitRef = useRef<(() => void) | null>(null);
  const pendingImeRecoveryVersionRef = useRef<number | null>(null);
  const cancelPendingAsyncBlurRef = useRef<(() => void) | null>(null);
  const armedSubmitContextRef = useRef<{
    active: boolean;
    contextKey: string | undefined;
    imeRecoveryVersion: number;
  }>({
    active: false,
    contextKey: undefined,
    imeRecoveryVersion: 0,
  });
  const [submitTick, setSubmitTick] = useState(0);

  const readImeRecoveryVersion = () => getImeRecoveryVersionRef.current?.() ?? 0;

  const clearTrackedTouch = () => {
    touchRef.current = null;
    if (cleanupMultiTouchRef.current) {
      cleanupMultiTouchRef.current();
      cleanupMultiTouchRef.current = null;
    }
  };

  const cancelPendingImeWork = () => {
    armedSubmitContextRef.current = {
      active: false,
      contextKey: undefined,
      imeRecoveryVersion: 0,
    };
    pendingImeRecoveryVersionRef.current = null;
    if (cancelPendingImeSubmitRef.current) {
      cancelPendingImeSubmitRef.current();
      cancelPendingImeSubmitRef.current = null;
    }
  };

  const cancelStaleRecoveredImeWait = () => {
    if (
      cancelPendingImeSubmitRef.current !== null &&
      pendingImeRecoveryVersionRef.current !== null &&
      readImeRecoveryVersion() !== pendingImeRecoveryVersionRef.current
    ) {
      cancelPendingImeWork();
    }
  };

  const cancelPendingAsyncBlur = () => {
    if (cancelPendingAsyncBlurRef.current) {
      cancelPendingAsyncBlurRef.current();
      cancelPendingAsyncBlurRef.current = null;
    }
  };

  useEffect(() => {
    // Cancel deferred IME submission from the previous submission context, while keeping any active
    // `touchRef` (with its originating `contextKey`) and `suppressedTouchClickRef` so a release or
    // trailing synthetic `click` from the old context cannot activate the newly rendered composer.
    cancelPendingImeWork();
  }, [options.contextKey]);

  useEffect(() => {
    cancelPendingAsyncBlur();
  }, [effectiveBlurContextKey]);

  useEffect(() => {
    if (!armedSubmitContextRef.current.active) return;
    const expectedContextKey = armedSubmitContextRef.current.contextKey;
    const expectedImeRecoveryVersion = armedSubmitContextRef.current.imeRecoveryVersion;
    armedSubmitContextRef.current = {
      active: false,
      contextKey: undefined,
      imeRecoveryVersion: 0,
    };
    if (expectedContextKey !== contextKeyRef.current) return;
    if (expectedImeRecoveryVersion !== readImeRecoveryVersion()) return;
    if (disabledRef.current || Boolean(isComposingRef.current?.())) return;
    void onPressRef.current();
  }, [submitTick]);

  useEffect(() => {
    return () => {
      clearTrackedTouch();
      suppressedTouchClickRef.current = null;
      cancelPendingImeWork();
      cancelPendingAsyncBlur();
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<T>) => {
    if (event.pointerType && event.pointerType !== 'touch') {
      suppressedTouchClickRef.current = null;
    }
  };

  const onPointerCancel = (event: ReactPointerEvent<T>) => {
    if (event.pointerType === 'touch') {
      clearTrackedTouch();
    }
  };

  const onTouchStart = (event: ReactTouchEvent<T>) => {
    clearTrackedTouch();
    if (disabledRef.current || event.touches.length !== 1) return;
    const touch =
      typeof event.touches.item === 'function' ? event.touches.item(0) : event.touches[0];
    if (!touch) return;
    if (!isTargetRenderedAndHit(event.currentTarget, touch.clientX, touch.clientY)) return;

    const tracked: TrackedTouch = {
      id: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      moved: false,
      contextKey: contextKeyRef.current,
      imeRecoveryVersion: readImeRecoveryVersion(),
    };
    touchRef.current = tracked;

    // Cancel the tap if a second finger touches anywhere else on the document before release.
    const doc = event.currentTarget.ownerDocument;
    if (doc && typeof doc.addEventListener === 'function') {
      const onDocTouchStart = (docEv: Event) => {
        const te = docEv as TouchEvent;
        const activeTouches = te.touches?.length ?? 0;
        const changed = te.changedTouches;
        let hasOtherContact = activeTouches > 1;
        if (!hasOtherContact && changed) {
          for (let i = 0; i < changed.length; i += 1) {
            const item = typeof changed.item === 'function' ? changed.item(i) : changed[i];
            if (item && item.identifier !== tracked.id) {
              hasOtherContact = true;
              break;
            }
          }
        }
        if (hasOtherContact) {
          clearTrackedTouch();
        }
      };
      doc.addEventListener('touchstart', onDocTouchStart, { capture: true, passive: true });
      cleanupMultiTouchRef.current = () => {
        doc.removeEventListener('touchstart', onDocTouchStart, true);
      };
    }
  };

  const onTouchMove = (event: ReactTouchEvent<T>) => {
    const tracked = touchRef.current;
    if (!tracked || tracked.moved) return;
    if (event.touches.length > 1) {
      clearTrackedTouch();
      return;
    }
    const touch =
      findTouchById(event.touches, tracked.id) ?? findTouchById(event.changedTouches, tracked.id);
    if (!touch) {
      tracked.moved = true;
      return;
    }
    if (Math.hypot(touch.clientX - tracked.startX, touch.clientY - tracked.startY) > TOUCH_TAP_SLOP_PX) {
      tracked.moved = true;
    }
  };

  const onTouchCancel = () => {
    clearTrackedTouch();
  };

  const onTouchEnd = (event: ReactTouchEvent<T>) => {
    const tracked = touchRef.current;
    clearTrackedTouch();
    if (!tracked || tracked.moved || event.touches.length > 0) return;

    const touch = findTouchById(event.changedTouches, tracked.id);
    if (!touch) return;

    if (
      tracked.contextKey !== contextKeyRef.current ||
      tracked.imeRecoveryVersion !== readImeRecoveryVersion()
    ) {
      if (event.cancelable) {
        event.preventDefault();
      }
      suppressedTouchClickRef.current = {
        until: Date.now() + SYNTHETIC_CLICK_GUARD_MS,
        clientX: touch.clientX,
        clientY: touch.clientY,
      };
      return;
    }

    if (disabledRef.current) return;

    if (Math.hypot(touch.clientX - tracked.startX, touch.clientY - tracked.startY) > TOUCH_TAP_SLOP_PX) {
      return;
    }
    if (!isTargetRenderedAndHit(event.currentTarget, touch.clientX, touch.clientY)) return;

    if (event.cancelable) {
      event.preventDefault();
    }
    suppressedTouchClickRef.current = {
      until: Date.now() + SYNTHETIC_CLICK_GUARD_MS,
      clientX: touch.clientX,
      clientY: touch.clientY,
    };

    cancelStaleRecoveredImeWait();
    if (cancelPendingImeSubmitRef.current !== null || armedSubmitContextRef.current.active) return;

    const originContextKey = tracked.contextKey;
    const originBlurContextKey = blurContextKeyRef.current;
    const activeEditable = getActiveEditable(event.currentTarget.ownerDocument);
    const composing = Boolean(isComposingRef.current?.());

    if (composing) {
      let settled = false;
      let timerId: ReturnType<typeof setTimeout> | null = null;
      const startedAt = Date.now();
      const originImeRecoveryVersion = readImeRecoveryVersion();

      const cleanup = () => {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        activeEditable?.removeEventListener('compositionend', onCompositionEnd);
        if (cancelPendingImeSubmitRef.current === cancel) {
          cancelPendingImeSubmitRef.current = null;
          pendingImeRecoveryVersionRef.current = null;
        }
      };

      const cancel = () => {
        settled = true;
        cleanup();
      };

      const trySubmit = () => {
        timerId = null;
        if (settled) return;
        if (
          contextKeyRef.current !== originContextKey ||
          readImeRecoveryVersion() !== originImeRecoveryVersion
        ) {
          cancel();
          return;
        }
        const stillComposing = Boolean(isComposingRef.current?.());
        const elapsed = Date.now() - startedAt;
        if (stillComposing) {
          if (elapsed < IME_SETTLE_MAX_WAIT_MS) {
            timerId = setTimeout(trySubmit, IME_SETTLE_POLL_MS);
            return;
          }
          // Composition never settled within the window: cancel instead of sending uncommitted text.
          cancel();
          return;
        }
        settled = true;
        cleanup();
        if (!disabledRef.current) {
          // Arm submission through a React state tick so the effect runs strictly after React
          // commits any pending prompt/target updates produced during IME settlement.
          armedSubmitContextRef.current = {
            active: true,
            contextKey: originContextKey,
            imeRecoveryVersion: originImeRecoveryVersion,
          };
          setSubmitTick((n) => n + 1);
        }
      };

      const onCompositionEnd = () => {
        if (settled) return;
        if (timerId !== null) {
          clearTimeout(timerId);
        }
        // Let ProseMirror's microtask DOMObserver flush and MarkdownComposer's compositionend
        // macrotask settlement finish before reading and submitting the committed draft.
        timerId = setTimeout(trySubmit, 0);
      };

      cancelPendingImeSubmitRef.current = cancel;
      pendingImeRecoveryVersionRef.current = originImeRecoveryVersion;
      if (activeEditable) {
        activeEditable.addEventListener('compositionend', onCompositionEnd);
        activeEditable.blur();
      }
      if (!settled && timerId === null) {
        timerId = setTimeout(trySubmit, 0);
      }
      return;
    }

    if (cancelPendingAsyncBlurRef.current) {
      cancelPendingAsyncBlurRef.current();
      cancelPendingAsyncBlurRef.current = null;
    }

    const tryBlurActiveEditable = (): boolean => {
      if (!activeEditable) return true;
      if (activeEditable.ownerDocument?.activeElement !== activeEditable) return true;
      if (shouldBlurRef.current && !shouldBlurRef.current()) return false;
      activeEditable.blur();
      return true;
    };

    const result = onPressRef.current();
    const handledSynchronously = tryBlurActiveEditable();
    if (
      !handledSynchronously &&
      activeEditable &&
      result &&
      typeof (result as PromiseLike<unknown>).then === 'function'
    ) {
      let uninterrupted = true;
      const onEditableBlur = () => {
        uninterrupted = false;
        cleanupAsyncBlur();
      };
      const cleanupAsyncBlur = () => {
        activeEditable.removeEventListener('blur', onEditableBlur);
        if (cancelPendingAsyncBlurRef.current === cancelAsyncBlur) {
          cancelPendingAsyncBlurRef.current = null;
        }
      };
      const cancelAsyncBlur = () => {
        uninterrupted = false;
        cleanupAsyncBlur();
      };
      cancelPendingAsyncBlurRef.current = cancelAsyncBlur;
      activeEditable.addEventListener('blur', onEditableBlur);
      const finishAsyncBlur = () => {
        const shouldRun = uninterrupted && blurContextKeyRef.current === originBlurContextKey;
        cleanupAsyncBlur();
        if (shouldRun) {
          tryBlurActiveEditable();
        }
      };
      void Promise.resolve(result).then(finishAsyncBlur, finishAsyncBlur);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<T>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      suppressedTouchClickRef.current = null;
    }
  };

  const onClick = (event: ReactMouseEvent<T>) => {
    const guard = suppressedTouchClickRef.current;
    if (guard) {
      if (Date.now() >= guard.until) {
        suppressedTouchClickRef.current = null;
      } else if (isLikelyTouchSynthesizedClick(event, guard)) {
        suppressedTouchClickRef.current = null;
        return;
      }
    }
    cancelStaleRecoveredImeWait();
    if (
      disabledRef.current ||
      cancelPendingImeSubmitRef.current !== null ||
      armedSubmitContextRef.current.active
    ) {
      return;
    }
    void onPressRef.current();
  };

  return {
    onPointerDown,
    onPointerCancel,
    onTouchStart,
    onTouchMove,
    onTouchCancel,
    onTouchEnd,
    onKeyDown,
    onClick,
  };
}
