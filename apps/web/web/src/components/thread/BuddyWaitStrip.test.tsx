// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccountCaches } from '../../accountCacheReset';
import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { interactionSubmissionStore, planReviewDraftStore } from '../../interactionQuestionModel';
import { ActiveThreadsContext, BuddyLookupContext } from '../../messageLinks';
import { dismissPendingInteraction, ThreadSessionStore } from '../../threadSessionStore';
import type { BuddyProfile, PendingInteractionEntry, UnifiedThread } from '../../types';
import { InteractionCard } from '../InteractionCard';
import { BuddyWaitStrip } from './BuddyWaitStrip';
import {
  reconcileBuddyWaitThreads,
  subscribeSettledBuddyWaitInteraction,
} from './useBuddyWaits';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const make = (executorId: string, sessionId: string, patch: Partial<UnifiedThread> = {}): UnifiedThread =>
  ({
    id: `${executorId}::${sessionId}`,
    sessionId,
    executorId,
    executorName: executorId,
    executorOnline: true,
    title: `Task ${sessionId}`,
    status: 'active',
    agentKind: 'claude-code',
    running: false,
    needsYou: true,
    waitingOn: 'user',
    pendingInteractionCount: 1,
    createdAt: 1,
    updatedAt: Date.now(),
    createdBySession: { sessionId: 'main', deviceId: 'dev-1', botId: 'clara' },
    ...patch,
  }) as UnifiedThread;

const MAIN = make('dev-1', 'main', {
  companionId: 'clara',
  companionRole: 'canonical',
  isBuddyThread: true,
  needsYou: false,
  pendingInteractionCount: 0,
});
const BUDDIES = [
  {
    id: 'dev-1::clara',
    botId: 'clara',
    executorId: 'dev-1',
    name: 'Clara',
    canonicalThreadId: MAIN.id,
    canonicalSessionId: 'main',
    sessionIds: ['main'],
  },
] as unknown as BuddyProfile[];
const permission = (requestId: string): PendingInteractionEntry => ({
  request: { requestId, kind: 'permission', toolName: 'Bash', displayName: requestId, input: { command: 'ls' } },
});

let root: Root;
let container: HTMLDivElement;
let pending: Record<string, PendingInteractionEntry[]>;
let list: ReturnType<typeof vi.spyOn>;
let resolve: ReturnType<typeof vi.spyOn>;
const onToast = vi.fn();
const text = () => container.textContent ?? '';
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)!;
const click = (el: HTMLElement) => act(async () => el.click());
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const openStrip = () => click(container.querySelector<HTMLButtonElement>('.nara-icard-mini')!);

async function render(threads: UnifiedThread[], props: Partial<Parameters<typeof BuddyWaitStrip>[0]> = {}) {
  await act(async () => {
    root.render(
      <I18nProvider initialLocale="en">
        <BuddyLookupContext.Provider value={BUDDIES}>
          <ActiveThreadsContext.Provider value={[MAIN, ...threads]}>
            <BuddyWaitStrip
              activeThread={MAIN}
              visible
              ownCardOpen={false}
              onCollapseOwnCard={() => undefined}
              onToast={onToast}
              {...props}
            />
          </ActiveThreadsContext.Provider>
        </BuddyLookupContext.Provider>
      </I18nProvider>,
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  onToast.mockClear();
  pending = { 'dev-1::a': [permission('first')], 'dev-2::b': [permission('second')] };
  list = vi.spyOn(api, 'listPendingInteractions').mockImplementation(async (id: string) => pending[id] ?? []);
  resolve = vi.spyOn(api, 'resolveInteraction').mockResolvedValue(undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearAccountCaches();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('BuddyWaitStrip', () => {
  it('shows nothing while nothing waits', async () => {
    await render([]);
    expect(text()).toBe('');
    expect(list).not.toHaveBeenCalled();
  });

  it('opens the requests of two computers one by one and answers each where it came from', async () => {
    await render([make('dev-1', 'a'), make('dev-2', 'b')]);
    expect(text()).toBe('2 waiting for you');
    await openStrip();
    const link = container.querySelector<HTMLAnchorElement>('a.nara-buddy-wait-task')!;
    expect(link.textContent).toMatch(/Task [ab]dev-[12]/);
    const first = link.textContent!.includes('Task a') ? ['dev-1', 'first', 'dev-1::a'] : ['dev-2', 'second', 'dev-2::b'];
    resolve.mockImplementation(async () => {
      pending[first[2]!] = [];
    });
    await click(button('Allow'));
    expect(resolve).toHaveBeenCalledWith(first[0], first[1], expect.anything(), { requireAccepted: true });
    expect(text()).not.toContain(`Allow ${first[1]}`);
    expect(text()).toContain(first[1] === 'first' ? 'second' : 'first');
  });

  it('drops a request answered elsewhere', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    expect(text()).toContain('first');
    pending['dev-1::a'] = [];
    await render([make('dev-1', 'a', { needsYou: false, waitingOn: 'none', pendingInteractionCount: 0 })]);
    expect(text()).toBe('');
  });

  it('keeps the open card when another request arrives before it', async () => {
    pending['dev-1::a'] = [permission('first')];
    await render([make('dev-1', 'a')]);
    await openStrip();
    pending['dev-1::a'] = [permission('zero'), permission('first')];
    await wait(15_000);
    expect(text()).toContain('first');
    expect(text()).not.toContain('zero');
    expect(text()).toContain('2/2');
  });

  it('asks the computer again before a lost answer can be retried', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValue(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    await wait(10_000);
    expect(button('Allow')?.disabled ?? true).toBe(true);
    expect(text()).not.toContain('submit');
    list.mockImplementation(async () => [permission('first')]);
    await wait(16_000);
    expect(button('Allow').disabled).toBe(false);
    expect(container.querySelector('[role="alert"], .nara-icard-error')).not.toBeNull();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(onToast).not.toHaveBeenCalled();
  });

  it('keeps a lost answer locked after the chat was left until the computer tells', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValue(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);
    const callsAtUnmount = list.mock.calls.length;
    await wait(30_000);
    expect(list.mock.calls.length).toBe(callsAtUnmount);
    const answers: (() => void)[] = [];
    list.mockImplementation(() => new Promise((done) => answers.push(() => done([permission('first')]))));
    await render([make('dev-1', 'a')]);
    await act(async () => answers.pop()!());
    await openStrip();
    expect(button('Allow')?.disabled ?? true).toBe(true);
    await wait(16_000);
    await act(async () => answers.forEach((done) => done()));
    await wait(0);
    expect(button('Allow').disabled).toBe(false);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('does not toast from an unmounted strip when a lost answer settles as gone later', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    let finishCheck: (entries: PendingInteractionEntry[]) => void = () => undefined;
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockImplementationOnce(() => new Promise((done) => (finishCheck = done)));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => finishCheck([]));
    await wait(0);
    expect(onToast).not.toHaveBeenCalled();
  });

  it('resumes lost-answer reconciliation when the user navigates directly to the waiting task', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);
    const callsAtUnmount = list.mock.calls.length;
    await wait(30_000);
    expect(list.mock.calls.length).toBe(callsAtUnmount);

    // User opens the waiting task directly instead of returning to the Buddy chat.
    list.mockImplementation(async () => [permission('first')]);
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <InteractionCard
            entry={permission('first')}
            threadId="dev-1::a"
            executorId="dev-1"
            executorOnline
            active
            onResolve={async () => undefined}
          />
        </I18nProvider>,
      );
    });
    expect(button('Allow').disabled).toBe(true);
    await wait(3_000);
    expect(button('Allow').disabled).toBe(false);
    expect(onToast).not.toHaveBeenCalled();
  });

  it('dismisses the task queue entry when direct-task reconciliation confirms a lost answer is gone', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);

    const store = new ThreadSessionStore(true);
    store.setThreadId('dev-1::a');
    store.updatePendingInteractions(() => [permission('first'), permission('second')]);
    const unsub = subscribeSettledBuddyWaitInteraction((threadId, requestId) => {
      if (store.getTargetThreadId() !== threadId) return;
      store.updatePendingInteractions((prev) => dismissPendingInteraction(prev, requestId));
    });
    try {
      list.mockImplementation(async () => []);
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <InteractionCard
              entry={permission('first')}
              threadId="dev-1::a"
              executorId="dev-1"
              executorOnline
              active
              onResolve={async () => undefined}
            />
          </I18nProvider>,
        );
      });
      expect(button('Allow').disabled).toBe(true);
      await wait(3_000);
      expect(store.getSnapshot().pendingInteractions.map((entry) => entry.request?.requestId)).toEqual(['second']);
      expect(onToast).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
  });

  it('pauses lost-answer polling while the browser tab is hidden even with an expanded card', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));

    const origDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      act(() => setVisibility('hidden'));
      const callsWhileHidden = list.mock.calls.length;
      await wait(45_000);
      expect(list.mock.calls.length).toBe(callsWhileHidden);

      list.mockImplementation(async () => [permission('first')]);
      act(() => setVisibility('visible'));
      await wait(3_000);
      expect(button('Allow').disabled).toBe(false);
    } finally {
      if (origDescriptor) Object.defineProperty(document, 'visibilityState', origDescriptor);
      else delete (document as { visibilityState?: unknown }).visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });

  it.each([
    ['before buddy profiles have loaded', [] as BuddyProfile[]],
    ['after buddy profiles load before waiting tasks arrive', BUDDIES],
  ])('keeps a lost answer locked if the strip remounts %s', async (_label, initialBuddies) => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);

    // Remount before waiting tasks are present in ActiveThreadsContext.
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <BuddyLookupContext.Provider value={initialBuddies}>
            <ActiveThreadsContext.Provider value={[MAIN]}>
              <BuddyWaitStrip
                activeThread={MAIN}
                visible
                ownCardOpen={false}
                onCollapseOwnCard={() => undefined}
                onToast={onToast}
              />
            </ActiveThreadsContext.Provider>
          </BuddyLookupContext.Provider>
        </I18nProvider>,
      );
    });
    const callsWhileEmpty = list.mock.calls.length;
    await wait(5_000);
    expect(list.mock.calls.length).toBe(callsWhileEmpty);

    // Once buddies and waiting tasks finish loading, the lost answer is still locked until confirmed.
    const answers: (() => void)[] = [];
    list.mockImplementation(() => new Promise((done) => answers.push(() => done([permission('first')]))));
    await render([make('dev-1', 'a')]);
    await act(async () => answers.pop()!());
    await openStrip();
    expect(button('Allow').disabled).toBe(true);
    await wait(3_000);
    await act(async () => answers.forEach((done) => done()));
    await wait(0);
    expect(button('Allow').disabled).toBe(false);
  });

  it('releases a paused lost-answer submission once the task is confirmed no longer waiting', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    const key = interactionSubmissionStore.makeKey('dev-1::a', 'first', 'interaction');
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);

    // Another client resolves the request; thread stays loaded with no pending interaction.
    await render([make('dev-1', 'a', { needsYou: false, waitingOn: 'none', pendingInteractionCount: 0 })]);
    await wait(0);
    expect(interactionSubmissionStore.get(key)).toEqual({ submitting: false, error: null });
    expect(onToast).not.toHaveBeenCalled();
  });

  it('keeps a lost answer locked and paused while viewing a different buddy chat', async () => {
    const OTHER_MAIN: UnifiedThread = {
      ...MAIN,
      id: 'dev-1::main-other',
      sessionId: 'main-other',
      companionId: 'bot-other',
    };
    const OTHER_BUDDY = {
      id: 'dev-1::bot-other',
      botId: 'bot-other',
      executorId: 'dev-1',
      name: 'Other',
      canonicalThreadId: OTHER_MAIN.id,
      canonicalSessionId: 'main-other',
      sessionIds: ['main-other'],
    } as unknown as BuddyProfile;
    const waitingTask = make('dev-1', 'a');

    await render([waitingTask]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    const key = interactionSubmissionStore.makeKey('dev-1::a', 'first', 'interaction');
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);

    // Switch to another buddy chat while the original task is still waiting in threads.
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <BuddyLookupContext.Provider value={[...BUDDIES, OTHER_BUDDY]}>
            <ActiveThreadsContext.Provider value={[MAIN, OTHER_MAIN, waitingTask]}>
              <BuddyWaitStrip
                activeThread={OTHER_MAIN}
                visible
                ownCardOpen={false}
                onCollapseOwnCard={() => undefined}
                onToast={onToast}
              />
            </ActiveThreadsContext.Provider>
          </BuddyLookupContext.Provider>
        </I18nProvider>,
      );
    });
    const callsOnOtherBuddy = list.mock.calls.length;
    await wait(30_000);
    expect(list.mock.calls.length).toBe(callsOnOtherBuddy);
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);

    // Returning to the original buddy resumes reconciliation and unlocks once confirmed.
    list.mockImplementation(async () => [permission('first')]);
    await render([waitingTask]);
    await openStrip();
    await wait(3_000);
    expect(button('Allow').disabled).toBe(false);
    expect(interactionSubmissionStore.get(key).submitting).toBe(false);
  });

  it('drops a confirmed-gone request from a remounted strip even if its follow-up read fails', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    act(() => root.unmount());
    root = createRoot(container);

    // Remount strip, load stale card, then reconciliation confirms request is gone while follow-up read fails.
    let readCount = 0;
    list.mockImplementation(async () => {
      readCount += 1;
      if (readCount === 1) return [permission('first')];
      if (readCount === 2) return [];
      throw new Error('offline');
    });
    await render([make('dev-1', 'a')]);
    await openStrip();
    expect(button('Allow').disabled).toBe(true);
    await wait(3_000);
    expect(button('Allow')).toBeUndefined();
    expect(onToast).not.toHaveBeenCalled();
  });

  it('says only that a request is over when the answer was lost and it is gone', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockImplementation(async () => {
      pending['dev-1::a'] = [];
      throw new Error('timed out');
    });
    await click(button('Allow'));
    await wait(0);
    expect(onToast).toHaveBeenCalledWith('This request is no longer pending', 'info');
    expect(text()).toBe('');
  });

  it('shows only the task while its computer is offline and reads again once it is back', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    await render([make('dev-1', 'a', { executorOnline: false })]);
    expect(button('Allow')).toBeUndefined();
    expect(text()).toContain('Task a');
    const calls = list.mock.calls.length;
    await render([make('dev-1', 'a')]);
    expect(list.mock.calls.length).toBe(calls + 1);
    expect(button('Allow')).toBeDefined();
  });

  it('keeps known requests when a read fails', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    list.mockRejectedValue(new Error('offline'));
    await wait(15_000);
    expect(text()).toContain('first');
  });

  it('reads every task again while another one keeps changing', async () => {
    list.mockImplementation(async (id: string) => {
      if (id === 'dev-1::a') throw new Error('offline');
      return pending[id] ?? [];
    });
    await render([make('dev-1', 'a'), make('dev-2', 'b')]);
    const asked = () => list.mock.calls.filter(([id]: unknown[]) => id === 'dev-1::a').length;
    const before = asked();
    const quiet = make('dev-1', 'a', { updatedAt: 5 });
    await render([quiet, make('dev-2', 'b')]);
    for (let i = 0; i < 4; i += 1) {
      await wait(5_000);
      await render([quiet, make('dev-2', 'b')]);
    }
    expect(asked()).toBe(before + 2);
  });

  it('uses answers that take longer than the time between two reads', async () => {
    list.mockImplementation(
      (id: string) => new Promise((done) => setTimeout(() => done(pending[id] ?? []), 20_000)),
    );
    await render([make('dev-1', 'a')]);
    await openStrip();
    expect(button('Allow')).toBeUndefined();
    await wait(20_000);
    expect(button('Allow')).toBeDefined();
  });

  it('ignores a list asked for before the answer', async () => {
    await render([make('dev-1', 'a', { updatedAt: 1 })]);
    await openStrip();
    let finish: (entries: PendingInteractionEntry[]) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await render([make('dev-1', 'a', { updatedAt: 2 })]);
    resolve.mockImplementation(async () => {
      pending['dev-1::a'] = [];
    });
    await click(button('Allow'));
    await act(async () => finish([permission('first')]));
    expect(text()).toBe('');
  });

  it.each([
    ['the task is gone', () => render([])],
    ['the account changed', async () => act(async () => clearAccountCaches())],
  ])('stops asking about a lost answer once %s', async (_case, end) => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValue(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    await end();
    await render([]);
    await wait(5_000);
    const calls = list.mock.calls.length;
    await wait(60_000);
    expect(list.mock.calls.length).toBe(calls);
    expect(onToast).not.toHaveBeenCalled();
  });

  it('reconciles paused lost-answer waits only for confirmed archived/resolved threads or authoritative deletion', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(new Error('offline'));
    await click(button('Allow'));
    const key = interactionSubmissionStore.makeKey('dev-1::a', 'first', 'interaction');
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);

    // Unmount BuddyWaitStrip (user left the buddy chat).
    act(() => root.unmount());
    root = createRoot(container);

    // Missing/paginated-out rows and active rows with degraded/empty interaction metadata
    // must NOT release the lock until archived or confirmed gone.
    act(() => {
      reconcileBuddyWaitThreads([
        MAIN,
        make('dev-1', 'a', { needsYou: false, waitingOn: 'none', pendingInteractionCount: 0 }),
      ]);
    });
    await wait(0);
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);

    // Once present in threads as archived, the paused wait releases cleanly.
    act(() => {
      reconcileBuddyWaitThreads([make('dev-1', 'a', { status: 'archived' })]);
    });
    await wait(0);
    expect(interactionSubmissionStore.get(key)).toEqual({ submitting: false, error: null });
    expect(onToast).not.toHaveBeenCalled();

    // Authoritative SESSION_NOT_FOUND during active polling releases the lock, drops the stale card, and stays silent.
    list.mockImplementation(async (id: string) => pending[id] ?? []);
    await render([make('dev-1', 'a')]);
    await openStrip();
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockRejectedValue(
      Object.assign(new Error('Session not found'), { code: 'SESSION_NOT_FOUND' }),
    );
    await click(button('Allow'));
    await wait(0);
    expect(interactionSubmissionStore.get(key)).toEqual({ submitting: false, error: null });
    expect(button('Allow')).toBeUndefined();
    expect(onToast).not.toHaveBeenCalled();

    // A late SESSION_NOT_FOUND from a superseded submission (same account or after account change)
    // must not clear a newer submission lock.
    act(() => root.unmount());
    root = createRoot(container);
    list.mockImplementation(async (id: string) => pending[id] ?? []);
    await render([make('dev-1', 'a')]);
    await openStrip();
    let rejectOldList!: (err: unknown) => void;
    resolve.mockRejectedValueOnce(new Error('timed out'));
    list.mockImplementationOnce(
      () => new Promise<PendingInteractionEntry[]>((_res, rej) => (rejectOldList = rej)),
    );
    await click(button('Allow'));
    // Clear the original submission lock and start a fresh submission for the exact same key in the same account.
    interactionSubmissionStore.delete(key);
    const newToken = interactionSubmissionStore.begin(key);
    expect(newToken).not.toBeNull();
    await act(async () => {
      rejectOldList(Object.assign(new Error('Session not found'), { code: 'SESSION_NOT_FOUND' }));
      await Promise.resolve();
    });
    expect(interactionSubmissionStore.get(key).submitting).toBe(true);
    expect(interactionSubmissionStore.tokenOf(key)).toBe(newToken);
  });

  it('brings a plan edit over to the review that replaces it', async () => {
    const plan = (requestId: string): PendingInteractionEntry => ({
      request: { requestId, kind: 'plan_review', plan: 'Step one', planFilePath: '/p/plan.md' },
    });
    pending['dev-1::a'] = [plan('p1')];
    await render([make('dev-1', 'a')]);
    await openStrip();
    planReviewDraftStore.set('dev-1::a', 'p1', {
      expanded: false,
      requestingChanges: false,
      feedback: '',
      edit: { text: 'Step one, then two', base: 'Step one', showNew: false },
    });
    pending['dev-1::a'] = [plan('p2')];
    await wait(15_000);
    expect(planReviewDraftStore.get('dev-1::a', 'p2')?.edit?.text).toBe('Step one, then two');
  });

  it('makes room for a question of the chat itself', async () => {
    await render([make('dev-1', 'a')]);
    await openStrip();
    const onCollapseOwnCard = vi.fn();
    await render([make('dev-1', 'a')], { ownCardOpen: true, onCollapseOwnCard });
    expect(text()).toBe('1 waiting for you');
    await openStrip();
    expect(onCollapseOwnCard).toHaveBeenCalledTimes(1);
  });
});
