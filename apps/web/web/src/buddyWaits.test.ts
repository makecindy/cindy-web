import { describe, expect, it } from 'vitest';
import { buddyWaitSources, EMPTY_CONFIRM_MS, nextBuddyWaitRead, projectBuddyWaits } from './buddyWaits';
import type { BuddyDispatchedTaskItem } from './net/buddyTasks';
import type { PendingInteractionEntry, UnifiedThread } from './types';

const thread = (id: string, patch: Partial<UnifiedThread> = {}) =>
  ({ id, executorOnline: true, status: 'active', needsYou: true, pendingInteractionCount: 1, ...patch }) as UnifiedThread;
const task = (item: UnifiedThread, status: BuddyDispatchedTaskItem['status'] = 'awaiting') =>
  ({ thread: item, status }) as BuddyDispatchedTaskItem;
const permission = (requestId: string): PendingInteractionEntry => ({ request: { requestId, kind: 'permission', toolName: 'Bash' } });
const ids = (threads: readonly UnifiedThread[]) => threads.map(({ id }) => id);

describe('buddyWaitSources', () => {
  it('takes waiting tasks, the workers that wait, and topics', () => {
    const lead = thread('lead', { pendingInteractionCount: 0, orcaWorkers: [thread('w1'), thread('w2', { pendingInteractionCount: 0 })] });
    expect(
      ids(
        buddyWaitSources(
          [task(thread('a')), task(thread('busy'), 'running'), task(lead)],
          [thread('topic'), thread('quiet', { pendingInteractionCount: 0 })],
        ),
      ),
    ).toEqual(['a', 'w1', 'topic']);
  });

  it('keeps a task that waits without a request the computer still holds', () => {
    expect(ids(buddyWaitSources([task(thread('restarted', { pendingInteractionCount: 0 }))], []))).toEqual(['restarted']);
  });

  it('keeps the worker and the topic whose question outlived a restart', () => {
    const restarted = { pendingInteractionCount: 0, interruptedTurnStartedAt: 5, interruptedAwaitingAnswerAt: 5 };
    const lead = thread('lead', { pendingInteractionCount: 0, orcaWorkers: [thread('w1', restarted)] });
    expect(ids(buddyWaitSources([task(lead)], [thread('topic', restarted)]))).toEqual(['w1', 'topic']);
  });
});

describe('projectBuddyWaits', () => {
  const read = (...entries: PendingInteractionEntry[]) => nextBuddyWaitRead(undefined, entries, 0);

  it('keeps the same request id on two computers apart', () => {
    const waits = projectBuddyWaits([thread('d1::s'), thread('d2::s')], () => read(permission('r')));
    expect(waits.count).toBe(2);
    expect(new Set(waits.cards.map(({ key }) => key)).size).toBe(2);
  });

  it('links to the task for what has no card here', () => {
    const entries = [permission('r'), { request: { requestId: 'p', kind: 'plugin_setup' } }, { request: { requestId: 'i', kind: 'issue_confirm' } }];
    const waits = projectBuddyWaits([thread('a')], () => read(...entries));
    expect(waits.cards.map(({ requestId }) => requestId)).toEqual(['r']);
    expect(ids(waits.links)).toEqual(['a']);
    expect(waits.count).toBe(3);
  });

  it('offers only the link while the computer is offline or not read yet', () => {
    const waits = projectBuddyWaits([thread('a', { executorOnline: false }), thread('b')], (id) =>
      id === 'a' ? read(permission('r')) : undefined,
    );
    expect(waits.cards).toEqual([]);
    expect(ids(waits.links)).toEqual(['a', 'b']);
  });

  it('believes an empty list only once it stays empty', () => {
    const first = nextBuddyWaitRead(read(permission('r')), [], 1_000);
    expect(projectBuddyWaits([thread('a')], () => first).count).toBe(0);
    const second = nextBuddyWaitRead(first, [], 1_000 + EMPTY_CONFIRM_MS);
    expect(ids(projectBuddyWaits([thread('a')], () => second).links)).toEqual(['a']);
  });
});
