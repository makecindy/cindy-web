// @vitest-environment jsdom
import { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_GROUP_CHAT_PRIMITIVE,
  BOT_GROUP_REMOTE_COLLECTION_ID,
  type BotGroupMessageView,
  type BotGroupRemoteChatData,
} from '@cindy/maker-shared/botGroupChat';
import { api } from '../../api';
import { DEMO_TRIP_GROUP_ID, createDemoBotGroups } from '../../dev/demoBotGroups';
import { I18nProvider } from '../../i18n';
import {
  botGroupReadStore,
  botGroupResourceRef,
  buildBotGroupClientDescriptor,
  buildUnifiedBotGroups,
  parseBotGroupChatData,
  writeCachedBotGroupDetail,
} from '../../net/botGroups';
import { groupConversationId, putOutboxEntry } from '../../outbox';
import { invalidateAllAccountStores } from '../../scopedStorage';
import type { RunnerDevice } from '../../types';
import { BotGroupChatView } from './BotGroupChatView';

const ROW = 100;
const DIVIDER = 40;
const VIEW = 400;
const CONTEXT = 48;
const RUNNER: RunnerDevice = {
  deviceId: 'runner-studio',
  name: 'Mac Studio',
  platform: 'darwin',
  online: true,
  remoteControlEnabled: true,
  linked: true,
  rttMs: 18,
};

function message(sequence: number, patch: Partial<BotGroupMessageView> = {}): BotGroupMessageView {
  return {
    id: `m${sequence}`,
    sequence,
    serverSequence: String(sequence),
    kind: 'message',
    authorKind: 'bot',
    authorBotId: 'bot-clara',
    authorName: 'Clara',
    content: `Message ${sequence}`,
    mentions: { all: false, botIds: [] },
    noticeCode: null,
    planId: null,
    files: [],
    attachments: [],
    createdAt: 1_000_000 + sequence,
    ...patch,
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => message(from + index));

const base = (() => {
  const demo = createDemoBotGroups('default', () => undefined);
  const resource = demo.handleGet('runner-studio', {
    client: buildBotGroupClientDescriptor('en'),
    ref: botGroupResourceRef(DEMO_TRIP_GROUP_ID),
  })!;
  return parseBotGroupChatData(resource.blocks![0]!.data)!;
})();

function group(patch: Partial<BotGroupRemoteChatData>): BotGroupRemoteChatData {
  return { ...base, id: 'g1', lastReplyAt: 1, latestFailureAt: undefined, ...patch };
}

const local = (messages: BotGroupMessageView[]): Partial<BotGroupRemoteChatData> => ({
  serverBacked: false,
  supportsReadReceipts: false,
  supportsLocalReadSync: true,
  readSequence: undefined,
  serverUnread: undefined,
  messages: messages.map(({ serverSequence: _dropped, ...rest }) => rest),
});

describe('opening a group with unread messages', () => {
  let container: HTMLDivElement;
  let root: Root;
  let served: Record<string, BotGroupRemoteChatData>;
  let hostReadAt: number | undefined;
  let heldGet: Promise<void> | null;
  let hidden: boolean;
  let resizers: Map<Element, () => void>;
  let extraAbove: number;
  let extraTail: number;
  /** Like in a browser, a clamped offset stays clamped once the content grows back. */
  let clampsStick: boolean;
  let view: number;
  let listeners: Set<Parameters<typeof api.subscribeEvents>[0]>;
  let reads: Record<string, unknown>[];
  let origScrollTo: PropertyDescriptor | undefined;
  let origScrollIntoView: PropertyDescriptor | undefined;

  const scroller = () => container.querySelector<HTMLElement>('.nara-bg-scroll')!;
  const divider = () => container.querySelector('.nara-bg-unread-divider');
  const afterDivider = () =>
    (divider()?.nextElementSibling as HTMLElement | null)?.dataset.botGroupMsgId;
  const jumpPill = () => container.querySelector<HTMLButtonElement>('.nara-bg-jump-pill');

  const blocks = () =>
    [...container.querySelectorAll<HTMLElement>('.nara-bg-column > *')].filter(
      (el) => el.classList.contains('nara-bg-unread-divider') || el.dataset.botGroupMsgId,
    );
  const heightOf = (el: HTMLElement, last?: HTMLElement) =>
    (el.classList.contains('nara-bg-unread-divider') ? DIVIDER : ROW) +
    (el === last ? extraTail : 0);
  const contentHeight = (list = blocks()) => {
    const last = list.at(-1);
    return extraAbove + list.reduce((total, el) => total + heightOf(el, last), 0);
  };
  const topOf = (target: Element, list = blocks()) => {
    const last = list.at(-1);
    let top = extraAbove;
    for (const el of list) {
      if (el === target) return top;
      top += heightOf(el, last);
    }
    return top;
  };
  const maxTop = (list?: HTMLElement[]) => Math.max(0, contentHeight(list) - view);

  const settle = async (ms = 500) => {
    for (let passed = 0; passed < ms; passed += 50) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }
  };
  const resize = () =>
    act(() => {
      for (const [el, run] of resizers) if (el.matches('.nara-bg-column')) run();
    });
  const scrollBy = (top: number) =>
    act(() => {
      scroller().scrollTop = top;
      vi.advanceTimersByTime(16);
    });
  const render = (groupId = 'g1', props: { allowMarkRead?: boolean; listReadAt?: number; scope?: string } = {}) =>
    act(() => {
      const [unified] =
        props.listReadAt === undefined
          ? [null]
          : buildUnifiedBotGroups(
              [
                {
                  deviceId: 'runner-studio',
                  deviceName: 'Mac Studio',
                  item: {
                    ref: botGroupResourceRef(groupId),
                    display: { title: 'g', lastReadAt: props.listReadAt },
                    links: [],
                    revision: 'r',
                  },
                  fetchedAt: 1,
                },
              ],
              [RUNNER],
            );
      root.render(
        <I18nProvider>
          <BotGroupChatView
            authenticated
            accountScope={props.scope ?? 'unread-scope'}
            groupId={groupId}
            unifiedGroup={unified ?? null}
            buddies={[]}
            runners={[RUNNER]}
            sendMode="enter"
            isMobile={false}
            allowMarkRead={props.allowMarkRead}
          />
        </I18nProvider>,
      );
    });
  const refresh = async () => {
    act(() => {
      for (const listener of listeners) {
        listener({
          type: 'remote-resources-changed',
          data: { deviceId: 'runner-studio', collectionId: BOT_GROUP_REMOTE_COLLECTION_ID },
        } as Parameters<typeof listener>[0]);
      }
    });
    await settle(200);
  };
  const send = async (text: string) => {
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.nara-bg-textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        text,
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(20);
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    await settle();
  };
  const setHidden = (next: boolean) =>
    act(() => {
      hidden = next;
      document.dispatchEvent(new Event('visibilitychange'));
    });

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    localStorage.clear();
    invalidateAllAccountStores();
    origScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo');
    origScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    served = {};
    hostReadAt = undefined;
    heldGet = null;
    hidden = false;
    extraAbove = 0;
    extraTail = 0;
    clampsStick = false;
    view = VIEW;
    reads = [];
    resizers = new Map();
    listeners = new Set();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe(el: Element) {
          resizers.set(el, this.run);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
      hidden ? 'hidden' : 'visible',
    );
    const tops = new WeakMap<Element, number>();
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      const top = Math.min(tops.get(this) ?? 0, this.matches('.nara-bg-scroll') ? maxTop() : 0);
      if (clampsStick) tops.set(this, top);
      return top;
    });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
      this: Element,
      top: number,
    ) {
      const next = Math.max(0, Math.min(top, maxTop()));
      if (next === this.scrollTop) return;
      tops.set(this, next);
      setTimeout(() => this.dispatchEvent(new Event('scroll')), 16);
    });
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.matches('.nara-bg-scroll') ? Math.max(view, contentHeight()) : 0;
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.matches('.nara-bg-scroll') ? view : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const list = blocks();
      const isBlock = list.includes(this as HTMLElement);
      const isColumn = this.classList.contains('nara-bg-column');
      const isScroll = this.classList.contains('nara-bg-scroll');
      const height = isColumn
        ? contentHeight(list)
        : isScroll
          ? view
          : isBlock
            ? heightOf(this as HTMLElement, list.at(-1))
            : 0;
      const top = isBlock ? topOf(this, list) - scroller().scrollTop : 0;
      const bottom = isBlock ? top + height : isScroll ? view : top + height;
      return { top, bottom, height } as DOMRect;
    });
    Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
      this.scrollTop = (options as ScrollToOptions).top ?? 0;
    } as typeof Element.prototype.scrollTo;
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(api, 'retainBotGroupView').mockReturnValue(() => undefined);
    vi.spyOn(api, 'fetchRemoteMedia').mockRejectedValue(new Error('offline-test'));
    vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    });
    vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (_deviceId, req) => {
      const data = served[req.ref.id]!;
      if (heldGet) await heldGet;
      return {
        ref: req.ref,
        revision: '1',
        display: { title: data.name, ...(hostReadAt === undefined ? {} : { lastReadAt: hostReadAt }) },
        blocks: [{ id: 'chat', primitive: BOT_GROUP_CHAT_PRIMITIVE, fallbackMarkdown: '', data }],
      } as unknown as Awaited<ReturnType<typeof api.remoteResourceGet>>;
    });
    vi.spyOn(api, 'remoteResourceInvoke').mockImplementation(async (_deviceId, req) => {
      if (req.actionId === 'read') reads.push(req.input as Record<string, unknown>);
      return { effects: [] };
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (origScrollTo) Object.defineProperty(Element.prototype, 'scrollTo', origScrollTo);
    else delete (Element.prototype as Partial<Element>).scrollTo;
    if (origScrollIntoView) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', origScrollIntoView);
    } else {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
    invalidateAllAccountStores();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const unreadGroup = (patch: Partial<BotGroupRemoteChatData> = {}) =>
    group({
      messages: range(1, 30),
      readSequence: '10',
      serverUnread: { count: 20, mentioned: false },
      hasMoreBefore: false,
      ...patch,
    });

  it('lands on the first unread message and marks read only at the end', async () => {
    served.g1 = unreadGroup();
    render();
    await settle();
    expect(afterDivider()).toBe('m11');
    expect(scroller().scrollTop).toBe(10 * ROW - CONTEXT);
    expect(jumpPill()).not.toBeNull();
    await settle(2_000);
    expect(reads).toEqual([]);

    scrollBy(1_500);
    await settle();
    expect(reads).toEqual([]);
    scrollBy(maxTop());
    await settle();
    expect(reads).toEqual([{ messageId: 'm30' }]);
    expect(afterDivider()).toBe('m11');
  });

  it('opens at the end and marks read when nothing is unread', async () => {
    served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    render();
    await settle();
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(maxTop());
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('marks read without a scroll when every unread message fits on screen', async () => {
    served.g1 = unreadGroup({ readSequence: '28', serverUnread: { count: 2, mentioned: false } });
    render();
    await settle();
    expect(afterDivider()).toBe('m29');
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('waits until the end of the last unread message is really on screen', async () => {
    extraTail = 50;
    served.g1 = unreadGroup({ readSequence: '27', serverUnread: { count: 3, mentioned: false } });
    render();
    await settle(2_000);
    expect(afterDivider()).toBe('m28');
    expect(maxTop() - scroller().scrollTop).toBe(38);
    expect(reads).toEqual([]);
    scrollBy(maxTop());
    await settle();
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('lands on the oldest loaded message when the unread ones start before the page', async () => {
    served.g1 = unreadGroup({ messages: range(40, 70), readSequence: '10', hasMoreBefore: true });
    render();
    await settle();
    expect(afterDivider()).toBe('m40');
    expect(scroller().scrollTop).toBe(0);
    expect(reads).toEqual([]);
  });

  it('starts at the top without a divider when the whole group is unread', async () => {
    served.g1 = unreadGroup({ readSequence: '0' });
    render();
    await settle();
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(0);
    expect(reads).toEqual([]);
  });

  it('puts the divider after messages the reader sent from another device', async () => {
    const messages = range(1, 30);
    messages[10] = message(11, { authorKind: 'user', isSelf: true, authorBotId: 'human-self' });
    served.g1 = unreadGroup({ messages });
    render();
    await settle();
    expect(afterDivider()).toBe('m12');
  });

  it('uses the read time from the host for a local group', async () => {
    served.g1 = group({ ...local(range(1, 30)), hasMoreBefore: false });
    hostReadAt = 1_000_010;
    render('g1', { listReadAt: 1_000_003 });
    await settle();
    expect(afterDivider()).toBe('m11');
    expect(reads).toEqual([]);
    scrollBy(maxTop());
    await settle();
    expect(reads).toEqual([{ at: 1_000_030 }]);
  });

  it('falls back to the listed read time and trusts a newer local one', async () => {
    served.g1 = group({ ...local(range(1, 30)), hasMoreBefore: false });
    served.g2 = { ...served.g1, id: 'g2' };
    render('g1', { listReadAt: 1_000_010 });
    await settle();
    expect(afterDivider()).toBe('m11');
    botGroupReadStore.set('unread-scope', { g2: { lastReadAt: 1_000_020 } });
    render('g2', { listReadAt: 1_000_010 });
    await settle();
    expect(afterDivider()).toBe('m21');
  });

  it('opens a local group with an unknown read time at the end', async () => {
    served.g1 = group({ ...local(range(1, 30)), hasMoreBefore: false });
    hostReadAt = 0;
    render();
    await settle();
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(maxTop());
  });

  it('keeps the landing spot while late content grows, until the reader scrolls', async () => {
    served.g1 = unreadGroup();
    render();
    await settle();
    resize();
    extraAbove = 250;
    resize();
    expect(scroller().scrollTop).toBe(250 + 10 * ROW - CONTEXT);
    scrollBy(1_500);
    const readingRow = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m14"]')!;
    const readingTopBefore = readingRow.getBoundingClientRect().top;
    extraAbove = 300;
    resize();
    expect(scroller().scrollTop).toBe(1_550);
    expect(readingRow.getBoundingClientRect().top).toBe(readingTopBefore);
    expect(reads).toEqual([]);
  });

  it('moves from the cached end to the first unread message once the host answers', async () => {
    writeCachedBotGroupDetail(
      'unread-scope',
      unreadGroup({ messages: range(1, 12), readSequence: '12', serverUnread: { count: 0, mentioned: false } }),
    );
    served.g1 = unreadGroup({ readSequence: '12' });
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    expect(scroller().scrollTop).toBe(maxTop());
    expect(reads).toEqual([]);
    release();
    await settle();
    expect(afterDivider()).toBe('m13');
    expect(scroller().scrollTop).toBe(12 * ROW - CONTEXT);
    expect(reads).toEqual([]);
  });

  it('goes to the end when the cached unread messages were read elsewhere', async () => {
    writeCachedBotGroupDetail('unread-scope', unreadGroup());
    served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    expect(afterDivider()).toBe('m11');
    release();
    await settle();
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(maxTop());
  });

  it('continues after the cached messages the reader already went through', async () => {
    writeCachedBotGroupDetail('unread-scope', unreadGroup({ messages: range(1, 20) }));
    served.g1 = unreadGroup();
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    scrollBy(maxTop() - 20);
    release();
    await settle();
    expect(afterDivider()).toBe('m11');
    expect(scroller().scrollTop).toBe(20 * ROW + DIVIDER - CONTEXT);
    expect(reads).toEqual([]);
  });

  it('skips a join notice when continuing after the cached messages', async () => {
    writeCachedBotGroupDetail('unread-scope', unreadGroup({ messages: range(1, 20) }));
    const joined = message(21, {
      kind: 'notice',
      authorKind: 'system',
      noticeCode: 'member-joined',
      authorName: 'Dash',
    });
    served.g1 = unreadGroup({ messages: [...range(1, 20), joined, ...range(22, 30)] });
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    scrollBy(maxTop() - 20);
    release();
    await settle();
    expect(scroller().scrollTop).toBe(20 * ROW + DIVIDER - CONTEXT);
    expect(reads).toEqual([]);
  });

  it('does not move a reader who left the end of the cached messages', async () => {
    writeCachedBotGroupDetail('unread-scope', unreadGroup({ messages: range(1, 20) }));
    served.g1 = unreadGroup();
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    scrollBy(200);
    release();
    await settle();
    expect(scroller().scrollTop).toBe(200);
    expect(jumpPill()).not.toBeNull();
  });

  it('jumps to the latest message on request and marks read', async () => {
    served.g1 = unreadGroup();
    render();
    await settle();
    act(() => jumpPill()!.click());
    scrollBy(maxTop());
    await settle();
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('waits for a hidden tab or a covered view before marking read', async () => {
    served.g1 = unreadGroup({ readSequence: '28', serverUnread: { count: 2, mentioned: false } });
    setHidden(true);
    render('g1', { allowMarkRead: false });
    await settle();
    expect(reads).toEqual([]);
    setHidden(false);
    await settle();
    expect(reads).toEqual([]);
    render('g1', { allowMarkRead: true });
    await settle();
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('leaves the reader at the unread messages when more arrive', async () => {
    served.g1 = unreadGroup();
    render();
    await settle();
    served.g1 = unreadGroup({ messages: range(1, 31) });
    await refresh();
    await settle();
    expect(scroller().scrollTop).toBe(10 * ROW - CONTEXT);
    expect(reads).toEqual([]);
  });

  it('keeps the landing spot when older messages drop off a full page', async () => {
    served.g1 = unreadGroup({ hasMoreBefore: true });
    render();
    await settle();
    served.g1 = unreadGroup({ messages: range(5, 34), hasMoreBefore: true });
    await refresh();
    expect(afterDivider()).toBe('m11');
    expect(scroller().scrollTop).toBe(6 * ROW - CONTEXT);
    served.g1 = unreadGroup({ messages: range(15, 44), hasMoreBefore: true });
    await refresh();
    expect(afterDivider()).toBe('m15');
    expect(scroller().scrollTop).toBe(0);
    served.g1 = unreadGroup({ messages: range(61, 90), hasMoreBefore: true });
    await refresh();
    expect(afterDivider()).toBe('m61');
    expect(scroller().scrollTop).toBe(0);
    expect(reads).toEqual([]);
  });

  it('does not bring the divider back after sending before the host answers', async () => {
    const detail = group({ ...local(range(1, 30)), hasMoreBefore: false });
    writeCachedBotGroupDetail('unread-scope', detail);
    served.g1 = detail;
    hostReadAt = 1_000_010;
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render('g1', { listReadAt: 1_000_010 });
    await settle();
    expect(afterDivider()).toBe('m11');
    await send('Yes please');
    expect(divider()).toBeNull();
    release();
    await settle();
    expect(divider()).toBeNull();
  });

  it('starts over when another account opens the same group', async () => {
    served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    render();
    await settle();
    expect(reads).toHaveLength(1);
    writeCachedBotGroupDetail('other-scope', served.g1);
    served.g1 = unreadGroup();
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    const getsBeforeSwitch = vi.mocked(api.remoteResourceGet).mock.calls.length;
    render('g1', { scope: 'other-scope' });
    await settle();
    expect(vi.mocked(api.remoteResourceGet).mock.calls.length - getsBeforeSwitch).toBe(1);
    expect(reads).toHaveLength(1);
    release();
    await settle();
    expect(afterDivider()).toBe('m11');
    expect(scroller().scrollTop).toBe(10 * ROW - CONTEXT);
    expect(reads).toHaveLength(1);
  });

  it('retries a failed load behind cached messages before marking read', async () => {
    const read = { readSequence: '30', serverUnread: { count: 0, mentioned: false } };
    writeCachedBotGroupDetail('unread-scope', unreadGroup(read));
    served.g1 = unreadGroup(read);
    const answer = vi.mocked(api.remoteResourceGet).getMockImplementation()!;
    vi.mocked(api.remoteResourceGet).mockRejectedValue(new Error('timed out'));
    render();
    await settle();
    expect(reads).toEqual([]);
    vi.mocked(api.remoteResourceGet).mockImplementation(answer);
    await settle(3_500);
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('handles each group on its own when switching', async () => {
    served.g1 = unreadGroup();
    served.g2 = unreadGroup({ id: 'g2', readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    render('g1');
    await settle();
    render('g2');
    await settle();
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(maxTop());
    render('g1');
    await settle();
    expect(afterDivider()).toBe('m11');
    expect(scroller().scrollTop).toBe(10 * ROW - CONTEXT);
    expect(reads).toEqual([{ messageId: 'm30' }]);
  });

  it('returns to the message that was being read, unless there is something unread', async () => {
    const read = (patch: Partial<BotGroupRemoteChatData> = {}) =>
      unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false }, ...patch });
    served.g1 = read();
    served.g2 = read({ id: 'g2' });
    render('g1');
    await settle();
    scrollBy(5 * ROW + 20);
    render('g2');
    await settle();
    expect(scroller().scrollTop).toBe(maxTop());
    extraAbove = 200;
    render('g1');
    await settle();
    expect(scroller().scrollTop).toBe(5 * ROW + 220);
    expect(jumpPill()).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    render('g1', { scope: 'someone-else' });
    await settle();
    expect(scroller().scrollTop).toBe(maxTop());
    render('g1');
    await settle();
    expect(scroller().scrollTop).toBe(5 * ROW + 220);

    render('g2');
    await settle();
    served.g1 = read({ messages: range(1, 33), serverUnread: { count: 3, mentioned: false } });
    render('g1');
    await settle();
    expect(afterDivider()).toBe('m31');
    expect(divider()!.getBoundingClientRect().top).toBeLessThan(view);

    act(() => jumpPill()?.click());
    await settle();
    render('g2');
    await settle();
    served.g1 = read({ messages: range(1, 33), readSequence: '33' });
    render('g1');
    await settle();
    expect(scroller().scrollTop).toBe(maxTop());
  });

  it('goes to the end and clears the divider after sending', async () => {
    served.g1 = unreadGroup();
    render();
    await settle();
    await send('Yes please');
    expect(container.textContent).toContain('Yes please');
    expect(divider()).toBeNull();
    expect(scroller().scrollTop).toBe(maxTop());
    expect(reads.at(-1)).toEqual({ messageId: 'm30' });
  });

  it('does not treat a column shrink clamp before host reply as a manual scroll', async () => {
    writeCachedBotGroupDetail(
      'unread-scope',
      unreadGroup({ messages: range(1, 12), readSequence: '12', serverUnread: { count: 0, mentioned: false } }),
    );
    served.g1 = unreadGroup({ readSequence: '12' });
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    extraAbove = 200;
    render();
    await settle();
    resize();
    expect(scroller().scrollTop).toBe(maxTop());

    extraAbove = 0;
    resize();
    act(() => {
      scroller().dispatchEvent(new Event('scroll'));
    });

    release();
    await settle();
    expect(afterDivider()).toBe('m13');
    expect(scroller().scrollTop).toBe(12 * ROW - CONTEXT);
    expect(reads).toEqual([]);
  });

  it('does not treat async smooth scroll animation frames as a manual scroll', async () => {
    const smoothSteps: Array<() => void> = [];
    Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
      const opts = typeof options === 'object' ? options : { top: options, behavior: 'auto' as const };
      const target = Math.max(0, Math.min(opts?.top ?? 0, maxTop()));
      if (opts?.behavior === 'smooth') {
        const start = this.scrollTop;
        const mid = Math.round((start + target) / 2);
        smoothSteps.push(() => {
          this.scrollTop = mid;
        });
        smoothSteps.push(() => {
          this.scrollTop = target;
        });
      } else {
        this.scrollTop = target;
      }
    } as typeof Element.prototype.scrollTo;

    served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    render();
    await settle();
    reads = [];

    extraTail = 200;
    served.g1 = unreadGroup({
      messages: range(1, 31),
      readSequence: '30',
      serverUnread: { count: 1, mentioned: false },
    });
    await refresh();
    expect(smoothSteps.length).toBeGreaterThanOrEqual(2);
    act(() => {
      smoothSteps.shift()!();
      vi.advanceTimersByTime(16);
    });
    expect(jumpPill()).toBeNull();
    while (smoothSteps.length > 0) {
      act(() => {
        smoothSteps.shift()!();
        vi.advanceTimersByTime(16);
      });
    }
    await settle();
    expect(jumpPill()).toBeNull();
    expect(reads.at(-1)).toEqual({ messageId: 'm31' });

    act(() => {
      root.unmount();
      root = createRoot(container);
    });
    invalidateAllAccountStores();
    reads = [];
    extraTail = 200;
    writeCachedBotGroupDetail(
      'unread-scope',
      unreadGroup({ messages: range(1, 12), readSequence: '12', serverUnread: { count: 0, mentioned: false } }),
    );
    served.g1 = unreadGroup({ readSequence: '12' });
    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    render();
    await settle();
    expect(scroller().scrollTop).toBe(maxTop());

    act(() => {
      putOutboxEntry('unread-scope', groupConversationId('g1'), {
        clientId: 'other-tab-send',
        state: 'waiting',
        createdAt: 1_000_050,
        text: 'queued from another tab',
        attachments: [],
        deviceId: 'runner-studio',
        reason: '',
        group: {
          mentions: { all: false, botIds: [] },
          trackedMentions: [],
          quote: null,
          afterSequence: 12,
          placedAfter: 12,
        },
      });
    });
    await settle(60);
    expect(smoothSteps.length).toBeGreaterThanOrEqual(2);
    while (smoothSteps.length > 0) {
      act(() => {
        smoothSteps.shift()!();
        vi.advanceTimersByTime(16);
      });
    }
    expect(jumpPill()).toBeNull();
    extraTail = 0;
    release();
    await settle();
    expect(afterDivider()).toBe('m13');
    expect(scroller().scrollTop).toBe(12 * ROW - CONTEXT);
    expect(reads).toEqual([]);

    act(() => jumpPill()!.click());
    expect(smoothSteps.length).toBeGreaterThanOrEqual(2);
    act(() => {
      smoothSteps.shift()!();
      vi.advanceTimersByTime(16);
    });
    expect(jumpPill()).toBeNull();
    scrollBy(Math.max(0, scroller().scrollTop - 300));
    expect(jumpPill()).not.toBeNull();
    expect(reads).toEqual([]);

    act(() => {
      root.unmount();
      root = createRoot(container);
    });
    invalidateAllAccountStores();
    reads = [];
    smoothSteps.length = 0;
    extraTail = 200;
    writeCachedBotGroupDetail(
      'unread-scope',
      unreadGroup({ messages: range(1, 12), readSequence: '12', serverUnread: { count: 0, mentioned: false } }),
    );
    served.g1 = unreadGroup({ readSequence: '12' });
    let releaseInterrupted = () => {};
    heldGet = new Promise((resolve) => (releaseInterrupted = resolve));
    render();
    await settle();

    act(() => {
      putOutboxEntry('unread-scope', groupConversationId('g1'), {
        clientId: 'other-tab-send-2',
        state: 'waiting',
        createdAt: 1_000_051,
        text: 'queued before interrupt',
        attachments: [],
        deviceId: 'runner-studio',
        reason: '',
        group: {
          mentions: { all: false, botIds: [] },
          trackedMentions: [],
          quote: null,
          afterSequence: 12,
          placedAfter: 12,
        },
      });
    });
    await settle(60);
    expect(smoothSteps.length).toBeGreaterThanOrEqual(2);
    act(() => {
      smoothSteps.shift()!();
      vi.advanceTimersByTime(16);
    });
    const interruptedTop = scroller().scrollTop;
    act(() => {
      scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
      vi.advanceTimersByTime(200);
    });
    expect(jumpPill()).not.toBeNull();
    extraTail = 0;
    releaseInterrupted();
    await settle();
    expect(scroller().scrollTop).toBe(interruptedTop);
    expect(reads).toEqual([]);
  });

  it('hides the previous group immediately on the first frame when switching groups', async () => {
    served.g1 = unreadGroup({ id: 'g1', name: 'Group One', messages: range(1, 5), readSequence: '5', serverUnread: { count: 0, mentioned: false } });
    served.g2 = unreadGroup({ id: 'g2', name: 'Group Two', messages: range(1, 5), readSequence: '5', serverUnread: { count: 0, mentioned: false } });
    const frames: Array<{ title: string | null | undefined; rows: number }> = [];
    const renderProfiled = (groupId: string) =>
      act(() => {
        root.render(
          <Profiler
            id="bot-group"
            onRender={() => {
              frames.push({
                title: container.querySelector('.nara-bg-header-title')?.textContent,
                rows: container.querySelectorAll('[data-bot-group-msg-id]').length,
              });
            }}
          >
            <I18nProvider>
              <BotGroupChatView
                authenticated
                accountScope="unread-scope"
                groupId={groupId}
                unifiedGroup={null}
                buddies={[]}
                runners={[RUNNER]}
                sendMode="enter"
                isMobile={false}
              />
            </I18nProvider>
          </Profiler>,
        );
      });

    renderProfiled('g1');
    await settle();
    expect(container.querySelector('.nara-bg-header-title')?.textContent).toBe('Group One');
    expect(container.querySelectorAll('[data-bot-group-msg-id]')).toHaveLength(5);

    let release = () => {};
    heldGet = new Promise((resolve) => (release = resolve));
    frames.length = 0;
    renderProfiled('g2');
    expect(frames[0]).toEqual({ title: 'g2', rows: 0 });
    expect(container.querySelector('.nara-bg-header-title')?.textContent).toBe('g2');
    expect(container.querySelectorAll('[data-bot-group-msg-id]')).toHaveLength(0);

    release();
    await settle();
    expect(container.querySelector('.nara-bg-header-title')?.textContent).toBe('Group Two');
    expect(container.querySelectorAll('[data-bot-group-msg-id]')).toHaveLength(5);
  });

  it('resets ResizeObserver height when switching accounts on the same group', async () => {
    served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
    render('g1', { scope: 'acct-a' });
    await settle();
    resize();
    expect(scroller().scrollTop).toBe(maxTop());

    served.g1 = unreadGroup({ messages: range(1, 10), readSequence: '10', serverUnread: { count: 0, mentioned: false } });
    render('g1', { scope: 'acct-b' });
    await settle();
    const scrollToSpy = vi.spyOn(Element.prototype, 'scrollTo');
    resize();
    expect(scrollToSpy).toHaveBeenCalledWith({ top: contentHeight(), behavior: 'auto' });
  });

  it('disengages immediately on a small upward scroll and keeps the reading anchor stable when content changes above', async () => {
    served.g1 = unreadGroup({
      messages: range(1, 20),
      readSequence: '20',
      serverUnread: { count: 0, mentioned: false },
    });
    render();
    await settle();
    resize();
    const bottomTop = maxTop();
    expect(scroller().scrollTop).toBe(bottomTop);

    // Small upward scroll (40px, still within NEAR_BOTTOM_PX=72) must detach immediately!
    scrollBy(bottomTop - 40);
    await settle(50);
    expect(jumpPill()).not.toBeNull();

    // New message / tail growth must NOT yank the reader back to the bottom.
    extraTail = 180;
    resize();
    await settle(50);
    expect(scroller().scrollTop).toBe(bottomTop - 40);
    expect(jumpPill()).not.toBeNull();

    // Content above the viewport growing by +120px must shift scrollTop by +120px to keep the visible row anchored.
    const visibleRow = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m17"]')!;
    const topBefore = visibleRow.getBoundingClientRect().top;
    extraAbove = 120;
    resize();
    await settle(50);
    expect(visibleRow.getBoundingClientRect().top).toBe(topBefore);
  });

  it('reports read when clicking jump-to-latest after tail shrink clamped scrollTop to max', async () => {
    served.g1 = unreadGroup({ messages: range(1, 20), readSequence: '10', serverUnread: { count: 10, mentioned: false } });
    extraTail = 300;
    render();
    await settle();
    resize();
    // Scroll down near the end (still detached, 80px above maxTop)
    scrollBy(maxTop() - 80);
    await settle(50);
    expect(reads).toEqual([]);
    expect(jumpPill()).not.toBeNull();

    // Tail shrinks by 300px -> browser clamps scrollTop to new maxTop, pill stays visible
    extraTail = 0;
    resize();
    await settle(50);
    expect(scroller().scrollTop).toBe(maxTop());
    expect(jumpPill()).not.toBeNull();

    // Clicking the jump pill at the already-clamped bottom must dismiss it and report read
    await act(async () => {
      jumpPill()!.click();
    });
    await settle(50);
    expect(jumpPill()).toBeNull();
    expect(reads).toEqual([{ messageId: 'm20' }]);
  });

  it('restores anchor when content above shrinks and the browser fires a clamped scroll event before ResizeObserver', async () => {
    served.g1 = unreadGroup({
      messages: range(1, 20),
      readSequence: '20',
      serverUnread: { count: 0, mentioned: false },
    });
    extraAbove = 240;
    render();
    await settle();
    resize();
    const bottomTop = maxTop();
    // Detach 40px above bottom
    scrollBy(bottomTop - 40);
    await settle(50);
    const visibleRow = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m18"]')!;
    const topBefore = visibleRow.getBoundingClientRect().top;

    // Content above collapses by 200px -> browser clamps scrollTop to new maxTop and fires scroll BEFORE resize()
    extraAbove = 40;
    act(() => {
      scroller().dispatchEvent(new Event('scroll'));
    });
    expect(scroller().scrollTop).toBe(bottomTop - 40 - 200);
    expect(visibleRow.getBoundingClientRect().top).toBe(topBefore);

    // ResizeObserver arriving afterwards must keep the restored position intact
    resize();
    await settle(50);
    expect(scroller().scrollTop).toBe(bottomTop - 40 - 200);
    expect(visibleRow.getBoundingClientRect().top).toBe(topBefore);
  });

  it('does not detach follow-bottom when releasing a text selection inside a collapsed expandable reply', async () => {
    served.g1 = unreadGroup({
      messages: range(1, 20),
      readSequence: '20',
      serverUnread: { count: 0, mentioned: false },
    });
    render();
    await settle();
    resize();
    expect(scroller().scrollTop).toBe(maxTop());

    // Simulate a collapsed expandable reply row inside the last message
    const lastRow = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m20"]')!;
    const replyRow = document.createElement('div');
    replyRow.className = 'nara-bg-thread-reply is-expandable';
    const toggleBtn = document.createElement('button');
    toggleBtn.setAttribute('aria-expanded', 'false');
    const bodySpan = document.createElement('span');
    bodySpan.textContent = 'Selectable reply snippet';
    replyRow.appendChild(toggleBtn);
    replyRow.appendChild(bodySpan);
    lastRow.appendChild(replyRow);

    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => ({ intersectsNode: (node: Node) => node === replyRow }),
    } as unknown as Selection);
    try {
      act(() => {
        bodySpan.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    } finally {
      getSelectionSpy.mockRestore();
      replyRow.remove();
    }

    // Must remain pinned at bottom and follow new tail growth
    extraTail = 160;
    resize();
    await settle(50);
    expect(scroller().scrollTop).toBe(maxTop());
    expect(jumpPill()).toBeNull();
  });

  it('does not swallow subsequent <0.5px scroll events after no-op scrollToBottom or rAF-expired programmatic scroll', async () => {
    served.g1 = unreadGroup({
      messages: range(1, 20),
      readSequence: '10',
      serverUnread: { count: 10, mentioned: false },
    });
    extraTail = 300;
    render();
    await settle();
    resize();

    // Detach near end, shrink tail so browser clamps scrollTop to new maxTop (and fires its clamp
    // scroll event, keeping pill visible), then click jump-to-latest so scrollToBottom runs with
    // `!moved` at the already-clamped bottom.
    scrollBy(maxTop() - 80);
    await settle(50);
    extraTail = 0;
    act(() => {
      scroller().dispatchEvent(new Event('scroll'));
    });
    resize();
    await settle(50);
    expect(jumpPill()).not.toBeNull();

    const clampedBottom = maxTop();
    await act(async () => {
      jumpPill()!.click();
    });
    expect(jumpPill()).toBeNull();

    // Immediately (same frame, before any rAF!) simulate 5px of new tail space and three 0.4px
    // upward trackpad ticks (total 1.2px > 1px, distanceFromBottom > 4px).
    // If no-op scrollToBottom had spuriously armed programmaticTargetTopRef, the first -0.4px tick
    // would be swallowed, leaving upwardTravelPx at 0.8px and failing to detach.
    extraTail = 5;
    const scrollEl = scroller();
    const topGetter = vi.spyOn(scrollEl, 'scrollTop', 'get');
    try {
      for (const nextTop of [clampedBottom - 0.4, clampedBottom - 0.8, clampedBottom - 1.2]) {
        topGetter.mockReturnValue(nextTop);
        act(() => {
          scrollEl.dispatchEvent(new Event('scroll'));
        });
      }
      expect(jumpPill()).not.toBeNull();
    } finally {
      topGetter.mockRestore();
    }

    // Also verify rAF expiration when a real programmatic scroll (placeAtUnread) emits no scroll event:
    // suppress scroll dispatch while opening g2, then advance one frame so the rAF guard expires.
    extraTail = 0;
    served.g2 = unreadGroup({
      id: 'g2',
      messages: range(1, 20),
      readSequence: '18',
      serverUnread: { count: 2, mentioned: false },
    });
    const origDispatch = EventTarget.prototype.dispatchEvent;
    let suppressScrollEvents = true;
    const dispatchSpy = vi
      .spyOn(EventTarget.prototype, 'dispatchEvent')
      .mockImplementation(function (this: EventTarget, event: Event) {
        if (suppressScrollEvents && event.type === 'scroll') return true;
        return origDispatch.call(this, event);
      });
    try {
      render('g2');
      await settle();
      suppressScrollEvents = false;
      // placeAtUnread moved scrollTop while scroll events were suppressed, and settle() ran rAF so
      // the programmatic guard expired. Three 0.4px upward ticks must detach without losing tick 1.
      const landedTop = scroller().scrollTop;
      extraTail = Math.max(5, landedTop + VIEW + 5 - contentHeight());
      const g2Scroll = scroller();
      const g2TopGetter = vi.spyOn(g2Scroll, 'scrollTop', 'get');
      try {
        for (const nextTop of [landedTop - 0.4, landedTop - 0.8, landedTop - 1.2]) {
          g2TopGetter.mockReturnValue(nextTop);
          act(() => {
            g2Scroll.dispatchEvent(new Event('scroll'));
          });
        }
        expect(jumpPill()).not.toBeNull();
      } finally {
        g2TopGetter.mockRestore();
      }
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it('keeps marking visible incoming messages read after opening and closing a small disclosure in a non-overflowing group', async () => {
    served.g1 = unreadGroup({
      messages: range(1, 2),
      readSequence: '2',
      serverUnread: { count: 0, mentioned: false },
    });
    render();
    await settle();
    resize();
    expect(maxTop()).toBe(0);

    // Open and close a small disclosure inside message 2 while content stays non-overflowing.
    const row2 = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m2"]')!;
    const toggleBtn = document.createElement('button');
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.onclick = () => {
      toggleBtn.setAttribute(
        'aria-expanded',
        toggleBtn.getAttribute('aria-expanded') === 'true' ? 'false' : 'true',
      );
    };
    row2.appendChild(toggleBtn);
    try {
      act(() => {
        toggleBtn.click();
      });
      extraTail = 40;
      resize();
      expect(maxTop()).toBe(0);

      act(() => {
        toggleBtn.click();
      });
      extraTail = 0;
      resize();
      expect(maxTop()).toBe(0);

      // A third fully visible message arrives -> must be marked read immediately.
      reads = [];
      served.g1 = unreadGroup({
        messages: range(1, 3),
        readSequence: '2',
        serverUnread: { count: 1, mentioned: false },
      });
      await refresh();
      resize();
      await settle();
      expect(reads).toEqual([{ messageId: 'm3' }]);

      // Even if a small non-overflowing disclosure is left open, a fourth fully visible message
      // must still be marked read.
      act(() => {
        toggleBtn.click();
      });
      extraTail = 40;
      resize();
      expect(maxTop()).toBe(0);

      reads = [];
      served.g1 = unreadGroup({
        messages: range(1, 4),
        readSequence: '3',
        serverUnread: { count: 1, mentioned: false },
      });
      await refresh();
      resize();
      await settle();
      expect(reads).toEqual([{ messageId: 'm4' }]);
    } finally {
      toggleBtn.remove();
    }
  });

  describe('sending from a mobile keyboard', () => {
    const gap = () => maxTop() - scroller().scrollTop;
    const fireScroll = () => act(() => void scroller().dispatchEvent(new Event('scroll')));
    const resizeView = (next: number) => {
      view = next;
      const clamped = scroller().scrollTop;
      scroller().scrollTop = clamped - 1;
      scroller().scrollTop = clamped;
    };
    const openAtEnd = async () => {
      served.g1 = unreadGroup({ readSequence: '30', serverUnread: { count: 0, mentioned: false } });
      render();
      await settle();
      resize();
      await settle();
      expect(gap()).toBe(0);
    };
    const type = async (text: string) => {
      const textarea = container.querySelector<HTMLTextAreaElement>('textarea.nara-bg-textarea')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          textarea,
          text,
        );
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await settle(50);
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        );
      });
    };

    beforeEach(() => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    });
    afterEach(() => {
      delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
    });

    it.each([
      ['untouched', false],
      ['under a resting finger', true],
    ])('keeps the unread landing position when the viewport resizes %s', async (_name, touching) => {
      const touch = (type: string, touches: unknown[]) =>
        act(
          () =>
            void scroller().dispatchEvent(
              Object.assign(new Event(type, { bubbles: true }), { touches }),
            ),
        );
      extraTail = 50;
      served.g1 = unreadGroup({ readSequence: '27', serverUnread: { count: 3, mentioned: false } });
      render();
      await settle(2_000);
      expect(gap()).toBe(38);
      if (touching) touch('touchstart', [{ clientY: 100 }]);
      resizeView(700);
      extraTail = 550;
      fireScroll();
      resize();
      if (touching) touch('touchend', []);
      await settle(2_000);
      expect(gap()).toBeGreaterThan(200);
      expect(afterDivider()).toBe('m28');
      expect(scroller().scrollTop).toBe(27 * ROW - CONTEXT);
      expect(reads).toEqual([]);
    });

    it('stays at the end when the keyboard closes while content grows', async () => {
      await openAtEnd();
      resizeView(700);
      extraTail = 200;
      fireScroll();
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
      view = 666;
      extraTail = 300;
      resize();
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('finishes at the end when closing the keyboard interrupts the smooth scroll', async () => {
      await openAtEnd();
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        const { top = 0, behavior } = options as ScrollToOptions;
        this.scrollTop = behavior === 'smooth' ? this.scrollTop + (top - this.scrollTop) / 4 : top;
      } as typeof Element.prototype.scrollTo;
      await type('hello');
      await settle(50);
      resizeView(700);
      extraTail = 250;
      fireScroll();
      await settle();
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('undoes jumps to the top after a send until the reader touches the transcript', async () => {
      await openAtEnd();
      await type('hello');
      await settle(50);
      act(() => void (scroller().scrollTop = 0));
      await settle(50);
      expect(gap()).toBe(0);
      resizeView(700);
      await settle(100);
      act(() => void (scroller().scrollTop = 0));
      await settle(50);
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();

      act(() => void scroller().dispatchEvent(new Event('pointerdown', { bubbles: true })));
      scrollBy(maxTop() - 3);
      await settle(50);
      expect(gap()).toBe(3);
      expect(jumpPill()).not.toBeNull();
    });

    it('goes back to the end when a focus change cuts a smooth scroll short', async () => {
      await openAtEnd();
      const jumps: number[] = [];
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        const { top = 0, behavior } = options as ScrollToOptions;
        jumps.push(top);
        this.scrollTop = behavior === 'smooth' ? this.scrollTop + 10 : top;
      } as typeof Element.prototype.scrollTo;
      await settle(1_500);
      extraTail = 300;
      served.g1 = unreadGroup({
        messages: range(1, 31),
        readSequence: '30',
        serverUnread: { count: 1, mentioned: false },
      });
      await refresh();
      await settle();
      expect(jumps.length).toBeGreaterThan(1);
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('returns to the end when two refreshes shorten the group and grow it back', async () => {
      await openAtEnd();
      await settle(1_500);
      clampsStick = true;
      const full = served.g1!;
      served.g1 = unreadGroup({
        messages: range(1, 30).filter(({ id }) => !['m20', 'm21', 'm22', 'm23'].includes(id)),
        readSequence: '30',
        serverUnread: { count: 0, mentioned: false },
      });
      await refresh();
      served.g1 = full;
      await refresh();
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('stays with a field inside the group through a tap, then catches up', async () => {
      await openAtEnd();
      await settle(1_500);
      const field = document.createElement('input');
      container.querySelector('.nara-bg-column')!.appendChild(field);
      act(() => {
        field.focus();
        field.click();
      });
      extraTail = 300;
      resize();
      const touch = (type: string, touches: unknown[]) =>
        act(
          () =>
            void field.dispatchEvent(
              Object.assign(new Event(type, { bubbles: true }), { touches }),
            ),
        );
      touch('touchstart', [{ clientY: 100 }]);
      touch('touchend', []);
      expect(gap()).toBe(300);
      extraTail = 280;
      resize();
      expect(gap()).toBe(280);
      act(() => field.blur());
      await settle(600);
      expect(gap()).toBe(0);
      field.remove();
    });

    it('leaves the group where the reader stopped a smooth scroll with the scrollbar', async () => {
      await openAtEnd();
      await settle(1_500);
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        const { top = 0, behavior } = options as ScrollToOptions;
        this.scrollTop = behavior === 'smooth' ? this.scrollTop + 10 : top;
      } as typeof Element.prototype.scrollTo;
      act(() => void scroller().dispatchEvent(new Event('pointerdown', { bubbles: true })));
      extraTail = 300;
      served.g1 = unreadGroup({
        messages: range(1, 31),
        readSequence: '30',
        serverUnread: { count: 1, mentioned: false },
      });
      await refresh();
      await settle(1_500);
      expect(gap()).toBeGreaterThan(200);
      expect(jumpPill()).not.toBeNull();
    });

    it('still catches up after a field inside the group interrupts a smooth scroll', async () => {
      await openAtEnd();
      await settle(1_500);
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        const { top = 0, behavior } = options as ScrollToOptions;
        this.scrollTop = behavior === 'smooth' ? this.scrollTop + 10 : top;
      } as typeof Element.prototype.scrollTo;
      const field = document.createElement('input');
      container.querySelector('.nara-bg-column')!.appendChild(field);
      extraTail = 300;
      served.g1 = unreadGroup({
        messages: range(1, 31),
        readSequence: '30',
        serverUnread: { count: 1, mentioned: false },
      });
      await refresh();
      act(() => field.focus());
      await settle(1_500);
      act(() => field.blur());
      await settle(600);
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
      field.remove();
    });

    it('sends from the middle of the history straight to the end', async () => {
      await openAtEnd();
      act(() => {
        scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true }));
      });
      scrollBy(maxTop() - 900);
      expect(jumpPill()).not.toBeNull();
      await type('hello');
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('finishes jump-to-latest smooth scroll when clicked within 500ms of scrolling up', async () => {
      await openAtEnd();
      await settle(1_500);
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        const { top = 0, behavior } = options as ScrollToOptions;
        this.scrollTop = behavior === 'smooth' ? this.scrollTop + (top - this.scrollTop) / 4 : top;
      } as typeof Element.prototype.scrollTo;
      act(() => {
        scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true }));
      });
      scrollBy(maxTop() - 600);
      expect(jumpPill()).not.toBeNull();
      await settle(100);
      act(() => jumpPill()!.click());
      await settle(300);
      expect(gap()).toBe(0);
      expect(jumpPill()).toBeNull();
    });

    it('detaches when the reader expands details/tabs or triggers beforematch in an idle group, without blocking late loads or live rounds', async () => {
      await openAtEnd();
      await settle(1_500);
      const lastRow = container.querySelector<HTMLElement>('[data-bot-group-msg-id="m30"]')!;
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'More';
      details.appendChild(summary);
      lastRow.appendChild(details);
      try {
        // 1) Idle late-loaded content without a click still follows bottom.
        extraTail = 180;
        resize();
        expect(gap()).toBe(0);
        expect(jumpPill()).toBeNull();

        // 2) Active round growth even right after a click still follows bottom.
        served.g1 = unreadGroup({
          readSequence: '30',
          serverUnread: { count: 0, mentioned: false },
          round: { ...base.round, status: 'running', speakers: [] },
        });
        await refresh();
        act(() => void summary.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        extraTail = 360;
        resize();
        expect(gap()).toBe(0);
        expect(jumpPill()).toBeNull();

        // 3) Returning to idle: clicking <summary> (no aria-expanded="false") + >120px growth detaches.
        served.g1 = unreadGroup({
          readSequence: '30',
          serverUnread: { count: 0, mentioned: false },
          round: { ...base.round, status: 'idle', speakers: [] },
        });
        await refresh();
        const topBeforeDetails = scroller().scrollTop;
        act(() => void summary.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        extraTail = 600;
        resize();
        expect(scroller().scrollTop).toBe(topBeforeDetails);
        expect(gap()).toBeGreaterThan(120);
        expect(jumpPill()).not.toBeNull();

        // Re-attach, wait past USER_SCROLL_MS, then verify beforematch + >120px growth also detaches.
        act(() => jumpPill()!.click());
        await settle(1_000);
        expect(gap()).toBe(0);
        const topBeforeMatch = scroller().scrollTop;
        act(() => void details.dispatchEvent(new Event('beforematch', { bubbles: true })));
        extraTail = 840;
        resize();
        expect(scroller().scrollTop).toBe(topBeforeMatch);
        expect(gap()).toBeGreaterThan(120);
        expect(jumpPill()).not.toBeNull();
        // Clicking jump-to-latest clears prior expansion intent so delayed growth right after jumping stays pinned.
        act(() => void summary.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        act(() => jumpPill()!.click());
        extraTail = 1140;
        resize();
        expect(gap()).toBe(0);
        expect(jumpPill()).toBeNull();
      } finally {
        details.remove();
      }
    });

    it('preserves a pending upward scroll across a shortening-then-growing commit sequence', async () => {
      await openAtEnd();
      await settle(1_500);
      clampsStick = true;
      const full = served.g1!;
      // Move scrollTop upward WITHOUT dispatching a scroll event yet (pending upward scroll).
      const scrolledUpTop = maxTop() - 180;
      const scrollEl = scroller();
      const origDispatch = EventTarget.prototype.dispatchEvent;
      let suppressScroll = true;
      const spy = vi
        .spyOn(EventTarget.prototype, 'dispatchEvent')
        .mockImplementation(function (this: EventTarget, event: Event) {
          if (suppressScroll && this === scrollEl && event.type === 'scroll') return true;
          return origDispatch.call(this, event);
        });
      try {
        scrollEl.scrollTop = scrolledUpTop;
        // Commit 1 shortens the transcript (clamping scrollTop lower); must NOT overwrite baseline or set clampedByCommit.
        served.g1 = unreadGroup({
          messages: range(1, 30).filter(({ id }) => !['m20', 'm21', 'm22', 'm23'].includes(id)),
          readSequence: '30',
          serverUnread: { count: 0, mentioned: false },
        });
        await refresh();
        suppressScroll = false;
        // Commit 2 restores the full list: reader's upward scroll must stay detached instead of snapping to bottom.
        served.g1 = full;
        await refresh();
        resize();
        expect(gap()).toBeGreaterThan(120);
        expect(jumpPill()).not.toBeNull();
      } finally {
        spy.mockRestore();
      }
    });

    it('resets shortening-commit state when switching from a long group to a loading group with unread messages', async () => {
      await openAtEnd();
      await settle(1_500);
      clampsStick = true;
      expect(scroller().scrollTop).toBe(maxTop());

      // Hold the fetch for g2 so switching g1 (30 msgs) -> g2 first commits g2's loading state
      // (clamping scrollTop down to 0) without running ResizeObserver or pausing the transcript.
      let releaseGet!: () => void;
      heldGet = new Promise<void>((resolve) => {
        releaseGet = resolve;
      });
      served.g2 = unreadGroup({
        id: 'g2',
        messages: range(1, 20),
        readSequence: '10',
        serverUnread: { count: 10, mentioned: false },
      });
      render('g2');
      expect(scroller().scrollTop).toBe(0);

      // Spy on scrollTo BEFORE g2's unread messages commit: if g1's `clampedByCommitRef = true`
      // had leaked across the group switch, `handleAfterGroupCommit` would synchronously call
      // `scrollToBottom(true)` (jumping to bottom via `scrollTo`) before `placeAtUnread()` runs.
      const scrollToSpy = vi.spyOn(scroller(), 'scrollTo');
      reads = [];
      heldGet = null;
      releaseGet();
      await settle();

      expect(scrollToSpy).not.toHaveBeenCalled();
      expect(afterDivider()).toBe('m11');
      expect(scroller().scrollTop).toBe(10 * ROW - CONTEXT);
      expect(reads).toEqual([]);
    });
  });
});
