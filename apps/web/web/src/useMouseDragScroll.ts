import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';

const DRAG_THRESHOLD_PX = 5;

/**
 * Lets a mouse drag a horizontally overflowing strip with the left button.
 * The pointer is captured only once the press has become a drag, so plain clicks stay native.
 * Classes for CSS: `dragging` during a drag; `free-scroll` from then until the next wheel or
 * touch, so scroll snapping does not pull the strip away from where it was dropped.
 */
export function useMouseDragScroll() {
  const [dragging, setDragging] = useState(false);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  const onPointerDown = useCallback((down: PointerEvent<HTMLElement>) => {
    const strip = down.currentTarget;
    // React also bubbles presses from menus portalled out of the strip.
    if (!strip.contains(down.target as Node)) return;
    if (down.pointerType !== 'mouse') {
      strip.classList.remove('free-scroll');
      return;
    }
    // Ctrl+click is the context menu on macOS.
    if (down.button !== 0 || down.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;

    cancel.current?.();
    const { pointerId, clientX: startX } = down;
    const focusedBefore = document.activeElement;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let phase: 'pressed' | 'dragging' | 'ended' = 'pressed';
    let originX = 0;
    let originLeft = 0;

    const endDrag = () => {
      if (phase !== 'dragging') return;
      phase = 'ended';
      strip.classList.remove('dragging');
      if (strip.hasPointerCapture?.(pointerId)) strip.releasePointerCapture(pointerId);
      setDragging(false);
    };
    const finish = () => {
      endDrag();
      listeners.abort();
    };
    // The click follows the release, so keep swallowing it until the current event is done.
    const release = () => {
      endDrag();
      if (phase === 'ended') setTimeout(finish, 0);
      else finish();
    };
    // The button may still be down: stop moving, but wait for the release and its click.
    const interrupt = () => {
      endDrag();
      if (phase !== 'ended') finish();
    };
    cancel.current = finish;

    window.addEventListener(
      'pointermove',
      (move) => {
        if (move.pointerId !== pointerId) return;
        if (!(move.buttons & 1)) {
          release();
          return;
        }
        const moved = move.clientX - startX;
        if (phase === 'pressed' && Math.abs(moved) >= DRAG_THRESHOLD_PX) {
          phase = 'dragging';
          // Start from the threshold: no jump, and a fast first move still counts.
          originX = startX + Math.sign(moved) * DRAG_THRESHOLD_PX;
          originLeft = strip.scrollLeft;
          strip.classList.add('dragging', 'free-scroll');
          strip.setPointerCapture?.(pointerId);
          // Dragging is not choosing: drop the focus this press gave to an item.
          const focused = document.activeElement;
          if (focused !== focusedBefore && strip.contains(focused)) (focused as HTMLElement).blur();
          setDragging(true);
        }
        if (phase === 'dragging') strip.scrollLeft = originLeft - (move.clientX - originX);
      },
      options,
    );
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId === pointerId) release();
      },
      options,
    );
    window.addEventListener(
      'click',
      (click) => {
        // `detail` is 0 for keyboard and scripted clicks.
        if (phase === 'pressed' || click.detail === 0) return;
        click.preventDefault();
        click.stopPropagation();
      },
      options,
    );
    window.addEventListener('pointerdown', finish, options);
    for (const type of ['pointercancel', 'lostpointercapture', 'contextmenu']) {
      window.addEventListener(type, interrupt, options);
    }
    // Not captured: that would also report elements losing focus.
    window.addEventListener('blur', interrupt, { signal: listeners.signal });
  }, []);

  const onWheel = useCallback((event: { currentTarget: HTMLElement }) => {
    event.currentTarget.classList.remove('free-scroll');
  }, []);

  return { dragging, onPointerDown, onWheel };
}
