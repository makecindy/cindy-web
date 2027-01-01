// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrStatusResult, SessionPrRef, SessionPrRefAction } from '@cindy/maker-shared';
import type { ThreadPrEntry } from './prStatus';

type Request = SessionPrRefAction | { action: 'list' };

const { getThreadPrStatus, manageThreadPrLinks, runtimeListeners } = vi.hoisted(() => ({
  getThreadPrStatus: vi.fn<(threadId: string) => Promise<ThreadPrEntry[]>>(),
  manageThreadPrLinks: vi.fn<(threadId: string, request: Request) => Promise<SessionPrRef[]>>(),
  runtimeListeners: new Set<(event: { type: string; data: unknown }) => void>(),
}));
vi.mock('./api', () => ({
  api: {
    getThreadPrStatus,
    manageThreadPrLinks,
    getPrDetails: async () => ({ checks: null, reviewers: null }),
    subscribeEvents: (listener: (event: { type: string; data: unknown }) => void) => {
      runtimeListeners.add(listener);
      return () => runtimeListeners.delete(listener);
    },
  },
}));

import { ThreadPrSection } from './components/ThreadPrSection';
import { I18nProvider } from './i18n';
import {
  createEndpointInvoker,
  HOST_ENDPOINTS,
  type EndpointHost,
  type EndpointTimeoutTable,
} from './net/endpoints';
import {
  clearThreadPrStatusCache,
  notifyPrRefsChanged,
  storeThreadPrLinks,
  threadPrCache,
} from './threadPrStatusCache';
import { useThreadPrStatus } from './useThreadPrStatus';

const THREAD = 'dev::s1';
const link = (prNumber: number, extra: Partial<SessionPrRef> = {}): SessionPrRef => ({
  id: `r${prNumber}`,
  sessionId: 's1',
  provider: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'app',
  prNumber,
  url: `https://github.com/acme/app/pull/${prNumber}`,
  firstSeenAt: 1,
  lastSeenAt: 100 - prNumber,
  removedAt: null,
  ...extra,
});
/** What a computer stores for a new order: the first of the ids gets the highest number. */
const rank = (ids: string[], item: SessionPrRef) =>
  ids.includes(item.id) ? ids.length - ids.indexOf(item.id) : item.priority;
const status = (prNumber: number): PrStatusResult => ({
  ok: true,
  owner: 'acme',
  repo: 'app',
  prNumber,
  status: 'open',
  title: `Change ${prNumber}`,
  htmlUrl: '',
  branch: 'b',
  unresolvedCount: 0,
});
const linkError = (code: string, message = 'refused') =>
  Object.assign(new Error(`[${code}] ${message}`), { code });
/** What a computer's own refusal looks like once it arrives. */
const hostError = (code: string) => linkError('IPC_ERROR', `[${code}] refused`);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

describe('managing the links of a task', () => {
  let container: HTMLDivElement;
  let root: Root;
  /** What the computer holds, removed links included. */
  let held: SessionPrRef[];
  /** Replaces the computer's answer to the next edit. */
  let answerEdit: ((request: SessionPrRefAction) => Promise<SessionPrRef[]>) | null;

  const active = () => held.filter((item) => item.removedAt == null);
  const asEntries = (refs: SessionPrRef[]) => refs.map((ref) => ({ ref, status: status(ref.prNumber) }));

  function Panel({ canManage }: { canManage: boolean }) {
    const [collapsed, setCollapsed] = useState(false);
    const entries = useThreadPrStatus({ threadId: THREAD, enabled: true, signal: 'a' });
    return (
      <ThreadPrSection
        threadId={THREAD}
        entries={entries}
        canManage={canManage}
        collapsed={collapsed}
        onToggle={() => setCollapsed((value) => !value)}
      />
    );
  }
  const settle = async (ms = 0) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  const render = async (canManage = true) => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <Panel canManage={canManage} />
        </I18nProvider>,
      );
    });
    await settle();
  };
  const shown = () =>
    [...container.querySelectorAll('.nara-pr-card-id')].map((item) => item.textContent);
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) =>
      item.getAttribute('aria-label')?.startsWith(label),
    );
  const press = async (target: HTMLElement | undefined) => {
    await act(async () => target!.click());
  };
  const expand = (prNumber: number) =>
    press(
      container.querySelector<HTMLElement>(
        `[data-pr-key$="#${prNumber}"] .nara-pr-card-toggle`,
      )!,
    );
  const alert = () => container.querySelector('[role=alert]')?.textContent;
  const edits = () =>
    manageThreadPrLinks.mock.calls.map((call) => call[1]).filter((request) => request.action !== 'list');
  const lists = () => manageThreadPrLinks.mock.calls.length - edits().length;
  const submit = async (url: string) => {
    const input = container.querySelector<HTMLInputElement>('form input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, url);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form!.requestSubmit());
  };

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.useFakeTimers();
    clearThreadPrStatusCache();
    held = [link(1), link(2)];
    answerEdit = null;
    getThreadPrStatus.mockReset().mockImplementation(async () => asEntries(active()));
    manageThreadPrLinks.mockReset().mockImplementation(async (_threadId, request) => {
      if (request.action === 'list') return held;
      if (answerEdit) return answerEdit(request);
      if (request.action === 'add') {
        held = [link(Number(request.url.split('/').pop()), { lastSeenAt: 500 }), ...held];
      } else if (request.action === 'reorder') {
        held = held.map((item) => ({ ...item, priority: rank(request.ids, item) }));
      } else {
        const patch = {
          remove: { removedAt: 9, pinned: false },
          restore: { removedAt: null, associationSource: 'explicit' },
          pin: { pinned: true },
          unpin: { pinned: false },
        }[request.action];
        held = held.map((item) => (item.id === request.id ? { ...item, ...patch } : item));
      }
      return held;
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('hides a removed link at once, keeps it hidden through a refresh, and lets it be restored', async () => {
    await render();
    expect(shown()).toEqual(['#1', '#2']);
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await expand(1);
    await press(button('Remove PR'));
    expect(shown()).toEqual(['#2']);

    // The computer has not applied it yet, so a refresh still lists the link.
    notifyPrRefsChanged('dev', 's1');
    await settle();
    expect(getThreadPrStatus.mock.calls.length).toBeGreaterThan(1);
    expect(shown()).toEqual(['#2']);

    held = [link(1, { removedAt: 9 }), link(2)];
    answer.resolve(held);
    await settle();
    expect(shown()).toEqual(['#2']);
    expect(container.querySelector('.nara-pr-removed')!.textContent).toBe('acme/app#1');

    answerEdit = null;
    await press(button('Restore PR'));
    await settle();
    expect(shown().sort()).toEqual(['#1', '#2']);
    expect(container.querySelector('.nara-pr-removed')).toBeNull();
    expect(edits()).toEqual([
      { action: 'remove', id: 'r1' },
      { action: 'restore', id: 'r1' },
    ]);
  });

  it('puts the link back and says so when the computer refuses, without asking twice', async () => {
    await render();
    answerEdit = async () => {
      throw hostError('PERMISSION_DENIED');
    };
    await expand(1);
    await press(button('Remove PR'));
    await settle(5_000);
    expect(shown()).toEqual(['#1', '#2']);
    expect(alert()).toBe('Could not update PR links');
    expect(edits()).toHaveLength(1);
  });

  it('reads the links again when the answer to an edit is lost', async () => {
    await render();
    answerEdit = async () => {
      held = [link(1, { removedAt: 9 }), link(2)];
      throw linkError('INVOKE_TIMEOUT');
    };
    await expand(1);
    await press(button('Remove PR'));
    await settle(5_000);
    expect(shown()).toEqual(['#2']);
    expect(edits()).toHaveLength(1);
    // It was applied after all, so there is no failure left to report.
    expect(alert()).toBeUndefined();
  });

  it('keeps an edit under way, and its refusal, when the panel is closed and opened again', async () => {
    await render();
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await expand(1);
    await press(button('Remove PR'));
    act(() => root.render(null));
    await render();
    expect(shown()).toEqual(['#2']);
    await expand(2);
    await press(button('Remove PR'));
    expect(edits()).toEqual([{ action: 'remove', id: 'r1' }]);

    act(() => root.render(null));
    answer.reject(hostError('PERMISSION_DENIED'));
    await settle();
    await render();
    expect(shown().sort()).toEqual(['#1', '#2']);
    expect(alert()).toBe('Could not update PR links');
    // Seen once, it is not repeated on the next visit.
    act(() => root.render(null));
    await render();
    expect(alert()).toBeUndefined();
  });

  it('follows changes made elsewhere even while statuses cannot be read', async () => {
    await render();
    getThreadPrStatus.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    held = [link(1, { removedAt: 9 }), link(2), link(3)];
    notifyPrRefsChanged('dev', 's1');
    await settle(1_000);
    expect(shown().sort()).toEqual(['#2', '#3']);
    expect(button('Restore PR') ?? container.querySelector('.nara-pr-fold.is-removed')).toBeTruthy();
  });

  it('lists the links when their statuses cannot be read at all', async () => {
    const statuses = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockReturnValue(statuses.promise);
    const links = deferred<SessionPrRef[]>();
    manageThreadPrLinks.mockReturnValueOnce(links.promise);
    await render();
    links.resolve(held);
    await settle();
    expect(shown()).toEqual([]);
    statuses.reject(linkError('INVOKE_TIMEOUT'));
    await settle();
    expect(shown().sort()).toEqual(['#1', '#2']);
  });

  it('is not undone by an older status read after a change made elsewhere', async () => {
    await render();
    const slow = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockReturnValueOnce(slow.promise);
    notifyPrRefsChanged('dev', 's1');
    await settle();
    getThreadPrStatus.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    held = [link(1, { removedAt: 9 }), link(2)];
    notifyPrRefsChanged('dev', 's1');
    await settle();
    slow.resolve(asEntries([link(1), link(2)]));
    await settle(1_000);
    expect(shown()).toEqual(['#2']);
  });

  it('does not show a link removed elsewhere while the first statuses were being read', async () => {
    const first = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockReturnValueOnce(first.promise);
    await act(async () => root.render(null));
    const links = deferred<SessionPrRef[]>();
    manageThreadPrLinks.mockReturnValueOnce(links.promise);
    await render();
    links.resolve(held);
    await settle();
    getThreadPrStatus.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    held = [link(1, { removedAt: 9 }), link(2)];
    notifyPrRefsChanged('dev', 's1');
    await settle();
    first.resolve(asEntries([link(1), link(2)]));
    await settle(1_000);
    expect(shown()).toEqual(['#2']);
  });

  it('trusts the first list over a status read that is older than it', async () => {
    const first = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockReturnValueOnce(first.promise);
    manageThreadPrLinks.mockReturnValueOnce(new Promise(() => {}));
    await render();
    getThreadPrStatus.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    held = [link(1, { removedAt: 9 }), link(2)];
    notifyPrRefsChanged('dev', 's1');
    await settle();
    first.resolve(asEntries([link(1), link(2)]));
    await settle(1_000);
    expect(shown()).toEqual(['#2']);
  });

  it('leaves statuses due for a read when only the links were read', async () => {
    await render();
    getThreadPrStatus.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    notifyPrRefsChanged('dev', 's1');
    await settle(1_000);
    expect(threadPrCache.entries.get(THREAD)!.expired).toBe(true);
  });

  it('does not offer to restore a link that a newer read shows restored', async () => {
    held = [link(1), link(2, { removedAt: 9 })];
    await render();
    expect(container.querySelector('.nara-pr-fold.is-removed')).not.toBeNull();
    // Restored elsewhere, and the notice of it never arrived.
    held = [link(1), link(2)];
    await settle(10 * 60_000);
    expect(shown().sort()).toEqual(['#1', '#2']);
    expect(container.querySelector('.nara-pr-fold.is-removed')).toBeNull();
  });

  it('offers to restore a link removed elsewhere even if the notice of it never arrived', async () => {
    await render();
    held = [link(1), link(2, { removedAt: 9 })];
    const before = lists();
    await settle(10 * 60_000);
    expect(shown()).toEqual(['#1']);
    expect(container.querySelector('.nara-pr-fold.is-removed')!.textContent).toBe('Removed: 1');
    expect(lists()).toBe(before + 1);
  });

  it('catches up with links it could not read once the computer answers again', async () => {
    await render();
    manageThreadPrLinks.mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    held = [link(1), link(2, { removedAt: 9 })];
    await settle(10 * 60_000);
    expect(container.querySelector('.nara-pr-fold.is-removed')).toBeNull();
    manageThreadPrLinks.mockImplementation(async () => held);
    await settle(5 * 60_000);
    expect(container.querySelector('.nara-pr-fold.is-removed')!.textContent).toBe('Removed: 1');
  });

  it('keeps a merged request in view once it is pinned', async () => {
    held = [1, 2, 3, 4, 5].map((prNumber) => link(prNumber));
    getThreadPrStatus.mockImplementation(async () =>
      active().map((ref) => ({
        ref,
        status: { ...status(ref.prNumber), status: 'merged' } as PrStatusResult,
      })),
    );
    await render();
    expect(shown()).toEqual(['#1', '#2']);
    const fold = () => press(container.querySelector<HTMLElement>('.nara-pr-fold')!);
    await fold();
    await expand(5);
    await press(button('Pin ·'));
    await settle();
    await fold();
    expect(shown()).toContain('#5');
    expect(shown()).not.toContain('#4');

    // Unpinned, it stays under the reader's eyes until its card is closed.
    await press(button('Unpin ·'));
    await settle();
    expect(shown()).toContain('#5');
    await expand(5);
    await settle(1_000);
    expect(shown()).toEqual(['#1', '#2']);
  });

  it('is not undone by an older list that arrives after newer statuses', async () => {
    const old = deferred<SessionPrRef[]>();
    manageThreadPrLinks.mockReturnValueOnce(old.promise);
    held = [link(1, { removedAt: 9 }), link(2)];
    await render();
    expect(shown()).toEqual(['#2']);
    old.resolve([link(1), link(2)]);
    await settle();
    expect(shown()).toEqual(['#2']);
    expect(container.querySelector('.nara-pr-fold.is-removed')!.textContent).toBe('Removed: 1');
  });

  it('keeps a link that newer statuses found after an older list arrived', async () => {
    await render();
    const oldList = deferred<SessionPrRef[]>();
    manageThreadPrLinks.mockReturnValueOnce(oldList.promise);
    const statuses = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockReturnValueOnce(statuses.promise);
    notifyPrRefsChanged('dev', 's1');
    await settle();
    oldList.resolve([link(1), link(2)]);
    await settle();
    held = [link(1, { pinned: true }), link(2), link(3)];
    statuses.resolve(asEntries(held));
    await settle();
    expect(shown().sort()).toEqual(['#1', '#2', '#3']);
    expect(threadPrCache.links.get(THREAD)).toEqual(held);
  });

  it('names the host where two requests would otherwise read the same', async () => {
    const mr = (id: string, host: string) =>
      link(42, { id, provider: 'gitlab', host, removedAt: 9, url: `https://${host}/acme/app/-/merge_requests/42` });
    held = [link(1), mr('a', 'gitlab.com'), mr('b', 'git.example.com')];
    await render();
    await press(container.querySelector<HTMLElement>('.nara-pr-fold.is-removed')!);
    const names = [...container.querySelectorAll('.nara-pr-removed a')].map((item) => item.textContent);
    expect(names.sort()).toEqual(['acme/app!42', 'git.example.com/acme/app!42']);
  });

  it('keeps a bounded number of tasks', () => {
    for (let index = 0; index < 400; index += 1) storeThreadPrLinks(`dev::t${index}`, [link(1)]);
    expect(threadPrCache.entries.size).toBeLessThanOrEqual(256);
    expect(threadPrCache.links.size).toBeLessThanOrEqual(256);
  });

  it('still shows an addition under way after its form is closed', async () => {
    await render();
    answerEdit = () => new Promise(() => {});
    await press(button('Add PR Link'));
    await submit('https://github.com/acme/app/pull/7');
    expect(button('Add PR Link')!.hasAttribute('aria-busy')).toBe(false);
    await press(button('Add PR Link'));
    expect(container.querySelector('form')).toBeNull();
    expect(button('Add PR Link')!.getAttribute('aria-busy')).toBe('true');
  });

  it('shows that an edit is still waiting for the computer', async () => {
    await render();
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await expand(1);
    await press(button('Pin ·'));
    expect(button('Add PR Link')!.getAttribute('aria-busy')).toBe('true');
    answer.resolve([link(1, { pinned: true }), link(2)]);
    await settle();
    expect(button('Add PR Link')!.hasAttribute('aria-busy')).toBe(false);
  });

  it('ignores a status read that began before the edit was accepted', async () => {
    await render();
    const slow = deferred<ThreadPrEntry[]>();
    getThreadPrStatus.mockImplementationOnce(() => slow.promise);
    notifyPrRefsChanged('dev', 's1');
    await settle();
    await expand(1);
    await press(button('Remove PR'));
    getThreadPrStatus.mockImplementation(() => new Promise(() => {}));
    slow.resolve(asEntries([link(1), link(2)]));
    await settle(5_000);
    expect(shown()).toEqual(['#2']);
    expect(threadPrCache.entries.get(THREAD)!.entries.map((item) => item.ref.id)).toEqual(['r2']);
  });

  it('adds a pasted address, keeping it in the field when the computer cannot confirm it', async () => {
    await render();
    await press(button('Add PR Link'));
    await submit('not a link');
    expect(alert()).toBe('Enter a valid GitHub PR or GitLab MR URL');
    expect(edits()).toEqual([]);

    answerEdit = async () => {
      throw hostError('PRECONDITION_FAILED');
    };
    await submit('https://github.com/Acme/App/pull/7/files?diff=split');
    await settle();
    expect(alert()).toContain('Could not verify the PR');
    expect(container.querySelector<HTMLInputElement>('form input')!.value).toContain('/pull/7');

    // Folding the section away and back keeps what was typed.
    const toggle = () => press(container.querySelector<HTMLElement>('.nara-rside-section-toggle')!);
    await toggle();
    expect(container.querySelector('form')).toBeNull();
    await toggle();
    expect(container.querySelector<HTMLInputElement>('form input')!.value).toContain('/pull/7');

    answerEdit = null;
    await submit('https://github.com/Acme/App/pull/7');
    await settle();
    expect(container.querySelector('form')).toBeNull();
    expect(shown().sort()).toEqual(['#1', '#2', '#7']);
    expect(edits()).toEqual([
      { action: 'add', url: 'https://github.com/acme/app/pull/7' },
      { action: 'add', url: 'https://github.com/acme/app/pull/7' },
    ]);
  });

  it('leaves the section folded when an addition finishes behind it', async () => {
    await render();
    await press(button('Add PR Link'));
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await submit('https://github.com/acme/app/pull/7');
    await press(container.querySelector<HTMLElement>('.nara-rside-section-toggle')!);
    held = [link(7), ...held];
    answer.resolve(held);
    await settle(1_000);
    expect(container.querySelector('.nara-pr-list')).toBeNull();
    await press(container.querySelector<HTMLElement>('.nara-rside-section-toggle')!);
    expect(shown()).toContain('#7');
    expect(container.querySelector('form')).toBeNull();
  });

  it('keeps a refusal that came while the computer was away', async () => {
    await render();
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await expand(1);
    await press(button('Remove PR'));
    await render(false);
    answer.reject(linkError('NOT_CONNECTED'));
    await settle();
    act(() => root.render(null));
    await render();
    expect(alert()).toBe('Could not update PR links');
  });

  it('finishes an addition whose answer was lost once the link is seen', async () => {
    await render();
    await press(button('Add PR Link'));
    answerEdit = async () => {
      held = [link(7), ...held];
      throw linkError('INVOKE_TIMEOUT');
    };
    await submit(' https://github.com/acme/app/pull/7');
    await settle(5_000);
    expect(container.querySelector('form')).toBeNull();
    expect(alert()).toBeUndefined();
    expect(shown()).toContain('#7');
    expect(edits()).toHaveLength(1);
  });

  it('keeps the refusal of an address the computer only half knows', async () => {
    held = [link(1), link(2), link(7, { associationSource: 'legacy' })];
    getThreadPrStatus.mockImplementation(async () => asEntries([link(1), link(2)]));
    await render();
    await press(button('Add PR Link'));
    answerEdit = async () => {
      throw hostError('PRECONDITION_FAILED');
    };
    await submit('https://github.com/acme/app/pull/7');
    await settle(5_000);
    expect(alert()).toContain('Could not verify the PR');
    expect(container.querySelector('form')).not.toBeNull();
  });

  it('restores a removed link when its address is added again', async () => {
    held = [link(1), link(2, { removedAt: 9 })];
    await render();
    await press(button('Add PR Link'));
    await submit('https://github.com/acme/app/pull/2');
    await settle();
    expect(edits()).toEqual([{ action: 'restore', id: 'r2' }]);
    expect(shown()).toEqual(['#1', '#2']);
  });

  it('shows pinned links first and explains the limit of three without asking', async () => {
    held = [link(1), link(2), link(3), link(4)];
    await render();
    for (const prNumber of [2, 3, 4]) {
      await expand(prNumber);
      await press(button('Pin ·'));
      await settle();
      await expand(prNumber);
      await settle(500);
    }
    expect(shown()).toEqual(['#2', '#3', '#4', '#1']);
    await expand(1);
    await press(button('Pin ·'));
    expect(alert()).toBe('Pin up to 3 PRs');
    expect(edits()).toHaveLength(3);
  });

  it('stays read-only on a computer too old to manage links, until it is updated', async () => {
    manageThreadPrLinks.mockRejectedValue(
      linkError('CHANNEL_NOT_ALLOWED', "channel 'git-context:pr-refs:manage' not allowed remotely"),
    );
    await render();
    expect(shown()).toEqual(['#1', '#2']);
    await expand(1);
    expect(button('Add PR Link')).toBeUndefined();
    expect(button('Remove PR')).toBeUndefined();
    notifyPrRefsChanged('dev', 's1');
    await settle();
    expect(manageThreadPrLinks).toHaveBeenCalledTimes(1);

    manageThreadPrLinks.mockResolvedValue([link(1), link(2)]);
    await act(async () => {
      for (const listener of runtimeListeners) {
        listener({
          type: 'link-accept',
          data: { deviceId: 'dev', appVersion: '9.9.9', allowlistHash: 'new', capabilities: [] },
        });
      }
    });
    await settle();
    expect(button('Add PR Link')).toBeDefined();
  });

  it('drops the controls of every task on a computer that stopped managing links', async () => {
    threadPrCache.links.set(THREAD, held);
    manageThreadPrLinks.mockRejectedValue(
      linkError('CHANNEL_NOT_ALLOWED', "channel 'git-context:pr-refs:manage' not allowed remotely"),
    );
    await render();
    expect(button('Add PR Link')).toBeUndefined();
    threadPrCache.links.set(THREAD, held);
    act(() => root.render(null));
    await render();
    expect(manageThreadPrLinks).toHaveBeenCalledTimes(1);
    expect(button('Add PR Link')).toBeUndefined();
  });

  it('tries a failed first read again a few times, then leaves it', async () => {
    manageThreadPrLinks.mockRejectedValueOnce(linkError('INVOKE_TIMEOUT'));
    await render();
    expect(button('Add PR Link')).toBeUndefined();
    await settle(5_000);
    expect(button('Add PR Link')).toBeDefined();

    manageThreadPrLinks.mockClear().mockRejectedValue(linkError('INVOKE_TIMEOUT'));
    notifyPrRefsChanged('dev', 's1');
    await settle(10 * 60_000);
    expect(manageThreadPrLinks).toHaveBeenCalledTimes(4);
  });

  it('takes a restored link away again when the computer refuses', async () => {
    held = [link(1), link(2, { removedAt: 9 })];
    await render();
    await press([...container.querySelectorAll<HTMLButtonElement>('.nara-pr-fold')].at(-1));
    answerEdit = async () => {
      throw hostError('NOT_FOUND');
    };
    await press(button('Restore PR'));
    await settle(5_000);
    expect(shown()).toEqual(['#1']);
    expect(alert()).toBe('Could not update PR links');
    expect(button('Restore PR')).toBeDefined();
  });

  it('moves a link at once, under the reader and past links pinned alike only', async () => {
    held = [link(1, { pinned: true }), link(2), link(3), link(4)];
    await render();
    await expand(2);
    expect(button('Move up')!.getAttribute('aria-disabled')).toBe('true');
    await press(button('Move up'));
    expect(edits()).toEqual([]);
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await press(button('Move down'));
    expect(shown()).toEqual(['#1', '#3', '#2', '#4']);
    await settle();
    expect(edits()).toEqual([{ action: 'reorder', ids: ['r3', 'r2', 'r4'] }]);
    held = held.map((item) => ({ ...item, priority: rank(['r3', 'r2', 'r4'], item) }));
    await act(async () => answer.resolve(held));
    await settle(1_000);
    expect(shown()).toEqual(['#1', '#3', '#2', '#4']);
    await expand(2);
    await settle(1_000);
    expect(shown()).toEqual(['#1', '#3', '#2', '#4']);
  });

  it('applies a move to the order the computer has by then, links added elsewhere included', async () => {
    held = [link(1), link(2), link(3), link(4)];
    await render();
    await expand(4);
    held = [...held.map((item) => ({ ...item, priority: rank(['r3', 'r2', 'r1', 'r4'], item) })), link(5, { priority: 9 })];
    await press(button('Move up'));
    await settle();
    // On screen it went past #3, which is first by now.
    expect(edits()).toEqual([{ action: 'reorder', ids: ['r5', 'r4', 'r3', 'r2', 'r1'] }]);
    expect(shown()).toEqual(['#5', '#4', '#3', '#2', '#1']);
  });

  it('does not send a move past a link that is gone, and shows what is there', async () => {
    held = [link(1), link(2), link(3)];
    await render();
    await expand(3);
    held = [link(1), link(2, { removedAt: 9 }), link(3)];
    getThreadPrStatus.mockImplementation(async () => asEntries(active()));
    await press(button('Move up'));
    await settle(5_000);
    expect(edits()).toEqual([]);
    expect(alert()).toBe('The order was not saved. Try again.');
    expect(shown()).toEqual(['#1', '#3']);
  });

  it('does not take a move for made because the other link was pinned meanwhile', async () => {
    held = [link(1), link(2), link(3)].map((item) => ({ ...item, priority: rank(['r1', 'r2', 'r3'], item) }));
    await render();
    await expand(1);
    held = held.map((item) => (item.id === 'r2' ? { ...item, pinned: true, priority: 9 } : item));
    await press(button('Move down'));
    await settle(5_000);
    expect(edits()).toEqual([]);
    expect(alert()).toBe('The order was not saved. Try again.');
  });

  it('puts a moved link back when the computer refuses', async () => {
    await render();
    await expand(2);
    answerEdit = async () => {
      throw hostError('INVALID_PARAMS');
    };
    await press(button('Move up'));
    await settle(5_000);
    expect(shown()).toEqual(['#1', '#2']);
    expect(alert()).toBe('The order was not saved. Try again.');
    expect(edits()).toHaveLength(1);
  });

  it('takes a move whose answer was lost as made once the order shows it', async () => {
    await render();
    await expand(2);
    answerEdit = async (request) => {
      if (request.action === 'reorder') held = held.map((item) => ({ ...item, priority: rank(request.ids, item) }));
      throw linkError('TIMEOUT');
    };
    await press(button('Move up'));
    await settle(5_000);
    expect(shown()).toEqual(['#2', '#1']);
    expect(alert()).toBeUndefined();
  });

  it('does not take another order set meanwhile for the move', async () => {
    held = [link(1), link(2), link(3)].map((item) => ({ ...item, priority: rank(['r1', 'r2', 'r3'], item) }));
    await render();
    await expand(1);
    answerEdit = async () => {
      held = held.map((item) => ({ ...item, priority: rank(['r2', 'r3', 'r1'], item) }));
      throw linkError('TIMEOUT');
    };
    await press(button('Move down'));
    await settle(5_000);
    expect(shown()).toEqual(['#2', '#3', '#1']);
    expect(alert()).toBe('The order was not saved. Try again.');
  });

  it('does not send a move once the account changed', async () => {
    await render();
    await expand(2);
    const list = deferred<SessionPrRef[]>();
    manageThreadPrLinks.mockImplementationOnce(() => list.promise);
    await press(button('Move up'));
    await act(async () => clearThreadPrStatusCache());
    await act(async () => list.resolve(held));
    await settle();
    expect(edits()).toEqual([]);
  });

  it('shows an order set elsewhere, even when the notice of it never arrived', async () => {
    held = [link(1), link(2), link(3)];
    await render();
    held = held.map((item) => ({ ...item, priority: rank(['r3', 'r1', 'r2'], item) }));
    await settle(10 * 60_000);
    expect(shown()).toEqual(['#3', '#1', '#2']);
  });

  it('keeps unconfirmed links apart until one is taken over', async () => {
    held = [link(1), link(7, { associationSource: 'legacy' })];
    await render();
    const toggle = () =>
      [...container.querySelectorAll<HTMLButtonElement>('.nara-pr-fold')].find((item) =>
        item.textContent?.startsWith('Unconfirmed references: 1'),
      );
    expect(shown()).toEqual(['#1']);
    await press(toggle());
    answerEdit = async () => {
      throw hostError('PRECONDITION_FAILED');
    };
    await press(button('Restore PR'));
    await settle(5_000);
    expect(alert()).toBe('Could not verify the PR; check GitHub or GitLab sign-in and access');
    expect(shown()).toEqual(['#1']);
    answerEdit = null;
    await press(button('Restore PR'));
    await settle();
    expect(edits().at(-1)).toEqual({ action: 'restore', id: 'r7' });
    expect(shown()).toEqual(['#1', '#7']);
    expect(toggle()).toBeUndefined();
  });

  it('does not list links the computer never confirmed', async () => {
    held = [link(1), link(2), link(3, { associationSource: 'legacy' })];
    getThreadPrStatus.mockImplementation(async () => asEntries([link(1), link(2)]));
    await render();
    await expand(1);
    getThreadPrStatus.mockImplementation(() => new Promise(() => {}));
    await press(button('Remove PR'));
    await settle();
    expect(shown()).toEqual(['#2']);
  });

  it('offers no controls and asks nothing where links may not be managed', async () => {
    await render(false);
    await expand(1);
    expect(shown()).toEqual(['#1', '#2']);
    expect(button('Add PR Link')).toBeUndefined();
    expect(button('Pin ·')).toBeUndefined();
    expect(manageThreadPrLinks).not.toHaveBeenCalled();
  });

  it('drops the answer to an edit made before the account changed', async () => {
    await render();
    const answer = deferred<SessionPrRef[]>();
    answerEdit = () => answer.promise;
    await expand(1);
    await press(button('Remove PR'));
    await act(async () => clearThreadPrStatusCache());
    answer.resolve([link(1, { removedAt: 9 }), link(2)]);
    await settle();
    expect(threadPrCache.links.has(THREAD)).toBe(false);
    expect(threadPrCache.entries.has(THREAD)).toBe(false);
  });

  it('waits for the page to be seen before reading the links again', async () => {
    await render();
    const before = lists();
    const old = deferred<SessionPrRef[]>();
    const setHidden = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    manageThreadPrLinks.mockReturnValueOnce(old.promise);
    notifyPrRefsChanged('dev', 's1');
    setHidden(true);
    notifyPrRefsChanged('dev', 's1');
    old.resolve([link(1)]);
    await settle();
    expect(lists()).toBe(before + 1);
    expect(threadPrCache.links.get(THREAD)).toHaveLength(2);
    setHidden(false);
    await settle();
    expect(lists()).toBe(before + 2);
  });
});

describe('manageThreadPrLinks', () => {
  const call = (reply: unknown) => {
    const invoke = vi.fn(async (..._args: unknown[]) => reply);
    const host = {
      controller: { invoke },
      runOrProxy: (_method: string, _args: unknown[], local: () => unknown) => local(),
    } as unknown as EndpointHost;
    const send = createEndpointInvoker(
      'manageThreadPrLinks',
      HOST_ENDPOINTS.manageThreadPrLinks as never,
      { runnerInvoke: 5_000 } as unknown as EndpointTimeoutTable,
    ) as (host: EndpointHost, ...args: unknown[]) => Promise<unknown>;
    return { invoke, result: send(host, THREAD, { action: 'pin', id: 'r1' }) };
  };

  it('names the task in the request and keeps only usable links from the answer', async () => {
    const { invoke, result } = call([link(1), { id: 'broken' }, { ...link(2), id: undefined }, null]);
    expect(await result).toEqual([link(1)]);
    expect(invoke.mock.calls[0]!.slice(0, 3)).toEqual([
      'dev',
      'git-context:pr-refs:manage',
      [{ sessionId: 's1', action: 'pin', id: 'r1' }],
    ]);
  });

  it('does not take an unexpected answer for an empty list', async () => {
    await expect(call(null).result).rejects.toThrow();
  });
});
