import { Component, type ReactNode } from 'react';
import { NON_OVERFLOW_TOLERANCE_PX, isViewportResizeClamp, type ScrollBaseline } from './responsive';

const COLLAPSED_FOLD_SELECTOR =
  '.nara-fold-section[data-open="false"], .nara-activity-body[data-open="false"]';

const SUB_BLOCK_SELECTOR =
  'h1, h2, h3, h4, h5, h6, p, pre, li, blockquote, table, .nara-code-block, .nara-activity-item';

const MAX_VISIBLE_ANCHORS = 6;

export interface TranscriptAnchoredItem {
  key: string;
  /** Y offset of the element's top edge in the scroll container's content coordinate space. */
  contentTop: number;
  /** Optional direct element reference (e.g. inner visible block or clicked disclosure header). */
  subNode?: HTMLElement;
  subContentTop?: number;
  /** When true, only `subNode` is used for matching (never fall back to the straddling outer `key`). */
  subNodeOnly?: boolean;
}

export interface TranscriptScrollSnapshot {
  anchors: TranscriptAnchoredItem[];
  fallbackWrappers: TranscriptAnchoredItem[];
  prevScrollHeight: number;
  prevScrollTop: number;
  /**
   * Clicked disclosure toggle preserved across non-overflowing frames (opening animations,
   * transient running-preview swaps, and deferred work-detail fetches) while `aria-expanded="true"`.
   */
  pinnedToggle?: HTMLElement;
}

export interface TranscriptAnchorShiftResult {
  shift: number;
  /** Which item in `snapshot` produced `shift`, so only its coordinate carries sub-pixel residuals. */
  matched?: {
    item: TranscriptAnchoredItem;
    usedSubNode: boolean;
  };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isHiddenInFold(node: HTMLElement): boolean {
  return Boolean(node.closest(COLLAPSED_FOLD_SELECTOR));
}

function isInsideInnerVerticalScrollbox(node: HTMLElement, boundary: HTMLElement): boolean {
  let parent = node.parentElement;
  while (parent && parent !== boundary) {
    if (parent.scrollHeight > parent.clientHeight + 1) {
      const overflowY = window.getComputedStyle(parent).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

function findVisibleSubBlock(
  item: HTMLElement,
  containerTop: number,
  containerBottom: number,
  scrollTop: number,
): { subNode: HTMLElement; subContentTop: number; startsInside: boolean } | null {
  const candidates = item.querySelectorAll<HTMLElement>(SUB_BLOCK_SELECTOR);
  let straddling: { subNode: HTMLElement; subContentTop: number; startsInside: boolean } | null =
    null;
  for (const child of candidates) {
    if (isHiddenInFold(child) || isInsideInnerVerticalScrollbox(child, item)) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom <= containerTop) continue;
    if (rect.top >= containerBottom) break;
    const contentTop = scrollTop + (rect.top - containerTop);
    if (rect.top >= containerTop - 1) {
      return { subNode: child, subContentTop: contentTop, startsInside: true };
    }
    if (!straddling) {
      straddling = { subNode: child, subContentTop: contentTop, startsInside: false };
    }
  }
  return straddling;
}

/**
 * Captures visible anchor elements inside a scrollable transcript using `contentTop`
 * (`scrollTop + (rect.top - containerRect.top)`), which is invariant to concurrent user
 * scrolling and directly measures layout shifts above each anchor.
 *
 * Leaf items starting inside the viewport (`rect.top >= containerRect.top - 1`) are
 * prioritized over items straddling the top edge so a collapsing fold partially above the
 * viewport never masks the shift of the visible content below it. Enclosing wrapper nodes
 * (e.g. `TurnFold` / `RelayFold`) are collected from visible leaves' ancestors as last-resort
 * fallbacks without breaking binary-search monotonicity.
 */
export function captureTranscriptScrollSnapshot(
  container: HTMLElement,
  itemSelector: string,
  keyAttr: string,
): TranscriptScrollSnapshot | null {
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return null;

  const allNodes = container.querySelectorAll<HTMLElement>(itemSelector);
  const leaves: HTMLElement[] = [];
  const wrappers: HTMLElement[] = [];
  for (let i = 0; i < allNodes.length; i += 1) {
    const node = allNodes[i]!;
    if (i + 1 < allNodes.length && node.contains(allNodes[i + 1]!)) {
      wrappers.push(node);
      continue;
    }
    leaves.push(node);
  }
  const count = leaves.length;
  if (count === 0) {
    return {
      anchors: [],
      fallbackWrappers: [],
      prevScrollHeight: container.scrollHeight,
      prevScrollTop: container.scrollTop,
    };
  }

  // Binary-search over non-nested leaf nodes (monotonically ordered in Y) for the earliest
  // laid-out leaf whose bottom edge extends into the viewport.
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    let probe = mid;
    let probeRect: DOMRect | null = null;
    while (probe < hi) {
      const candidate = leaves[probe]!;
      const rect = candidate.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        probeRect = rect;
        break;
      }
      probe += 1;
    }
    if (!probeRect) {
      hi = mid;
      continue;
    }
    if (probeRect.bottom <= containerRect.top) {
      lo = probe + 1;
    } else {
      hi = mid;
    }
  }

  const scrollTop = container.scrollTop;
  const straddlingSubAnchors: TranscriptAnchoredItem[] = [];
  const startingInside: TranscriptAnchoredItem[] = [];
  const straddlingLeaves: TranscriptAnchoredItem[] = [];
  const fallbackWrappers: TranscriptAnchoredItem[] = [];
  const seenKeys = new Set<string>();
  const seenWrapperKeys = new Set<string>();

  const recordEnclosingWrappers = (leaf: HTMLElement) => {
    let parent = leaf.parentElement?.closest<HTMLElement>(itemSelector) ?? null;
    while (parent && container.contains(parent)) {
      const wrapperKey = parent.getAttribute(keyAttr);
      if (wrapperKey && !seenWrapperKeys.has(wrapperKey) && !isHiddenInFold(parent)) {
        const wRect = parent.getBoundingClientRect();
        if (wRect.height > 0 || wRect.width > 0) {
          seenWrapperKeys.add(wrapperKey);
          if (fallbackWrappers.length < MAX_VISIBLE_ANCHORS) {
            fallbackWrappers.push({
              key: wrapperKey,
              contentTop: scrollTop + (wRect.top - containerRect.top),
            });
          }
        }
      }
      parent = parent.parentElement?.closest<HTMLElement>(itemSelector) ?? null;
    }
  };

  for (let i = lo; i < count; i += 1) {
    const node = leaves[i]!;
    if (isHiddenInFold(node)) continue;
    const key = node.getAttribute(keyAttr);
    if (!key || seenKeys.has(key)) continue;

    const rect = node.getBoundingClientRect();
    if (rect.height <= 0 && rect.width <= 0) continue;
    if (rect.bottom <= containerRect.top) continue;
    if (rect.top >= containerRect.bottom) {
      if (startingInside.length > 0 || straddlingLeaves.length > 0) break;
      continue;
    }

    seenKeys.add(key);
    recordEnclosingWrappers(node);
    const contentTop = scrollTop + (rect.top - containerRect.top);

    if (rect.top >= containerRect.top - 1) {
      if (startingInside.length < MAX_VISIBLE_ANCHORS) {
        startingInside.push({ key, contentTop });
      }
      if (startingInside.length >= MAX_VISIBLE_ANCHORS) break;
    } else if (straddlingLeaves.length < 2) {
      const sub = findVisibleSubBlock(node, containerRect.top, containerRect.bottom, scrollTop);
      if (sub?.startsInside && straddlingSubAnchors.length < 2) {
        // Promote an inner block starting inside the viewport ahead of later rows (so growth
        // below the currently read paragraph never scrolls it away), but mark `subNodeOnly` so
        // if a straddling fold closes and hides the sub-block, matching skips straight to
        // `startingInside` instead of falling back to the fold's unmoving outer top.
        straddlingSubAnchors.push({
          key,
          contentTop,
          subNode: sub.subNode,
          subContentTop: sub.subContentTop,
          subNodeOnly: true,
        });
        straddlingLeaves.push({ key, contentTop });
      } else {
        straddlingLeaves.push({
          key,
          contentTop,
          ...(sub ? { subNode: sub.subNode, subContentTop: sub.subContentTop } : {}),
        });
      }
    }
  }

  const anchors = [...straddlingSubAnchors, ...startingInside, ...straddlingLeaves].slice(
    0,
    MAX_VISIBLE_ANCHORS,
  );

  // If no non-hidden leaf was visible (e.g. only a closing TurnFold wrapper is in view while
  // its keyed descendants are hidden or offscreen), capture visible wrappers directly.
  if (anchors.length === 0 && fallbackWrappers.length === 0 && wrappers.length > 0) {
    const wrapperStartingInside: TranscriptAnchoredItem[] = [];
    const wrapperStraddling: TranscriptAnchoredItem[] = [];
    for (const wrapper of wrappers) {
      if (isHiddenInFold(wrapper)) continue;
      const wrapperKey = wrapper.getAttribute(keyAttr);
      if (!wrapperKey || seenWrapperKeys.has(wrapperKey)) continue;
      const wRect = wrapper.getBoundingClientRect();
      if (wRect.height <= 0 && wRect.width <= 0) continue;
      if (wRect.bottom <= containerRect.top || wRect.top >= containerRect.bottom) continue;
      seenWrapperKeys.add(wrapperKey);
      const item: TranscriptAnchoredItem = {
        key: wrapperKey,
        contentTop: scrollTop + (wRect.top - containerRect.top),
      };
      if (wRect.top >= containerRect.top - 1) {
        if (wrapperStartingInside.length < MAX_VISIBLE_ANCHORS) {
          wrapperStartingInside.push(item);
        }
      } else if (wrapperStraddling.length < 2) {
        wrapperStraddling.push(item);
      }
    }
    fallbackWrappers.push(
      ...[...wrapperStartingInside, ...wrapperStraddling].slice(0, MAX_VISIBLE_ANCHORS),
    );
  }

  return {
    anchors,
    fallbackWrappers,
    prevScrollHeight: container.scrollHeight,
    prevScrollTop: scrollTop,
  };
}

/**
 * Captures a snapshot pinned to a specific element (such as a fold disclosure header the user
 * just clicked to expand), falling back to the normal visible transcript anchors if that node
 * unmounts.
 */
export function capturePinnedElementScrollSnapshot(
  container: HTMLElement,
  element: HTMLElement,
  itemSelector: string,
  keyAttr: string,
  options?: { preserveWhileExpanded?: boolean },
): TranscriptScrollSnapshot | null {
  const base = captureTranscriptScrollSnapshot(container, itemSelector, keyAttr);
  const pinnedToggle = options?.preserveWhileExpanded ? element : undefined;
  const withPin = (snapshot: TranscriptScrollSnapshot | null): TranscriptScrollSnapshot | null => {
    if (!pinnedToggle) return snapshot;
    return snapshot
      ? { ...snapshot, pinnedToggle }
      : {
          anchors: [],
          fallbackWrappers: [],
          prevScrollHeight: container.scrollHeight,
          prevScrollTop: container.scrollTop,
          pinnedToggle,
        };
  };
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return withPin(base);
  const elRect = element.getBoundingClientRect();
  if (elRect.height <= 0 && elRect.width <= 0) return withPin(base);
  const scrollTop = container.scrollTop;
  const ownerRow = element.closest<HTMLElement>(itemSelector);
  const ownerKey = ownerRow?.getAttribute(keyAttr) ?? '__pinned__';
  const ownerRect = ownerRow ? ownerRow.getBoundingClientRect() : elRect;
  const pinnedItem: TranscriptAnchoredItem = {
    key: ownerKey,
    contentTop: scrollTop + (ownerRect.top - containerRect.top),
    subNode: element,
    subContentTop: scrollTop + (elRect.top - containerRect.top),
  };
  if (!base) {
    return withPin({
      anchors: [pinnedItem],
      fallbackWrappers: [],
      prevScrollHeight: container.scrollHeight,
      prevScrollTop: scrollTop,
    });
  }
  return withPin({
    ...base,
    anchors: [pinnedItem, ...base.anchors.filter((item) => item.key !== ownerKey)].slice(
      0,
      MAX_VISIBLE_ANCHORS,
    ),
  });
}

/**
 * Measures the vertical layout shift (in px) of the highest-priority surviving anchor
 * between `snapshot` and the current DOM layout, returning both the shift and which
 * anchor item matched.
 */
export function measureTranscriptAnchorShift(
  container: HTMLElement,
  snapshot: TranscriptScrollSnapshot,
  keyAttr: string,
  fallbackMode: 'none' | 'prepend' = 'none',
): TranscriptAnchorShiftResult | null {
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return null;
  const scrollTop = container.scrollTop;

  const measureCandidates = (
    list: readonly TranscriptAnchoredItem[],
  ): TranscriptAnchorShiftResult | null => {
    for (const anchor of list) {
      if (
        anchor.subNode &&
        anchor.subContentTop !== undefined &&
        anchor.subNode.isConnected &&
        container.contains(anchor.subNode) &&
        !isHiddenInFold(anchor.subNode)
      ) {
        const subRect = anchor.subNode.getBoundingClientRect();
        if (subRect.height > 0) {
          const newSubTop = scrollTop + (subRect.top - containerRect.top);
          return {
            shift: newSubTop - anchor.subContentTop,
            matched: { item: anchor, usedSubNode: true },
          };
        }
      }

      if (anchor.subNodeOnly) continue;

      const selector = `[${keyAttr}="${escapeAttrValue(anchor.key)}"]`;
      const node = container.querySelector<HTMLElement>(selector);
      if (!node || isHiddenInFold(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0 && rect.width <= 0) continue;
      const newContentTop = scrollTop + (rect.top - containerRect.top);
      return {
        shift: newContentTop - anchor.contentTop,
        matched: { item: anchor, usedSubNode: false },
      };
    }
    return null;
  };

  const leafMatch = measureCandidates(snapshot.anchors);
  if (leafMatch !== null) return leafMatch;

  const wrapperMatch = measureCandidates(snapshot.fallbackWrappers);
  if (wrapperMatch !== null) return wrapperMatch;

  if (fallbackMode === 'prepend') {
    const delta = container.scrollHeight - snapshot.prevScrollHeight;
    return { shift: delta !== 0 ? delta : 0 };
  }

  return null;
}

/**
 * Convenience wrapper returning only the vertical shift in px (or `null` if no anchor survived).
 */
export function computeTranscriptAnchorShift(
  container: HTMLElement,
  snapshot: TranscriptScrollSnapshot,
  keyAttr: string,
  fallbackMode: 'none' | 'prepend' = 'none',
): number | null {
  return measureTranscriptAnchorShift(container, snapshot, keyAttr, fallbackMode)?.shift ?? null;
}

/**
 * Computes the target `scrollTop` that restores an anchored element's viewport position after a
 * `shift` in content-space Y, accounting for browser scroll clamping when `scrollHeight` shrinks
 * below `snapshot.prevScrollTop` while still preserving genuine concurrent user scrolling.
 */
export function resolveTranscriptAnchorTargetTop(
  container: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  snapshot: Pick<TranscriptScrollSnapshot, 'prevScrollTop'>,
  shift: number,
): { baseScrollTop: number; targetTop: number } {
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const clampedFromPrev =
    snapshot.prevScrollTop > maxTop && Math.abs(container.scrollTop - maxTop) < 1;
  const baseScrollTop = clampedFromPrev ? snapshot.prevScrollTop : container.scrollTop;
  return { baseScrollTop, targetTop: baseScrollTop + shift };
}

/**
 * Updates `snapshot` after `scrollTop` moved by `deltaContentTop` relative to `baseScrollTop`:
 * - The active matched anchor coordinate advances by `deltaContentTop` (preserving sub-pixel
 *   rounding residuals across multi-frame CSS transitions in WebKit/Safari).
 * - All other fallback coordinates are refreshed independently from the live DOM so inner shifts
 *   (e.g. a diagram growing inside a tall message) never corrupt outer/fallback key baselines.
 */
export function advanceTranscriptScrollSnapshot(
  container: HTMLElement,
  snapshot: TranscriptScrollSnapshot,
  keyAttr: string,
  deltaContentTop: number,
  nextScrollTop: number,
  matched?: TranscriptAnchorShiftResult['matched'],
): void {
  const containerRect = container.getBoundingClientRect();
  const refreshItem = (item: TranscriptAnchoredItem, skipKey: boolean, skipSub: boolean) => {
    if (containerRect.height <= 0) return;
    if (!skipSub && item.subNode && item.subNode.isConnected && container.contains(item.subNode)) {
      const subRect = item.subNode.getBoundingClientRect();
      if (subRect.height > 0) {
        item.subContentTop = nextScrollTop + (subRect.top - containerRect.top);
      }
    }
    if (!skipKey) {
      const node = container.querySelector<HTMLElement>(`[${keyAttr}="${escapeAttrValue(item.key)}"]`);
      if (node && !isHiddenInFold(node)) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 || rect.width > 0) {
          item.contentTop = nextScrollTop + (rect.top - containerRect.top);
        }
      }
    }
  };

  for (const item of snapshot.anchors) {
    const isMatched = matched?.item === item;
    if (isMatched && matched.usedSubNode && item.subContentTop !== undefined) {
      item.subContentTop += deltaContentTop;
      if (!item.subNodeOnly) refreshItem(item, false, true);
    } else if (isMatched && !matched.usedSubNode) {
      item.contentTop += deltaContentTop;
      refreshItem(item, true, false);
    } else {
      refreshItem(item, Boolean(item.subNodeOnly), false);
    }
  }
  for (const item of snapshot.fallbackWrappers) {
    const isMatched = matched?.item === item && !matched.usedSubNode;
    if (isMatched) {
      item.contentTop += deltaContentTop;
    } else {
      refreshItem(item, false, true);
    }
  }
  snapshot.prevScrollTop = nextScrollTop;
  snapshot.prevScrollHeight = container.scrollHeight;
}

/**
 * Returns true if `target` sits inside a vertically scrolled descendant of `container`,
 * so wheel/touch gestures aimed at an inner scrollbox do not detach the outer transcript.
 */
export function isScrolledInnerBox(target: EventTarget | null, container: HTMLElement): boolean {
  let node =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  while (node && node !== container) {
    if (node.scrollTop > 0) return true;
    node = node.parentElement;
  }
  return false;
}

/**
 * Returns true when a laid-out scroll container has no meaningful vertical overflow
 * (within the 2px coarse-pointer spacer tolerance).
 */
export function isTranscriptNonOverflowing(
  container: Pick<HTMLElement, 'scrollHeight' | 'clientHeight'>,
): boolean {
  return (
    container.clientHeight > 0 &&
    Math.max(0, container.scrollHeight - container.clientHeight) <= NON_OVERFLOW_TOLERANCE_PX
  );
}

export function isPinnedToggleExpanded(
  container: Pick<HTMLElement, 'contains'>,
  toggle: HTMLElement | undefined,
): toggle is HTMLElement {
  return Boolean(
    toggle &&
      toggle.isConnected &&
      container.contains(toggle) &&
      toggle.getAttribute('aria-expanded') === 'true',
  );
}

/**
 * Returns true when a detached container now fits without overflow and should re-attach follow-bottom.
 * Preserves an expanded disclosure toggle (`aria-expanded="true"`) until it collapses or unmounts.
 */
export function shouldReattachNonOverflowing(
  container: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'contains'>,
  anchor: Pick<TranscriptScrollSnapshot, 'pinnedToggle'> | null,
): boolean {
  if (!isTranscriptNonOverflowing(container)) return false;
  return !isPinnedToggleExpanded(container, anchor?.pinnedToggle);
}

/**
 * Detects whether the user has already scrolled upward ahead of an async `scroll` event
 * (e.g. while a live update or resize observer runs), returning the upward delta in px or `0`.
 * With the previous heights supplied, a browser clamp from a viewport resize counts as `0`.
 */
export function detectPendingUpwardScrollDelta(
  container: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  lastScrollTop: number,
  prev?: Pick<ScrollBaseline, 'clientHeight' | 'scrollHeight'>,
): number {
  if (prev && isViewportResizeClamp({ ...prev, scrollTop: lastScrollTop }, container)) return 0;
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const effectivePrevTop = Math.min(lastScrollTop, maxTop);
  if (
    maxTop > NON_OVERFLOW_TOLERANCE_PX &&
    container.scrollTop < effectivePrevTop - 1.5 &&
    maxTop - container.scrollTop > 1.5
  ) {
    return effectivePrevTop - container.scrollTop;
  }
  return 0;
}

/**
 * Returns true when content shrank while detached and the browser clamped `scrollTop` to the
 * new `maxTop` before `ResizeObserver` ran, so the scroll handler should reconcile against the
 * pre-shrink anchor rather than overwriting it.
 */
export function shouldReconcileClampedAnchor(
  container: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'contains'>,
  anchor: TranscriptScrollSnapshot | null,
  prevScrollTop?: number,
): anchor is TranscriptScrollSnapshot {
  if (anchor === null) return false;
  if (isTranscriptNonOverflowing(container) && !shouldReattachNonOverflowing(container, anchor)) {
    return true;
  }
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  if (Math.abs(container.scrollTop - maxTop) >= 1) {
    return false;
  }
  const priorTop =
    prevScrollTop === undefined ? anchor.prevScrollTop : Math.max(anchor.prevScrollTop, prevScrollTop);
  return maxTop > NON_OVERFLOW_TOLERANCE_PX && priorTop > maxTop;
}

export interface ProgrammaticScrollGuard {
  /**
   * Writes `nextTop` (clamped to `[0, maxTop]`) to `container.scrollTop`, arming next-frame
   * rAF-expiring suppression only when `scrollTop` moved or diverged from `prevScrollTop`.
   * Returns the resulting `container.scrollTop`.
   */
  apply: (container: HTMLElement, nextTop: number, prevScrollTop: number) => number;
  /**
   * Reconciles suppression after an external scroll call (e.g. `container.scrollTo`), arming
   * next-frame rAF-expiring suppression only when `scrollTop` changed from `fromTop` or diverged
   * from `prevScrollTop`.
   */
  noteScroll: (currentTop: number, fromTop: number, prevScrollTop: number) => void;
  /**
   * Checks whether a `scroll` event at `scrollTop` matches the pending programmatic target,
   * clearing the guard and its rAF either way.
   */
  consume: (scrollTop: number) => boolean;
  /** Clears any pending programmatic target and cancels its expiration rAF. */
  clear: () => void;
}

export function createProgrammaticScrollGuard(): ProgrammaticScrollGuard {
  let targetTop: number | null = null;
  let clearRafId: number | null = null;

  const cancelRaf = () => {
    if (clearRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(clearRafId);
      }
      clearRafId = null;
    }
  };

  const clear = () => {
    cancelRaf();
    targetTop = null;
  };

  const arm = (nextTarget: number) => {
    cancelRaf();
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      targetTop = nextTarget;
      let fired = false;
      const rafId = window.requestAnimationFrame(() => {
        fired = true;
        clearRafId = null;
        targetTop = null;
      });
      if (!fired) {
        clearRafId = rafId;
      }
    } else {
      targetTop = null;
    }
  };

  const noteScroll = (currentTop: number, fromTop: number, prevScrollTop: number) => {
    const moved = Math.abs(currentTop - fromTop) >= 0.5;
    const diverged = Math.abs(currentTop - prevScrollTop) >= 0.5;
    if (moved || diverged) {
      arm(currentTop);
    } else if (targetTop !== null && Math.abs(targetTop - currentTop) >= 0.5) {
      clear();
    }
  };

  const apply = (container: HTMLElement, nextTop: number, prevScrollTop: number): number => {
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const clamped = Math.max(0, Math.min(nextTop, maxTop));
    const fromTop = container.scrollTop;
    if (Math.abs(clamped - fromTop) >= 0.5) {
      container.scrollTop = clamped;
    }
    noteScroll(container.scrollTop, fromTop, prevScrollTop);
    return container.scrollTop;
  };

  const consume = (scrollTop: number): boolean => {
    const matched = targetTop !== null && Math.abs(scrollTop - targetTop) < 0.5;
    clear();
    return matched;
  };

  return { apply, noteScroll, consume, clear };
}

/**
 * Restores a detached reader's visual position against `snapshot`, advancing or recapturing the
 * snapshot cleanly and returning the updated snapshot to retain.
 */
export function restoreTranscriptScrollAnchor(
  container: HTMLElement,
  snapshot: TranscriptScrollSnapshot,
  opts: {
    itemSelector: string;
    keyAttr: string;
    fallbackMode?: 'none' | 'prepend';
    applyScrollTop: (nextTop: number) => void;
  },
): TranscriptScrollSnapshot | null {
  const { itemSelector, keyAttr, fallbackMode = 'none', applyScrollTop } = opts;
  const recapture = (): TranscriptScrollSnapshot | null => {
    const toggle = snapshot.pinnedToggle;
    if (isPinnedToggleExpanded(container, toggle)) {
      return capturePinnedElementScrollSnapshot(container, toggle, itemSelector, keyAttr, {
        preserveWhileExpanded: true,
      });
    }
    return captureTranscriptScrollSnapshot(container, itemSelector, keyAttr);
  };
  const measured = measureTranscriptAnchorShift(container, snapshot, keyAttr, fallbackMode);
  if (measured === null) {
    return recapture();
  }
  if (Math.abs(measured.shift) >= 0.5) {
    const { baseScrollTop, targetTop } = resolveTranscriptAnchorTargetTop(
      container,
      snapshot,
      measured.shift,
    );
    applyScrollTop(Math.round(targetTop));
    const actualDelta = container.scrollTop - baseScrollTop;
    if (Math.abs(actualDelta - measured.shift) > 1.5) {
      return recapture();
    }
    advanceTranscriptScrollSnapshot(
      container,
      snapshot,
      keyAttr,
      actualDelta,
      container.scrollTop,
      measured.matched,
    );
    return snapshot;
  }
  advanceTranscriptScrollSnapshot(
    container,
    snapshot,
    keyAttr,
    0,
    container.scrollTop,
    measured.matched,
  );
  return snapshot;
}

export interface TranscriptScrollAnchorProps {
  /** Called synchronously right before React mutates the DOM on every update. */
  onBeforeUpdate: () => TranscriptScrollSnapshot | null;
  /** Called synchronously right after React commits DOM mutations, before paint. */
  onAfterUpdate: (snapshot: TranscriptScrollSnapshot | null) => void;
  children?: ReactNode;
}

/**
 * Wraps transcript rows so every React commit — streaming chunks, history reloads,
 * message insertions/replacements, fold changes, load-older toggles, unsent rows —
 * automatically preserves the reader's visual anchor when scrolled away from the bottom.
 */
export class TranscriptScrollAnchor extends Component<TranscriptScrollAnchorProps> {
  getSnapshotBeforeUpdate(): TranscriptScrollSnapshot | null {
    return this.props.onBeforeUpdate();
  }

  componentDidUpdate(
    _prevProps: TranscriptScrollAnchorProps,
    _prevState: unknown,
    snapshot: TranscriptScrollSnapshot | null,
  ) {
    this.props.onAfterUpdate(snapshot);
  }

  render() {
    return this.props.children ?? null;
  }
}
