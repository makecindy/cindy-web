import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  createSilentTurnGate,
  NO_SILENT_TURN_TOPICS,
  reuseSilentTurnTopics,
  SILENT_TURNS_KEY_PREFIX,
} from '@cindy/maker-shared/silent-turn-fold';
import { projectSilentTurns, readSilentTurnFacts } from '../../silentTurns';
import type { StartedTask } from '../../startedTaskReceipt';
import type { RawMessage } from '../../types';
import type { TimelineRow } from '../../unsentInputs';
import type { BuddyTopics } from './useBuddyTopics';
import type { useThreadScrollPagination } from './useThreadScrollPagination';

const RECHECK_MS = 200;

export function useSilentTurns({
  enabled,
  threadId,
  rows,
  messages,
  topics,
  startedTasks,
  keepsOut,
  visible,
  scroll,
}: {
  enabled: boolean;
  threadId: string;
  rows: readonly TimelineRow[];
  messages: readonly RawMessage[];
  topics: BuddyTopics['byMessage'];
  startedTasks: ReadonlyMap<string, StartedTask[]>;
  keepsOut: (key: string) => boolean;
  visible: boolean;
  scroll: ReturnType<typeof useThreadScrollPagination>;
}) {
  const gate = useMemo(createSilentTurnGate, [threadId]);
  const [releases, release] = useReducer((count: number) => count + 1, 0);
  const [finding, setFinding] = useState(false);
  const topicsRef = useRef(NO_SILENT_TURN_TOPICS);
  topicsRef.current = reuseSilentTurnTopics(topicsRef.current, topics);
  const knownTopics = topicsRef.current;
  const facts = useMemo(() => (enabled ? readSilentTurnFacts(messages) : null), [enabled, messages]);
  const projection = useMemo(
    () =>
      facts
        ? projectSilentTurns(rows, {
            facts,
            topics: knownTopics,
            startedTasks,
            keepsOut,
            keepOpen: (turnId) => finding || gate.keepOpen(turnId),
            isEntering: gate.isEntering,
          })
        : null,
    [facts, rows, knownTopics, startedTasks, keepsOut, finding, gate, releases],
  );

  const unfolded = useMemo(
    () => new Set([...(projection?.held.values() ?? [])].flat()),
    [projection],
  );

  const { nearBottomRef, locatingHashTargetRef, scrollRef, showScrollToBottom } = scroll;
  useEffect(() => {
    if (!projection) return;
    const { shown, held } = projection;
    for (const row of projection.rows) {
      if (row.kind !== 'relay' || !row.silent) continue;
      for (const key of row.silent.entering) gate.settle(key.slice(SILENT_TURNS_KEY_PREFIX.length));
    }
    const isOpened = (keys: readonly string[]) => {
      const inTurn = new Set(keys);
      return [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-transcript-key]') ?? [])].some(
        (node) =>
          inTurn.has(node.dataset.transcriptKey!) &&
          (node.matches('[aria-expanded="true"]') || node.querySelector('[aria-expanded="true"]') !== null),
      );
    };
    const settle = () => {
      const seen = visible && document.visibilityState === 'visible';
      if (seen) gate.noteShown(shown);
      if (held.size === 0 || finding || !nearBottomRef.current || locatingHashTargetRef.current) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && scrollRef.current?.contains(selection.anchorNode)) return;
      const ready = [...held].filter(([, keys]) => !isOpened(keys)).map(([turnId]) => turnId);
      if (ready.length === 0) return;
      gate.release(ready, seen);
      release();
    };
    settle();
    let timer: number | undefined;
    const recheck = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, RECHECK_MS);
    };
    document.addEventListener('visibilitychange', settle);
    const scroller = scrollRef.current;
    if (held.size > 0) {
      scroller?.addEventListener('scroll', recheck);
      document.addEventListener('selectionchange', recheck);
      document.addEventListener('click', recheck);
    }
    return () => {
      window.clearTimeout(timer);
      scroller?.removeEventListener('scroll', recheck);
      document.removeEventListener('visibilitychange', settle);
      document.removeEventListener('selectionchange', recheck);
      document.removeEventListener('click', recheck);
    };
  }, [projection, finding, visible, showScrollToBottom, gate, nearBottomRef, locatingHashTargetRef, scrollRef]);

  return { rows: projection?.rows ?? rows, unfolded, onFindActiveChange: setFinding };
}
