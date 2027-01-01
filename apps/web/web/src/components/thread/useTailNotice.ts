import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { CONTINUE_AFTER_ERROR_PROMPT } from '@cindy/maker-shared/synthetic-trigger';
import { randomUuid } from '../../net/browserCrypto';
import {
  findRetryableIgnoredError,
  resolveTailNotice,
  tailNoticeKey,
  type TailNotice,
  type TailNoticeTarget,
  type TurnTail,
} from '../../tailNotice';
import type { RawMessage } from '../../types';
import type { ThreadViewProps } from './types';

const CONTINUE_START_TIMEOUT_MS = 15_000;

export interface TailNoticeControl {
  /** The notice to show above the composer, if any. */
  notice: TailNotice | null;
  busy: 'continue' | 'dismiss' | null;
  /** The computer accepted Continue, but no turn has started yet. */
  starting: boolean;
  canContinue: boolean;
  onContinue: () => void;
  onDismiss: () => void;
  /** Retries an error that was ignored earlier, from its transcript row. */
  ignoredError?: { rowKey: string; onRetry: () => void };
  hideDismissedLiveError: (clientId: string) => void;
}

/**
 * `started`: a turn ran before the computer's reply to Continue arrived.
 * `waiting`: the computer accepted Continue but no turn has started yet.
 */
type ActionState = 'continue' | 'started' | 'dismiss' | 'waiting' | 'done';

/** One attempt on one notice. The user may open another task, with its own notice, meanwhile. */
interface Action {
  view: string;
  state: ActionState;
}

export function useTailNotice({
  threadId,
  scope,
  turnTail,
  messages,
  blocked,
  running,
  canSendNow,
  mountedRef,
  onSend,
  onDismissTailNotice,
  beginSendDispatch,
  endSendDispatch,
  reportFailure,
}: {
  threadId: string;
  scope: string;
  turnTail: TurnTail | null | undefined;
  messages: readonly RawMessage[];
  /** True while the task runs, waits for the user, has messages to send or cannot take any. */
  blocked: boolean;
  running: boolean;
  /** False while a model or permission change is still being applied. */
  canSendNow: () => boolean;
  mountedRef: MutableRefObject<boolean>;
  onSend: ThreadViewProps['onSend'];
  onDismissTailNotice: ThreadViewProps['onDismissTailNotice'];
  beginSendDispatch: (threadId: string) => void;
  endSendDispatch: (threadId: string) => void;
  /** Called with null when a new attempt starts. */
  reportFailure: (err: unknown) => void;
}): TailNoticeControl {
  const [actions, setActions] = useState<ReadonlyMap<string, Action>>(new Map());
  const sendIdsRef = useRef(new Map<string, string>());
  const view = `${scope}\u0000${threadId}`;
  const viewRef = useRef(view);
  viewRef.current = view;

  const tail = turnTail?.threadId === threadId && onDismissTailNotice ? turnTail : null;
  const candidate = useMemo(
    () => (tail && !blocked ? resolveTailNotice(tail, messages) : null),
    [tail, blocked, messages],
  );
  const ignored = useMemo(() => {
    const saved = tail && !blocked ? findRetryableIgnoredError(tail, messages) : null;
    return saved && { rowKey: saved.id, key: `${threadId}\u0000retry\u0000${saved.clientId}` };
  }, [tail, blocked, messages, threadId]);

  const idOf = (key: string) => `${view}\u0000${key}`;
  const stateOf = (key: string | undefined) =>
    key === undefined ? undefined : actions.get(idOf(key))?.state;
  const isHidden = (key: string) => {
    const state = stateOf(key);
    return state === 'waiting' || state === 'done';
  };
  const notice = candidate && !isHidden(candidate.key) ? candidate : null;
  const state = stateOf(notice?.key) ?? stateOf(ignored?.key);
  const busy =
    state === 'continue' || state === 'started'
      ? 'continue'
      : state === 'dismiss'
        ? 'dismiss'
        : null;

  /** `change` returns the next state, or null to offer the notice again. */
  const updateAction = (
    id: string,
    change: (cur: ActionState | undefined) => ActionState | null | undefined,
  ) => {
    if (!mountedRef.current) return;
    setActions((prev) => {
      const cur = prev.get(id)?.state;
      const next = change(cur) ?? undefined;
      if (next === cur) return prev;
      const map = new Map(prev);
      if (next) map.set(id, { view, state: next });
      else map.delete(id);
      return map;
    });
  };

  useEffect(() => {
    if (!running) return;
    for (const [id, action] of actions) {
      if (action.view !== view) continue;
      if (action.state === 'continue') updateAction(id, () => 'started');
      if (action.state === 'waiting') updateAction(id, () => 'done');
    }
  }, [actions, running, view]);

  const act = async (key: string, kind: 'continue' | 'dismiss', run: () => Promise<void>) => {
    if (busy) return;
    const id = idOf(key);
    updateAction(id, () => kind);
    reportFailure(null);
    try {
      await run();
      updateAction(id, (cur) =>
        kind === 'dismiss' || cur === 'started' ? 'done' : 'waiting',
      );
      if (kind === 'continue') {
        window.setTimeout(
          () => updateAction(id, (cur) => (cur === 'waiting' ? null : cur)),
          CONTINUE_START_TIMEOUT_MS,
        );
      }
    } catch (err) {
      updateAction(id, (cur) => (cur === 'started' ? 'done' : null));
      if (mountedRef.current && viewRef.current === view) reportFailure(err);
    }
  };

  const continueWith = (key: string, prompt: string) => {
    if (!canSendNow()) return;
    void act(key, 'continue', async () => {
      // One id per notice, so pressing again after a lost reply cannot start a second turn.
      const clientId = sendIdsRef.current.get(key) ?? randomUuid();
      sendIdsRef.current.set(key, clientId);
      beginSendDispatch(threadId);
      try {
        await onSend(prompt, 'send', undefined, { clientId, planMode: false });
        // The computer drops an id it has accepted before, so a later press needs a new one.
        sendIdsRef.current.delete(key);
      } finally {
        endSendDispatch(threadId);
      }
    });
  };

  const dismiss = (target: TailNoticeTarget) =>
    act(tailNoticeKey(target), 'dismiss', async () => onDismissTailNotice?.(target));

  return {
    notice,
    busy,
    starting: stateOf(candidate?.key) === 'waiting',
    canContinue: canSendNow(),
    onContinue: () => {
      if (notice?.prompt) continueWith(notice.key, notice.prompt);
    },
    onDismiss: () => {
      if (notice) void dismiss(notice.target);
    },
    ignoredError:
      ignored && !isHidden(ignored.key) && canSendNow()
        ? {
            rowKey: ignored.rowKey,
            onRetry: () => continueWith(ignored.key, CONTINUE_AFTER_ERROR_PROMPT),
          }
        : undefined,
    hideDismissedLiveError: (clientId) => {
      if (!onDismissTailNotice) return;
      const target: TailNoticeTarget = { kind: 'error', threadId, clientId };
      const id = idOf(tailNoticeKey(target));
      updateAction(id, () => 'done');
      onDismissTailNotice(target).catch((err) => {
        updateAction(id, () => null);
        if (mountedRef.current && viewRef.current === view) reportFailure(err);
      });
    },
  };
}
