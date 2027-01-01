import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { registerAccountCacheReset } from '../../accountCacheReset';
import { api } from '../../api';
import {
  buddyWaitSources,
  EMPTY_CONFIRM_MS,
  nextBuddyWaitRead,
  projectBuddyWaits,
  type BuddyWait,
  type BuddyWaitRead,
  type BuddyWaits,
} from '../../buddyWaits';
import { shouldOptimisticallyDropInteraction, unwrapInteractionRequest } from '../../interactionQuestionModel';
import { BuddyLookupContext } from '../../messageLinks';
import type { PendingInteractionEntry, UnifiedThread } from '../../types';
import { useDocumentVisible } from '../../useDocumentVisible';
import { useBuddyTasks } from '../BuddyStrip';

const REFRESH_MS = 15_000;
const RECHECK_MIN_MS = 2_000;

let accountEpoch = 0;
registerAccountCacheReset(() => {
  accountEpoch += 1;
});

function hasRequest(entries: readonly PendingInteractionEntry[], requestId: string): boolean {
  return entries.some((entry) => unwrapInteractionRequest(entry)?.requestId === requestId);
}

/** Asks until the computer says whether the request still waits; null once nobody needs to know. */
async function stillWaits(
  threadId: string,
  requestId: string,
  isNeeded: () => boolean,
): Promise<boolean | null> {
  for (let delay = RECHECK_MIN_MS; isNeeded(); delay = Math.min(delay * 2, REFRESH_MS)) {
    try {
      const entries = await api.listPendingInteractions(threadId);
      return hasRequest(entries, requestId);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return null;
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
  const knownIdsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    knownIdsRef.current = new Set(sources.map(({ id }) => id));
  }, [sources]);
  useEffect(
    () => () => {
      knownIdsRef.current = new Set();
    },
    [],
  );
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
      let outcome: BuddyWaitOutcome = 'answered';
      try {
        await api.resolveInteraction(thread.executorId, requestId, decision, { requireAccepted: true });
      } catch (err) {
        const waits = await stillWaits(
          thread.id,
          requestId,
          () => epoch === accountEpoch && knownIdsRef.current.has(thread.id),
        );
        if (epoch !== accountEpoch || waits === null) throw err;
        if (waits) {
          void read(thread.id);
          throw err;
        }
        outcome = 'gone';
      }
      if (epoch !== accountEpoch) return outcome;
      appliedRef.current.set(thread.id, seqRef.current);
      if (outcome === 'gone' || shouldOptimisticallyDropInteraction(decision)) {
        setReads((previous) => {
          const known = previous.get(thread.id);
          if (!known) return previous;
          const entries = known.entries.filter((entry) => !hasRequest([entry], requestId));
          return new Map(previous).set(thread.id, nextBuddyWaitRead(undefined, entries, Date.now()));
        });
      }
      void read(thread.id);
      return outcome;
    },
    [read],
  );

  const waits = useMemo(() => projectBuddyWaits(sources, (id) => reads.get(id)), [sources, reads]);
  return { ...waits, answer };
}
