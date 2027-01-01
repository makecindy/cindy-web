import { useLayoutEffect, useMemo, useRef } from 'react';
import { api } from '../../api';
import { findQuestionSource, findUnloadedQuestion } from '../../questionSource';
import { buildTranscriptItems } from '../../transcriptModel';
import type { TranscriptItem } from '../../transcript/types';
import type { PendingInteractionEntry, RawMessage } from '../../types';

const SURROUNDING_MESSAGES = 40;
const OLDER_MESSAGES = 200;
const MAX_OLDER_READS = 5;

async function readQuestionSource(
  threadId: string,
  questionId: string,
  entry: PendingInteractionEntry | null,
  isCurrent: () => boolean,
): Promise<string | null> {
  let rows = await api.getMessagesAroundClientId(threadId, questionId, SURROUNDING_MESSAGES);
  for (let reads = 0; isCurrent(); reads += 1) {
    const found = findQuestionSource(entry, rows, buildTranscriptItems(rows, null, false), {
      assumeNewerMessages: true,
    });
    if (found) return found;
    const anchorAt = rows.findIndex((row) => row.clientId);
    const anchorId = rows[anchorAt]?.clientId;
    if (!anchorId) return null;
    if (reads === MAX_OLDER_READS) throw new Error('The source is further back than was read');
    const wider = await api.getMessagesAroundClientId(threadId, anchorId, OLDER_MESSAGES);
    const older = wider.slice(0, Math.max(0, wider.findIndex((row) => row.clientId === anchorId)));
    if (older.length === 0) return null;
    rows = [...older, ...rows.slice(anchorAt)];
  }
  return null;
}

export function useQuestionSource({
  threadId,
  online,
  entry,
  messages,
  transcriptItems,
  canLoadOlder,
  onShow,
  onNotFound,
}: {
  threadId: string;
  online: boolean;
  entry: PendingInteractionEntry | null;
  messages: readonly RawMessage[];
  transcriptItems: readonly TranscriptItem[];
  canLoadOlder: boolean;
  onShow: (clientId: string) => void;
  onNotFound: (status: 'exhausted' | 'failed') => void;
}): (() => void) | undefined {
  const sourceId = useMemo(
    () => findQuestionSource(entry, messages, transcriptItems),
    [entry, messages, transcriptItems],
  );
  const unloadedId = useMemo(
    () =>
      online && canLoadOlder && !sourceId
        ? findUnloadedQuestion(entry, messages, transcriptItems)
        : null,
    [entry, canLoadOlder, messages, online, sourceId, transcriptItems],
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
    readQuestionSource(threadId, unloadedId, entry, () => latestRef.current.key === requestKey).then(
      (found) =>
        settle(() => (found ? latestRef.current.onShow(found) : latestRef.current.onNotFound('exhausted'))),
      () => settle(() => latestRef.current.onNotFound('failed')),
    );
  };
}
