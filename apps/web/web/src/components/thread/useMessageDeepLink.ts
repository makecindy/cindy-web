import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { findRelayFoldKeyForClientId, type RelayFoldRow } from '../../relayFold';
import {
  NARA_HASH_ANCHOR_JUMP_EVENT,
  doesUrlTargetThread,
  formatNaraUrl,
  parseNaraUrl,
  type NaraRoute,
  type ThreadUrlAnchorContext,
} from '../../router';
import { findWorkFoldKeyForClientId, type TranscriptRow } from '../../turnFold';
import type { UnifiedThread } from '../../types';
import { useInternalLinkNavigator } from '../NaraLink';
import type { TimelineRow } from '../../unsentInputs';
import type { ThreadViewProps } from './types';
import type { useThreadScrollPagination } from './useThreadScrollPagination';

export interface UseMessageDeepLinkParams {
  activeThread: UnifiedThread;
  embedded: boolean;
  urlAnchorContext?: ThreadUrlAnchorContext;
  isChatTabActive: boolean;
  covered: boolean;
  loadingMessages: boolean;
  transcriptItemsLength: number;
  expandedWorkKeys: ReadonlySet<string>;
  setExpandedWorkKeys: Dispatch<SetStateAction<ReadonlySet<string>>>;
  transcriptRowsRef: MutableRefObject<readonly TranscriptRow[]>;
  displayRowsRef: MutableRefObject<readonly (TimelineRow | RelayFoldRow)[]>;
  scroll: ReturnType<typeof useThreadScrollPagination>;
  onLoadMessageAroundClientId?: ThreadViewProps['onLoadMessageAroundClientId'];
  onMessageNotFound?: (status: 'exhausted' | 'failed') => void;
}

export function useMessageDeepLink({
  activeThread,
  embedded,
  urlAnchorContext,
  isChatTabActive,
  covered,
  loadingMessages,
  transcriptItemsLength,
  expandedWorkKeys,
  setExpandedWorkKeys,
  transcriptRowsRef,
  displayRowsRef,
  scroll,
  onLoadMessageAroundClientId,
  onMessageNotFound,
}: UseMessageDeepLinkParams) {
  const {
    scrollRef,
    nearBottomRef,
    locatingHashTargetRef,
    hasScrolledThreadRef,
    bottomRequestsRef,
  } = scroll;
  const hashOpenedFoldRef = useRef<string | null>(null);
  const [urlHash, setUrlHash] = useState(() =>
    typeof window !== 'undefined' &&
    doesUrlTargetThread(
      window.location.pathname,
      window.location.search,
      activeThread,
      embedded,
      urlAnchorContext,
    )
      ? window.location.hash
      : '',
  );
  const [hashJumpSeq, setHashJumpSeq] = useState(0);
  const lastAnchoredHashRef = useRef<string | null>(null);
  const locateStartRef = useRef<{ anchorKey: string; bottomRequests: number } | null>(null);
  const fetchedAnchorHashRef = useRef<string | null>(null);
  const anchorFetchInFlightRef = useRef<string | null>(null);
  const anchorContinuationTimerRef = useRef<number | null>(null);
  const hashHighlightTimerRef = useRef<{ timer: number; node: HTMLElement } | null>(null);
  const activeAnchorKeyRef = useRef<string | null>(null);
  const pendingCoveredJumpHashRef = useRef<string | null>(null);
  const prevThreadIdRef = useRef(activeThread.id);
  const [anchorBatchSeq, setAnchorBatchSeq] = useState(0);
  const onLoadMessageAroundClientIdRef = useRef(onLoadMessageAroundClientId);
  onLoadMessageAroundClientIdRef.current = onLoadMessageAroundClientId;
  const onMessageNotFoundRef = useRef(onMessageNotFound);
  onMessageNotFoundRef.current = onMessageNotFound;

  /** Sending, or asking for the latest message, ends a search for the linked one. */
  const isLocateSuperseded = useCallback(
    (anchorKey: string): boolean => {
      const start = locateStartRef.current;
      if (start?.anchorKey === anchorKey) {
        return start.bottomRequests !== bottomRequestsRef.current;
      }
      locateStartRef.current = { anchorKey, bottomRequests: bottomRequestsRef.current };
      return false;
    },
    [bottomRequestsRef],
  );

  const threadId = activeThread.id;
  const executorId = activeThread.executorId;
  const sessionId = activeThread.sessionId;
  const orcaLeadSessionId = activeThread.orcaLeadSessionId;
  const orcaRemoteLeadDeviceId = activeThread.orcaRemoteLead?.leadDeviceId;
  const orcaRemoteLeadSessionId = activeThread.orcaRemoteLead?.leadSessionId;

  const readTargetingHash = useCallback(
    () =>
      typeof window !== 'undefined' &&
      doesUrlTargetThread(
        window.location.pathname,
        window.location.search,
        {
          id: threadId,
          executorId,
          sessionId,
          orcaLeadSessionId,
          orcaRemoteLead:
            orcaRemoteLeadDeviceId && orcaRemoteLeadSessionId
              ? {
                  leadDeviceId: orcaRemoteLeadDeviceId,
                  leadSessionId: orcaRemoteLeadSessionId,
                }
              : null,
        },
        embedded,
        urlAnchorContext,
      )
        ? window.location.hash
        : '',
    [
      threadId,
      executorId,
      sessionId,
      orcaLeadSessionId,
      orcaRemoteLeadDeviceId,
      orcaRemoteLeadSessionId,
      embedded,
      urlAnchorContext,
    ],
  );

  useEffect(() => {
    if (prevThreadIdRef.current === activeThread.id) return;
    prevThreadIdRef.current = activeThread.id;
    activeAnchorKeyRef.current = null;
    locatingHashTargetRef.current = false;
    locateStartRef.current = null;
    lastAnchoredHashRef.current = null;
    fetchedAnchorHashRef.current = null;
    anchorFetchInFlightRef.current = null;
    hashOpenedFoldRef.current = null;
    pendingCoveredJumpHashRef.current = null;
    if (anchorContinuationTimerRef.current !== null) {
      window.clearTimeout(anchorContinuationTimerRef.current);
      anchorContinuationTimerRef.current = null;
    }
  }, [activeThread.id, locatingHashTargetRef]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (covered) {
      // Preserve all `#msg=` refs while covered on the same thread, but remember an explicit
      // `#msg=` navigation targeting this thread (e.g. clicking a sender/message link from Worker
      // or Settings) dispatched before `covered` flips false. History traversal (`history.back()`)
      // fires `popstate` alongside `hashchange` and must NOT be treated as an explicit jump.
      let poppedHref: string | null = null;
      const onPopState = () => {
        poppedHref = window.location.href;
        pendingCoveredJumpHashRef.current = null;
      };
      const recordHashChange = () => {
        if (poppedHref === window.location.href) return;
        const next = readTargetingHash();
        if (next.startsWith('#msg=')) {
          pendingCoveredJumpHashRef.current = `${activeThread.id}::${next}`;
        }
      };
      const recordExplicitJump = () => {
        const next = readTargetingHash();
        if (next.startsWith('#msg=')) {
          pendingCoveredJumpHashRef.current = `${activeThread.id}::${next}`;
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
    const syncHash = (forceJump = false) => {
      const next = readTargetingHash();
      const nextKey = `${activeThread.id}::${next}`;
      const shouldForce =
        forceJump || (next.startsWith('#msg=') && pendingCoveredJumpHashRef.current === nextKey);
      pendingCoveredJumpHashRef.current = null;
      if (shouldForce && next.startsWith('#msg=')) {
        locateStartRef.current = null;
        lastAnchoredHashRef.current = null;
        fetchedAnchorHashRef.current = null;
      }
      if (
        next.startsWith('#msg=') &&
        lastAnchoredHashRef.current !== nextKey &&
        !isLocateSuperseded(nextKey)
      ) {
        locatingHashTargetRef.current = true;
        nearBottomRef.current = false;
      } else {
        locatingHashTargetRef.current = false;
      }
      setUrlHash(next);
      if (shouldForce && next.startsWith('#msg=')) {
        setHashJumpSeq((seq) => seq + 1);
      }
    };
    const onUrlChange = () => syncHash(false);
    const onExplicitJump = () => syncHash(true);
    syncHash(false);
    window.addEventListener('hashchange', onUrlChange);
    window.addEventListener('popstate', onUrlChange);
    window.addEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, onExplicitJump);
    return () => {
      window.removeEventListener('hashchange', onUrlChange);
      window.removeEventListener('popstate', onUrlChange);
      window.removeEventListener(NARA_HASH_ANCHOR_JUMP_EVENT, onExplicitJump);
    };
  }, [
    activeThread.id,
    covered,
    isChatTabActive,
    isLocateSuperseded,
    locatingHashTargetRef,
    nearBottomRef,
    readTargetingHash,
  ]);

  useEffect(() => {
    return () => {
      if (anchorContinuationTimerRef.current !== null) {
        window.clearTimeout(anchorContinuationTimerRef.current);
        anchorContinuationTimerRef.current = null;
      }
      if (hashHighlightTimerRef.current) {
        window.clearTimeout(hashHighlightTimerRef.current.timer);
        hashHighlightTimerRef.current.node.classList.remove('is-hash-target');
        hashHighlightTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !isChatTabActive || covered) return;
    const currentHash = readTargetingHash();
    if (!currentHash.startsWith('#msg=')) {
      activeAnchorKeyRef.current = null;
      locatingHashTargetRef.current = false;
      locateStartRef.current = null;
      lastAnchoredHashRef.current = null;
      fetchedAnchorHashRef.current = null;
      if (anchorContinuationTimerRef.current !== null) {
        window.clearTimeout(anchorContinuationTimerRef.current);
        anchorContinuationTimerRef.current = null;
      }
      return;
    }
    const anchorKey = `${activeThread.id}::${currentHash}`;
    activeAnchorKeyRef.current = anchorKey;
    if (lastAnchoredHashRef.current === anchorKey) {
      locatingHashTargetRef.current = false;
      return;
    }
    if (isLocateSuperseded(anchorKey)) {
      lastAnchoredHashRef.current = anchorKey;
      locatingHashTargetRef.current = false;
      return;
    }
    let targetClientId = '';
    try {
      targetClientId = decodeURIComponent(currentHash.slice('#msg='.length));
    } catch {
      locatingHashTargetRef.current = false;
      lastAnchoredHashRef.current = anchorKey;
      return;
    }
    if (!targetClientId) {
      locatingHashTargetRef.current = false;
      return;
    }
    locatingHashTargetRef.current = true;
    nearBottomRef.current = false;
    if (loadingMessages) return;
    const container = scrollRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>('[data-message-client-id]');
    for (const node of nodes) {
      if (node.dataset.messageClientId === targetClientId) {
        lastAnchoredHashRef.current = anchorKey;
        hasScrolledThreadRef.current = activeThread.id;
        locatingHashTargetRef.current = false;
        anchorFetchInFlightRef.current = null;
        nearBottomRef.current = false;
        if (anchorContinuationTimerRef.current !== null) {
          window.clearTimeout(anchorContinuationTimerRef.current);
          anchorContinuationTimerRef.current = null;
        }
        const reveal = () => {
          if (!node.isConnected || activeAnchorKeyRef.current !== anchorKey) return;
          if (isLocateSuperseded(anchorKey)) return;
          if (hashHighlightTimerRef.current) {
            window.clearTimeout(hashHighlightTimerRef.current.timer);
            hashHighlightTimerRef.current.node.classList.remove('is-hash-target');
            hashHighlightTimerRef.current = null;
          }
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
          node.classList.remove('is-hash-target');
          void node.offsetWidth;
          node.classList.add('is-hash-target');
          const timer = window.setTimeout(() => {
            node.classList.remove('is-hash-target');
            if (hashHighlightTimerRef.current?.timer === timer) {
              hashHighlightTimerRef.current = null;
            }
          }, 1800);
          hashHighlightTimerRef.current = { timer, node };
        };
        const revealToggle = node.matches('[data-message-origin="scheduler"], [data-message-origin="auto-resume"]')
          ? node.querySelector<HTMLButtonElement>('.nara-msg-automation-toggle[aria-expanded="false"]')
          : null;
        const closedAgentBox = node.matches('[data-message-origin="agent"]')
          ? node.querySelector<HTMLElement>(':scope > .nara-msg-agent-box[hidden]')
          : null;
        if (revealToggle) {
          revealToggle.click();
        }
        closedAgentBox?.dispatchEvent(new Event('beforematch'));
        if (hashOpenedFoldRef.current === anchorKey) {
          hashOpenedFoldRef.current = null;
          window.setTimeout(reveal, 340);
        } else if (revealToggle || closedAgentBox) {
          window.requestAnimationFrame(reveal);
        } else {
          reveal();
        }
        return;
      }
    }
    const holdingFoldKey = [
      findRelayFoldKeyForClientId(displayRowsRef.current, targetClientId, expandedWorkKeys),
      findWorkFoldKeyForClientId(transcriptRowsRef.current, targetClientId),
    ].find((key) => key !== null && !expandedWorkKeys.has(key));
    if (holdingFoldKey) {
      hashOpenedFoldRef.current = anchorKey;
      setExpandedWorkKeys((prev) => new Set(prev).add(holdingFoldKey));
      return;
    }
    if (
      activeThread.executorOnline &&
      onLoadMessageAroundClientIdRef.current &&
      fetchedAnchorHashRef.current !== anchorKey &&
      anchorFetchInFlightRef.current === null
    ) {
      if (anchorContinuationTimerRef.current !== null) {
        window.clearTimeout(anchorContinuationTimerRef.current);
        anchorContinuationTimerRef.current = null;
      }
      fetchedAnchorHashRef.current = anchorKey;
      anchorFetchInFlightRef.current = anchorKey;
      void onLoadMessageAroundClientIdRef
        .current(activeThread.id, targetClientId)
        .then((status) => {
          if (anchorFetchInFlightRef.current !== anchorKey) return;
          anchorFetchInFlightRef.current = null;
          if (activeAnchorKeyRef.current !== anchorKey) {
            if (activeAnchorKeyRef.current) {
              setAnchorBatchSeq((n) => n + 1);
            }
            return;
          }
          if (status === 'more') {
            fetchedAnchorHashRef.current = null;
            if (anchorContinuationTimerRef.current !== null) {
              window.clearTimeout(anchorContinuationTimerRef.current);
            }
            anchorContinuationTimerRef.current = window.setTimeout(() => {
              anchorContinuationTimerRef.current = null;
              if (activeAnchorKeyRef.current === anchorKey) {
                setAnchorBatchSeq((n) => n + 1);
              }
            }, 0);
          } else if (status === 'found') {
            setAnchorBatchSeq((n) => n + 1);
          } else {
            locatingHashTargetRef.current = false;
            if (status === 'interrupted') fetchedAnchorHashRef.current = null;
            else if (!isLocateSuperseded(anchorKey)) onMessageNotFoundRef.current?.(status);
          }
        })
        .catch(() => {
          if (anchorFetchInFlightRef.current === anchorKey) {
            anchorFetchInFlightRef.current = null;
            if (activeAnchorKeyRef.current && activeAnchorKeyRef.current !== anchorKey) {
              setAnchorBatchSeq((n) => n + 1);
            } else {
              locatingHashTargetRef.current = false;
              if (activeAnchorKeyRef.current && !isLocateSuperseded(anchorKey)) {
                onMessageNotFoundRef.current?.('failed');
              }
            }
          }
        });
    } else if (
      anchorFetchInFlightRef.current === null &&
      (fetchedAnchorHashRef.current === anchorKey || !activeThread.executorOnline)
    ) {
      locatingHashTargetRef.current = false;
    }
  }, [
    activeThread.id,
    activeThread.executorOnline,
    anchorBatchSeq,
    covered,
    displayRowsRef,
    hashJumpSeq,
    hasScrolledThreadRef,
    isChatTabActive,
    isLocateSuperseded,
    loadingMessages,
    locatingHashTargetRef,
    nearBottomRef,
    readTargetingHash,
    scrollRef,
    setExpandedWorkKeys,
    transcriptItemsLength,
    transcriptRowsRef,
    urlHash,
    expandedWorkKeys,
  ]);

  const navigateInternal = useInternalLinkNavigator();
  const resolveOwnThreadRoute = useCallback((): NaraRoute => {
    const currentRoute =
      typeof window !== 'undefined'
        ? parseNaraUrl(window.location.pathname, window.location.search)
        : ({ kind: 'root' } as const);
    if (embedded) {
      const leadThreadId =
        urlAnchorContext?.leadThreadId ??
        (currentRoute.kind === 'threads' || currentRoute.kind === 'buddy'
          ? currentRoute.threadId
          : undefined);
      const workerId = urlAnchorContext?.workerRouteIds?.[0] ?? activeThread.sessionId;
      if (currentRoute.kind === 'buddy' && leadThreadId) {
        return { kind: 'buddy', buddyId: currentRoute.buddyId, threadId: leadThreadId, workerId };
      }
      if (leadThreadId) {
        return {
          kind: 'threads',
          statusMode: currentRoute.kind === 'threads' ? currentRoute.statusMode : 'active',
          threadId: leadThreadId,
          workerId,
        };
      }
      return {
        kind: 'threads',
        statusMode: activeThread.status === 'archived' ? 'archived' : 'active',
        threadId: activeThread.id,
      };
    }
    if (currentRoute.kind === 'buddy') {
      return {
        kind: 'buddy',
        buddyId: currentRoute.buddyId,
        threadId: currentRoute.threadId ?? activeThread.id,
      };
    }
    return {
      kind: 'threads',
      statusMode: activeThread.status === 'archived' ? 'archived' : 'active',
      threadId: activeThread.id,
    };
  }, [activeThread.id, activeThread.sessionId, activeThread.status, embedded, urlAnchorContext]);

  const resolveThreadHashHref = useCallback(
    (hash: string): string | null => {
      const trimmedHash = hash.trim();
      if (!trimmedHash.startsWith('#msg=')) return null;
      const search = typeof window !== 'undefined' ? window.location.search : '';
      return `${formatNaraUrl(resolveOwnThreadRoute(), search)}${trimmedHash}`;
    },
    [resolveOwnThreadRoute],
  );

  const handleThreadHashNavigate = useCallback(
    (hash: string) => {
      if (typeof window === 'undefined') return;
      const trimmedHash = hash.trim();
      if (!trimmedHash.startsWith('#msg=')) return;
      const currentRoute = parseNaraUrl(window.location.pathname, window.location.search);
      const urlHasThreadId =
        (currentRoute.kind === 'threads' || currentRoute.kind === 'buddy') &&
        Boolean(currentRoute.threadId);
      const targetsThisThread = doesUrlTargetThread(
        window.location.pathname,
        window.location.search,
        activeThread,
        embedded,
        urlAnchorContext,
      );
      if (targetsThisThread && (urlHasThreadId || !navigateInternal)) {
        if (window.location.hash === trimmedHash) {
          window.dispatchEvent(new Event(NARA_HASH_ANCHOR_JUMP_EVENT));
        } else {
          window.location.hash = trimmedHash;
        }
        return;
      }
      if (!navigateInternal) return;
      const targetRoute = resolveOwnThreadRoute();
      const targetHref = `${formatNaraUrl(targetRoute, window.location.search)}${trimmedHash}`;
      navigateInternal({ route: targetRoute, hash: trimmedHash, href: targetHref });
    },
    [activeThread, embedded, navigateInternal, resolveOwnThreadRoute, urlAnchorContext],
  );

  return {
    navigateInternal,
    resolveThreadHashHref,
    handleThreadHashNavigate,
  };
}
