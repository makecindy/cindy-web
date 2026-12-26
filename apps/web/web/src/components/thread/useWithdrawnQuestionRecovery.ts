import { useEffect, useRef, useSyncExternalStore } from 'react';
import { registerAccountCacheReset } from '../../accountCacheReset';
import { api } from '../../api';
import { warnQuestionFailure } from '../../questionDiagnostics';
import type { PendingInteractionEntry, RawMessage } from '../../types';
import { withdrawnQuestionStore } from '../../withdrawnQuestionStore';

const MAX_LOOKUPS = 3;
const RETRY_BASE_MS = 5_000;

let recoveryResetEpoch = 0;
const recoveryResetListeners = new Set<() => void>();

function subscribeRecoveryReset(listener: () => void): () => void {
  recoveryResetListeners.add(listener);
  return () => {
    recoveryResetListeners.delete(listener);
  };
}

function getRecoveryResetEpoch(): number {
  return recoveryResetEpoch;
}

registerAccountCacheReset(() => {
  recoveryResetEpoch += 1;
  for (const listener of [...recoveryResetListeners]) listener();
});

export function useWithdrawnQuestionRecovery({
  accountScope,
  threadId,
  online,
  ready,
  messages,
  pendingInteractions,
}: {
  accountScope: string;
  threadId: string;
  online: boolean;
  ready: boolean;
  messages: readonly RawMessage[];
  pendingInteractions: readonly PendingInteractionEntry[];
}): void {
  const resetEpoch = useSyncExternalStore(subscribeRecoveryReset, getRecoveryResetEpoch);
  const lookupsRef = useRef(new Map<string, number>());
  const timersRef = useRef(new Set<number>());
  const pendingRef = useRef(pendingInteractions);
  pendingRef.current = pendingInteractions;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  useEffect(
    () => () => {
      lookupsRef.current = new Map();
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current.clear();
    },
    [accountScope, resetEpoch, threadId, online],
  );

  useEffect(() => {
    withdrawnQuestionStore.syncFromMessages(threadId, messages, {
      pending: pendingInteractions,
      pendingKnown: ready,
    });
  }, [messages, pendingInteractions, ready, threadId]);

  useEffect(() => {
    if (!ready || !online) return;
    const lookups = lookupsRef.current;
    const startEpoch = recoveryResetEpoch;
    for (const { requestId, persistId } of withdrawnQuestionStore.missingSources(
      threadId,
      pendingInteractions,
    )) {
      if (lookups.has(requestId)) continue;
      const lookUp = () => {
        if (lookupsRef.current !== lookups || recoveryResetEpoch !== startEpoch) return;
        const attempt = (lookups.get(requestId) ?? 0) + 1;
        lookups.set(requestId, attempt);
        api.getMessagesAroundClientId(threadId, persistId, 0).then(
          (rows) => {
            if (lookupsRef.current === lookups && recoveryResetEpoch === startEpoch) {
              const stillPending = pendingRef.current.some(
                (entry) => (entry.request?.requestId ?? entry.requestId) === requestId,
              );
              if (!readyRef.current || stillPending) lookups.delete(requestId);
              withdrawnQuestionStore.syncFromMessages(threadId, rows, {
                pending: pendingRef.current,
                pendingKnown: readyRef.current,
              });
            }
          },
          (error: unknown) => {
            if (lookupsRef.current !== lookups || recoveryResetEpoch !== startEpoch) return;
            warnQuestionFailure('question_draft_recovery', 'history', error);
            if (attempt >= MAX_LOOKUPS) return;
            const timer = window.setTimeout(() => {
              timersRef.current.delete(timer);
              lookUp();
            }, RETRY_BASE_MS * 2 ** (attempt - 1));
            timersRef.current.add(timer);
          },
        );
      };
      lookUp();
    }
  }, [accountScope, messages, online, pendingInteractions, ready, resetEpoch, threadId]);
}
