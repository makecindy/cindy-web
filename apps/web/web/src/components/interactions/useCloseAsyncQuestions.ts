import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { buildAskUserQuestionDecision } from '@cindy/maker-shared/interaction';
import { useI18n } from '../../i18n';
import {
  askUserDraftStore,
  interactionSubmissionStore,
  unwrapInteractionRequest,
} from '../../interactionQuestionModel';
import type { ResolveInteractionOptions } from '../../net/runtimeContract';
import { INTERACTION_NOT_ACCEPTED_ERROR_CODE } from '../../runtimeErrorCodes';
import type { PendingInteractionEntry } from '../../types';

/** The questions the task does not wait for and that hold no answer the user has begun. */
function closeableQuestionIds(
  threadId: string,
  entries: readonly PendingInteractionEntry[],
): { waiting: number; ids: string[] } {
  const waiting = entries.flatMap((entry) => {
    const request = unwrapInteractionRequest(entry);
    return request?.kind === 'ask_user_question' &&
      request.delivery === 'async' &&
      request.withdrawalReason === undefined &&
      request.requestId
      ? [request.requestId]
      : [];
  });
  const begun = new Set(askUserDraftStore.startedRequestIds(threadId));
  return { waiting: waiting.length, ids: waiting.filter((id) => !begun.has(id)) };
}

export function useCloseAsyncQuestions({
  threadId,
  entries,
  activeRequestId,
  onResolve,
  onShow,
}: {
  threadId: string;
  entries: readonly PendingInteractionEntry[];
  activeRequestId: string | null;
  onResolve: (
    requestId: string,
    decision: unknown,
    opts?: ResolveInteractionOptions,
  ) => Promise<void>;
  onShow: (requestId: string) => void;
}): { close?: () => void; closing: boolean } {
  const { t } = useI18n();
  const [closingIn, setClosingIn] = useState<string | null>(null);
  const latestEntries = useRef(entries);
  latestEntries.current = entries;
  // Leaving the task ends the run, also for a user who comes back before it noticed.
  const visit = useRef(0);
  useEffect(
    () => () => {
      visit.current += 1;
    },
    [threadId],
  );

  // Begun answers live outside React; the button follows them.
  useSyncExternalStore(askUserDraftStore.subscribe, () => askUserDraftStore.startedRequestIds(threadId).join('\n'));
  const closing = closingIn === threadId;
  const { waiting, ids } = closeableQuestionIds(threadId, entries);

  const close = async () => {
    const startedVisit = visit.current;
    const isCurrent = () => visit.current === startedVisit;
    // The shown question goes last, so the card does not flip through the others.
    const queue = closeableQuestionIds(threadId, entries).ids.sort(
      (a, b) => Number(a === activeRequestId) - Number(b === activeRequestId),
    );
    let failedId: string | null = null;
    setClosingIn(threadId);
    for (const requestId of queue) {
      if (!isCurrent()) break;
      // It may have been answered, withdrawn or begun while the others were closing.
      if (!closeableQuestionIds(threadId, latestEntries.current).ids.includes(requestId)) continue;
      const key = interactionSubmissionStore.makeKey(threadId, requestId);
      const token = interactionSubmissionStore.begin(key);
      if (!token) continue;
      try {
        await onResolve(requestId, buildAskUserQuestionDecision({}), { requireAccepted: true });
        interactionSubmissionStore.finish(key, token);
        askUserDraftStore.delete(threadId, requestId);
      } catch (err) {
        interactionSubmissionStore.fail(key, token, t('thread.interaction.submitFailed'));
        failedId ??= requestId;
        if ((err as { code?: unknown } | null)?.code !== INTERACTION_NOT_ACCEPTED_ERROR_CODE) break;
      }
    }
    setClosingIn((current) => (current === threadId ? null : current));
    if (failedId && isCurrent()) onShow(failedId);
  };

  return {
    closing,
    close: closing || (waiting > 1 && ids.length > 0) ? () => void close() : undefined,
  };
}
