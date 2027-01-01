import { useRef, useState, type MutableRefObject } from 'react';
import { canContinueInNewTask } from '../../readableHistory';
import type { UnifiedThread } from '../../types';
import type { ThreadViewProps } from './types';

export interface ContinueInNewTaskControl {
  busy: boolean;
  onStart: () => void;
}

export function useContinueInNewTask({
  thread,
  scope,
  error,
  blocked,
  mountedRef,
  onContinueInNewTask,
  reportFailure,
}: {
  thread: UnifiedThread;
  scope: string;
  /** The error that ended the last turn, when the user has not dismissed it. */
  error: { text: string; reason?: string | null; id?: string | null } | null;
  /** True while the task runs, is about to, or moves to another computer. */
  blocked: boolean;
  mountedRef: MutableRefObject<boolean>;
  onContinueInNewTask: ThreadViewProps['onContinueInNewTask'];
  /** Called with null when a new attempt starts. `movedOn`: the error it was started from is gone. */
  reportFailure: (err: unknown, movedOn: boolean) => void;
}): ContinueInNewTaskControl | null {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const pendingRef = useRef(pending);
  const task = `${scope}\u0000${thread.id}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const state = `${task}\u0000${thread.userSendAt ?? ''}\u0000${blocked}\u0000${error?.id ?? ''}\u0000${error?.text ?? ''}`;
  // Counts changes, because another turn can end with the same error.
  const revisionRef = useRef({ state, count: 0 });
  if (revisionRef.current.state !== state) {
    revisionRef.current = { state, count: revisionRef.current.count + 1 };
  }

  const update = (change: (next: Set<string>) => void) => {
    const next = new Set(pendingRef.current);
    change(next);
    pendingRef.current = next;
    if (mountedRef.current) setPending(next);
  };

  if (!onContinueInNewTask || blocked || !error || !canContinueInNewTask(thread, error)) return null;
  return {
    busy: pending.has(task),
    onStart: () => {
      if (pendingRef.current.has(task)) return;
      update((next) => next.add(task));
      reportFailure(null, false);
      const revision = revisionRef.current.count;
      const href = window.location.href;
      // The user went elsewhere or gave this task something new to do, so the answer must not move them.
      const stillWanted = () =>
        mountedRef.current && revisionRef.current.count === revision && window.location.href === href;
      onContinueInNewTask(thread, stillWanted)
        .catch((err) => {
          if (mountedRef.current && scopeRef.current === scope) {
            reportFailure(err, revisionRef.current.count !== revision);
          }
        })
        .finally(() => update((next) => next.delete(task)));
    },
  };
}
