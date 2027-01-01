import { COARSE_TOUCH_MEDIA_QUERY, isEditableElement } from './responsive';
import { isScrolledInnerBox } from './transcriptScrollAnchor';

/** How long a gesture explains the scroll events that follow it (wheel, key and drag easing). */
export const USER_SCROLL_MS = 500;
/** How long a viewport, focus or send change explains scroll events nobody asked for. */
export const LAYOUT_SHIFT_MS = 1_000;

export const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

const TOUCH_SLOP_PX = 2;
const REVEAL_EVENT = 'nara:reveal';

/**
 * Scrolls something the reader asked to see into view, letting a followed transcript go there.
 * Does nothing when they have sent a message since `requestedAt`.
 */
export function revealForReader(
  target: HTMLElement,
  options: ScrollIntoViewOptions,
  requestedAt = Date.now(),
): void {
  const request = new CustomEvent(REVEAL_EVENT, {
    bubbles: true,
    cancelable: true,
    detail: requestedAt,
  });
  if (target.dispatchEvent(request)) target.scrollIntoView?.(options);
}

/**
 * Tells a reader moving a transcript apart from the browser moving it.
 *
 * `scroll` events carry no cause, and mobile browsers emit them while the software keyboard
 * opens or closes, focus moves, or the viewport is resized. A transcript that follows its end
 * may only stop following when the reader asked for it.
 */
export interface ScrollIntent {
  /**
   * Listens for gestures on `el` and for viewport and focus changes around it. Calls
   * `onEditingEnd` once the reader has left a field inside `el` and any press is over.
   */
  attach: (el: HTMLElement, onEditingEnd?: () => void) => () => void;
  /** The reader is moving the transcript, or did a moment ago. */
  isUserScroll: () => boolean;
  /**
   * A send, or a software keyboard coming or going, is moving the layout. Never true during
   * `isUserScroll`.
   */
  isLayoutShift: () => boolean;
  /** A press, or a find match, inside the transcript may have just expanded something. */
  mayHaveOpened: () => boolean;
  /** The reader is typing in something inside the transcript, so it must not move by itself. */
  isEditing: () => boolean;
  /** Keeps what the reader is typing in visible after the viewport shrank around it. */
  keepEditedInView: () => void;
  noteLayoutShift: () => void;
  /** A scroll that code performs because the reader asked to go somewhere else. */
  noteUserScroll: () => void;
  /** Clears a prior scroll gesture when the reader explicitly asks to return to the end. */
  clearUserScroll: () => void;
  /** Sending asks for the latest message, which overrides any gesture before it. */
  noteSend: () => void;
}

function hasTouch(): boolean {
  return (
    navigator.maxTouchPoints > 0 ||
    Boolean(window.matchMedia?.(COARSE_TOUCH_MEDIA_QUERY)?.matches)
  );
}

function isNestedScrollTarget(
  target: EventTarget | null,
  container: HTMLElement,
  deltaY = 0,
): boolean {
  if (isScrolledInnerBox(target, container)) return true;
  if (deltaY <= 0) return false;
  let node =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  while (node && node !== container) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = container.ownerDocument.defaultView?.getComputedStyle?.(node)?.overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

export function createScrollIntent(): ScrollIntent {
  let userAt = Number.NEGATIVE_INFINITY;
  let shiftAt = Number.NEGATIVE_INFINITY;
  let openedAt = Number.NEGATIVE_INFINITY;
  let mouseHeld = false;
  let edited: HTMLElement | null = null;
  let sentAt = Number.NEGATIVE_INFINITY;

  const reset = () => {
    userAt = shiftAt = openedAt = Number.NEGATIVE_INFINITY;
    mouseHeld = false;
    edited = null;
  };
  const noteUserScroll = () => {
    userAt = Date.now();
  };
  // Only a software keyboard makes browsers roll the scroll position back. Elsewhere a jump right
  // after a resize may come from the browser's own find bar opening, and belongs to the reader.
  const noteLayoutShift = () => {
    if (hasTouch()) shiftAt = Date.now();
  };
  const isUserScroll = () => mouseHeld || Date.now() - userAt < USER_SCROLL_MS;

  const attach = (el: HTMLElement, onEditingEnd?: () => void): (() => void) => {
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const vv = win.visualViewport;
    let touchStartY: number | null = null;
    let editingEndTimer: number | undefined;

    // Leaving a field is often the first half of pressing a button next to it, so wait for that.
    const scheduleEditingEnd = () => {
      win.clearTimeout(editingEndTimer);
      editingEndTimer = win.setTimeout(() => {
        if (mouseHeld) return scheduleEditingEnd();
        edited = null;
        onEditingEnd?.();
      }, USER_SCROLL_MS);
    };

    const onWheel = (event: WheelEvent) => {
      if (
        event.deltaY &&
        !event.ctrlKey &&
        !event.metaKey &&
        !isNestedScrollTarget(event.target, el, event.deltaY)
      ) {
        noteUserScroll();
      }
    };
    // Covers dragging the scrollbar and selecting text past the edge. Touch reports `touchmove`.
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (event.button !== undefined && event.button !== 0) return;
      if (event.ctrlKey) return;
      mouseHeld = true;
    };
    const onPointerEnd = () => {
      if (!mouseHeld) return;
      mouseHeld = false;
      noteUserScroll();
    };
    const onContextMenu = () => {
      mouseHeld = false;
    };
    const onTouchStart = (event: TouchEvent) => {
      touchStartY = isScrolledInnerBox(event.target, el)
        ? null
        : (event.touches[0]?.clientY ?? null);
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined || touchStartY === null) return;
      const scrollDeltaY = touchStartY - y;
      if (Math.abs(scrollDeltaY) <= TOUCH_SLOP_PX) return;
      if (isNestedScrollTarget(event.target, el, scrollDeltaY)) return;
      noteUserScroll();
    };
    const onClick = (event: MouseEvent) => {
      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      if (isEditableElement(target)) return;
      const selection = win.getSelection?.();
      if (selection && !selection.isCollapsed) return;
      openedAt = Date.now();
    };
    // The browser's find bar opens a collapsed message to show a match in it.
    const onBeforeMatch = () => {
      openedAt = Date.now();
      noteUserScroll();
    };
    const onReveal = (event: Event) => {
      if ((event as CustomEvent<number>).detail < sentAt) event.preventDefault();
      else noteUserScroll();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!SCROLL_KEYS.has(event.key) || isEditableElement(event.target as Element | null)) return;
      const target = event.target as Element | null;
      if (target && target !== doc.body && target !== doc.documentElement && !el.contains(target)) {
        return;
      }
      noteUserScroll();
    };
    const onFocusChange = (event: FocusEvent) => {
      const target = event.target as Element | null;
      if (el.contains(target)) {
        // The browser scrolls a control into view when the reader tabs to it.
        if (event.type === 'focusin') noteUserScroll();
        if (event.type === 'focusout') {
          if (edited) scheduleEditingEnd();
        } else if (isEditableElement(target)) {
          win.clearTimeout(editingEndTimer);
          editingEndTimer = undefined;
          edited = target as HTMLElement;
        }
        return;
      }
      if (!isEditableElement(target)) return;
      let endedEditing = false;
      if (event.type === 'focusin' && edited) {
        win.clearTimeout(editingEndTimer);
        editingEndTimer = undefined;
        edited = null;
        endedEditing = true;
      }
      if (hasTouch()) {
        userAt = Number.NEGATIVE_INFINITY;
        noteLayoutShift();
      }
      if (endedEditing) onEditingEnd?.();
    };

    const passive = { capture: true, passive: true } as const;
    el.addEventListener('wheel', onWheel, passive);
    el.addEventListener('pointerdown', onPointerDown, passive);
    el.addEventListener('touchstart', onTouchStart, passive);
    el.addEventListener('touchmove', onTouchMove, passive);
    el.addEventListener('click', onClick, true);
    el.addEventListener('beforematch', onBeforeMatch, true);
    el.addEventListener(REVEAL_EVENT, onReveal);
    win.addEventListener('pointerup', onPointerEnd, true);
    win.addEventListener('pointercancel', onPointerEnd, true);
    win.addEventListener('contextmenu', onContextMenu, true);
    win.addEventListener('blur', onPointerEnd);
    win.addEventListener('resize', noteLayoutShift);
    win.addEventListener('scroll', noteLayoutShift, { passive: true });
    vv?.addEventListener('resize', noteLayoutShift);
    vv?.addEventListener('scroll', noteLayoutShift);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('focusin', onFocusChange, true);
    doc.addEventListener('focusout', onFocusChange, true);
    return () => {
      // The next conversation starts from a clean slate.
      reset();
      win.clearTimeout(editingEndTimer);
      el.removeEventListener('wheel', onWheel, true);
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('touchstart', onTouchStart, true);
      el.removeEventListener('touchmove', onTouchMove, true);
      el.removeEventListener('click', onClick, true);
      el.removeEventListener('beforematch', onBeforeMatch, true);
      el.removeEventListener(REVEAL_EVENT, onReveal);
      win.removeEventListener('pointerup', onPointerEnd, true);
      win.removeEventListener('pointercancel', onPointerEnd, true);
      win.removeEventListener('contextmenu', onContextMenu, true);
      win.removeEventListener('blur', onPointerEnd);
      win.removeEventListener('resize', noteLayoutShift);
      win.removeEventListener('scroll', noteLayoutShift);
      vv?.removeEventListener('resize', noteLayoutShift);
      vv?.removeEventListener('scroll', noteLayoutShift);
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('focusin', onFocusChange, true);
      doc.removeEventListener('focusout', onFocusChange, true);
    };
  };

  return {
    attach,
    isUserScroll,
    isLayoutShift: () => !isUserScroll() && Date.now() - shiftAt < LAYOUT_SHIFT_MS,
    mayHaveOpened: () => Date.now() - openedAt < USER_SCROLL_MS,
    isEditing: () => edited !== null && edited.isConnected,
    keepEditedInView: () => {
      if (edited && edited === edited.ownerDocument.activeElement) {
        edited.scrollIntoView?.({ block: 'nearest' });
      }
    },
    noteLayoutShift,
    noteUserScroll,
    clearUserScroll: () => {
      userAt = openedAt = Number.NEGATIVE_INFINITY;
    },
    noteSend: () => {
      reset();
      sentAt = shiftAt = Date.now();
    },
  };
}

/**
 * Runs `release` when the touch that began on `target` ends. Touch events keep going to the node
 * they began on, so once React replaces that node no ancestor hears about the end.
 */
export function onTouchRelease(target: EventTarget, release: () => void): void {
  const end = () => {
    target.removeEventListener('touchend', end);
    target.removeEventListener('touchcancel', end);
    release();
  };
  target.addEventListener('touchend', end);
  target.addEventListener('touchcancel', end);
}
