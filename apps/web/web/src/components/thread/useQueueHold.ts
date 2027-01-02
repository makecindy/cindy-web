import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { QueuedInputItem, ThreadInputProjection } from '../../types';
import { formatErrorMessage, isCancelledByStop } from './types';

export interface QueueHoldControl {
  available: boolean;
  pendingId: string | null;
  toggle: (item: QueuedInputItem) => void;
}

export function queueMoveLimit(
  projection: Pick<ThreadInputProjection, 'pendingQueue' | 'queueHoldPerMessage'>,
): number {
  const held = projection.queueHoldPerMessage
    ? -1
    : projection.pendingQueue.findIndex((entry) => entry.held);
  return held >= 0 ? held : projection.pendingQueue.length;
}

export function useQueueHold({
  threadId,
  projection,
  enabled,
  onError,
}: {
  threadId: string;
  projection: ThreadInputProjection | null;
  enabled: boolean;
  onError: (message: string | null) => void;
}): QueueHoldControl {
  const [pending, setPending] = useState<{ threadId: string; clientId: string } | null>(null);
  const pendingRef = useRef<{ threadId: string; clientId: string } | null>(null);
  const mountedRef = useRef(true);
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    pendingRef.current = null;
    setPending(null);
  }, [threadId]);
  const perMessage = projection?.queueHoldPerMessage === true;
  const toggle = useCallback(
    (item: QueuedInputItem) => {
      if (pendingRef.current?.threadId === threadId) return;
      const request = { threadId, clientId: item.clientId };
      pendingRef.current = request;
      setPending(request);
      onError(null);
      void api
        .setQueuedInputHold(threadId, item.clientId, !item.held, perMessage)
        .catch((err) => {
          if (
            mountedRef.current &&
            pendingRef.current === request &&
            threadIdRef.current === request.threadId &&
            !isCancelledByStop(err)
          ) {
            onError(formatErrorMessage(err));
          }
        })
        .finally(() => {
          if (pendingRef.current === request) {
            pendingRef.current = null;
            if (mountedRef.current) setPending(null);
          }
        });
    },
    [onError, perMessage, threadId],
  );
  return { available: enabled, pendingId: pending?.threadId === threadId ? pending.clientId : null, toggle };
}
