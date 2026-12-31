import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { prefersReducedMotion } from '../../frameClock';
import {
  NON_OVERFLOW_TOLERANCE_PX,
  TRANSCRIPT_TRIM_KEEP_MESSAGES,
  TRANSCRIPT_TRIM_LOAD_HYSTERESIS_PX,
  TRANSCRIPT_TRIM_MIN_MESSAGES,
  computeOlderLoadThreshold,
  readScrollBaseline,
  resolveNextNearBottom,
  shouldTrimTranscriptToRecentWindow,
  type ScrollBaseline,
} from '../../responsive';
import {
  NARA_HASH_ANCHOR_JUMP_EVENT,
  doesUrlTargetThread,
  type ThreadUrlAnchorContext,
} from '../../router';
import { LAYOUT_SHIFT_MS, createScrollIntent, onTouchRelease } from '../../scrollIntent';
import type { StreamingState } from '../../streamingReconcile';
import {
  capturePinnedElementScrollSnapshot,
  captureTranscriptScrollSnapshot,
  computeTranscriptAnchorShift,
  createProgrammaticScrollGuard,
  detectPendingUpwardScrollDelta,
  isPinnedToggleExpanded,
  isScrolledInnerBox,
  isTranscriptNonOverflowing,
  resolveTranscriptAnchorTargetTop,
  restoreTranscriptScrollAnchor,
  shouldReattachNonOverflowing,
  shouldReconcileClampedAnchor,
  type TranscriptScrollSnapshot,
} from '../../transcriptScrollAnchor';
import type { RawMessage, UnifiedThread } from '../../types';
import type { ThreadViewProps } from './types';

const TRANSCRIPT_ITEM_SELECTOR = '[data-transcript-key]';
const TRANSCRIPT_KEY_ATTR = 'data-transcript-key';
const SMOOTH_SCROLL_IDLE_MS = 160;
const EMPTY_BASELINE: ScrollBaseline = { scrollTop: 0, clientHeight: 0, scrollHeight: 0 };

const MAX_AUTO_BACKFILL_PAGES = 5;
const MAX_UNFILLED_VIEWPORT_AUTO_BACKFILL_PAGES = 15;
const MAX_FAILED_AUTO_RETRIES = 3;
const OLDER_RETRY_COOLDOWN_MS = 5_000;
const TOUCH_PULL_OLDER_THRESHOLD_PX = 18;

type BackfillHold = 'positioning' | 'paused';
type OlderLoadResult = Awaited<ReturnType<NonNullable<ThreadViewProps['onLoadOlder']>>>;

interface InFlightOlderLoad {
  threadId: string;
  promise: Promise<OlderLoadResult>;
}

interface PendingPrependAnchor {
  threadId: string;
  mode: 'prepend' | 'revalidate';
  prevDistanceFromBottom: number;
  wasNearBottom: boolean;
  scrolledUp: boolean;
  snapshot: TranscriptScrollSnapshot;
}

export interface UseThreadScrollPaginationParams {
  mountedRef: MutableRefObject<boolean>;
  activeThreadIdRef: MutableRefObject<string>;
  activeThread: UnifiedThread;
  embedded: boolean;
  urlAnchorContext?: ThreadUrlAnchorContext;
  isChatTabActive: boolean;
  isChatTabActiveRef: MutableRefObject<boolean>;
  covered?: boolean;
  messages: RawMessage[];
  messagesRef: MutableRefObject<RawMessage[]>;
  visibleMessagesRef: MutableRefObject<RawMessage[]>;
  unsentLayoutKey: string;
  streaming: StreamingState;
  inTurn?: boolean;
  awaitingTurnStart?: boolean;
  hasTailPendingSendsRef?: MutableRefObject<boolean>;
  hasMoreOlder: boolean;
  loadingMessages: boolean;
  canLoadOlderRemote: boolean;
  onLoadOlder?: ThreadViewProps['onLoadOlder'];
  onTrimToRecentWindow?: () => void;
  onRegisterScrollAnchorCapture?: (capture: (() => void) | null) => void;
}

export function useThreadScrollPagination({
  mountedRef,
  activeThreadIdRef,
  activeThread,
  embedded,
  urlAnchorContext,
  isChatTabActive,
  isChatTabActiveRef,
  covered = false,
  messages,
  messagesRef,
  visibleMessagesRef,
  unsentLayoutKey,
  streaming,
  inTurn = false,
  awaitingTurnStart = false,
  hasTailPendingSendsRef,
  hasMoreOlder,
  loadingMessages,
  canLoadOlderRemote,
  onLoadOlder,
  onTrimToRecentWindow,
  onRegisterScrollAnchorCapture,
}: UseThreadScrollPaginationParams) {
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [autoBackfillPaused, setAutoBackfillPaused] = useState(false);
  const [backfillHeld, setBackfillHeld] = useState(false);
  const backfillHoldRef = useRef<BackfillHold | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledThreadRef = useRef<string | null>(null);
  const hasInitialMsgHash =
    typeof window !== 'undefined' &&
    window.location.hash.startsWith('#msg=') &&
    doesUrlTargetThread(
      window.location.pathname,
      window.location.search,
      activeThread,
      embedded,
      urlAnchorContext,
    );
  const nearBottomRef = useRef(!hasInitialMsgHash);
  const locatingHashTargetRef = useRef(hasInitialMsgHash);
  const scrollBaselineRef = useRef<ScrollBaseline>(EMPTY_BASELINE);
  const baselineWidthRef = useRef(0);
  const [scrollIntent] = useState(createScrollIntent);
  const commitBaselineRef = useRef<(ScrollBaseline & { clientWidth: number }) | null>(null);
  const committedMessagesRef = useRef<RawMessage[]>(messages);
  const upwardScrollTravelRef = useRef(0);
  const smoothScrollingToBottomRef = useRef(false);
  const smoothScrollTargetTopRef = useRef(0);
  const smoothScrollTimerRef = useRef<number | null>(null);
  const msgHashAnchoredRef = useRef(hasInitialMsgHash);
  const dismissedMsgHashRef = useRef<string | null>(null);
  const pendingCoveredJumpHashRef = useRef<string | null>(null);
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const findActiveRef = useRef(false);
  const holdDetachedCheckRef = useRef<(() => boolean) | null>(null);
  const anchoredMessagesRef = useRef<RawMessage[] | null>(null);
  const [programmaticScroll] = useState(createProgrammaticScrollGuard);
  const pendingPrependAnchorRef = useRef<PendingPrependAnchor | null>(null);
  const readAnchorRef = useRef<TranscriptScrollSnapshot | null>(null);
  const olderLoadInFlightRef = useRef(false);
  const inFlightOlderLoadRef = useRef<InFlightOlderLoad | null>(null);
  const autoBackfillCountRef = useRef(0);
  const touchPullStartYRef = useRef<number | null>(null);
  const touchGestureStartYRef = useRef<number | null>(null);
  const isTouchingRef = useRef(false);
  const failedAutoRetryCountRef = useRef(0);
  const offlineCacheExhaustedRef = useRef(false);
  const olderRetryAfterRef = useRef(0);
  const olderRetryTimerRef = useRef<number | null>(null);
  const isLiveTailActiveRef = useRef(false);
  isLiveTailActiveRef.current = Boolean(
    inTurn ||
      awaitingTurnStart ||
      ((streaming.text ||
        streaming.thinking ||
        streaming.tools.length > 0 ||
        (streaming.timeline?.length ?? 0) > 0) &&
        !streaming.settling),
  );
  const isLiveTailActive = useCallback(
    () => isLiveTailActiveRef.current || Boolean(hasTailPendingSendsRef?.current),
    [hasTailPendingSendsRef],
  );
  const activeThreadRef = useRef(activeThread);
  activeThreadRef.current = activeThread;
  const embeddedRef = useRef(embedded);
  embeddedRef.current = embedded;
  const urlAnchorContextRef = useRef(urlAnchorContext);
  urlAnchorContextRef.current = urlAnchorContext;
  const hasMoreOlderRef = useRef(hasMoreOlder);
  hasMoreOlderRef.current = hasMoreOlder;
  const loadingMessagesRef = useRef(loadingMessages);
  loadingMessagesRef.current = loadingMessages;
  const messagesLengthRef = useRef(messages.length);
  messagesLengthRef.current = messages.length;
  const bottomRequestsRef = useRef(0);
  const lastFollowTrimCheckedMessagesRef = useRef<RawMessage[] | null>(null);
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;
  const onTrimToRecentWindowRef = useRef(onTrimToRecentWindow);
  onTrimToRecentWindowRef.current = onTrimToRecentWindow;

  const clearOlderRetryTimer = useCallback(() => {
    if (olderRetryTimerRef.current !== null) {
      window.clearTimeout(olderRetryTimerRef.current);
      olderRetryTimerRef.current = null;
    }
  }, []);

  const clearSmoothScrollTimer = useCallback(() => {
    if (smoothScrollTimerRef.current !== null) {
      window.clearTimeout(smoothScrollTimerRef.current);
      smoothScrollTimerRef.current = null;
    }
  }, []);

  const clearProgrammaticScrollRaf = useCallback(() => {
    programmaticScroll.clear();
    clearSmoothScrollTimer();
  }, [clearSmoothScrollTimer, programmaticScroll]);

  const setScrollTopProgrammatically = useCallback(
    (el: HTMLDivElement, nextTop: number, opts?: { resetUpwardTravel?: boolean }) => {
      smoothScrollingToBottomRef.current = false;
      clearSmoothScrollTimer();
      if (opts?.resetUpwardTravel) {
        upwardScrollTravelRef.current = 0;
      }
      scrollBaselineRef.current = readScrollBaseline(
        el,
        programmaticScroll.apply(el, nextTop, scrollBaselineRef.current.scrollTop),
      );
      baselineWidthRef.current = el.clientWidth;
    },
    [clearSmoothScrollTimer, programmaticScroll],
  );

  const pendingUpwardDelta = useCallback(
    (el: HTMLDivElement): number => {
      if (scrollIntent.isLayoutShift()) return 0;
      const { scrollTop, ...prevHeights } = scrollBaselineRef.current;
      return detectPendingUpwardScrollDelta(el, scrollTop, prevHeights);
    },
    [scrollIntent],
  );

  /** A finger resting on the transcript, or typing inside it, holds it still without detaching. */
  const isPaused = useCallback(
    (): boolean => isTouchingRef.current || scrollIntent.isEditing(),
    [scrollIntent],
  );

  const canPinToBottom = useCallback(
    (): boolean =>
      nearBottomRef.current &&
      isChatTabActiveRef.current &&
      !locatingHashTargetRef.current &&
      !isPaused(),
    [isChatTabActiveRef, isPaused],
  );

  /** Undoes a move the browser made on its own while the transcript follows its end. */
  const holdBottomThroughShift = useCallback(
    (el: HTMLDivElement): boolean => {
      if (!canPinToBottom() || !scrollIntent.isLayoutShift()) return false;
      if (smoothScrollingToBottomRef.current && el.scrollTop >= scrollBaselineRef.current.scrollTop) {
        return false;
      }
      setScrollTopProgrammatically(el, el.scrollHeight, { resetUpwardTravel: true });
      setShowScrollToBottom(false);
      return true;
    },
    [canPinToBottom, scrollIntent, setScrollTopProgrammatically],
  );

  const captureLiveReadAnchor = useCallback(
    (el: HTMLDivElement): TranscriptScrollSnapshot | null =>
      captureTranscriptScrollSnapshot(el, TRANSCRIPT_ITEM_SELECTOR, TRANSCRIPT_KEY_ATTR),
    [],
  );

  const isUrlTargetingThisThread = useCallback(
    () =>
      typeof window !== 'undefined' &&
      doesUrlTargetThread(
        window.location.pathname,
        window.location.search,
        activeThreadRef.current,
        embeddedRef.current,
        urlAnchorContextRef.current,
      ),
    [],
  );

  const hasTargetingMsgHash = useCallback(
    () =>
      typeof window !== 'undefined' &&
      window.location.hash.startsWith('#msg=') &&
      isUrlTargetingThisThread(),
    [isUrlTargetingThisThread],
  );

  const hasActiveMsgHash = useCallback((): boolean => {
    if (coveredRef.current) {
      return msgHashAnchoredRef.current && dismissedMsgHashRef.current === null;
    }
    if (isUrlTargetingThisThread()) {
      const hash = typeof window !== 'undefined' ? window.location.hash : '';
      const hasHash = hash.startsWith('#msg=');
      msgHashAnchoredRef.current = hasHash;
      if (!hasHash) {
        dismissedMsgHashRef.current = null;
        return false;
      }
      return dismissedMsgHashRef.current !== hash;
    }
    return msgHashAnchoredRef.current && dismissedMsgHashRef.current === null;
  }, [isUrlTargetingThisThread]);

  const dismissActiveMsgHash = useCallback(() => {
    if (!hasActiveMsgHash()) return;
    const hash =
      !coveredRef.current &&
      isUrlTargetingThisThread() &&
      typeof window !== 'undefined' &&
      window.location.hash.startsWith('#msg=')
        ? window.location.hash
        : '__dismissed__';
    dismissedMsgHashRef.current = hash;
  }, [hasActiveMsgHash, isUrlTargetingThisThread]);

  const reattachAtBottom = useCallback(
    (opts?: { dismissHash?: boolean }) => {
      const el = scrollRef.current;
      if (el) {
        scrollBaselineRef.current = readScrollBaseline(el);
        baselineWidthRef.current = el.clientWidth;
      }
      if (opts?.dismissHash) {
        dismissActiveMsgHash();
      }
      holdDetachedCheckRef.current = null;
      nearBottomRef.current = true;
      upwardScrollTravelRef.current = 0;
      readAnchorRef.current = null;
      setShowScrollToBottom(false);
    },
    [dismissActiveMsgHash],
  );

  const hasActiveHeldDetachedTarget = useCallback((): boolean => {
    const check = holdDetachedCheckRef.current;
    if (!check) return false;
    if (!check()) {
      holdDetachedCheckRef.current = null;
      return false;
    }
    return true;
  }, []);

  const shouldReattachThreadNonOverflowing = useCallback(
    (el: HTMLDivElement, anchor: TranscriptScrollSnapshot | null): boolean => {
      if (!shouldReattachNonOverflowing(el, anchor)) return false;
      if (locatingHashTargetRef.current) return false;
      if (hasActiveHeldDetachedTarget()) return false;
      if (findActiveRef.current) return false;
      // Preserve explicit `#msg=` deep links even when content fits or an overlay covers the URL.
      if (hasActiveMsgHash()) return false;
      return true;
    },
    [hasActiveHeldDetachedTarget, hasActiveMsgHash],
  );

  const reattachIfNonOverflowingUnlocked = useCallback(() => {
    if (!isChatTabActiveRef.current || nearBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    if (shouldReattachThreadNonOverflowing(el, readAnchorRef.current)) {
      reattachAtBottom();
    }
  }, [isChatTabActiveRef, reattachAtBottom, shouldReattachThreadNonOverflowing]);

  const setFindActive = useCallback(
    (active: boolean) => {
      const prev = findActiveRef.current;
      findActiveRef.current = active;
      if (prev && !active) {
        reattachIfNonOverflowingUnlocked();
      }
    },
    [reattachIfNonOverflowingUnlocked],
  );

  const detachFromBottom = useCallback(
    (el: HTMLDivElement, upwardDelta = 0) => {
      smoothScrollingToBottomRef.current = false;
      clearSmoothScrollTimer();
      nearBottomRef.current = false;
      if (upwardDelta > 0) {
        upwardScrollTravelRef.current = Math.max(upwardScrollTravelRef.current, upwardDelta);
      }
      readAnchorRef.current = captureLiveReadAnchor(el);
      setShowScrollToBottom(el.scrollHeight - el.clientHeight > 120);
    },
    [captureLiveReadAnchor, clearSmoothScrollTimer],
  );

  const isReaderOpenedGrowth = useCallback(
    (el: HTMLDivElement, viewportChanged = false): boolean => {
      if (viewportChanged) return false;
      const baselineHeight = scrollBaselineRef.current.clientHeight;
      if (baselineHeight > 0 && el.clientHeight !== baselineHeight) return false;
      if (baselineWidthRef.current > 0 && el.clientWidth !== baselineWidthRef.current) return false;
      return (
        scrollIntent.mayHaveOpened() &&
        !isLiveTailActive() &&
        !smoothScrollingToBottomRef.current &&
        !isTouchingRef.current &&
        el.scrollHeight - el.scrollTop - el.clientHeight > 120
      );
    },
    [isLiveTailActive, scrollIntent],
  );

  const followBottomIfAllowed = useCallback(
    (el: HTMLDivElement): boolean => {
      if (holdBottomThroughShift(el)) return true;
      if (!canPinToBottom() || smoothScrollingToBottomRef.current) return false;
      const upwardDelta = pendingUpwardDelta(el);
      if (upwardDelta > 0) {
        detachFromBottom(el, upwardDelta);
        return false;
      }
      setScrollTopProgrammatically(el, el.scrollHeight);
      return true;
    },
    [
      canPinToBottom,
      detachFromBottom,
      holdBottomThroughShift,
      pendingUpwardDelta,
      setScrollTopProgrammatically,
    ],
  );

  const finishSmoothScrollToBottom = useCallback(() => {
    clearSmoothScrollTimer();
    if (!smoothScrollingToBottomRef.current) return;
    smoothScrollingToBottomRef.current = false;
    const el = scrollRef.current;
    if (!el) return;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const gap = Math.max(0, maxTop - el.scrollTop);
    const targetTop = Math.min(smoothScrollTargetTopRef.current, maxTop);
    const reachedTarget = el.scrollTop >= targetTop - NON_OVERFLOW_TOLERANCE_PX;
    const stoppedByReader =
      scrollIntent.isUserScroll() && !scrollIntent.isEditing() && !reachedTarget;
    if (stoppedByReader) {
      if (gap > NON_OVERFLOW_TOLERANCE_PX) {
        scrollBaselineRef.current = readScrollBaseline(el);
        baselineWidthRef.current = el.clientWidth;
        detachFromBottom(el);
      } else if (canPinToBottom()) {
        setScrollTopProgrammatically(el, el.scrollHeight, { resetUpwardTravel: true });
        setShowScrollToBottom(false);
        maybeTrimRef.current(el, { nearBottom: true, scrolledUp: false });
      }
      return;
    }
    if (!canPinToBottom()) return;
    setScrollTopProgrammatically(el, el.scrollHeight, { resetUpwardTravel: true });
    setShowScrollToBottom(false);
    maybeTrimRef.current(el, { nearBottom: true, scrolledUp: false });
  }, [
    canPinToBottom,
    clearSmoothScrollTimer,
    detachFromBottom,
    scrollIntent,
    setScrollTopProgrammatically,
  ]);

  const scheduleSmoothScrollSettle = useCallback(() => {
    clearSmoothScrollTimer();
    smoothScrollTimerRef.current = window.setTimeout(() => {
      smoothScrollTimerRef.current = null;
      finishSmoothScrollToBottom();
    }, SMOOTH_SCROLL_IDLE_MS);
  }, [clearSmoothScrollTimer, finishSmoothScrollToBottom]);

  const restoreReadingAnchor = useCallback(
    (
      el: HTMLDivElement,
      snapshot: TranscriptScrollSnapshot,
      fallbackMode: 'none' | 'prepend' = 'none',
    ) => {
      readAnchorRef.current = restoreTranscriptScrollAnchor(el, snapshot, {
        itemSelector: TRANSCRIPT_ITEM_SELECTOR,
        keyAttr: TRANSCRIPT_KEY_ATTR,
        fallbackMode,
        applyScrollTop: (nextTop) => setScrollTopProgrammatically(el, nextTop),
      });
      if (shouldReattachThreadNonOverflowing(el, readAnchorRef.current)) {
        reattachAtBottom();
        return;
      }
      setShowScrollToBottom(!nearBottomRef.current && el.scrollHeight - el.clientHeight > 120);
    },
    [reattachAtBottom, setScrollTopProgrammatically, shouldReattachThreadNonOverflowing],
  );

  const captureScrollAnchor = useCallback(
    (threadId: string, mode: 'prepend' | 'revalidate') => {
      const currentEl = scrollRef.current;
      if (!currentEl || activeThreadIdRef.current !== threadId) return;
      const existingToggle = !nearBottomRef.current ? readAnchorRef.current?.pinnedToggle : undefined;
      const pinnedSnapshot = isPinnedToggleExpanded(currentEl, existingToggle)
        ? capturePinnedElementScrollSnapshot(
            currentEl,
            existingToggle,
            TRANSCRIPT_ITEM_SELECTOR,
            TRANSCRIPT_KEY_ATTR,
            { preserveWhileExpanded: true },
          )
        : null;
      const snapshot = pinnedSnapshot ??
        captureLiveReadAnchor(currentEl) ?? {
          anchors: [],
          fallbackWrappers: [],
          prevScrollHeight: currentEl.scrollHeight,
          prevScrollTop: currentEl.scrollTop,
        };
      const prevDistanceFromBottom = Math.max(
        0,
        currentEl.scrollHeight - currentEl.scrollTop - currentEl.clientHeight,
      );
      pendingPrependAnchorRef.current = {
        threadId,
        mode,
        prevDistanceFromBottom,
        wasNearBottom: nearBottomRef.current,
        scrolledUp: pendingUpwardDelta(currentEl) > 0,
        snapshot,
      };
    },
    [activeThreadIdRef, captureLiveReadAnchor, pendingUpwardDelta],
  );

  const measureRetainedTailHeight = useCallback(
    (el: HTMLDivElement): number => {
      const allMessages = messagesRef.current;
      if (allMessages.length <= TRANSCRIPT_TRIM_MIN_MESSAGES) return 0;
      const retainedMessages = new Set(
        allMessages.slice(allMessages.length - TRANSCRIPT_TRIM_KEEP_MESSAGES),
      );
      const retainedBaseKeys = new Set<string>();
      const vis = visibleMessagesRef.current;
      for (let i = 0; i < vis.length; i += 1) {
        const m = vis[i]!;
        if (!retainedMessages.has(m)) continue;
        retainedBaseKeys.add(m.id || m.clientId || `msg-${i}`);
      }
      if (retainedBaseKeys.size === 0) return 0;
      const containerRect = el.getBoundingClientRect();
      if (containerRect.height <= 0) return 0;
      const matchesRetained = (rawKey: string): boolean => {
        const base = rawKey.startsWith('act-') ? rawKey.slice(4) : rawKey;
        if (retainedBaseKeys.has(base)) return true;
        const lastDash = base.lastIndexOf('-');
        if (lastDash > 0 && /^\d+$/.test(base.slice(lastDash + 1))) {
          return retainedBaseKeys.has(base.slice(0, lastDash));
        }
        return false;
      };
      for (const node of el.querySelectorAll<HTMLElement>('[data-transcript-key]')) {
        const key = node.dataset.transcriptKey;
        if (!key || !matchesRetained(key)) continue;
        const nodeRect = node.getBoundingClientRect();
        const offsetFromContentTop = el.scrollTop + (nodeRect.top - containerRect.top);
        return Math.max(0, el.scrollHeight - offsetFromContentTop);
      }
      return 0;
    },
    [messagesRef, visibleMessagesRef],
  );

  const trimRetryTimerRef = useRef<number | undefined>(undefined);
  const maybeTrimRef = useRef<
    (el: HTMLDivElement, opts: { nearBottom: boolean; scrolledUp: boolean }) => void
  >(() => undefined);
  const maybeTrimToRecentWindow = useCallback(
    (el: HTMLDivElement, opts: { nearBottom: boolean; scrolledUp: boolean }) => {
      if (
        !onTrimToRecentWindowRef.current ||
        !opts.nearBottom ||
        opts.scrolledUp ||
        !isChatTabActiveRef.current ||
        olderLoadInFlightRef.current ||
        locatingHashTargetRef.current ||
        messagesLengthRef.current <= TRANSCRIPT_TRIM_MIN_MESSAGES
      ) {
        return;
      }
      window.clearTimeout(trimRetryTimerRef.current);
      if (scrollIntent.isLayoutShift() || isPaused()) {
        // Dropping rows can wait until the keyboard, viewport and reader have settled.
        trimRetryTimerRef.current = window.setTimeout(() => {
          if (!scrollRef.current) return;
          maybeTrimRef.current(scrollRef.current, {
            nearBottom: nearBottomRef.current,
            scrolledUp: false,
          });
        }, LAYOUT_SHIFT_MS);
        return;
      }
      const minSafeScrollTop =
        computeOlderLoadThreshold(el.clientHeight) + TRANSCRIPT_TRIM_LOAD_HYSTERESIS_PX;
      if (el.scrollTop <= minSafeScrollTop) {
        return;
      }
      const retainedTailHeight = measureRetainedTailHeight(el);
      if (
        !shouldTrimTranscriptToRecentWindow({
          messageCount: messagesLengthRef.current,
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          retainedTailHeight,
          nearBottom: opts.nearBottom,
          scrolledUp: opts.scrolledUp,
          olderLoadInFlight: olderLoadInFlightRef.current,
        })
      ) {
        return;
      }
      captureScrollAnchor(activeThreadIdRef.current, 'revalidate');
      onTrimToRecentWindowRef.current?.();
    },
    [
      activeThreadIdRef,
      captureScrollAnchor,
      isChatTabActiveRef,
      isPaused,
      measureRetainedTailHeight,
      scrollIntent,
    ],
  );
  maybeTrimRef.current = maybeTrimToRecentWindow;
  useEffect(() => () => window.clearTimeout(trimRetryTimerRef.current), [activeThread.id]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      bottomRequestsRef.current += 1;
      const el = scrollRef.current;
      if (!el) return;
      scrollIntent.clearUserScroll();
      dismissActiveMsgHash();
      locatingHashTargetRef.current = false;
      const pendingAnchor = pendingPrependAnchorRef.current;
      if (pendingAnchor) {
        // Captured while the reader was still up there; the next commit must not bring them back.
        pendingAnchor.wasNearBottom = true;
        pendingAnchor.scrolledUp = false;
        pendingAnchor.prevDistanceFromBottom = 0;
      }
      holdDetachedCheckRef.current = null;
      nearBottomRef.current = true;
      readAnchorRef.current = null;
      upwardScrollTravelRef.current = 0;
      setShowScrollToBottom(false);
      const reducedMotion = prefersReducedMotion();
      const effectiveBehavior: ScrollBehavior =
        behavior === 'smooth' && !reducedMotion ? 'smooth' : 'auto';
      if (effectiveBehavior === 'smooth' && typeof el.scrollTo === 'function') {
        smoothScrollingToBottomRef.current = true;
        smoothScrollTargetTopRef.current = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        scheduleSmoothScrollSettle();
      } else {
        smoothScrollingToBottomRef.current = false;
        setScrollTopProgrammatically(el, el.scrollHeight, { resetUpwardTravel: true });
        maybeTrimToRecentWindow(el, { nearBottom: true, scrolledUp: false });
      }
    },
    [
      dismissActiveMsgHash,
      maybeTrimToRecentWindow,
      scheduleSmoothScrollSettle,
      scrollIntent,
      setScrollTopProgrammatically,
    ],
  );

  /** Call as soon as a send is accepted, before anything it triggers can commit. */
  const followSentMessage = useCallback(() => {
    scrollIntent.noteSend();
    isTouchingRef.current = false;
    nearBottomRef.current = true;
  }, [scrollIntent]);

  const holdReadingPosition = useCallback(
    (
      el: HTMLDivElement,
      top: number,
      anchor: { key: string; offsetFromContainerTop: number } | null,
      followAtEnd = true,
      isStillHeld?: () => boolean,
    ) => {
      const scrollable = el.scrollHeight - el.clientHeight;
      const atEnd = scrollable - top <= 2;
      nearBottomRef.current = atEnd && followAtEnd;
      holdDetachedCheckRef.current = followAtEnd ? null : (isStillHeld ?? (() => true));
      hasScrolledThreadRef.current = activeThreadIdRef.current;
      setScrollTopProgrammatically(el, top, { resetUpwardTravel: nearBottomRef.current });
      readAnchorRef.current = nearBottomRef.current
        ? null
        : (captureLiveReadAnchor(el) ??
          (anchor
            ? {
                anchors: [{ key: anchor.key, contentTop: el.scrollTop + anchor.offsetFromContainerTop }],
                fallbackWrappers: [],
                prevScrollHeight: el.scrollHeight,
                prevScrollTop: el.scrollTop,
              }
            : null));
      setShowScrollToBottom(!atEnd && scrollable > 120);
    },
    [activeThreadIdRef, captureLiveReadAnchor, setScrollTopProgrammatically],
  );

  const startTrackedOlderLoad = useCallback(
    (
      targetThreadId: string,
    ): {
      promise: Promise<OlderLoadResult>;
      isCurrent: () => boolean;
    } | null => {
      const loader = onLoadOlderRef.current;
      if (!loader) return null;
      olderLoadInFlightRef.current = true;
      let settledAsOwner = false;
      const entry: InFlightOlderLoad = {
        threadId: targetThreadId,
        promise: null as unknown as Promise<OlderLoadResult>,
      };
      const tracked = loader({
        beforeApply: () => {
          captureScrollAnchor(targetThreadId, 'prepend');
        },
      }).finally(() => {
        if (inFlightOlderLoadRef.current === entry) {
          settledAsOwner = true;
          inFlightOlderLoadRef.current = null;
          olderLoadInFlightRef.current = false;
        }
      });
      entry.promise = tracked;
      inFlightOlderLoadRef.current = entry;
      return {
        promise: tracked,
        isCurrent: () => settledAsOwner,
      };
    },
    [captureScrollAnchor],
  );

  const maybeTriggerLoadOlder = useCallback(
    (trigger: 'scroll' | 'auto' | 'manual') => {
      if (!isChatTabActiveRef.current) return;
      if (!hasMoreOlderRef.current || loadingMessagesRef.current) return;
      if (olderLoadInFlightRef.current || offlineCacheExhaustedRef.current) return;
      if (messagesLengthRef.current === 0) return;
      const hold = backfillHoldRef.current;
      if (hold === 'positioning' || (hold === 'paused' && trigger === 'auto')) return;
      if (!onLoadOlderRef.current) return;
      if (Date.now() < olderRetryAfterRef.current) return;

      const el = scrollRef.current;
      if (!el) return;
      const isUnfilledViewport = el.scrollHeight <= el.clientHeight + 2;
      const autoBackfillCap = isUnfilledViewport
        ? MAX_UNFILLED_VIEWPORT_AUTO_BACKFILL_PAGES
        : MAX_AUTO_BACKFILL_PAGES;
      if (trigger === 'auto' && autoBackfillCountRef.current >= autoBackfillCap) {
        setAutoBackfillPaused(true);
        return;
      }
      const threshold = computeOlderLoadThreshold(el.clientHeight);
      if (trigger !== 'manual' && el.scrollTop > threshold) return;

      const targetThreadId = activeThreadIdRef.current;
      clearOlderRetryTimer();
      backfillHoldRef.current = null;
      setBackfillHeld(false);
      setAutoBackfillPaused(false);
      if (trigger === 'auto') {
        autoBackfillCountRef.current += 1;
      }

      const started = startTrackedOlderLoad(targetThreadId);
      if (!started) return;
      void started.promise.then(
        (res) => {
          if (!started.isCurrent() || activeThreadIdRef.current !== targetThreadId) return;
          if (res.cancelled) {
            if (trigger === 'auto' && autoBackfillCountRef.current > 0) {
              autoBackfillCountRef.current -= 1;
            }
            return;
          }
          if (res.cacheExhaustedOffline) {
            offlineCacheExhaustedRef.current = true;
            setAutoBackfillPaused(true);
          }
          if (res.failed) {
            if (trigger === 'auto' && autoBackfillCountRef.current > 0) {
              autoBackfillCountRef.current -= 1;
            }
            olderRetryAfterRef.current = Date.now() + OLDER_RETRY_COOLDOWN_MS;
            if (failedAutoRetryCountRef.current < MAX_FAILED_AUTO_RETRIES) {
              failedAutoRetryCountRef.current += 1;
              clearOlderRetryTimer();
              olderRetryTimerRef.current = window.setTimeout(() => {
                olderRetryTimerRef.current = null;
                if (mountedRef.current && activeThreadIdRef.current === targetThreadId) {
                  maybeTriggerLoadOlder('auto');
                }
              }, OLDER_RETRY_COOLDOWN_MS);
            } else {
              setAutoBackfillPaused(true);
            }
            return;
          }
          failedAutoRetryCountRef.current = 0;
          if (res.loadedCount > 0 && res.hasMoreOlder) {
            window.requestAnimationFrame(() => {
              if (mountedRef.current && activeThreadIdRef.current === targetThreadId) {
                maybeTriggerLoadOlder('auto');
              }
            });
          } else if (!res.hasMoreOlder) {
            setAutoBackfillPaused(false);
          }
        },
        () => undefined,
      );
    },
    [activeThreadIdRef, clearOlderRetryTimer, isChatTabActiveRef, mountedRef, startTrackedOlderLoad],
  );

  const loadOlderForHold = useCallback(
    (
      threadId: string,
    ): {
      joined: boolean;
      promise: Promise<OlderLoadResult>;
    } | null => {
      if (activeThreadIdRef.current !== threadId) return null;
      const existing = inFlightOlderLoadRef.current;
      if (existing && existing.threadId === threadId) {
        return { joined: true, promise: existing.promise };
      }
      if (!hasMoreOlderRef.current || loadingMessagesRef.current || olderLoadInFlightRef.current) {
        return null;
      }
      clearOlderRetryTimer();
      const started = startTrackedOlderLoad(threadId);
      return started ? { joined: false, promise: started.promise } : null;
    },
    [activeThreadIdRef, clearOlderRetryTimer, startTrackedOlderLoad],
  );

  const setBackfillHold = useCallback(
    (hold: BackfillHold | null) => {
      const previous = backfillHoldRef.current;
      backfillHoldRef.current = hold;
      setBackfillHeld(hold === 'paused');
      if (previous === null || hold !== null) return;
      const threadId = activeThreadIdRef.current;
      window.requestAnimationFrame(() => {
        if (mountedRef.current && activeThreadIdRef.current === threadId) {
          maybeTriggerLoadOlder('auto');
        }
      });
    },
    [activeThreadIdRef, maybeTriggerLoadOlder, mountedRef],
  );

  const triggerManualLoadOlder = useCallback(() => {
    if (!hasMoreOlderRef.current || loadingMessagesRef.current || olderLoadInFlightRef.current) {
      return;
    }
    autoBackfillCountRef.current = 0;
    failedAutoRetryCountRef.current = 0;
    olderRetryAfterRef.current = 0;
    offlineCacheExhaustedRef.current = false;
    clearOlderRetryTimer();
    setAutoBackfillPaused(false);
    maybeTriggerLoadOlder('manual');
  }, [clearOlderRetryTimer, maybeTriggerLoadOlder]);

  const triggerGestureLoadOlder = useCallback(() => {
    if (!hasMoreOlderRef.current || loadingMessagesRef.current || olderLoadInFlightRef.current) {
      return;
    }
    if (offlineCacheExhaustedRef.current || Date.now() < olderRetryAfterRef.current) return;
    autoBackfillCountRef.current = 0;
    setAutoBackfillPaused(false);
    maybeTriggerLoadOlder('scroll');
  }, [maybeTriggerLoadOlder]);

  const handleTranscriptWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
      const el = scrollRef.current;
      if (
        !el ||
        !(e.target instanceof Node) ||
        !el.contains(e.target) ||
        isScrolledInnerBox(e.target, el)
      ) {
        return;
      }
      if (e.deltaY < 0) {
        if (el.scrollHeight - el.clientHeight > NON_OVERFLOW_TOLERANCE_PX && el.scrollTop > 1) {
          detachFromBottom(el, Math.abs(e.deltaY));
        }
        if (
          el.scrollTop <= 1 &&
          hasMoreOlderRef.current &&
          !olderLoadInFlightRef.current &&
          !loadingMessagesRef.current
        ) {
          triggerGestureLoadOlder();
        }
        return;
      }
      if (
        e.deltaY > 0 &&
        !nearBottomRef.current &&
        el.scrollHeight - el.scrollTop - el.clientHeight <= NON_OVERFLOW_TOLERANCE_PX
      ) {
        reattachAtBottom({ dismissHash: true });
      }
    },
    [detachFromBottom, reattachAtBottom, triggerGestureLoadOlder],
  );

  const handleTranscriptClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const el = scrollRef.current;
      if (!el) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target || !el.contains(target)) return;
      const directToggle = target.closest<HTMLElement>('[aria-expanded="false"]');
      const stripToggle =
        !directToggle && !target.closest('button')
          ? target
              .closest('.nara-fold-head')
              ?.querySelector<HTMLElement>('.nara-fold-header[aria-expanded="false"]') ?? null
          : null;
      const toggle = directToggle ?? stripToggle;
      if (!toggle || !el.contains(toggle) || toggle.hasAttribute('aria-haspopup')) return;
      const containerRect = el.getBoundingClientRect();
      const toggleRect = toggle.getBoundingClientRect();
      if (
        containerRect.height > 0 &&
        (toggleRect.height > 0 || toggleRect.width > 0) &&
        (toggleRect.bottom <= containerRect.top || toggleRect.top >= containerRect.bottom)
      ) {
        return;
      }
      // Expanding an inline fold/activity disclosure pins the clicked header itself so
      // opening a fold (including a TurnFold with an open tail below it) keeps the clicked
      // control in place rather than scrolling past it or anchoring to a shifting child.
      if (nearBottomRef.current) {
        detachFromBottom(el);
      }
      holdDetachedCheckRef.current = null;
      readAnchorRef.current = capturePinnedElementScrollSnapshot(
        el,
        toggle,
        TRANSCRIPT_ITEM_SELECTOR,
        TRANSCRIPT_KEY_ATTR,
        { preserveWhileExpanded: true },
      );
    },
    [detachFromBottom],
  );

  /** Catches up with what arrived while the transcript was paused. */
  const resumeFollowing = useCallback(() => {
    const el = scrollRef.current;
    if (el && canPinToBottom() && el.scrollHeight - el.scrollTop - el.clientHeight > 2) {
      followBottomIfAllowed(el);
    }
  }, [canPinToBottom, followBottomIfAllowed]);

  const handleTranscriptTouchEnd = useCallback(() => {
    isTouchingRef.current = false;
    touchPullStartYRef.current = null;
    touchGestureStartYRef.current = null;
    resumeFollowing();
  }, [resumeFollowing]);

  const handleTranscriptTouchStart = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      const el = scrollRef.current;
      if (!el || e.touches.length !== 1 || !(e.target instanceof Node) || !el.contains(e.target)) {
        touchPullStartYRef.current = null;
        touchGestureStartYRef.current = null;
        return;
      }
      isTouchingRef.current = true;
      onTouchRelease(e.target, handleTranscriptTouchEnd);
      const innerScrolled = isScrolledInnerBox(e.target, el);
      const startY = e.touches[0]?.clientY ?? null;
      touchGestureStartYRef.current = innerScrolled ? null : startY;
      touchPullStartYRef.current = el.scrollTop <= 1 && !innerScrolled ? startY : null;
    },
    [handleTranscriptTouchEnd],
  );

  const handleTranscriptTouchMove = useCallback(
    (e: ReactTouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) return;
      const el = scrollRef.current;
      if (!el || !(e.target instanceof Node) || !el.contains(e.target)) return;
      const currentY = e.touches[0]?.clientY;
      if (currentY === undefined) return;

      const gestureStartY = touchGestureStartYRef.current;
      if (gestureStartY !== null && !isScrolledInnerBox(e.target, el)) {
        const dy = currentY - gestureStartY;
        if (dy > 2 && el.scrollHeight - el.clientHeight > NON_OVERFLOW_TOLERANCE_PX && el.scrollTop > 1) {
          detachFromBottom(el, dy);
        } else if (
          dy < -4 &&
          !nearBottomRef.current &&
          el.scrollHeight - el.scrollTop - el.clientHeight <= NON_OVERFLOW_TOLERANCE_PX
        ) {
          reattachAtBottom({ dismissHash: true });
        }
      }

      const pullStartY = touchPullStartYRef.current;
      if (pullStartY === null) return;
      if (el.scrollTop > 1) {
        touchPullStartYRef.current = null;
        return;
      }
      if (currentY - pullStartY >= TOUCH_PULL_OLDER_THRESHOLD_PX) {
        touchPullStartYRef.current = null;
        triggerGestureLoadOlder();
      }
    },
    [detachFromBottom, reattachAtBottom, triggerGestureLoadOlder],
  );

  const handleTranscriptScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const baseline = scrollBaselineRef.current;
    if (baseline.clientHeight > 0 && baseline.clientHeight !== el.clientHeight) {
      scrollIntent.noteLayoutShift();
    }
    if (holdBottomThroughShift(el)) return;
    if (programmaticScroll.consume(el.scrollTop)) {
      scrollBaselineRef.current = readScrollBaseline(el);
      baselineWidthRef.current = el.clientWidth;
      return;
    }
    const prevScrollTop = baseline.scrollTop;
    scrollBaselineRef.current = readScrollBaseline(el);
    baselineWidthRef.current = el.clientWidth;

    const existingAnchor = readAnchorRef.current;
    if (
      !nearBottomRef.current &&
      !smoothScrollingToBottomRef.current &&
      pendingPrependAnchorRef.current === null &&
      (shouldReconcileClampedAnchor(el, existingAnchor, prevScrollTop) ||
        (isTranscriptNonOverflowing(el) &&
          !shouldReattachThreadNonOverflowing(el, existingAnchor)))
    ) {
      // Layout shrank or viewport grew while detached and the browser clamped `scrollTop`
      // (or entered non-overflow tolerance while a disclosure/deep-link/Find anchor is protected).
      if (existingAnchor) {
        restoreReadingAnchor(el, existingAnchor, 'none');
      } else {
        setShowScrollToBottom(el.scrollHeight - el.clientHeight > 120);
      }
      return;
    }

    const {
      nearBottom,
      scrolledUp,
      atBottom,
      upwardTravelPx,
      viewportClamped,
    } = resolveNextNearBottom({
      prevNearBottom: nearBottomRef.current,
      prevScrollTop,
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      prevClientHeight: baseline.clientHeight,
      prevScrollHeight: baseline.scrollHeight,
      prevUpwardTravelPx: upwardScrollTravelRef.current,
    });
    upwardScrollTravelRef.current = upwardTravelPx;
    if (smoothScrollingToBottomRef.current) {
      if (scrolledUp || atBottom) {
        smoothScrollingToBottomRef.current = false;
        clearSmoothScrollTimer();
      } else {
        nearBottomRef.current = true;
        scheduleSmoothScrollSettle();
        return;
      }
    }
    if (viewportClamped) {
      if (!isPaused() && el.scrollHeight - el.clientHeight - el.scrollTop > 1.5) {
        setScrollTopProgrammatically(el, el.scrollHeight);
      }
      setShowScrollToBottom(false);
      return;
    }
    nearBottomRef.current = nearBottom;
    if (nearBottom) {
      holdDetachedCheckRef.current = null;
      dismissActiveMsgHash();
    }
    readAnchorRef.current = nearBottom ? null : captureLiveReadAnchor(el);
    setShowScrollToBottom(!nearBottom && el.scrollHeight - el.clientHeight > 120);
    autoBackfillCountRef.current = 0;
    failedAutoRetryCountRef.current = 0;
    maybeTrimToRecentWindow(el, { nearBottom, scrolledUp });
    const scrolledDown = el.scrollTop > prevScrollTop + 1;
    const scrolledByUser =
      backfillHoldRef.current === null || el.scrollTop < prevScrollTop;
    if (!scrolledDown && scrolledByUser) {
      maybeTriggerLoadOlder('scroll');
    }
  }, [
    captureLiveReadAnchor,
    clearSmoothScrollTimer,
    dismissActiveMsgHash,
    holdBottomThroughShift,
    isPaused,
    maybeTriggerLoadOlder,
    maybeTrimToRecentWindow,
    programmaticScroll,
    restoreReadingAnchor,
    scheduleSmoothScrollSettle,
    scrollIntent,
    setScrollTopProgrammatically,
    shouldReattachThreadNonOverflowing,
  ]);

  const handleReplyResized = useCallback(
    (block: HTMLElement, grewBy: number) => {
      const el = scrollRef.current;
      if (
        !el ||
        !isChatTabActiveRef.current ||
        locatingHashTargetRef.current ||
        pendingPrependAnchorRef.current !== null
      ) {
        return;
      }
      if (nearBottomRef.current) {
        const baselineHeight = scrollBaselineRef.current.clientHeight;
        const viewportChanged =
          (baselineHeight > 0 && el.clientHeight !== baselineHeight) ||
          (baselineWidthRef.current > 0 && el.clientWidth !== baselineWidthRef.current);
        if (viewportChanged) scrollIntent.noteLayoutShift();
        if (grewBy > 0 && isReaderOpenedGrowth(el, viewportChanged)) {
          detachFromBottom(el);
        } else {
          followBottomIfAllowed(el);
        }
        return;
      }
      if (grewBy === 0) return;
      const anchor = readAnchorRef.current;
      if (anchor) {
        // Delegate to the single anchor-restoration path so ResizeObserver / commit anchoring
        // and child resize callbacks never double-compensate the same layout change.
        restoreReadingAnchor(el, anchor, 'none');
        return;
      }
      const wasAbove =
        block.getBoundingClientRect().bottom - grewBy <= el.getBoundingClientRect().top;
      if (wasAbove) setScrollTopProgrammatically(el, el.scrollTop + grewBy);
      readAnchorRef.current = captureLiveReadAnchor(el);
    },
    [
      captureLiveReadAnchor,
      detachFromBottom,
      followBottomIfAllowed,
      isChatTabActiveRef,
      isReaderOpenedGrowth,
      restoreReadingAnchor,
      scrollIntent,
      setScrollTopProgrammatically,
    ],
  );

  const handleBeforeTranscriptCommit = useCallback((): TranscriptScrollSnapshot | null => {
    commitBaselineRef.current = null;
    if (
      !isChatTabActiveRef.current ||
      locatingHashTargetRef.current ||
      pendingPrependAnchorRef.current !== null
    ) {
      return null;
    }
    const el = scrollRef.current;
    if (!el) return null;
    if (nearBottomRef.current) {
      if (pendingUpwardDelta(el) === 0) {
        commitBaselineRef.current = { ...readScrollBaseline(el), clientWidth: el.clientWidth };
      }
      return null;
    }
    return readAnchorRef.current ?? captureLiveReadAnchor(el);
  }, [captureLiveReadAnchor, isChatTabActiveRef, pendingUpwardDelta]);

  const handleAfterTranscriptCommit = useCallback(
    (snapshot: TranscriptScrollSnapshot | null) => {
      const before = commitBaselineRef.current;
      commitBaselineRef.current = null;
      const messagesChanged = committedMessagesRef.current !== messagesRef.current;
      committedMessagesRef.current = messagesRef.current;
      const following = scrollRef.current;
      if (before && following && nearBottomRef.current && !smoothScrollingToBottomRef.current) {
        // A commit that briefly shortens the transcript (a sent row handing over to history) makes
        // the browser clamp `scrollTop`. Pin now, or at least record it while paused, or the next
        // commit reads that as scrolling up.
        if (
          following.scrollTop !== before.scrollTop ||
          following.scrollHeight !== before.scrollHeight
        ) {
          const viewportChanged =
            following.clientHeight !== before.clientHeight ||
            following.clientWidth !== before.clientWidth;
          if (
            !messagesChanged &&
            following.scrollHeight > before.scrollHeight &&
            isReaderOpenedGrowth(following, viewportChanged)
          ) {
            detachFromBottom(following);
          } else if (canPinToBottom()) {
            setScrollTopProgrammatically(following, following.scrollHeight);
          } else {
            scrollBaselineRef.current = readScrollBaseline(following);
            baselineWidthRef.current = following.clientWidth;
          }
        }
        return;
      }
      if (
        !snapshot ||
        !isChatTabActiveRef.current ||
        locatingHashTargetRef.current ||
        nearBottomRef.current ||
        pendingPrependAnchorRef.current !== null
      ) {
        return;
      }
      const el = scrollRef.current;
      if (!el) return;
      restoreReadingAnchor(el, snapshot, 'none');
    },
    [
      canPinToBottom,
      detachFromBottom,
      isChatTabActiveRef,
      isReaderOpenedGrowth,
      messagesRef,
      restoreReadingAnchor,
      setScrollTopProgrammatically,
    ],
  );

  const resetForThreadSwitch = useCallback(
    (threadId: string) => {
      const hasDeepLink = hasTargetingMsgHash();
      nearBottomRef.current = !hasDeepLink;
      msgHashAnchoredRef.current = hasDeepLink;
      dismissedMsgHashRef.current = null;
      pendingCoveredJumpHashRef.current = null;
      commitBaselineRef.current = null;
      committedMessagesRef.current = messagesRef.current;
      findActiveRef.current = false;
      holdDetachedCheckRef.current = null;
      locatingHashTargetRef.current = hasDeepLink;
      scrollBaselineRef.current = EMPTY_BASELINE;
      baselineWidthRef.current = 0;
      upwardScrollTravelRef.current = 0;
      smoothScrollingToBottomRef.current = false;
      anchoredMessagesRef.current = null;
      lastFollowTrimCheckedMessagesRef.current = null;
      pendingPrependAnchorRef.current = null;
      readAnchorRef.current = null;
      olderLoadInFlightRef.current = false;
      inFlightOlderLoadRef.current = null;
      autoBackfillCountRef.current = 0;
      backfillHoldRef.current = null;
      setBackfillHeld(false);
      setAutoBackfillPaused(false);
      touchPullStartYRef.current = null;
      touchGestureStartYRef.current = null;
      isTouchingRef.current = false;
      failedAutoRetryCountRef.current = 0;
      offlineCacheExhaustedRef.current = false;
      olderRetryAfterRef.current = 0;
      clearOlderRetryTimer();
      clearProgrammaticScrollRaf();
      setShowScrollToBottom(false);
      if (!isChatTabActiveRef.current) return;
      const el = scrollRef.current;
      if (el) {
        setScrollTopProgrammatically(el, el.scrollHeight, { resetUpwardTravel: true });
        hasScrolledThreadRef.current = threadId;
      }
    },
    [
      clearOlderRetryTimer,
      clearProgrammaticScrollRaf,
      hasTargetingMsgHash,
      isChatTabActiveRef,
      messagesRef,
      setScrollTopProgrammatically,
    ],
  );

  useLayoutEffect(() => {
    resetForThreadSwitch(activeThread.id);
  }, [activeThread.id, resetForThreadSwitch]);

  useEffect(() => {
    if (!onRegisterScrollAnchorCapture) return;
    onRegisterScrollAnchorCapture(() => {
      if (!isChatTabActiveRef.current) return;
      captureScrollAnchor(activeThreadIdRef.current, 'revalidate');
    });
    return () => {
      onRegisterScrollAnchorCapture(null);
    };
  }, [activeThreadIdRef, captureScrollAnchor, isChatTabActiveRef, onRegisterScrollAnchorCapture]);

  const unsentLayoutKeyRef = useRef(unsentLayoutKey);
  if (unsentLayoutKeyRef.current !== unsentLayoutKey) {
    unsentLayoutKeyRef.current = unsentLayoutKey;
    if (isChatTabActiveRef.current && !pendingPrependAnchorRef.current) {
      captureScrollAnchor(activeThread.id, 'revalidate');
    }
  }

  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current;
    if (!anchor) return;
    pendingPrependAnchorRef.current = null;
    if (anchor.threadId !== activeThread.id || !isChatTabActiveRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const prevTop = el.scrollTop;
    let nextTop = prevTop;
    const stillFollowing = anchor.wasNearBottom && !anchor.scrolledUp;
    const restingShortOfEnd =
      anchor.prevDistanceFromBottom > 2 && el.scrollHeight === anchor.snapshot.prevScrollHeight;
    const shouldStickToBottom =
      smoothScrollingToBottomRef.current ||
      (stillFollowing && !isPaused() && !restingShortOfEnd);
    if (shouldStickToBottom) {
      nextTop = Math.max(0, el.scrollHeight - el.clientHeight);
      nearBottomRef.current = true;
    } else {
      const shift = computeTranscriptAnchorShift(
        el,
        anchor.snapshot,
        TRANSCRIPT_KEY_ATTR,
        anchor.mode === 'prepend' ? 'prepend' : 'none',
      );
      if (shift !== null) {
        const { targetTop } = resolveTranscriptAnchorTargetTop(el, anchor.snapshot, shift);
        nextTop = Math.max(0, targetTop);
      }
      nearBottomRef.current =
        stillFollowing || shouldReattachThreadNonOverflowing(el, anchor.snapshot);
      if (nearBottomRef.current) {
        holdDetachedCheckRef.current = null;
      }
      anchoredMessagesRef.current = messages;
    }
    setScrollTopProgrammatically(el, nextTop, { resetUpwardTravel: nearBottomRef.current });
    const activeToggle = anchor.snapshot.pinnedToggle;
    readAnchorRef.current = nearBottomRef.current
      ? null
      : isPinnedToggleExpanded(el, activeToggle)
        ? capturePinnedElementScrollSnapshot(
            el,
            activeToggle,
            TRANSCRIPT_ITEM_SELECTOR,
            TRANSCRIPT_KEY_ATTR,
            { preserveWhileExpanded: true },
          )
        : captureLiveReadAnchor(el);
    setShowScrollToBottom(!nearBottomRef.current && el.scrollHeight - el.clientHeight > 120);
  }, [
    activeThread.id,
    captureLiveReadAnchor,
    isChatTabActiveRef,
    isPaused,
    messages,
    setScrollTopProgrammatically,
    shouldReattachThreadNonOverflowing,
    unsentLayoutKey,
  ]);

  useEffect(() => {
    if (
      !isChatTabActive ||
      covered ||
      typeof window === 'undefined' ||
      !isUrlTargetingThisThread()
    ) {
      return;
    }
    const hash = window.location.hash;
    const explicitJump = pendingCoveredJumpHashRef.current;
    pendingCoveredJumpHashRef.current = null;
    if (hash.startsWith('#msg=')) {
      msgHashAnchoredRef.current = true;
      if (explicitJump === hash || dismissedMsgHashRef.current !== hash) {
        dismissedMsgHashRef.current = null;
        holdDetachedCheckRef.current = null;
      }
    } else {
      msgHashAnchoredRef.current = false;
      dismissedMsgHashRef.current = null;
      locatingHashTargetRef.current = false;
      reattachIfNonOverflowingUnlocked();
    }
  }, [covered, isChatTabActive, isUrlTargetingThisThread, reattachIfNonOverflowingUnlocked]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (covered) {
      let poppedHref: string | null = null;
      const onPopState = () => {
        poppedHref = window.location.href;
        pendingCoveredJumpHashRef.current = null;
      };
      const recordHashChange = () => {
        if (poppedHref === window.location.href) return;
        if (hasTargetingMsgHash()) {
          pendingCoveredJumpHashRef.current = window.location.hash;
        }
      };
      const recordExplicitJump = () => {
        if (hasTargetingMsgHash()) {
          pendingCoveredJumpHashRef.current = window.location.hash;
        }
      };
      window.addEventListener('popstate', onPopState);
      window.addEventListener('hashchange', recordHashChange);
      window.addEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, recordExplicitJump);
      return () => {
        window.removeEventListener('popstate', onPopState);
        window.removeEventListener('hashchange', recordHashChange);
        window.removeEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, recordExplicitJump);
      };
    }
    const onHashOrRouteChange = () => {
      if (!isUrlTargetingThisThread()) {
        return;
      }
      dismissedMsgHashRef.current = null;
      if (window.location.hash.startsWith('#msg=')) {
        msgHashAnchoredRef.current = true;
        holdDetachedCheckRef.current = null;
      } else {
        msgHashAnchoredRef.current = false;
        locatingHashTargetRef.current = false;
        reattachIfNonOverflowingUnlocked();
      }
    };
    const onExplicitJump = () => {
      if (!hasTargetingMsgHash()) {
        return;
      }
      msgHashAnchoredRef.current = true;
      dismissedMsgHashRef.current = null;
      holdDetachedCheckRef.current = null;
    };
    window.addEventListener('hashchange', onHashOrRouteChange);
    window.addEventListener('popstate', onHashOrRouteChange);
    window.addEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, onExplicitJump);
    return () => {
      window.removeEventListener('hashchange', onHashOrRouteChange);
      window.removeEventListener('popstate', onHashOrRouteChange);
      window.removeEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, onExplicitJump);
    };
  }, [covered, hasTargetingMsgHash, isUrlTargetingThisThread, reattachIfNonOverflowingUnlocked]);

  useEffect(
    () =>
      scrollRef.current ? scrollIntent.attach(scrollRef.current, resumeFollowing) : undefined,
    [activeThread.id, resumeFollowing, scrollIntent],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener('scrollend', finishSmoothScrollToBottom);
    return () => el.removeEventListener('scrollend', finishSmoothScrollToBottom);
  }, [activeThread.id, finishSmoothScrollToBottom]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const contentEl = contentRef.current;
    let prevHeight = el.clientHeight;
    let prevWidth = el.clientWidth;
    if (prevWidth > 0) baselineWidthRef.current = prevWidth;
    let prevContentHeight = contentEl ? contentEl.getBoundingClientRect().height : el.scrollHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = el.clientHeight;
      const nextWidth = el.clientWidth;
      const nextContentHeight = contentEl
        ? contentEl.getBoundingClientRect().height
        : el.scrollHeight;
      const viewportChanged = nextHeight !== prevHeight || nextWidth !== prevWidth;
      const contentChanged = Math.abs(nextContentHeight - prevContentHeight) >= 0.5;
      if (viewportChanged) scrollIntent.noteLayoutShift();
      if (!viewportChanged && !contentChanged) {
        return;
      }
      prevHeight = nextHeight;
      prevWidth = nextWidth;
      if (nextWidth > 0) baselineWidthRef.current = nextWidth;
      prevContentHeight = nextContentHeight;
      if (!isChatTabActive || locatingHashTargetRef.current || el.clientHeight <= 0) return;
      if (viewportChanged && isTranscriptNonOverflowing(el)) maybeTriggerLoadOlder('auto');
      if (nearBottomRef.current) {
        if (isReaderOpenedGrowth(el, viewportChanged)) detachFromBottom(el);
        else if (followBottomIfAllowed(el)) setShowScrollToBottom(false);
        else if (viewportChanged) scrollIntent.keepEditedInView();
        return;
      }
      const anchor = readAnchorRef.current;
      if (anchor) {
        restoreReadingAnchor(el, anchor, 'none');
      } else if (shouldReattachThreadNonOverflowing(el, null)) {
        reattachAtBottom();
      } else {
        setShowScrollToBottom(el.scrollHeight - el.clientHeight > 120);
      }
    });
    observer.observe(el);
    if (contentEl) observer.observe(contentEl);
    return () => observer.disconnect();
  }, [
    activeThread.id,
    detachFromBottom,
    followBottomIfAllowed,
    isChatTabActive,
    isReaderOpenedGrowth,
    maybeTriggerLoadOlder,
    reattachAtBottom,
    restoreReadingAnchor,
    scrollIntent,
    shouldReattachThreadNonOverflowing,
  ]);

  useEffect(() => {
    if (canLoadOlderRemote) {
      offlineCacheExhaustedRef.current = false;
      olderRetryAfterRef.current = 0;
      failedAutoRetryCountRef.current = 0;
      setAutoBackfillPaused(false);
      clearOlderRetryTimer();
    }
  }, [canLoadOlderRemote, clearOlderRetryTimer]);

  useEffect(() => {
    if (!hasMoreOlder) {
      setAutoBackfillPaused(false);
      if (backfillHoldRef.current === 'paused') {
        backfillHoldRef.current = null;
        setBackfillHeld(false);
      }
    }
  }, [hasMoreOlder]);

  useEffect(() => {
    if (!isChatTabActive || !hasMoreOlder || loadingMessages || messages.length === 0) return;
    const rafId = window.requestAnimationFrame(() => {
      if (mountedRef.current) {
        maybeTriggerLoadOlder('auto');
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    activeThread.id,
    isChatTabActive,
    hasMoreOlder,
    loadingMessages,
    messages.length,
    canLoadOlderRemote,
    maybeTriggerLoadOlder,
    mountedRef,
  ]);

  useLayoutEffect(() => {
    committedMessagesRef.current = messages;
    if (!isChatTabActiveRef.current || locatingHashTargetRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    if (anchoredMessagesRef.current === messages) return;
    if (nearBottomRef.current && followBottomIfAllowed(el)) {
      hasScrolledThreadRef.current = activeThread.id;
    }
  }, [
    activeThread.id,
    followBottomIfAllowed,
    isChatTabActiveRef,
    messages,
    streaming.text,
    streaming.thinking,
    streaming.tools.length,
    streaming.timeline?.length,
  ]);

  useEffect(() => {
    if (anchoredMessagesRef.current === messages) {
      anchoredMessagesRef.current = null;
      return;
    }
    if (!isChatTabActiveRef.current || locatingHashTargetRef.current) return;
    const el = scrollRef.current;
    if (!el || !nearBottomRef.current) return;
    if (lastFollowTrimCheckedMessagesRef.current !== messages) {
      lastFollowTrimCheckedMessagesRef.current = messages;
      maybeTrimToRecentWindow(el, { nearBottom: true, scrolledUp: false });
    }
  }, [activeThread.id, isChatTabActiveRef, messages, maybeTrimToRecentWindow, unsentLayoutKey]);

  useEffect(() => {
    if (
      !isChatTabActive ||
      covered ||
      locatingHashTargetRef.current ||
      hasScrolledThreadRef.current === activeThread.id
    ) {
      return;
    }
    if (hasTargetingMsgHash() || hasActiveMsgHash()) {
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    setScrollTopProgrammatically(el, el.scrollHeight);
    hasScrolledThreadRef.current = activeThread.id;
  }, [
    activeThread.id,
    covered,
    hasActiveMsgHash,
    hasTargetingMsgHash,
    isChatTabActive,
    setScrollTopProgrammatically,
  ]);

  const effectiveAutoBackfillPaused = autoBackfillPaused || backfillHeld;

  return useMemo(
    () => ({
      scrollRef,
      contentRef,
      nearBottomRef,
      locatingHashTargetRef,
      hasScrolledThreadRef,
      anchoredMessagesRef,
      bottomRequestsRef,
      showScrollToBottom,
      autoBackfillPaused: effectiveAutoBackfillPaused,
      setBackfillHold,
      setFindActive,
      loadOlderForHold,
      clearOlderRetryTimer,
      clearProgrammaticScrollRaf,
      setScrollTopProgrammatically,
      followBottomIfAllowed,
      scrollToBottom,
      followSentMessage,
      holdReadingPosition,
      captureScrollAnchor,
      triggerManualLoadOlder,
      handleTranscriptWheel,
      handleTranscriptClickCapture,
      handleTranscriptTouchStart,
      handleTranscriptTouchMove,
      handleTranscriptTouchEnd,
      handleTranscriptScroll,
      handleReplyResized,
      handleBeforeTranscriptCommit,
      handleAfterTranscriptCommit,
      resetForThreadSwitch,
    }),
    [
      showScrollToBottom,
      effectiveAutoBackfillPaused,
      setBackfillHold,
      setFindActive,
      loadOlderForHold,
      clearOlderRetryTimer,
      clearProgrammaticScrollRaf,
      setScrollTopProgrammatically,
      followBottomIfAllowed,
      scrollToBottom,
      followSentMessage,
      holdReadingPosition,
      captureScrollAnchor,
      triggerManualLoadOlder,
      handleTranscriptWheel,
      handleTranscriptClickCapture,
      handleTranscriptTouchStart,
      handleTranscriptTouchMove,
      handleTranscriptTouchEnd,
      handleTranscriptScroll,
      handleReplyResized,
      handleBeforeTranscriptCommit,
      handleAfterTranscriptCommit,
      resetForThreadSwitch,
    ],
  );
}

export function useScrollFollowTail({
  scroll,
  messagesRef,
  isChatTabActive,
  inTurn,
  newestTailPendingSendId,
  trailingTurnRow,
  providerGuidance,
}: {
  scroll: ReturnType<typeof useThreadScrollPagination>;
  messagesRef: MutableRefObject<RawMessage[]>;
  isChatTabActive: boolean;
  inTurn?: boolean;
  newestTailPendingSendId: string | null;
  trailingTurnRow: 'retrying' | 'waiting' | 'pulse' | null;
  providerGuidance?: string;
}) {
  const {
    scrollRef,
    nearBottomRef,
    locatingHashTargetRef,
    anchoredMessagesRef,
    scrollToBottom,
    followBottomIfAllowed,
  } = scroll;
  useLayoutEffect(() => {
    if (newestTailPendingSendId && nearBottomRef.current) scrollToBottom('auto');
  }, [nearBottomRef, newestTailPendingSendId, scrollToBottom]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !isChatTabActive || locatingHashTargetRef.current) return;
    if (anchoredMessagesRef.current === messagesRef.current) return;
    if (nearBottomRef.current) followBottomIfAllowed(el);
  }, [
    anchoredMessagesRef,
    followBottomIfAllowed,
    inTurn,
    isChatTabActive,
    locatingHashTargetRef,
    messagesRef,
    nearBottomRef,
    scrollRef,
    trailingTurnRow,
    providerGuidance,
  ]);
}
