import { useCallback, useSyncExternalStore } from 'react';
import { threadDraftSync } from './draftSync';
import type { ChatReplyQuote } from './replyQuote';

/** The message the draft of a chat answers. */
export const getDraftQuote = (scope: string, threadId: string): ChatReplyQuote | null =>
  threadDraftSync.getDraft(scope, threadId).replyQuote ?? null;

export const setDraftQuote = (
  scope: string,
  threadId: string,
  replyQuote: ChatReplyQuote | null,
): void => {
  threadDraftSync.updateDraft(scope, threadId, { replyQuote }, { immediatePersist: true });
};

export const useDraftQuote = (scope: string, threadId: string): ChatReplyQuote | null =>
  useSyncExternalStore(
    useCallback(
      (listener) => threadDraftSync.subscribeReplyQuote(scope, threadId, listener),
      [scope, threadId],
    ),
    () => getDraftQuote(scope, threadId),
  );
