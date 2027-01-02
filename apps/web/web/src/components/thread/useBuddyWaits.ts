import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { registerAccountCacheReset } from '../../accountCacheReset';
import { api } from '../../api';
import {
  buddyWaitSources,
  EMPTY_CONFIRM_MS,
  nextBuddyWaitRead,
  projectBuddyWaits,
  waitsForAnswer,
  type BuddyWait,
  type BuddyWaitRead,
  type BuddyWaits,
} from '../../buddyWaits';
import {
  interactionSubmissionStore,
  shouldOptimisticallyDropInteraction,
  unwrapInteractionRequest,
} from '../../interactionQuestionModel';
import { BuddyLookupContext } from '../../messageLinks';
import { isAuthoritativeSessionNotFoundError } from '../../net/channelErrors';
import type { PendingInteractionEntry, UnifiedThread } from '../../types';
import { useDocumentVisible } from '../../useDocumentVisible';
import { useBuddyTasks } from '../BuddyStrip';

const REFRESH_MS = 15_000;
const RECHECK_MIN_MS = 2_000;

interface BuddyWaitWatcher {
  knownIds: ReadonlySet<string>;
  resolvedIds: ReadonlySet<string>;
  active: boolean;
  settle: (threadId: string, dropRequestId?: string) => void;
}

type StillWaitsState = 'poll' | 'pause' | 'stop' | 'stop-clear';

interface ActiveBuddyWaitReconcile {
  threadId: string;
  executorId: string;
  requestId: string;
  epoch: number;
  submissionToken: symbol | undefined;
}

let accountEpoch = 0;
const watchers = new Set<BuddyWaitWatcher>();
const cardWatchers = new Map<string, number>();
const wakeListeners = new Set<() => void>();
const settledInteractionListeners = new Set<(threadId: string, requestId: string) => void>();
const activeReconciles = new Set<ActiveBuddyWaitReconcile>();

function notifyWatchersChanged(): void {
  for (const listener of [...wakeListeners]) listener();
}

/** Keeps lost-answer reconciliation active while the task's own InteractionCard is shown. */
export function trackInteractionCardMount(threadId: string, requestId: string): () => void {
  const key = `${threadId}\0${requestId}`;
  cardWatchers.set(key, (cardWatchers.get(key) ?? 0) + 1);
  notifyWatchersChanged();
  return () => {
    const next = (cardWatchers.get(key) ?? 1) - 1;
    if (next <= 0) cardWatchers.delete(key);
    else cardWatchers.set(key, next);
    notifyWatchersChanged();
  };
}

/** Notifies mounted task session stores when Buddy-wait reconciliation confirms an interaction is dismissed or gone. */
export function subscribeSettledBuddyWaitInteraction(
  listener: (threadId: string, requestId: string) => void,
): () => void {
  settledInteractionListeners.add(listener);
  return () => {
    settledInteractionListeners.delete(listener);
  };
}

function mayStillWait(thread: UnifiedThread): boolean {
  if (thread.status !== 'active') return false;
  if (waitsForAnswer(thread)) return true;
  if (thread.waitingOn === 'user') return true;
  return thread.needsYou && thread.unreadAttention !== true && thread.hasError !== true;
}

function computeWatcherSets(
  sources: readonly UnifiedThread[],
  threads: readonly UnifiedThread[],
): { knownIds: Set<string>; resolvedIds: Set<string> } {
  const knownIds = new Set(sources.map(({ id }) => id));
  const waitingIds = new Set(knownIds);
  const seenIds = new Set<string>();
  const visit = (thread: UnifiedThread) => {
    seenIds.add(thread.id);
    if (mayStillWait(thread)) waitingIds.add(thread.id);
    for (const worker of thread.orcaWorkers ?? []) visit(worker);
  };
  for (const thread of threads) visit(thread);
  const resolvedIds = new Set<string>();
  for (const id of seenIds) {
    if (!waitingIds.has(id)) resolvedIds.add(id);
  }
  return { knownIds, resolvedIds };
}

/**
 * Reconciles paused lost-answer waits against threads confirmed archived in state
 * (never guessing on active threads whose live interaction metadata may be unavailable,
 * or on absent/paginated rows).
 */
export function reconcileBuddyWaitThreads(threads: readonly UnifiedThread[]): void {
  if (activeReconciles.size === 0) return;
  const byId = new Map<string, UnifiedThread>();
  const visit = (thread: UnifiedThread) => {
    byId.set(thread.id, thread);
    for (const worker of thread.orcaWorkers ?? []) visit(worker);
  };
  for (const thread of threads) visit(thread);
  for (const entry of [...activeReconciles]) {
    if (entry.epoch !== accountEpoch) continue;
    const submissionKey = interactionSubmissionStore.makeKey(
      entry.threadId,
      entry.requestId,
      'interaction',
    );
    if (
      entry.submissionToken !== undefined &&
      interactionSubmissionStore.tokenOf(submissionKey) !== entry.submissionToken
    ) {
      continue;
    }
    const thread = byId.get(entry.threadId);
    if (thread && thread.status !== 'active') {
      interactionSubmissionStore.delete(submissionKey);
    }
  }
}

function settleWatchersFor(threadId: string, dropRequestId?: string): void {
  for (const watcher of [...watchers]) {
    if (watcher.knownIds.has(threadId)) watcher.settle(threadId, dropRequestId);
  }
  if (dropRequestId) {
    for (const listener of [...settledInteractionListeners]) {
      listener(threadId, dropRequestId);
    }
  }
}

function watchState(
  epoch: number,
  threadId: string,
  requestId: string,
  submissionToken: symbol | undefined,
): StillWaitsState {
  if (epoch !== accountEpoch) return 'stop';
  const submissionKey = interactionSubmissionStore.makeKey(threadId, requestId, 'interaction');
  if (!interactionSubmissionStore.get(submissionKey).submitting) return 'stop';
  if (
    submissionToken !== undefined &&
    interactionSubmissionStore.tokenOf(submissionKey) !== submissionToken
  ) {
    return 'stop';
  }
  let sawWatching = false;
  let sawResolved = false;
  for (const watcher of watchers) {
    if (watcher.knownIds.has(threadId)) {
      sawWatching = true;
      if (watcher.active) return 'poll';
    } else if (watcher.resolvedIds.has(threadId)) {
      sawResolved = true;
    }
  }
  if (cardWatchers.has(`${threadId}\0${requestId}`)) return 'poll';
  if (sawWatching) return 'pause';
  return sawResolved ? 'stop-clear' : 'pause';
}

function waitUntilWakeOrDelay(
  ms: number | null,
  submissionKey: string,
  shouldWake: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubSubmission: () => void = () => undefined;
    const done = () => {
      if (timer !== undefined) clearTimeout(timer);
      wakeListeners.delete(onChange);
      unsubSubmission();
      resolve();
    };
    const onChange = () => {
      if (shouldWake()) done();
    };
    wakeListeners.add(onChange);
    unsubSubmission = interactionSubmissionStore.subscribe(submissionKey, onChange);
    if (shouldWake()) {
      done();
      return;
    }
    if (ms !== null) timer = setTimeout(done, ms);
  });
}

registerAccountCacheReset(() => {
  accountEpoch += 1;
  notifyWatchersChanged();
});

function hasRequest(entries: readonly PendingInteractionEntry[], requestId: string): boolean {
  return entries.some((entry) => unwrapInteractionRequest(entry)?.requestId === requestId);
}

/** Asks while a visible buddy chat or task card watches this request; pauses while hidden/unmounted and stops once cleared or signed out. */
async function stillWaits(
  threadId: string,
  requestId: string,
  getState: () => StillWaitsState,
): Promise<boolean | null> {
  const submissionKey = interactionSubmissionStore.makeKey(threadId, requestId, 'interaction');
  let delay = RECHECK_MIN_MS;
  for (;;) {
    const state = getState();
    if (state === 'stop') return null;
    if (state === 'stop-clear') {
      interactionSubmissionStore.delete(submissionKey);
      return null;
    }
    if (state === 'pause') {
      await waitUntilWakeOrDelay(null, submissionKey, () => getState() !== 'pause');
      const next = getState();
      if (next === 'stop') return null;
      if (next === 'stop-clear') {
        interactionSubmissionStore.delete(submissionKey);
        return null;
      }
      delay = RECHECK_MIN_MS;
      await waitUntilWakeOrDelay(delay, submissionKey, () => getState() !== 'poll');
      continue;
    }
    try {
      const entries = await api.listPendingInteractions(threadId);
      const afterState = getState();
      if (afterState === 'stop') return null;
      if (afterState === 'stop-clear') {
        interactionSubmissionStore.delete(submissionKey);
        return null;
      }
      return hasRequest(entries, requestId);
    } catch (err) {
      if (isAuthoritativeSessionNotFoundError(err)) {
        const afterState = getState();
        if (afterState !== 'stop') {
          interactionSubmissionStore.delete(submissionKey);
          settleWatchersFor(threadId, requestId);
        }
        return null;
      }
      await waitUntilWakeOrDelay(delay, submissionKey, () => getState() !== 'poll');
      delay = Math.min(delay * 2, REFRESH_MS);
    }
  }
}

export type BuddyWaitOutcome = 'answered' | 'gone';

export function useBuddyWaits(
  activeThread: UnifiedThread,
  threads: readonly UnifiedThread[],
  visible: boolean,
): BuddyWaits & { answer: (wait: BuddyWait, decision: unknown) => Promise<BuddyWaitOutcome> } {
  const buddies = useContext(BuddyLookupContext) as Parameters<typeof useBuddyTasks>[0];
  const tasks = useBuddyTasks(buddies, threads as UnifiedThread[]);
  const sources = useMemo(() => {
    const members = (buddy: (typeof buddies)[number]) => [
      ...(buddy.memberKeys ?? [buddy]),
      ...(buddy.migratedMemberKeys ?? []),
    ];
    const buddy = buddies.find((candidate) =>
      members(candidate).some(
        (member) => member.executorId === activeThread.executorId && member.botId === activeThread.companionId,
      ),
    );
    if (!buddy) return [];
    const topics = threads.filter(
      (thread) =>
        thread.companionRole === 'thread' &&
        members(buddy).some(
          (member) => member.executorId === thread.executorId && member.botId === thread.companionId,
        ),
    );
    return buddyWaitSources(tasks.get(buddy.id) ?? [], topics).filter(({ id }) => id !== activeThread.id);
  }, [activeThread.companionId, activeThread.executorId, activeThread.id, buddies, tasks, threads]);

  const [reads, setReads] = useState<ReadonlyMap<string, BuddyWaitRead>>(() => new Map());
  const appliedRef = useRef(new Map<string, number>());
  const seqRef = useRef(0);
  const documentVisible = useDocumentVisible();
  const active = visible && documentVisible;

  const read = useCallback(async (threadId: string) => {
    const seq = ++seqRef.current;
    try {
      const entries = await api.listPendingInteractions(threadId);
      if (seq <= (appliedRef.current.get(threadId) ?? 0)) return;
      appliedRef.current.set(threadId, seq);
      setReads((previous) =>
        new Map(previous).set(threadId, nextBuddyWaitRead(previous.get(threadId), entries, Date.now())),
      );
    } catch {
      return;
    }
  }, []);

  const settleThread = useCallback(
    (threadId: string, dropRequestId?: string) => {
      appliedRef.current.set(threadId, seqRef.current);
      if (dropRequestId) {
        setReads((previous) => {
          const known = previous.get(threadId);
          if (!known) return previous;
          const entries = known.entries.filter((entry) => !hasRequest([entry], dropRequestId));
          return new Map(previous).set(threadId, nextBuddyWaitRead(undefined, entries, Date.now()));
        });
      }
      void read(threadId);
    },
    [read],
  );

  const watcherSets = useMemo(() => computeWatcherSets(sources, threads), [sources, threads]);
  const watcherRef = useRef<BuddyWaitWatcher | null>(null);
  useEffect(() => {
    const watcher: BuddyWaitWatcher = watcherRef.current ?? {
      knownIds: watcherSets.knownIds,
      resolvedIds: watcherSets.resolvedIds,
      active,
      settle: settleThread,
    };
    watcherRef.current = watcher;
    watchers.add(watcher);
    notifyWatchersChanged();
    return () => {
      watchers.delete(watcher);
      notifyWatchersChanged();
    };
  }, []);
  useEffect(() => {
    const watcher = watcherRef.current;
    if (!watcher) return;
    watcher.knownIds = watcherSets.knownIds;
    watcher.resolvedIds = watcherSets.resolvedIds;
    watcher.active = active;
    watcher.settle = settleThread;
    notifyWatchersChanged();
  }, [active, settleThread, watcherSets]);

  const waiting = JSON.stringify(
    sources.map(({ id, executorOnline, updatedAt, pendingInteractionCount }) => [
      id,
      executorOnline,
      updatedAt,
      pendingInteractionCount,
    ]),
  );
  const askedRef = useRef(new Map<string, string>());
  useEffect(() => {
    const rows = JSON.parse(waiting) as [string, boolean, number, number][];
    const online = new Set(rows.filter(([, isOnline]) => isOnline).map(([id]) => id));
    for (const id of [...askedRef.current.keys()]) {
      if (online.has(id)) continue;
      askedRef.current.delete(id);
      appliedRef.current.set(id, seqRef.current);
    }
    setReads((previous) =>
      [...previous.keys()].every((id) => online.has(id))
        ? previous
        : new Map([...previous].filter(([id]) => online.has(id))),
    );
    if (!active) return;
    for (const row of rows) {
      const key = JSON.stringify(row);
      if (row[1] && askedRef.current.get(row[0]) !== key) {
        askedRef.current.set(row[0], key);
        void read(row[0]);
      }
    }
  }, [active, read, waiting]);

  const onlineIdsRef = useRef<readonly string[]>([]);
  onlineIdsRef.current = sources.filter(({ executorOnline }) => executorOnline).map(({ id }) => id);
  const refreshing = active && onlineIdsRef.current.length > 0;
  useEffect(() => {
    if (!refreshing) return undefined;
    const timer = setInterval(() => onlineIdsRef.current.forEach((id) => void read(id)), REFRESH_MS);
    return () => clearInterval(timer);
  }, [read, refreshing]);

  const unconfirmed = JSON.stringify(
    sources.flatMap(({ id }) => {
      const known = reads.get(id);
      return known?.emptySince != null && !known.confirmedEmpty ? [id] : [];
    }),
  );
  useEffect(() => {
    const ids = JSON.parse(unconfirmed) as string[];
    if (!active || ids.length === 0) return undefined;
    const timer = setTimeout(() => ids.forEach((id) => void read(id)), EMPTY_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [active, read, unconfirmed]);

  const answer = useCallback(
    async ({ thread, requestId }: BuddyWait, decision: unknown): Promise<BuddyWaitOutcome> => {
      const epoch = accountEpoch;
      const submissionKey = interactionSubmissionStore.makeKey(
        thread.id,
        requestId,
        'interaction',
      );
      const submissionToken = interactionSubmissionStore.tokenOf(submissionKey);
      const reconcile: ActiveBuddyWaitReconcile = {
        threadId: thread.id,
        executorId: thread.executorId,
        requestId,
        epoch,
        submissionToken,
      };
      activeReconciles.add(reconcile);
      let outcome: BuddyWaitOutcome = 'answered';
      try {
        try {
          await api.resolveInteraction(thread.executorId, requestId, decision, { requireAccepted: true });
        } catch (err) {
          const waits = await stillWaits(thread.id, requestId, () =>
            watchState(epoch, thread.id, requestId, submissionToken),
          );
          if (epoch !== accountEpoch || waits === null) throw err;
          if (waits) {
            settleWatchersFor(thread.id);
            throw err;
          }
          outcome = 'gone';
        }
      } finally {
        activeReconciles.delete(reconcile);
      }
      if (epoch !== accountEpoch) return outcome;
      const dropRequestId =
        outcome === 'gone' || shouldOptimisticallyDropInteraction(decision) ? requestId : undefined;
      settleWatchersFor(thread.id, dropRequestId);
      return outcome;
    },
    [],
  );

  const waits = useMemo(() => projectBuddyWaits(sources, (id) => reads.get(id)), [sources, reads]);
  return { ...waits, answer };
}
