import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  parseSessionPrUrl,
  prStatusKey,
  type SessionPrRef,
  type SessionPrRefAction,
} from '@cindy/maker-shared';
import { api } from './api';
import type { MessageKey } from './i18n';
import {
  arePrReadsUnsupported,
  notePrReadFailure,
  onPrReadSupportReset,
  prReadLinkEpoch,
} from './prReadSupport';
import type { ThreadPrEntry } from './prStatus';
import {
  MAX_PINNED_PR_LINKS,
  movedPrLinkIds,
  prLinkEditApplied,
  prLinkErrorKey,
  previewPrLinkEdit,
  type PrLinkEdit,
} from './threadPrLinks';
import { parseThreadKey } from './threadKey';
import {
  commitThreadPrLinks,
  nextPrReadTurn,
  notifyPrRefsChanged,
  readLatestDevicePrStatus,
  setThreadPrLinkEdit,
  storeThreadPrLinks,
  subscribeThreadPrEntries,
  subscribeThreadPrRefsInvalidation,
  threadPrCache,
  threadPrLinksDrift,
  threadPrLinksTurn,
  type ThreadPrLinkEditState,
} from './threadPrStatusCache';

/** A read that failed for no lasting reason is tried again a few times, then left until the next cue. */
const RETRY_DELAYS_MS = [5_000, 20_000, 60_000] as const;
const NO_LINKS: readonly SessionPrRef[] = [];

const IDLE: ThreadPrLinkEditState = { pending: null, error: null };

export interface ThreadPrLinks {
  /** False until the task's computer has shown it lets its links be changed. */
  manageable: boolean;
  entries: readonly ThreadPrEntry[];
  removed: readonly SessionPrRef[];
  /** Links an older version noted without checking them. */
  unconfirmed: readonly SessionPrRef[];
  pending: PrLinkEdit | null;
  error: MessageKey | null;
  /** Resolves to the request that ended up linked, or null when it was refused. */
  add: (url: string) => Promise<string | null>;
  edit: (edit: PrLinkEdit) => Promise<boolean>;
  clearError: () => void;
}

/**
 * The links of one task, and the edits made to them here. An edit is drawn at once over what the
 * computer last said and dropped again if it refuses, so a refresh meanwhile cannot undo or
 * confirm it by accident. Edits are sent once; when the answer is lost, the links are read again.
 */
export function useThreadPrLinks(
  threadId: string,
  entries: readonly ThreadPrEntry[],
  enabled: boolean,
): ThreadPrLinks {
  const subscribe = useCallback(
    (listener: () => void) => subscribeThreadPrEntries(threadId, listener),
    [threadId],
  );
  const readLinks = () => threadPrCache.links.get(threadId) ?? null;
  const known = useSyncExternalStore(subscribe, readLinks, readLinks);
  const links = enabled && !arePrReadsUnsupported(threadId, 'manage') ? known : null;
  const readEdit = () => threadPrCache.linkEdits.get(threadId) ?? IDLE;
  const { pending, error } = useSyncExternalStore(subscribe, readEdit, readEdit);

  useEffect(() => {
    if (!enabled) return;
    let latest = 0;
    let owed = false;
    let failures = 0;
    let retry: number | undefined;
    const read = async () => {
      window.clearTimeout(retry);
      const attempt = ++latest;
      if (document.hidden) {
        owed = true;
        return;
      }
      owed = false;
      if (arePrReadsUnsupported(threadId, 'manage')) return;
      const token = threadPrCache.scope.token();
      const linkEpoch = prReadLinkEpoch(threadId);
      const turn = nextPrReadTurn();
      try {
        const next = await api.manageThreadPrLinks(threadId, { action: 'list' });
        if (attempt !== latest || !token.isCurrent()) return;
        failures = 0;
        if (threadPrLinksTurn(threadId) > turn) return;
        const statusesTurn = threadPrCache.entries.get(threadId)?.turn ?? 0;
        if (statusesTurn > turn && threadPrLinksDrift(threadId, next)) return void read();
        storeThreadPrLinks(threadId, next, turn);
        const failed = threadPrCache.linkEdits.get(threadId)?.failed;
        if (failed && prLinkEditApplied(next, failed)) setThreadPrLinkEdit(threadId, IDLE);
      } catch (err) {
        if (attempt !== latest || !token.isCurrent()) return;
        notePrReadFailure(threadId, 'manage', err, linkEpoch);
        if (arePrReadsUnsupported(threadId, 'manage')) storeThreadPrLinks(threadId, null);
        else if (failures < RETRY_DELAYS_MS.length) {
          retry = window.setTimeout(() => void read(), RETRY_DELAYS_MS[failures++]);
        }
      }
    };
    const start = () => {
      failures = 0;
      void read();
    };
    const onVisibilityChange = () => {
      if (owed) start();
    };
    start();
    // A change made elsewhere whose notice was missed still shows in the next status read.
    let seenStatusesTurn = 0;
    const stopWatchingEntries = subscribeThreadPrEntries(threadId, () => {
      const statusesTurn = threadPrCache.entries.get(threadId)?.turn ?? 0;
      if (statusesTurn === seenStatusesTurn) return;
      seenStatusesTurn = statusesTurn;
      const gaveUp = failures >= RETRY_DELAYS_MS.length && !threadPrCache.links.has(threadId);
      if (gaveUp || threadPrLinksDrift(threadId)) start();
    });
    const stopWatchingRefs = subscribeThreadPrRefsInvalidation(threadId, start);
    const stopWatchingSupport = onPrReadSupportReset(threadId, start);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      latest = -1;
      window.clearTimeout(retry);
      stopWatchingEntries();
      stopWatchingRefs();
      stopWatchingSupport();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [threadId, enabled]);

  const fail = useCallback(
    (key: MessageKey) => setThreadPrLinkEdit(threadId, { pending: null, error: key }),
    [threadId],
  );
  const clearError = useCallback(() => {
    const state = threadPrCache.linkEdits.get(threadId);
    if (state?.error) setThreadPrLinkEdit(threadId, { ...state, error: null });
  }, [threadId]);

  const edit = useCallback(
    async (next: PrLinkEdit): Promise<boolean> => {
      const parsed = parseThreadKey(threadId);
      if (!parsed || threadPrCache.linkEdits.get(threadId)?.pending) return false;
      if (
        next.action === 'pin' &&
        entries.filter((entry) => entry.ref.pinned).length >= MAX_PINNED_PR_LINKS
      ) {
        fail('pr.link.pinLimit');
        return false;
      }
      setThreadPrLinkEdit(threadId, { pending: next, error: null });
      const token = threadPrCache.scope.token();
      let refused: MessageKey | null = null;
      try {
        let request: SessionPrRefAction;
        if (next.action === 'reorder') {
          // The computer replaces the whole order, so it is made from the one it has now.
          const now = await api.manageThreadPrLinks(threadId, { action: 'list' });
          const ids = token.isCurrent() ? movedPrLinkIds(now, next) : null;
          if (!ids) throw new Error('The link cannot be moved there any more');
          request = { action: 'reorder', ids };
        } else request = next;
        const result = await api.manageThreadPrLinks(threadId, request);
        if (token.isCurrent()) commitThreadPrLinks(threadId, result);
        else refused = 'pr.link.failed';
      } catch (err) {
        refused = prLinkErrorKey(next.action, err);
        if (token.isCurrent()) notifyPrRefsChanged(parsed.executorId, parsed.sessionId);
      }
      if (threadPrCache.linkEdits.get(threadId)?.pending === next) {
        setThreadPrLinkEdit(threadId, {
          pending: null,
          error: refused,
          failed: refused ? next : undefined,
        });
      }
      return refused === null;
    },
    [threadId, entries, fail],
  );

  const preview = useMemo(
    () =>
      links
        ? previewPrLinkEdit(entries, links, pending, (link) =>
            readLatestDevicePrStatus(parseThreadKey(threadId)?.executorId ?? '', prStatusKey(link)) ??
            null,
          )
        : { entries, removed: NO_LINKS, unconfirmed: NO_LINKS },
    [threadId, entries, links, pending],
  );

  const add = useCallback(
    async (url: string): Promise<string | null> => {
      if (threadPrCache.linkEdits.get(threadId)?.pending) return null;
      const ref = parseSessionPrUrl(url.trim());
      if (!ref) {
        fail('pr.link.invalidUrl');
        return null;
      }
      const key = prStatusKey(ref);
      const removed = preview.removed.find((link) => prStatusKey(link) === key);
      const done = await edit(
        removed ? { action: 'restore', id: removed.id } : { action: 'add', url: ref.url },
      );
      return done ? key : null;
    },
    [edit, fail, preview.removed],
  );

  return { manageable: links !== null, ...preview, pending, error, add, edit, clearError };
}
