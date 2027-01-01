import { useLayoutEffect, useMemo, useRef } from 'react';
import { api } from '../../api';
import { findQuestionSource, findUnloadedQuestion } from '../../questionSource';
import { buildTranscriptItems } from '../../transcriptModel';
import type { TranscriptItem } from '../../transcript/types';
import type { PendingInteractionEntry, RawMessage } from '../../types';

const SURROUNDING_MESSAGES = 40;

export function useQuestionSource({
  threadId,
  online,
  entry,
  messages,
  transcriptItems,
  hasMoreOlder,
  onShow,
  onNotFound,
}: {
  threadId: string;
  online: boolean;
  entry: PendingInteractionEntry | null;
  messages: readonly RawMessage[];
  transcriptItems: readonly TranscriptItem[];
  hasMoreOlder: boolean;
  onShow: (clientId: string) => void;
  onNotFound: (status: 'exhausted' | 'failed') => void;
}): (() => void) | undefined {
  const sourceId = useMemo(
    () => findQuestionSource(entry, messages, transcriptItems),
    [entry, messages, transcriptItems],
  );
  const unloadedId = useMemo(
    () =>
      online && hasMoreOlder && !sourceId
        ? findUnloadedQuestion(entry, messages, transcriptItems)
        : null,
    [entry, hasMoreOlder, messages, online, sourceId, transcriptItems],
  );
  const requestKey = `${threadId}\0${entry?.request?.requestId ?? entry?.requestId ?? ''}`;
  const latestRef = useRef({ key: '', onShow, onNotFound });
  useLayoutEffect(() => {
    latestRef.current = { key: requestKey, onShow, onNotFound };
  });
  useLayoutEffect(
    () => () => {
      latestRef.current.key = '';
    },
    [],
  );
  const lookupRef = useRef<string | null>(null);

  if (sourceId) return () => onShow(sourceId);
  if (!unloadedId) return undefined;
  return () => {
    if (lookupRef.current === requestKey) return;
    lookupRef.current = requestKey;
    const settle = (finish: () => void) => {
      if (lookupRef.current === requestKey) lookupRef.current = null;
      if (latestRef.current.key === requestKey) finish();
    };
    api.getMessagesAroundClientId(threadId, unloadedId, SURROUNDING_MESSAGES).then(
      (rows) => {
        const found = findQuestionSource(entry, rows, buildTranscriptItems(rows, null, false), {
          assumeNewerMessages: true,
        });
        settle(() => (found ? latestRef.current.onShow(found) : latestRef.current.onNotFound('exhausted')));
      },
      () => settle(() => latestRef.current.onNotFound('failed')),
    );
  };
}
