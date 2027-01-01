// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccountCaches } from '../accountCacheReset';
import { buddyReadReports } from '../buddyReadReports';
import { I18nProvider } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { BuddyProfile, RawMessage, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 200;
const VIEW = 600;
const T0 = 1_000_000_000_000;

const CLARA = {
  id: 'dev-1::clara',
  sessionId: 'clara',
  executorId: 'dev-1',
  executorName: 'siena',
  executorOnline: true,
  title: 'Clara',
  preview: null,
  workingDir: null,
  projectDir: null,
  projectName: null,
  agentKind: 'claude-code',
  model: 'claude-opus-5-5',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  createdAt: 1,
  updatedAt: 2,
  companionId: 'clara',
  companionRole: 'canonical',
  isBuddyThread: true,
} as UnifiedThread;

const row = (id: string, role: string, content: string, at: number, agentMeta?: Record<string, unknown>): RawMessage => ({
  id,
  clientId: id,
  role,
  content,
  createdAt: T0 + at,
  ...(agentMeta ? { agentMeta } : {}),
});
const chat = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => [
    row(`u${from + i}`, 'user', `Ask ${from + i}`, (from + i) * 1000 - 500),
    row(`r${from + i}`, 'assistant', `Reply ${from + i}`, (from + i) * 1000),
  ]).flat();
const silent = (id: number, turnSilenced = true) => [
  row(`l${id}`, 'user', `Letter ${id}`, id * 1000 - 500, {
    origin: { kind: 'session', senderSessionId: 's-task', senderSessionTitle: 'Invoices' },
    ...(turnSilenced ? { turnSilenced: true } : {}),
  }),
  row(`s${id}`, 'assistant', `Noted ${id}`, id * 1000, { turnCompleted: true }),
];

let root: Root;
let container: HTMLDivElement;
let report: ReturnType<typeof vi.spyOn>;
const scroller = () => container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
const rowsOf = (el: Element) => [...el.querySelectorAll<HTMLElement>('[data-transcript-key]')];
const head = () => container.querySelector<HTMLButtonElement>('.nara-relay-fold-head');
const message = (id: string) => container.querySelector<HTMLElement>(`[data-message-client-id="${id}"]`);
const isShown = (id: string) => Boolean(message(id) && !message(id)!.closest('.nara-fold-section[data-open="false"]'));

async function render({ readAt, ...props }: Partial<ComponentProps<typeof ThreadView>> & { readAt?: number }) {
  const buddy = {
    id: 'dev-1::clara',
    botId: 'clara',
    executorId: 'dev-1',
    name: 'Clara',
    canonicalThreadId: CLARA.id,
    canonicalSessionId: 'clara',
    sessionIds: ['clara'],
    ...(readAt === undefined
      ? {}
      : { readMarks: [{ executorId: 'dev-1', botId: 'clara', threadId: CLARA.id, lastReadAt: readAt }] }),
  } as unknown as BuddyProfile;
  await act(async () => {
    root.render(
      <I18nProvider initialLocale="en">
        <BuddyLookupContext.Provider value={[buddy]}>
          <ThreadView
            activeThread={CLARA}
            featureTabs={[]}
            activeTabId="chat"
            messages={[]}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inTurn={false}
            loadingMessages={false}
            historyFresh
            canLoadOlderRemote
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onAbort={async () => undefined}
            {...props}
          />
        </BuddyLookupContext.Provider>
      </I18nProvider>,
    );
  });
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('nara-thread-scroll') ? VIEW : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('nara-thread-scroll') ? rowsOf(this).length * ROW : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const el = this.closest<HTMLElement>('.nara-thread-scroll');
    if (!el) return new DOMRect(0, 0, 0, 0);
    if (el === this) return new DOMRect(0, 0, 800, VIEW);
    const index = rowsOf(el).indexOf(this);
    return index < 0 ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, index * ROW - el.scrollTop, 800, ROW);
  });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView ??= () => undefined;
  report = vi.spyOn(buddyReadReports, 'report').mockImplementation(() => undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState(null, '', '/');
  clearAccountCaches();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('silent turns in the main chat of a buddy', () => {
  it('folds them into one line that opens and closes', async () => {
    await render({ messages: [...chat(1, 2), ...silent(3), ...silent(4), ...chat(5, 5)] });
    expect(head()?.textContent).toBe('Handled 2 background exchangesNoted 4');
    expect(isShown('s3')).toBe(false);
    await act(async () => head()!.click());
    expect(isShown('s3')).toBe(true);
    expect(isShown('s4')).toBe(true);
  });

  it('leaves topics, earlier chats and ordinary tasks as they are', async () => {
    const messages = [...silent(3), ...chat(5, 5)];
    for (const patch of [{ companionRole: 'thread' }, { companionRole: 'history' }, { companionId: null, companionRole: null, isBuddyThread: false }]) {
      await render({ activeThread: { ...CLARA, ...patch } as UnifiedThread, messages });
      expect(head()?.textContent ?? '').not.toContain('background');
    }
  });

  it('starts at the fold that holds the first unread reply', async () => {
    await render({ messages: [...chat(1, 6), ...silent(7), ...chat(8, 16)], readAt: T0 + 6000 });
    expect(head()!.getBoundingClientRect().top).toBe(64);
  });

  it('counts a silent reply at the end as read from its line', async () => {
    await render({ messages: [...chat(1, 2), ...silent(3)], readAt: T0 + 3000 - 1 });
    await wait(1_500);
    await act(async () => {
      scroller().scrollTop = scroller().scrollHeight;
      scroller().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await wait(1_500);
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ botId: 'clara' }), T0 + 3000);
  });

  it('opens for a message link', async () => {
    window.history.replaceState(null, '', '/buddies/dev-1/clara/threads/dev-1/clara#msg=s3');
    await render({ messages: [...chat(1, 2), ...silent(3), ...chat(5, 9)] });
    await wait(500);
    expect(isShown('s3')).toBe(true);
  });

  it('folds a turn read to its end and not one the reader scrolled up from', async () => {
    const before = chat(1, 8);
    await render({ messages: [...before, ...silent(9, false)], inTurn: true });
    expect(isShown('s9')).toBe(true);
    await act(async () => {
      scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
      scroller().scrollTop -= 800;
      scroller().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await render({ messages: [...before, ...silent(9)] });
    await wait(1_000);
    expect(isShown('s9')).toBe(true);
    await render({ messages: [...before, ...silent(9), ...silent(10, false), ...silent(11, false)] });
    await wait(1_000);
    expect(isShown('s9')).toBe(true);
    await render({ messages: [...before, ...silent(9)] });
    await act(async () => {
      scroller().scrollTop = scroller().scrollHeight;
      scroller().dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await wait(1_000);
    expect(isShown('s9')).toBe(false);
    expect(head()?.textContent).toContain('Handled 1 background exchange');
    await render({ messages: before });
    await render({ messages: [...before, ...silent(9)] });
    expect(isShown('s9')).toBe(false);
  });
});
