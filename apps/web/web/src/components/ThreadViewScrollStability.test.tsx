// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { decodeRemotePush } from '../net/remoteEvents';
import { ThreadLiveStateStore } from '../net/threadLiveState';
import { writeRouteToHistory } from '../router';
import { ThreadSessionStore, type ThreadSessionRemotePushCallbacks } from '../threadSessionStore';
import type { BuddyProfile, RawMessage, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

const THREAD: UnifiedThread = {
  id: 'dev-1::sess-scroll-stability',
  sessionId: 'sess-scroll-stability',
  executorId: 'dev-1',
  executorName: 'Mac Studio',
  executorOnline: true,
  title: 'Scroll stability regression test',
  preview: null,
  workingDir: '/work/cindy',
  projectDir: '/work/cindy',
  projectName: 'cindy',
  agentKind: 'codex',
  model: 'gpt-5',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  createdAt: 1_000,
  updatedAt: 2_000,
};

function makeHistory(count: number): RawMessage[] {
  const msgs: RawMessage[] = [];
  for (let i = 1; i <= count; i += 1) {
    msgs.push({
      id: `m-${i}`,
      clientId: `c-${i}`,
      role: i % 2 === 1 ? 'user' : 'assistant',
      content: `Message ${i} body text`,
      createdAt: 1_000 + i * 1_000,
    });
  }
  return msgs;
}

function makePushCallbacks(): ThreadSessionRemotePushCallbacks {
  return {
    markIdleOnTurnStop: true,
    onReloadMessages: vi.fn(),
    onScheduleCoalescedRefresh: vi.fn(),
    onTurnSettled: vi.fn(),
    onClearAwaitingTurnStart: vi.fn(),
  };
}

function StoreBackedThreadView({
  store,
  thread = THREAD,
  buddies = [],
  historyFresh = true,
  activeTabId = 'chat',
  featureTabs = [],
  onSend = async () => undefined,
  onRegisterScrollAnchorCapture,
  hasMoreOlder = false,
  onLoadOlder,
  onTrimToRecentWindow,
}: {
  store: ThreadSessionStore;
  thread?: UnifiedThread;
  buddies?: readonly BuddyProfile[];
  historyFresh?: boolean;
  activeTabId?: string;
  featureTabs?: Parameters<typeof ThreadView>[0]['featureTabs'];
  onSend?: Parameters<typeof ThreadView>[0]['onSend'];
  onRegisterScrollAnchorCapture?: Parameters<typeof ThreadView>[0]['onRegisterScrollAnchorCapture'];
  hasMoreOlder?: boolean;
  onLoadOlder?: Parameters<typeof ThreadView>[0]['onLoadOlder'];
  onTrimToRecentWindow?: () => void;
}) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <I18nProvider initialLocale="en">
      <BuddyLookupContext.Provider value={buddies}>
        <ThreadView
          activeThread={thread}
          featureTabs={featureTabs}
          activeTabId={activeTabId}
          messages={snap.messages}
          streaming={snap.streaming}
          pendingInteractions={snap.pendingInteractions}
          inputProjection={snap.inputProjection}
          inTurn={snap.inTurn}
          awaitingTurnStart={snap.awaitingTurnStart}
          loadingMessages={false}
          historyFresh={historyFresh}
          hasMoreOlder={hasMoreOlder}
          onLoadOlder={onLoadOlder}
          onTrimToRecentWindow={onTrimToRecentWindow}
          shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
          shortcutBindings={{ findInThread: 'Mod+F' } as Parameters<typeof ThreadView>[0]['shortcutBindings']}
          onSelectTab={() => undefined}
          onCloseTab={() => undefined}
          onSend={onSend}
          onAbort={async () => undefined}
          onRegisterScrollAnchorCapture={onRegisterScrollAnchorCapture}
        />
      </BuddyLookupContext.Provider>
    </I18nProvider>
  );
}

describe('ThreadView scroll stability during updates', () => {
  let container: HTMLDivElement;
  let root: Root;
  let resizeCallbacks: Map<Element, Set<() => void>>;
  let origGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect;
  let geometryCleanups: Array<() => void>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.scrollIntoView = () => {};
    origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    geometryCleanups = [];
    resizeCallbacks = new Map();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly observed = new Set<Element>();
        constructor(private readonly cb: () => void) {}
        observe(el: Element) {
          this.observed.add(el);
          let set = resizeCallbacks.get(el);
          if (!set) {
            set = new Set();
            resizeCallbacks.set(el, set);
          }
          set.add(this.cb);
        }
        unobserve(el: Element) {
          this.observed.delete(el);
          resizeCallbacks.get(el)?.delete(this.cb);
        }
        disconnect() {
          for (const el of this.observed) {
            resizeCallbacks.get(el)?.delete(this.cb);
          }
          this.observed.clear();
        }
      },
    );
    vi.spyOn(api, 'retainDeviceConfig').mockReturnValue(() => undefined);
    vi.spyOn(api, 'getDeviceConfigSnapshot').mockReturnValue({
      primaryLoaded: true,
      coreReady: true,
      hasStalePrimary: false,
      remoteCatalogsFresh: true,
      hasStaleWorkdirs: false,
      meta: { agents: [{ id: 'codex', name: 'Codex' }], providers: [], workdirs: ['/work/cindy'] },
    } as ReturnType<typeof api.getDeviceConfigSnapshot>);
    vi.spyOn(api, 'subscribeEvents').mockReturnValue(() => undefined);
    vi.spyOn(api, 'listSlashCommands').mockResolvedValue({ commands: [] });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const dispose of geometryCleanups.splice(0)) dispose();
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function pushThroughRuntime(
    liveStore: ThreadLiveStateStore,
    sessionStore: ThreadSessionStore,
    callbacks: ThreadSessionRemotePushCallbacks,
    channel: string,
    payload: unknown,
  ) {
    const push = decodeRemotePush('dev-1', channel, payload);
    const { snapshot: liveSnap } = liveStore.applyRemotePushResult(push);
    if (liveSnap) {
      sessionStore.applyLiveStateSnapshot(liveSnap, {
        setInteractionsKnown: false,
        onClearAwaitingTurnStart: callbacks.onClearAwaitingTurnStart,
      });
    }
    sessionStore.applyRemotePush(push, callbacks);
  }

  function collectLeafTranscriptRows(root: Element, out: HTMLElement[]): boolean {
    let found = false;
    for (let child = root.firstElementChild; child; child = child.nextElementSibling) {
      if (
        child.classList.contains('nara-fold-section') &&
        child.getAttribute('data-open') === 'false'
      ) {
        continue;
      }
      const hasKey = child.hasAttribute('data-transcript-key');
      const hasDescendantKey = collectLeafTranscriptRows(child, out);
      if (hasKey && !hasDescendantKey) {
        out.push(child as HTMLElement);
      }
      if (hasKey || hasDescendantKey) {
        found = true;
      }
    }
    return found;
  }

  function installGeometry(
    scrollEl: HTMLDivElement,
    opts: {
      clientHeight?: number;
      getRowHeight?: (key: string) => number;
    } = {},
  ) {
    let clientHeight = opts.clientHeight ?? 600;
    const getRowHeight = opts.getRowHeight ?? (() => 120);
    let scrollTop = 0;

    // Cache the leaf transcript row list and invalidate synchronously via takeRecords() so
    // layout queries on 200+ row histories avoid O(N^2) jsdom querySelectorAll/closest scans.
    let cachedLayout: {
      rows: HTMLElement[];
      keys: string[];
      indexByNode: Map<HTMLElement, number>;
    } | null = null;
    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            cachedLayout = null;
          })
        : null;
    if (observer) {
      observer.observe(scrollEl, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-transcript-key', 'data-open', 'class'],
      });
      geometryCleanups.push(() => observer.disconnect());
    }

    const getRowLayout = () => {
      if (cachedLayout && observer && observer.takeRecords().length > 0) {
        cachedLayout = null;
      }
      if (!cachedLayout) {
        const rows: HTMLElement[] = [];
        collectLeafTranscriptRows(scrollEl, rows);
        const keys = rows.map((node) => node.getAttribute('data-transcript-key') ?? '');
        const indexByNode = new Map<HTMLElement, number>();
        for (let i = 0; i < rows.length; i += 1) {
          indexByNode.set(rows[i]!, i);
        }
        const layout = { rows, keys, indexByNode };
        if (observer) cachedLayout = layout;
        return layout;
      }
      return cachedLayout;
    };

    const getScrollHeight = () => {
      const { keys } = getRowLayout();
      let sum = 0;
      for (let i = 0; i < keys.length; i += 1) {
        sum += getRowHeight(keys[i]!);
      }
      return Math.max(clientHeight, sum);
    };

    const getRowContentTop = (target: HTMLElement) => {
      const { keys, indexByNode } = getRowLayout();
      const limit = indexByNode.get(target) ?? keys.length;
      let y = 0;
      for (let i = 0; i < limit; i += 1) {
        y += getRowHeight(keys[i]!);
      }
      return y;
    };

    Object.defineProperty(scrollEl, 'clientHeight', {
      get: () => clientHeight,
      configurable: true,
    });
    Object.defineProperty(scrollEl, 'clientWidth', {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(scrollEl, 'scrollHeight', {
      get: getScrollHeight,
      configurable: true,
    });
    Object.defineProperty(scrollEl, 'scrollTop', {
      get: () => scrollTop,
      set: (value: number) => {
        const maxTop = Math.max(0, getScrollHeight() - clientHeight);
        scrollTop = Math.max(0, Math.min(value, maxTop));
      },
      configurable: true,
    });

    const col = scrollEl.querySelector<HTMLElement>('.nara-thread-column')!;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === scrollEl) {
        return {
          top: 0,
          bottom: clientHeight,
          left: 0,
          right: 800,
          width: 800,
          height: clientHeight,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      if (this === col) {
        const h = getScrollHeight();
        return {
          top: -scrollTop,
          bottom: h - scrollTop,
          left: 0,
          right: 800,
          width: 800,
          height: h,
          x: 0,
          y: -scrollTop,
          toJSON: () => ({}),
        } as DOMRect;
      }
      if (this.hasAttribute('data-transcript-key')) {
        const layout = getRowLayout();
        const leafIndex = layout.indexByNode.get(this);
        if (leafIndex !== undefined) {
          const h = getRowHeight(layout.keys[leafIndex]!);
          let top = -scrollTop;
          for (let i = 0; i < leafIndex; i += 1) {
            top += getRowHeight(layout.keys[i]!);
          }
          return {
            top,
            bottom: top + h,
            left: 0,
            right: 800,
            width: 800,
            height: h,
            x: 0,
            y: top,
            toJSON: () => ({}),
          } as DOMRect;
        }
        if (scrollEl.contains(this)) {
          const h = getRowHeight(this.getAttribute('data-transcript-key') ?? '');
          const top = getRowContentTop(this) - scrollTop;
          return {
            top,
            bottom: top + h,
            left: 0,
            right: 800,
            width: 800,
            height: h,
            x: 0,
            y: top,
            toJSON: () => ({}),
          } as DOMRect;
        }
      }
      return origGetBoundingClientRect.call(this);
    });

    return {
      col,
      getClientHeight: () => clientHeight,
      setClientHeight: (nextHeight: number) => {
        clientHeight = nextHeight;
        const maxTop = Math.max(0, getScrollHeight() - clientHeight);
        if (scrollTop > maxTop) {
          scrollTop = maxTop;
        }
      },
      getScrollTop: () => scrollTop,
      setScrollTop: (v: number) => {
        const maxTop = Math.max(0, getScrollHeight() - clientHeight);
        scrollTop = Math.max(0, Math.min(v, maxTop));
      },
      getScrollHeight,
      offsetOf: (key: string) => {
        const node = scrollEl.querySelector<HTMLElement>(`[data-transcript-key="${key}"]`);
        return node ? node.getBoundingClientRect().top : null;
      },
      fireColumnResize: () => {
        act(() => {
          for (const cb of [...(resizeCallbacks.get(col) ?? [])]) cb();
        });
      },
      fireViewportResize: () => {
        act(() => {
          for (const cb of [...(resizeCallbacks.get(scrollEl) ?? [])]) cb();
        });
      },
    };
  }

  function mountDisclosureToggle(scrollEl: HTMLDivElement, rowKey: string) {
    const row = scrollEl.querySelector<HTMLElement>(`[data-transcript-key="${rowKey}"]`)!;
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => {
      toggle.setAttribute(
        'aria-expanded',
        toggle.getAttribute('aria-expanded') === 'true' ? 'false' : 'true',
      );
    };
    toggle.getBoundingClientRect = () => {
      const rowRect = row.getBoundingClientRect();
      return {
        top: rowRect.top + 8,
        bottom: rowRect.top + 36,
        left: 0,
        right: 120,
        width: 120,
        height: 28,
        x: 0,
        y: rowRect.top + 8,
        toJSON: () => ({}),
      } as DOMRect;
    };
    row.appendChild(toggle);
    return toggle;
  }

  function setFindInputValue(input: HTMLInputElement, value: string) {
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function installFakeFindRangeRects() {
    const origGetClientRects = Range.prototype.getClientRects;
    const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    const fakeRect = {
      top: 100,
      bottom: 120,
      left: 0,
      right: 100,
      width: 100,
      height: 20,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect;
    Range.prototype.getClientRects = (() => [fakeRect]) as unknown as typeof Range.prototype.getClientRects;
    Range.prototype.getBoundingClientRect = () => fakeRect;
    return () => {
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
    };
  }

  it('detaches immediately on gentle 3px upward scroll and upward wheel/touch during active streaming', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
    });

    // Pin to bottom initially
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);

    // Start streaming
    act(() => {
      streamExtra = 60;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'live-1',
        event: { type: 'text', data: { text: 'Streaming chunk 1\n\n', isFinal: false } },
      });
    });
    const pinnedTop = geom.getScrollTop();
    expect(pinnedTop).toBe(geom.getScrollHeight() - 600);

    // Gentle 3px upward scroll while streaming continues must detach and stay detached!
    act(() => {
      geom.setScrollTop(pinnedTop - 3);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const detachedTop = geom.getScrollTop();
    expect(detachedTop).toBe(pinnedTop - 3);

    for (let i = 2; i <= 5; i += 1) {
      act(() => {
        streamExtra = i * 80;
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'live-1',
          event: { type: 'text', data: { text: `Streaming chunk ${i}\n\n`, isFinal: false } },
        });
      });
      expect(geom.getScrollTop()).toBe(detachedTop);
    }

    // Re-attach by scrolling back down to bottom, then verify upward wheel detaches BEFORE scroll event fires.
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const reattachedTop = geom.getScrollTop();
    act(() => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -8, bubbles: true }));
    });
    act(() => {
      streamExtra = 600;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'live-1',
        event: { type: 'text', data: { text: 'Streaming chunk after wheel\n\n', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(reattachedTop);
  });

  it('preserves reading anchor across history replacement/insertion and multi-frame height changes above viewport', () => {
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    const initial = makeHistory(14);
    sessionStore.setMessages(initial);

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const heights = new Map<string, number>();
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => heights.get(key) ?? 120,
    });

    // Scroll up into middle of transcript so m-6 is near the top of the viewport.
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
      geom.setScrollTop(620);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const beforeOffset = geom.offsetOf('m-6');
    expect(beforeOffset).not.toBeNull();

    // 1) History reload inserts 3 earlier messages above m-6 WITHOUT any manual captureScrollAnchor call!
    act(() => {
      const inserted: RawMessage[] = [
        { id: 'early-1', clientId: 'early-1', role: 'user', content: 'Early 1', createdAt: 100 },
        { id: 'early-2', clientId: 'early-2', role: 'assistant', content: 'Early 2', createdAt: 200 },
        { id: 'early-3', clientId: 'early-3', role: 'user', content: 'Early 3', createdAt: 300 },
      ];
      sessionStore.setMessages([...inserted, ...initial]);
    });
    expect(geom.offsetOf('m-6')).toBe(beforeOffset);

    // 2) Multi-frame CSS collapse of a fold/message ABOVE m-6 (m-2 shrinks from 120 -> 80 -> 40 -> 20)
    for (const nextHeight of [80, 40, 20]) {
      heights.set('m-2', nextHeight);
      geom.fireColumnResize();
      expect(geom.offsetOf('m-6')).toBe(beforeOffset);
    }

    // 3) Expansion above m-6 (m-3 grows from 120 -> 340) keeps m-6 pinned at exact offset!
    heights.set('m-3', 340);
    geom.fireColumnResize();
    expect(geom.offsetOf('m-6')).toBe(beforeOffset);
  });

  it('does not silently re-attach follow-bottom when content below shrinks and clamps scrollTop to maxScrollTop', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let tailHeight = 400;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key === 'm-12' ? tailHeight : 120),
    });

    // Start at bottom, then scroll up 120px (detached)
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const detachedTop = geom.getScrollHeight() - 600 - 120;
    act(() => {
      geom.setScrollTop(detachedTop);
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Tail shrinks by 260px -> browser clamps scrollTop to new maxScrollTop and fires scroll event
    tailHeight = 140;
    const clampedTop = geom.getScrollHeight() - 600;
    act(() => {
      geom.setScrollTop(clampedTop);
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // New turn streams large reply -> must STAY at clampedTop, NOT yank user to the new bottom!
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'next-turn-1',
        event: { type: 'text', data: { text: 'New streaming turn content', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(clampedTop);
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
  });

  it('resumes bottom following after smooth scroll finishes even when streaming grew past the smooth target', () => {
    vi.useFakeTimers();
    try {
      const liveStore = new ThreadLiveStateStore();
      const sessionStore = new ThreadSessionStore(true);
      sessionStore.setThreadId(THREAD.id);
      sessionStore.setMessages(makeHistory(12));
      const callbacks = makePushCallbacks();

      act(() => {
        root.render(<StoreBackedThreadView store={sessionStore} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      let streamExtra = 0;
      const geom = installGeometry(scrollEl, {
        getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
      });
      // Smooth scroll lands on the target height at click time (short of later chunks)
      let smoothTarget = 0;
      scrollEl.scrollTo = ((opts: ScrollToOptions) => {
        smoothTarget = opts.top ?? 0;
        geom.setScrollTop(smoothTarget - 200);
        scrollEl.dispatchEvent(new Event('scroll'));
      }) as typeof scrollEl.scrollTo;

      // Scroll up to show the scroll-to-bottom button
      act(() => {
        geom.setScrollTop(geom.getScrollHeight());
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      act(() => {
        geom.setScrollTop(200);
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      const btn = container.querySelector<HTMLButtonElement>('.nara-scroll-bottom-btn');
      expect(btn).not.toBeNull();

      // Click smooth scroll-to-bottom while streaming grows the transcript past the original target
      act(() => {
        btn!.click();
      });
      act(() => {
        streamExtra = 360;
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'smooth-live-1',
          event: { type: 'text', data: { text: 'More streamed lines during smooth scroll', isFinal: false } },
        });
      });
      // Smooth scroll finishes (scrollend or idle timeout) -> must reconcile to the latest bottom!
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);
      expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores Ctrl+wheel zoom gestures and keeps manually expanded folds in view when pinned at bottom', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let m11Height = 120;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key === 'm-11' ? m11Height : key.startsWith('live') ? 120 + streamExtra : 120),
    });

    // Pin to bottom
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Ctrl+wheel upward zoom gesture and popup menu triggers (aria-haspopup) must NOT detach follow-bottom
    const menuTrigger = document.createElement('button');
    menuTrigger.setAttribute('aria-expanded', 'false');
    menuTrigger.setAttribute('aria-haspopup', 'menu');
    scrollEl.appendChild(menuTrigger);
    act(() => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -24, ctrlKey: true, bubbles: true }));
      menuTrigger.click();
    });
    menuTrigger.remove();
    act(() => {
      streamExtra = 140;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'zoom-live-1',
        event: { type: 'text', data: { text: 'Still following after zoom and popup menu', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);

    // Clicking a visible inline disclosure (inside m-11, currently in viewport) detaches and keeps m-11 in place
    const m11Row = scrollEl.querySelector<HTMLElement>('[data-transcript-key="m-11"]')!;
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-expanded', 'false');
    m11Row.appendChild(toggle);
    const m11TopBefore = geom.offsetOf('m-11');
    const topBeforeExpand = geom.getScrollTop();
    act(() => {
      toggle.click();
    });
    m11Height = 520;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(topBeforeExpand);
    expect(geom.offsetOf('m-11')).toBe(m11TopBefore);
    toggle.remove();
  });

  it('handles touch gestures: upward drag detaches immediately, resting finger pauses follow-bottom, and 1px spacer overflow does not detach', () => {
    const dispatchTouch = (target: Element, type: 'touchstart' | 'touchmove' | 'touchend', clientY?: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const touches = clientY === undefined ? [] : [{ clientY, target }];
      Object.defineProperty(ev, 'touches', { value: touches });
      target.dispatchEvent(ev);
    };

    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
    });

    // Pin to bottom
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // 1) Resting finger (touchstart without upward drag) pauses auto-follow during streaming,
    //    and lifting finger (touchend) resumes bottom-following.
    const topBeforeHold = geom.getScrollTop();
    act(() => {
      dispatchTouch(scrollEl, 'touchstart', 300);
      streamExtra = 100;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'touch-live-1',
        event: { type: 'text', data: { text: 'Streaming while finger held', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(topBeforeHold);

    act(() => {
      dispatchTouch(scrollEl, 'touchend');
    });
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);

    // 2) Upward touch drag (finger moving downward: dy > 2) detaches BEFORE any scroll event fires.
    const topBeforeDrag = geom.getScrollTop();
    act(() => {
      dispatchTouch(scrollEl, 'touchstart', 300);
      dispatchTouch(scrollEl, 'touchmove', 312);
      dispatchTouch(scrollEl, 'touchend');
    });
    act(() => {
      streamExtra = 320;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'touch-live-1',
        event: { type: 'text', data: { text: 'Streaming after upward touch drag', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(topBeforeDrag);

    // 3) Short transcript with <= 2px coarse-pointer spacer overflow must NOT detach on touchmove.
    const shortThread: UnifiedThread = {
      ...THREAD,
      id: 'dev-1::sess-scroll-short',
      sessionId: 'sess-scroll-short',
    };
    const shortLive = new ThreadLiveStateStore();
    const shortStore = new ThreadSessionStore(true);
    shortStore.setThreadId(shortThread.id);
    shortStore.setMessages(makeHistory(2));
    const shortCallbacks = makePushCallbacks();
    function ShortThreadView() {
      const snap = useSyncExternalStore(shortStore.subscribe, shortStore.getSnapshot);
      return (
        <I18nProvider initialLocale="en">
          <ThreadView
            activeThread={shortThread}
            featureTabs={[]}
            activeTabId="chat"
            messages={snap.messages}
            streaming={snap.streaming}
            pendingInteractions={snap.pendingInteractions}
            inputProjection={snap.inputProjection}
            inTurn={snap.inTurn}
            loadingMessages={false}
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onAbort={async () => undefined}
          />
        </I18nProvider>
      );
    }
    act(() => {
      root.render(<ShortThreadView />);
    });
    const shortScroll = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let shortStreamExtra = 0;
    const shortGeom = installGeometry(shortScroll, {
      clientHeight: 600,
      getRowHeight: (key) => (key.startsWith('live') ? 320 + shortStreamExtra : 301), // 2 * 301 = 602 => maxTop = 2
    });
    act(() => {
      shortGeom.setScrollTop(2);
      shortScroll.dispatchEvent(new Event('scroll'));
      dispatchTouch(shortScroll, 'touchstart', 300);
      dispatchTouch(shortScroll, 'touchmove', 320);
      dispatchTouch(shortScroll, 'touchend');
    });
    // Grow transcript past viewport via streaming -> must STILL follow bottom (not detached by 2px spacer!)
    act(() => {
      shortStreamExtra = 180;
      pushThroughRuntime(shortLive, shortStore, shortCallbacks, 'maker:event', {
        sessionId: shortThread.sessionId,
        persistId: 'short-live-1',
        event: { type: 'text', data: { text: 'Still following after 2px spacer touch', isFinal: false } },
      });
    });
    expect(shortGeom.getScrollTop()).toBe(shortGeom.getScrollHeight() - 600);
  });

  it('restores reading anchor when content above shrinks and the browser fires a clamped scroll event before ResizeObserver', () => {
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let m2Height = 320;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key === 'm-2' ? m2Height : 120),
    });

    // Total height = 11 * 120 + 320 = 1640, maxTop = 1040.
    // Scroll to bottom, then up 40px -> detached at scrollTop = 1000.
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      geom.setScrollTop(1000);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const m10Before = geom.offsetOf('m-10');
    expect(m10Before).not.toBeNull();

    // m-2 above the viewport collapses by 200px (320 -> 120): maxTop drops 1040 -> 840.
    // Browser immediately clamps scrollTop from 1000 -> 840 and fires `scroll` BEFORE ResizeObserver.
    m2Height = 120;
    act(() => {
      geom.setScrollTop(840);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    // Must restore immediately to 1000 - 200 = 800, preserving m-10's exact offset!
    expect(geom.getScrollTop()).toBe(800);
    expect(geom.offsetOf('m-10')).toBe(m10Before);

    // Subsequent ResizeObserver callback must be a no-op (no double subtraction).
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(800);
    expect(geom.offsetOf('m-10')).toBe(m10Before);
  });

  it('re-attaches follow-bottom when detached content shrinks to non-overflowing (maxTop === 0 at scrollTop === 0 or 0 < maxTop <= 2)', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(4));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let rowHeight = 250; // 4 * 250 = 1000 (> 600 clientHeight)
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key.startsWith('live') ? 320 + streamExtra : rowHeight),
    });

    // Pin to bottom, then scroll all the way up to scrollTop === 0 (detached).
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
      geom.setScrollTop(0);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

    // Case 1: Content shrinks to fit without overflow (4 * 120 = 480 <= 600).
    // Because scrollTop was already 0, the browser emits NO scroll event — only ResizeObserver runs.
    rowHeight = 120;
    geom.fireColumnResize();
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

    // Next streaming turn overflows viewport -> must automatically follow bottom!
    act(() => {
      streamExtra = 180;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'reattach-live-1',
        event: { type: 'text', data: { text: 'Streaming after non-overflow shrink', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);

    // Case 2: Detach again while overflowing, then shrink to 0 < maxTop <= 2 (602 vs 600).
    act(() => {
      scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
      geom.setScrollTop(100);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

    // Shrink total height to 602 (maxTop = 2): scroll event clamps to 2 and ResizeObserver fires.
    rowHeight = 120; // 4 * 120 = 480 + live(122) = 602 -> maxTop = 2
    streamExtra = -198;
    act(() => {
      geom.setScrollTop(2);
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    geom.fireColumnResize();
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

    // Further streaming growth must follow bottom cleanly.
    act(() => {
      streamExtra = 400;
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'reattach-live-1',
        event: { type: 'text', data: { text: 'More streaming after 2px spacer shrink', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);
  });

  it('follows idle content that grows late, but keeps something the reader just opened in view', () => {
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const heights: Record<string, number> = {};
    const geom = installGeometry(scrollEl, { getRowHeight: (key) => heights[key] ?? 120 });
    const button = () => container.querySelector('.nara-scroll-bottom-btn');
    geom.fireColumnResize();
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // An image in a finished turn loads: the reader never moved, so the end stays in view.
    heights['m-12'] = 380;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);
    expect(button()).toBeNull();

    // The same growth right after pressing a control is the reader opening it.
    const openedAt = geom.getScrollTop();
    act(() => {
      scrollEl
        .querySelector('[data-transcript-key="m-12"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    heights['m-12'] = 700;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(openedAt);
    expect(button()).not.toBeNull();

    // And from then on the visible rows stay put.
    const before = geom.offsetOf('m-12');
    heights['m-2'] = 300;
    geom.fireColumnResize();
    expect(geom.offsetOf('m-12')).toBe(before);
  });

  it('does not trigger transcript anchor layout scans on composer keystrokes while detached', async () => {
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const onSend = vi.fn(async () => undefined);

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} onSend={onSend} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const geom = installGeometry(scrollEl);

    // Detach into the middle of the transcript so readAnchorRef is populated.
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      geom.setScrollTop(360);
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    const proseMirror = container.querySelector('.ProseMirror') as
      | (HTMLElement & {
          editor?: {
            commands: {
              insertContent: (content: string) => boolean;
              clearContent: () => boolean;
            };
          };
        })
      | null;
    expect(proseMirror?.editor).toBeTruthy();

    const sendBtn = () => container.querySelector<HTMLButtonElement>('.nara-send-circle')!;
    expect(sendBtn().disabled).toBe(true);

    const anchorQueries: string[] = [];
    const origQuerySelector = scrollEl.querySelector.bind(scrollEl);
    const querySpy = vi.spyOn(scrollEl, 'querySelector').mockImplementation(((selector: string) => {
      if (selector.includes('data-transcript-key')) {
        anchorQueries.push(selector);
      }
      return origQuerySelector(selector);
    }) as typeof scrollEl.querySelector);

    try {
      // Type 1st character (flips empty -> non-empty), subsequent characters, clear, and slash trigger.
      for (const ch of ['h', 'e', 'l', 'l', 'o', ' ', 'w', 'o', 'r', 'l', 'd']) {
        await act(async () => {
          proseMirror!.editor!.commands.insertContent(ch);
        });
      }
      expect(sendBtn().disabled).toBe(false);
      expect(anchorQueries).toHaveLength(0);

      await act(async () => {
        proseMirror!.editor!.commands.clearContent();
      });
      expect(sendBtn().disabled).toBe(true);
      expect(anchorQueries).toHaveLength(0);

      await act(async () => {
        proseMirror!.editor!.commands.insertContent('/help');
      });
      expect(sendBtn().disabled).toBe(false);
      expect(anchorQueries).toHaveLength(0);

      // Replace with normal draft and verify send still reads the live draft text cleanly.
      await act(async () => {
        proseMirror!.editor!.commands.clearContent();
        proseMirror!.editor!.commands.insertContent('final message');
      });
      expect(anchorQueries).toHaveLength(0);
      await act(async () => {
        sendBtn().click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(onSend).toHaveBeenCalledWith(
        'final message',
        'send',
        [],
        expect.objectContaining({ clientId: expect.any(String) }),
      );
    } finally {
      querySpy.mockRestore();
    }
  });

  it('preserves a pinned disclosure on a short non-overflowing transcript across opening commits and history revalidation', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(2));
    const callbacks = makePushCallbacks();
    let captureAnchor: (() => void) | null = null;

    act(() => {
      root.render(
        <StoreBackedThreadView
          store={sessionStore}
          onRegisterScrollAnchorCapture={(fn) => {
            captureAnchor = fn;
          }}
        />,
      );
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let m2Height = 120;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      clientHeight: 600,
      getRowHeight: (key) =>
        key === 'm-2' ? m2Height : key.startsWith('live') ? 120 + streamExtra : 120,
    });
    geom.fireColumnResize();

    // Start an active streaming turn while the transcript still fits within the 600px viewport (360 <= 600).
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'short-pin-1',
        event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
      });
    });
    expect(geom.getScrollHeight()).toBe(600);

    // Click an inline disclosure inside m-2 (still non-overflowing on the first commit as the fold mounts collapsed).
    const toggle = mountDisclosureToggle(scrollEl, 'm-2');
    const m2TopBefore = geom.offsetOf('m-2');
    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    // First streaming commit while fold hasn't expanded yet (still non-overflowing): pin must survive!
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'short-pin-1',
        event: { type: 'text', data: { text: 'Second chunk before fold opens', isFinal: false } },
      });
    });

    // History revalidation occurring mid-opening (still non-overflowing) must also preserve the pin!
    expect(captureAnchor).not.toBeNull();
    act(() => {
      captureAnchor!();
      sessionStore.setMessages(makeHistory(2));
    });

    // Fold opens + streaming overflows past 600px -> clicked disclosure stays pinned, not yanked to bottom!
    m2Height = 520;
    streamExtra = 300;
    geom.fireColumnResize();
    expect(geom.getScrollHeight()).toBe(1060);
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
    expect(geom.getScrollTop()).toBe(0);
    expect(geom.offsetOf('m-2')).toBe(m2TopBefore);

    // Closing the fold + shrinking back below viewport re-attaches cleanly so later overflow follows bottom.
    act(() => {
      toggle.click();
    });
    m2Height = 120;
    streamExtra = 0;
    geom.fireColumnResize();
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
    streamExtra = 420;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);
    toggle.remove();
  });

  it('preserves a disclosure pin through transient overflow loss and delayed detail loading, releasing on collapse', () => {
    vi.useFakeTimers();
    try {
      const liveStore = new ThreadLiveStateStore();
      const sessionStore = new ThreadSessionStore(true);
      sessionStore.setThreadId(THREAD.id);
      sessionStore.setMessages(makeHistory(2));
      const callbacks = makePushCallbacks();

      act(() => {
        root.render(<StoreBackedThreadView store={sessionStore} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      let m2Height = 360;
      let streamExtra = 180;
      const geom = installGeometry(scrollEl, {
        clientHeight: 600,
        getRowHeight: (key) =>
          key === 'm-1'
            ? 240
            : key === 'm-2'
              ? m2Height
              : key.startsWith('live')
                ? 120 + streamExtra
                : 120,
      });
      geom.fireColumnResize();

      // Start overflowing (240 + 360 + 300 = 900 > 600, scrollTop = 300, m-2 at y = -60? No:
      // keep m-1 tall enough so m-2 header sits visibly inside the viewport at bottom).
      m2Height = 240;
      streamExtra = 180;
      geom.fireColumnResize();
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'transient-pin',
          event: { type: 'text', data: { text: 'Live turn with preview', isFinal: false } },
        });
      });
      // 240 + 240 + 300 = 780 > 600; scrollTop = 180, so m-2 top is 240 - 180 = 60px (visible!).
      expect(geom.getScrollHeight()).toBe(780);
      expect(geom.getScrollTop()).toBe(180);

      const toggle = mountDisclosureToggle(scrollEl, 'm-2');
      act(() => {
        toggle.click();
      });

      // Multi-frame shrink: first clamp to intermediate maxTop=80 (ResizeObserver runs before
      // clamp scroll event), then drop to <=2px overflow (240 + 120 + 242 = 602 => maxTop = 2),
      // again with ResizeObserver before clamp scroll event, then wait >1s for delayed details.
      m2Height = 140;
      scrollEl.scrollTop = 80;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(680);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      m2Height = 120;
      streamExtra = 122;
      scrollEl.scrollTop = 2;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(602);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      // Upward scroll to top of the 2px spacer (scrollTop=0, distance from maxTop=2) must also
      // preserve the expanded disclosure pin rather than falling through to spacer re-attach.
      scrollEl.scrollTop = 0;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      act(() => {
        vi.advanceTimersByTime(1500);
      });

      // Delayed work details / FoldSection finally expand past viewport -> must stay pinned, NOT jump to bottom!
      m2Height = 520;
      streamExtra = 300;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(1180);
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
      expect(geom.getScrollTop()).toBe(0);

      // Collapsing the disclosure while non-overflowing releases the pin and syncs scroll baseline,
      // even when detached at scrollTop > 0 and browser clamps scrollTop to 0 without emitting a scroll event!
      act(() => {
        toggle.click();
      });
      m2Height = 120;
      streamExtra = 0;
      scrollEl.scrollTop = 0;
      geom.fireColumnResize();
      expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
      streamExtra = 420;
      geom.fireColumnResize();
      expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);

      // Also verify non-pinned shrink-reattach from detached scrollTop=60 syncs lastScrollTopRef so
      // streaming growth before a pending clamp scroll event does NOT false-detach at scrollTop=0.
      geom.setScrollTop(60);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
      streamExtra = 0;
      scrollEl.scrollTop = 0;
      geom.fireColumnResize();
      expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
      streamExtra = 450;
      geom.fireColumnResize();
      expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 600);
      toggle.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves an explicit #msg= deep-link anchor across viewport growth until dismissed by scrolling to bottom', async () => {
    const prevUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(
      null,
      '',
      `/threads/${THREAD.executorId}/${THREAD.sessionId}#msg=c-1`,
    );
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    try {
      const liveStore = new ThreadLiveStateStore();
      const sessionStore = new ThreadSessionStore(true);
      sessionStore.setThreadId(THREAD.id);
      sessionStore.setMessages(makeHistory(6));
      const callbacks = makePushCallbacks();
      const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));

      let scrollElRef: HTMLDivElement | null = null;
      HTMLElement.prototype.scrollIntoView = function () {
        if (!scrollElRef) return;
        scrollElRef.scrollTop = 100;
        scrollElRef.dispatchEvent(new Event('scroll'));
        scrollElRef.scrollTop = 0;
        scrollElRef.dispatchEvent(new Event('scroll'));
        scrollElRef.dispatchEvent(new Event('scrollend'));
      };

      await act(async () => {
        root.render(
          <StoreBackedThreadView
            store={sessionStore}
            hasMoreOlder
            onLoadOlder={onLoadOlder}
          />,
        );
        await Promise.resolve();
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      scrollElRef = scrollEl;
      let streamExtra = 0;
      const geom = installGeometry(scrollEl, {
        clientHeight: 400,
        getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
      });
      onLoadOlder.mockClear();

      // Re-trigger explicit deep-link jump from bottom (scrollTop = 320 -> 0, overflowing: 720 > 400).
      geom.setScrollTop(320);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      await act(async () => {
        window.dispatchEvent(new CustomEvent('nara:hash-anchor-jump'));
        await Promise.resolve();
      });
      expect(geom.getScrollTop()).toBe(0);
      expect(onLoadOlder).toHaveBeenCalled();

      // Viewport growth first clamps a positive scrollTop into the 1–2px spacer range (emitting a
      // browser scroll event), then grows to fit completely: neither step may steal an undismissed
      // #msg= deep-link anchor.
      geom.setScrollTop(100);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.setClientHeight(718);
      expect(scrollEl.clientHeight).toBe(718);
      expect(geom.getScrollHeight()).toBe(720);
      expect(geom.getScrollTop()).toBe(2);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.setClientHeight(900);
      expect(scrollEl.clientHeight).toBe(900);
      expect(geom.getScrollHeight()).toBe(900);
      expect(scrollEl.getBoundingClientRect().height).toBe(900);
      expect(geom.getScrollTop()).toBe(0);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.fireViewportResize();

      // First streaming commit still fits (840 <= 900 -> scrollHeight === 900), then overflows (1440 > 900):
      // linked message c-1 stays pinned at top (scrollTop = 0).
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'deeplink-turn',
          event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
        });
      });
      expect(geom.getScrollHeight()).toBe(900);
      streamExtra = 600;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(1440);
      expect(geom.getScrollTop()).toBe(0);
      const scrollBottomBtn = container.querySelector<HTMLButtonElement>('.nara-scroll-bottom-btn');
      expect(scrollBottomBtn).not.toBeNull();

      // Clicking scroll-to-bottom dismisses the #msg= deep link and re-attaches follow-bottom.
      act(() => {
        scrollBottomBtn!.click();
      });
      streamExtra = 900;
      geom.fireColumnResize();
      expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 900);
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it.each(['hashchange', 'popstate'] as const)(
    'keeps an initially non-overflowing #msg= deep link detached until cleared via %s, then re-attaches before single-commit overflow',
    async (clearEvent) => {
      const prevUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const basePath = `/threads/${THREAD.executorId}/${THREAD.sessionId}`;
      try {
        // 1) While #msg= remains active on an initially non-overflowing transcript, streaming growth stays detached.
        window.history.replaceState(null, '', `${basePath}#msg=c-1`);
        const liveStore1 = new ThreadLiveStateStore();
        const sessionStore1 = new ThreadSessionStore(true);
        sessionStore1.setThreadId(THREAD.id);
        sessionStore1.setMessages(makeHistory(3));
        const callbacks1 = makePushCallbacks();

        await act(async () => {
          root.render(<StoreBackedThreadView store={sessionStore1} />);
          await Promise.resolve();
        });
        const scrollEl1 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
        let streamExtra1 = 0;
        const geom1 = installGeometry(scrollEl1, {
          clientHeight: 600,
          getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra1 : 120),
        });
        // Initially non-overflowing: 3 * 120 = 360 <= 600 => scrollHeight === clientHeight === 600.
        expect(geom1.getScrollHeight()).toBe(600);
        expect(geom1.getScrollTop()).toBe(0);

        // First streaming commit fits (480 <= 600), then overflows (1080 > 600): stays pinned at scrollTop = 0.
        act(() => {
          pushThroughRuntime(liveStore1, sessionStore1, callbacks1, 'maker:event', {
            sessionId: THREAD.sessionId,
            persistId: 'short-deeplink-hold',
            event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
          });
        });
        expect(geom1.getScrollHeight()).toBe(600);
        streamExtra1 = 600;
        geom1.fireColumnResize();
        expect(geom1.getScrollHeight()).toBe(1080);
        expect(geom1.getScrollTop()).toBe(0);
        expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

        // 2) Clearing #msg= while initially non-overflowing immediately re-attaches so a single-commit direct overflow follows bottom.
        act(() => root.unmount());
        root = createRoot(container);
        window.history.replaceState(null, '', `${basePath}#msg=c-1`);
        const liveStore2 = new ThreadLiveStateStore();
        const sessionStore2 = new ThreadSessionStore(true);
        sessionStore2.setThreadId(THREAD.id);
        sessionStore2.setMessages(makeHistory(3));
        const callbacks2 = makePushCallbacks();

        await act(async () => {
          root.render(<StoreBackedThreadView store={sessionStore2} />);
          await Promise.resolve();
        });
        const scrollEl2 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
        const geom2 = installGeometry(scrollEl2, {
          clientHeight: 600,
          getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
        });
        expect(geom2.getScrollHeight()).toBe(600);

        // Clear #msg= with NO ResizeObserver event before the next commit.
        act(() => {
          window.history.replaceState(null, '', basePath);
          window.dispatchEvent(new Event(clearEvent));
        });

        // Single commit jumps directly from 360 -> 960 (> 600): must follow bottom immediately.
        act(() => {
          pushThroughRuntime(liveStore2, sessionStore2, callbacks2, 'maker:event', {
            sessionId: THREAD.sessionId,
            persistId: 'short-deeplink-cleared',
            event: { type: 'text', data: { text: 'Large single-commit reply', isFinal: false } },
          });
        });
        expect(geom2.getScrollHeight()).toBe(960);
        expect(geom2.getScrollTop()).toBe(360);
        expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

        // 3) Opening an overlay (/settings/general) temporarily replaces the URL without clearing the
        //    thread's #msg= anchor: returning via Back keeps the short transcript detached on overflow.
        act(() => root.unmount());
        root = createRoot(container);
        window.history.replaceState(null, '', `${basePath}#msg=c-1`);
        const liveStore3 = new ThreadLiveStateStore();
        const sessionStore3 = new ThreadSessionStore(true);
        sessionStore3.setThreadId(THREAD.id);
        sessionStore3.setMessages(makeHistory(3));
        const callbacks3 = makePushCallbacks();

        await act(async () => {
          root.render(<StoreBackedThreadView store={sessionStore3} />);
          await Promise.resolve();
        });
        const scrollEl3 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
        const geom3 = installGeometry(scrollEl3, {
          clientHeight: 600,
          getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
        });
        expect(geom3.getScrollHeight()).toBe(600);

        act(() => {
          window.history.replaceState(null, '', '/settings/general');
          window.dispatchEvent(new Event(clearEvent));
        });
        act(() => {
          window.history.replaceState(null, '', `${basePath}#msg=c-1`);
          window.dispatchEvent(new Event('popstate'));
        });

        act(() => {
          pushThroughRuntime(liveStore3, sessionStore3, callbacks3, 'maker:event', {
            sessionId: THREAD.sessionId,
            persistId: 'short-deeplink-overlay-return',
            event: { type: 'text', data: { text: 'Large reply after closing overlay', isFinal: false } },
          });
        });
        expect(geom3.getScrollHeight()).toBe(960);
        expect(geom3.getScrollTop()).toBe(0);
        expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

        // 4) Switching to another thread tab (e.g. Files) and back to Chat strips #msg= via
        //    writeRouteToHistory without firing hashchange/popstate: returning to Chat must
        //    reconcile the cleared hash and resume bottom-following when non-overflowing.
        if (clearEvent === 'hashchange') {
          act(() => root.unmount());
          root = createRoot(container);
          window.history.replaceState(null, '', `${basePath}#msg=c-1`);
          const liveStore4 = new ThreadLiveStateStore();
          const sessionStore4 = new ThreadSessionStore(true);
          sessionStore4.setThreadId(THREAD.id);
          sessionStore4.setMessages(makeHistory(3));
          const callbacks4 = makePushCallbacks();
          const filesTab = [{ id: 'files', kind: 'files' as const, title: 'Files' }];

          await act(async () => {
            root.render(
              <StoreBackedThreadView store={sessionStore4} featureTabs={filesTab} activeTabId="chat" />,
            );
            await Promise.resolve();
          });
          const scrollEl4 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
          const geom4 = installGeometry(scrollEl4, {
            clientHeight: 600,
            getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
          });
          expect(geom4.getScrollHeight()).toBe(600);

          // Simulate syncActiveThreadTabInUrl: Chat -> Files (?tab=files, drops #msg= without hashchange) -> Chat.
          await act(async () => {
            writeRouteToHistory({
              kind: 'threads',
              statusMode: 'active',
              threadId: THREAD.id,
              tabId: 'files',
            });
            root.render(
              <StoreBackedThreadView store={sessionStore4} featureTabs={filesTab} activeTabId="files" />,
            );
            await Promise.resolve();
          });
          await act(async () => {
            writeRouteToHistory({
              kind: 'threads',
              statusMode: 'active',
              threadId: THREAD.id,
            });
            root.render(
              <StoreBackedThreadView store={sessionStore4} featureTabs={filesTab} activeTabId="chat" />,
            );
            await Promise.resolve();
          });
          expect(window.location.hash).toBe('');

          act(() => {
            pushThroughRuntime(liveStore4, sessionStore4, callbacks4, 'maker:event', {
              sessionId: THREAD.sessionId,
              persistId: 'short-deeplink-tab-return',
              event: { type: 'text', data: { text: 'Large reply after tab round-trip', isFinal: false } },
            });
          });
          expect(geom4.getScrollHeight()).toBe(960);
          expect(geom4.getScrollTop()).toBe(360);
          expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

          // Navigating back to the same #msg=c-1 after the tab round-trip must re-anchor and
          // stay detached on subsequent streaming growth (not skipped as already anchored).
          act(() => root.unmount());
          root = createRoot(container);
          window.history.replaceState(null, '', `${basePath}#msg=c-1`);
          const liveStore5 = new ThreadLiveStateStore();
          const sessionStore5 = new ThreadSessionStore(true);
          sessionStore5.setThreadId(THREAD.id);
          sessionStore5.setMessages(makeHistory(3));
          const callbacks5 = makePushCallbacks();

          await act(async () => {
            root.render(
              <StoreBackedThreadView store={sessionStore5} featureTabs={filesTab} activeTabId="chat" />,
            );
            await Promise.resolve();
          });
          const scrollEl5 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
          const geom5 = installGeometry(scrollEl5, {
            clientHeight: 600,
            getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
          });
          await act(async () => {
            writeRouteToHistory({
              kind: 'threads',
              statusMode: 'active',
              threadId: THREAD.id,
              tabId: 'files',
            });
            root.render(
              <StoreBackedThreadView store={sessionStore5} featureTabs={filesTab} activeTabId="files" />,
            );
            await Promise.resolve();
          });
          await act(async () => {
            writeRouteToHistory({
              kind: 'threads',
              statusMode: 'active',
              threadId: THREAD.id,
            });
            root.render(
              <StoreBackedThreadView store={sessionStore5} featureTabs={filesTab} activeTabId="chat" />,
            );
            await Promise.resolve();
          });
          await act(async () => {
            window.history.replaceState(null, '', `${basePath}#msg=c-1`);
            window.dispatchEvent(new Event('hashchange'));
            await Promise.resolve();
          });
          act(() => {
            pushThroughRuntime(liveStore5, sessionStore5, callbacks5, 'maker:event', {
              sessionId: THREAD.sessionId,
              persistId: 'short-deeplink-revisit-after-tab',
              event: { type: 'text', data: { text: 'Large reply after revisiting #msg=c-1', isFinal: false } },
            });
          });
          expect(geom5.getScrollHeight()).toBe(960);
          expect(geom5.getScrollTop()).toBe(0);
          expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
        }
      } finally {
        window.history.replaceState(null, '', prevUrl);
      }
    },
  );

  it('keeps an active ThreadFindBar match detached when viewport grows to fit, then re-attaches when cleared', () => {
    vi.useFakeTimers();
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(6));
    const callbacks = makePushCallbacks();
    const restoreFindRects = installFakeFindRangeRects();
    try {
      act(() => {
        root.render(<StoreBackedThreadView store={sessionStore} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      let streamExtra = 0;
      const geom = installGeometry(scrollEl, {
        clientHeight: 400,
        getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
      });
      geom.fireColumnResize();
      // Start overflowing: 6 * 120 = 720 > 400.
      expect(geom.getScrollHeight()).toBe(720);

      // Open in-thread find bar (Mod+F) and search for "Message 1" while overflowing.
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      });
      const findInput = container.querySelector<HTMLInputElement>('.nara-find-input');
      expect(findInput).not.toBeNull();
      setFindInputValue(findInput!, 'Message 1');
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(container.querySelector('.nara-find-count')?.textContent).toContain('1');

      // Viewport growth clamps a positive scrollTop into the 1–2px spacer range (emitting a
      // browser scroll event), then grows enough to fit the entire transcript:
      // active search match pin must survive both the spacer-range clamp and viewport growth!
      scrollEl.scrollTop = 100;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.setClientHeight(718);
      expect(scrollEl.clientHeight).toBe(718);
      expect(geom.getScrollHeight()).toBe(720);
      expect(geom.getScrollTop()).toBe(2);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.setClientHeight(900);
      expect(scrollEl.clientHeight).toBe(900);
      expect(geom.getScrollHeight()).toBe(900);
      expect(scrollEl.getBoundingClientRect().height).toBe(900);
      expect(geom.getScrollTop()).toBe(0);
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.fireViewportResize();

      // Streaming commit fits (840 <= 900 -> scrollHeight === 900), then overflows (1440 > 900):
      // selected search match stays in view (scrollTop = 0), NOT jumped to bottom.
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'find-turn',
          event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
        });
      });
      expect(geom.getScrollHeight()).toBe(900);
      streamExtra = 600;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(1440);
      expect(geom.getScrollTop()).toBe(0);
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

      // Shrink back to fit while Find is still active (stays detached), then clear the query:
      // immediately re-attaches without needing another resize before overflowing again.
      streamExtra = 0;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(900);
      setFindInputValue(findInput!, '');
      streamExtra = 600;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(1440);
      expect(geom.getScrollTop()).toBe(540);
      expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
    } finally {
      restoreFindRects();
      vi.useRealTimers();
    }
  });

  it.each(['clear', 'close'] as const)(
    'keeps an initially non-overflowing ThreadFindBar match detached while active, then re-attaches on %s before single-commit overflow',
    (releaseMode) => {
      vi.useFakeTimers();
      const restoreFindRects = installFakeFindRangeRects();
      try {
        // 1) Initially non-overflowing transcript: active Find match stays detached across fit -> overflow growth.
        const liveStore1 = new ThreadLiveStateStore();
        const sessionStore1 = new ThreadSessionStore(true);
        sessionStore1.setThreadId(THREAD.id);
        sessionStore1.setMessages(makeHistory(3));
        const callbacks1 = makePushCallbacks();

        act(() => {
          root.render(<StoreBackedThreadView store={sessionStore1} />);
        });
        const scrollEl1 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
        let streamExtra1 = 0;
        const geom1 = installGeometry(scrollEl1, {
          clientHeight: 600,
          getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra1 : 120),
        });
        expect(geom1.getScrollHeight()).toBe(600);

        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
        });
        const findInput1 = container.querySelector<HTMLInputElement>('.nara-find-input')!;
        setFindInputValue(findInput1, 'Message 1');
        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(container.querySelector('.nara-find-count')?.textContent).toContain('1');

        act(() => {
          pushThroughRuntime(liveStore1, sessionStore1, callbacks1, 'maker:event', {
            sessionId: THREAD.sessionId,
            persistId: 'short-find-hold',
            event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
          });
        });
        expect(geom1.getScrollHeight()).toBe(600);
        streamExtra1 = 600;
        geom1.fireColumnResize();
        expect(geom1.getScrollHeight()).toBe(1080);
        expect(geom1.getScrollTop()).toBe(0);
        expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

        // 2) Initially non-overflowing transcript: releasing Find immediately re-attaches even if the next
        //    single commit jumps directly into overflow with no intermediate ResizeObserver event.
        act(() => root.unmount());
        root = createRoot(container);
        const liveStore2 = new ThreadLiveStateStore();
        const sessionStore2 = new ThreadSessionStore(true);
        sessionStore2.setThreadId(THREAD.id);
        sessionStore2.setMessages(makeHistory(3));
        const callbacks2 = makePushCallbacks();

        act(() => {
          root.render(<StoreBackedThreadView store={sessionStore2} />);
        });
        const scrollEl2 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
        const geom2 = installGeometry(scrollEl2, {
          clientHeight: 600,
          getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
        });
        expect(geom2.getScrollHeight()).toBe(600);

        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
        });
        const findInput2 = container.querySelector<HTMLInputElement>('.nara-find-input')!;
        setFindInputValue(findInput2, 'Message 1');
        act(() => {
          vi.advanceTimersByTime(300);
        });
        expect(container.querySelector('.nara-find-count')?.textContent).toContain('1');

        if (releaseMode === 'clear') {
          setFindInputValue(findInput2, '');
        } else {
          const closeBtn = container.querySelector<HTMLButtonElement>('.nara-find-btn[aria-label="Close"]');
          expect(closeBtn).not.toBeNull();
          act(() => {
            closeBtn!.click();
          });
          expect(container.querySelector('.nara-find-bar')).toBeNull();
        }

        // Single commit jumps directly 360 -> 960 (> 600) with NO ResizeObserver in between: must follow bottom.
        act(() => {
          pushThroughRuntime(liveStore2, sessionStore2, callbacks2, 'maker:event', {
            sessionId: THREAD.sessionId,
            persistId: `short-find-${releaseMode}`,
            event: { type: 'text', data: { text: 'Large single-commit reply', isFinal: false } },
          });
        });
        expect(geom2.getScrollHeight()).toBe(960);
        expect(geom2.getScrollTop()).toBe(360);
        expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
      } finally {
        restoreFindRects();
        vi.useRealTimers();
      }
    },
  );

  it('does not re-attach on Find close when an expanded disclosure hold is still active', () => {
    vi.useFakeTimers();
    const restoreFindRects = installFakeFindRangeRects();
    try {
      const liveStore = new ThreadLiveStateStore();
      const sessionStore = new ThreadSessionStore(true);
      sessionStore.setThreadId(THREAD.id);
      sessionStore.setMessages(makeHistory(3));
      const callbacks = makePushCallbacks();

      act(() => {
        root.render(<StoreBackedThreadView store={sessionStore} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      const geom = installGeometry(scrollEl, {
        clientHeight: 600,
        getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
      });
      expect(geom.getScrollHeight()).toBe(600);

      // Expand an inline disclosure while non-overflowing, then also run Find and close Find.
      const toggle = mountDisclosureToggle(scrollEl, 'm-2');
      act(() => {
        toggle.click();
      });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      });
      const findInput = container.querySelector<HTMLInputElement>('.nara-find-input')!;
      setFindInputValue(findInput, 'Message 1');
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const closeBtn = container.querySelector<HTMLButtonElement>('.nara-find-btn[aria-label="Close"]')!;
      act(() => {
        closeBtn.click();
      });

      // Single-commit overflow must stay detached because the disclosure is still expanded.
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'compound-lock-turn',
          event: { type: 'text', data: { text: 'Large single-commit reply', isFinal: false } },
        });
      });
      expect(geom.getScrollHeight()).toBe(960);
      expect(geom.getScrollTop()).toBe(0);
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
      toggle.remove();
    } finally {
      restoreFindRects();
      vi.useRealTimers();
    }
  });

  it('keeps buddy folded-unread holdReadingPosition(..., false) detached after overflowing viewport grows to fit', async () => {
    const buddyThread: UnifiedThread = {
      ...THREAD,
      id: 'dev-1::buddy-fold-hold',
      sessionId: 'buddy-fold-hold',
      isBuddyThread: true,
    };
    const hostT0 = 1_000_000_000_000;
    const makePair = (n: number, relayed: boolean): RawMessage[] => [
      {
        id: `u-${n}`,
        clientId: `u-${n}`,
        role: 'user',
        content: `Ask ${n}`,
        createdAt: hostT0 + n * 1_000 - 500,
        ...(relayed ? { agentMeta: { origin: { kind: 'session', senderSessionTitle: 'CI' } } } : {}),
      },
      {
        id: `r-${n}`,
        clientId: `r-${n}`,
        role: 'assistant',
        content: `Reply ${n}`,
        createdAt: hostT0 + n * 1_000,
      },
    ];
    const buddy: BuddyProfile = {
      id: 'dev-1::buddy-fold-hold',
      botId: 'buddy-fold-hold',
      executorId: 'dev-1',
      executorName: 'Mac Studio',
      executorOnline: true,
      name: 'Clara',
      description: null,
      avatar: null,
      avatarColor: null,
      status: 'active',
      canonicalSessionId: buddyThread.sessionId,
      canonicalThreadId: buddyThread.id,
      sessionIds: [buddyThread.sessionId],
      lastActivityAt: 0,
      running: false,
      needsYou: false,
      readMarks: [
        {
          executorId: 'dev-1',
          botId: buddyThread.sessionId,
          threadId: buddyThread.id,
          lastReadAt: hostT0 + 4 * 1_000,
        },
      ],
    };

    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(buddyThread.id);
    const messages: RawMessage[] = [
      ...makePair(1, false),
      ...makePair(2, false),
      ...makePair(3, false),
      ...makePair(4, false),
      ...makePair(5, true),
      ...makePair(6, true),
      ...makePair(7, true),
      {
        id: 'end-user',
        clientId: 'end-user',
        role: 'user',
        content: 'Thanks',
        createdAt: hostT0 + 7 * 1_000 + 500,
      },
    ];
    sessionStore.setMessages(messages);
    const callbacks = makePushCallbacks();

    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore} thread={buddyThread} buddies={[buddy]} historyFresh={false} />,
      );
      await Promise.resolve();
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      clientHeight: 400,
      getRowHeight: (key) => (key.startsWith('live') ? 600 + streamExtra : 120),
    });

    // Re-render with fresh history so useBuddyConversationRead measures with installed overflowing geometry
    // (8 regular rows + 1 collapsed relay fold + 1 trailing user row = 10 * 120 = 1200 > 400)
    // and calls holdReadingPosition(..., false).
    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore} thread={buddyThread} buddies={[buddy]} historyFresh />,
      );
      await Promise.resolve();
    });
    expect(container.querySelector('.nara-relay-fold-head')?.getAttribute('aria-expanded')).toBe('false');
    expect(geom.getScrollHeight()).toBe(1200);

    // Viewport grows from overflowing (400) to non-overflowing (1400): folded unread hold must stay detached!
    geom.setClientHeight(1400);
    expect(geom.getScrollHeight()).toBe(1400);
    expect(geom.getScrollTop()).toBe(0);
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    geom.fireViewportResize();

    // New streaming reply overflows past 1400 (1200 + 600 = 1800 > 1400): must NOT jump past the unread fold.
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: buddyThread.sessionId,
        persistId: 'buddy-fold-live',
        event: { type: 'text', data: { text: 'New streaming reply after viewport grew', isFinal: false } },
      });
    });
    expect(geom.getScrollHeight()).toBe(1800);
    expect(geom.getScrollTop()).toBe(0);
    const scrollBottomBtn = container.querySelector<HTMLButtonElement>('.nara-scroll-bottom-btn');
    expect(scrollBottomBtn).not.toBeNull();

    // Clicking scroll-to-bottom explicitly releases the hold so subsequent growth follows bottom.
    act(() => {
      scrollBottomBtn!.click();
    });
    streamExtra = 300;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 1400);

    // 2) Removing the held unread fold (e.g. via message deletion / history replacement) after the
    //    buddy visit settles must release the hold so later streaming follows bottom instead of
    //    staying pinned at scrollTop = 0.
    act(() => root.unmount());
    root = createRoot(container);
    const liveStore2 = new ThreadLiveStateStore();
    const sessionStore2 = new ThreadSessionStore(true);
    sessionStore2.setThreadId(buddyThread.id);
    sessionStore2.setMessages(messages);
    const callbacks2 = makePushCallbacks();

    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore2} thread={buddyThread} buddies={[buddy]} historyFresh={false} />,
      );
      await Promise.resolve();
    });
    const scrollEl2 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const geom2 = installGeometry(scrollEl2, {
      clientHeight: 400,
      getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
    });
    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore2} thread={buddyThread} buddies={[buddy]} historyFresh />,
      );
      await Promise.resolve();
    });
    expect(container.querySelector('.nara-relay-fold-head')?.getAttribute('aria-expanded')).toBe('false');

    // History replacement removes the unread fold, leaving a non-overflowing transcript (2 * 120 = 240 <= 400).
    act(() => {
      sessionStore2.setMessages(makePair(1, false));
    });
    expect(container.querySelector('.nara-relay-fold-head')).toBeNull();
    expect(geom2.getScrollHeight()).toBe(400);

    // Single streaming commit overflows directly (240 + 600 = 840 > 400): must follow bottom (440px).
    act(() => {
      pushThroughRuntime(liveStore2, sessionStore2, callbacks2, 'maker:event', {
        sessionId: buddyThread.sessionId,
        persistId: 'buddy-fold-removed-live',
        event: { type: 'text', data: { text: 'Streaming after held fold removed', isFinal: false } },
      });
    });
    expect(geom2.getScrollHeight()).toBe(840);
    expect(geom2.getScrollTop()).toBe(440);
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

    // 3) Prepending an older relay turn changes the fold header's key while the unread reply
    //    remains folded (must keep holding), whereas removing the unread reply while keeping
    //    earlier turns in the same fold must release the hold so later streaming follows bottom.
    const buddyAfter5: BuddyProfile = {
      ...buddy,
      readMarks: [
        {
          executorId: 'dev-1',
          botId: buddyThread.sessionId,
          threadId: buddyThread.id,
          lastReadAt: hostT0 + 5 * 1_000,
        },
      ],
    };
    const endUserMsg = messages[messages.length - 1]!;
    const earlierRelayTurn: RawMessage[] = [
      {
        id: 'u-4-5',
        clientId: 'u-4-5',
        role: 'user',
        content: 'Ask 4.5',
        createdAt: hostT0 + 4_500 - 250,
        agentMeta: { origin: { kind: 'session', senderSessionTitle: 'CI' } },
      },
      {
        id: 'r-4-5',
        clientId: 'r-4-5',
        role: 'assistant',
        content: 'Reply 4.5',
        createdAt: hostT0 + 4_500,
      },
    ];

    // 3a) Prepend earlier relay turn after visit settles -> fold key changes, unread r-6 stays folded -> stays detached.
    act(() => root.unmount());
    root = createRoot(container);
    const liveStore3a = new ThreadLiveStateStore();
    const sessionStore3a = new ThreadSessionStore(true);
    sessionStore3a.setThreadId(buddyThread.id);
    sessionStore3a.setMessages(messages);
    const callbacks3a = makePushCallbacks();

    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore3a} thread={buddyThread} buddies={[buddyAfter5]} historyFresh={false} />,
      );
      await Promise.resolve();
    });
    const scrollEl3a = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const geom3a = installGeometry(scrollEl3a, {
      clientHeight: 400,
      getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
    });
    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore3a} thread={buddyThread} buddies={[buddyAfter5]} historyFresh />,
      );
      await Promise.resolve();
    });
    const prevFoldKey = container
      .querySelector<HTMLElement>('.nara-relay-fold-head')
      ?.getAttribute('data-transcript-key');

    // Replace with non-overflowing history whose fold now starts at earlierRelayTurn (new fold key) but still hides unread r-6.
    act(() => {
      sessionStore3a.setMessages([...earlierRelayTurn, ...makePair(5, true), ...makePair(6, true), endUserMsg]);
    });
    const nextFoldKey = container
      .querySelector<HTMLElement>('.nara-relay-fold-head')
      ?.getAttribute('data-transcript-key');
    expect(nextFoldKey).not.toBeNull();
    expect(nextFoldKey).not.toBe(prevFoldKey);
    expect(geom3a.getScrollHeight()).toBe(400);

    act(() => {
      pushThroughRuntime(liveStore3a, sessionStore3a, callbacks3a, 'maker:event', {
        sessionId: buddyThread.sessionId,
        persistId: 'buddy-fold-rekeyed-live',
        event: { type: 'text', data: { text: 'Streaming after relay fold rekeyed', isFinal: false } },
      });
    });
    expect(geom3a.getScrollHeight()).toBe(840);
    expect(geom3a.getScrollTop()).toBe(0);
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

    // 3b) Remove unread turns (6, 7) while retaining earlier read turns (4.5, 5) in the SAME fold
    //     (fold header key stays identical) -> releases hold and follows bottom.
    act(() => root.unmount());
    root = createRoot(container);
    const liveStore3b = new ThreadLiveStateStore();
    const sessionStore3b = new ThreadSessionStore(true);
    sessionStore3b.setThreadId(buddyThread.id);
    sessionStore3b.setMessages([
      ...makePair(1, false),
      ...makePair(2, false),
      ...makePair(3, false),
      ...makePair(4, false),
      ...earlierRelayTurn,
      ...makePair(5, true),
      ...makePair(6, true),
      ...makePair(7, true),
      endUserMsg,
    ]);
    const callbacks3b = makePushCallbacks();

    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore3b} thread={buddyThread} buddies={[buddyAfter5]} historyFresh={false} />,
      );
      await Promise.resolve();
    });
    const scrollEl3b = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    const geom3b = installGeometry(scrollEl3b, {
      clientHeight: 400,
      getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
    });
    await act(async () => {
      root.render(
        <StoreBackedThreadView store={sessionStore3b} thread={buddyThread} buddies={[buddyAfter5]} historyFresh />,
      );
      await Promise.resolve();
    });
    const heldFoldKey3b = container
      .querySelector<HTMLElement>('.nara-relay-fold-head')
      ?.getAttribute('data-transcript-key');
    expect(heldFoldKey3b).not.toBeNull();

    act(() => {
      sessionStore3b.setMessages([...earlierRelayTurn, ...makePair(5, true), endUserMsg]);
    });
    const remainingFoldHead3b = container.querySelector<HTMLElement>('.nara-relay-fold-head');
    expect(remainingFoldHead3b?.getAttribute('aria-expanded')).toBe('false');
    expect(remainingFoldHead3b?.getAttribute('data-transcript-key')).toBe(heldFoldKey3b);
    expect(geom3b.getScrollHeight()).toBe(400);

    act(() => {
      pushThroughRuntime(liveStore3b, sessionStore3b, callbacks3b, 'maker:event', {
        sessionId: buddyThread.sessionId,
        persistId: 'buddy-unread-removed-live',
        event: { type: 'text', data: { text: 'Streaming after unread reply removed from fold', isFinal: false } },
      });
    });
    expect(geom3b.getScrollHeight()).toBe(840);
    expect(geom3b.getScrollTop()).toBe(440);
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

    // 4) Global NARA_HASH_ANCHOR_JUMP_EVENT for an unrelated overlay fragment (e.g. /settings/shortcuts#section)
    //    must NOT discard a background buddy conversation's folded-unread hold.
    const prevUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    try {
      act(() => root.unmount());
      root = createRoot(container);
      const liveStore4 = new ThreadLiveStateStore();
      const sessionStore4 = new ThreadSessionStore(true);
      sessionStore4.setThreadId(buddyThread.id);
      sessionStore4.setMessages(messages);
      const callbacks4 = makePushCallbacks();

      await act(async () => {
        root.render(
          <StoreBackedThreadView store={sessionStore4} thread={buddyThread} buddies={[buddy]} historyFresh={false} />,
        );
        await Promise.resolve();
      });
      const scrollEl4 = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      const geom4 = installGeometry(scrollEl4, {
        clientHeight: 1400,
        getRowHeight: (key) => (key.startsWith('live') ? 600 : 120),
      });
      await act(async () => {
        root.render(
          <StoreBackedThreadView store={sessionStore4} thread={buddyThread} buddies={[buddy]} historyFresh />,
        );
        await Promise.resolve();
      });
      expect(geom4.getScrollHeight()).toBe(1400);

      // Navigate twice to the same Settings fragment (emits global NARA_HASH_ANCHOR_JUMP_EVENT).
      const settingsRoute = { kind: 'settings' as const, section: 'shortcuts' as const };
      act(() => {
        writeRouteToHistory(settingsRoute, false, null, { hash: '#section' });
        writeRouteToHistory(settingsRoute, false, null, { hash: '#section' });
      });

      act(() => {
        pushThroughRuntime(liveStore4, sessionStore4, callbacks4, 'maker:event', {
          sessionId: buddyThread.sessionId,
          persistId: 'buddy-overlay-jump-live',
          event: { type: 'text', data: { text: 'Streaming while overlay fragment repeated', isFinal: false } },
        });
      });
      expect(geom4.getScrollHeight()).toBe(1800);
      expect(geom4.getScrollTop()).toBe(0);
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
    } finally {
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('does not detach a short transcript on 2px spacer movement when ResizeObserver runs before scroll', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(2));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let rowExtra = 1.4;
    let streamExtra = 0;
    const geom = installGeometry(scrollEl, {
      clientHeight: 240,
      getRowHeight: (key) =>
        key === 'm-2' ? 120 + rowExtra : key.startsWith('live') ? 120 + streamExtra : 120,
    });
    // Record baseline contentHeight = 241.4, then settle at maxTop = 2 (scrollHeight = 242).
    geom.fireColumnResize();
    rowExtra = 2;
    geom.setScrollTop(2);
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Browser shifts scrollTop 2 -> 0 on the 2px spacer and ResizeObserver runs BEFORE the scroll
    // event (nextContentHeight = 242 vs prev = 241.4, maxTop = 2 <= NON_OVERFLOW_TOLERANCE_PX).
    scrollEl.scrollTop = 0;
    geom.fireColumnResize();
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Later streaming overflows past the viewport: must still follow bottom automatically!
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'spacer-turn',
        event: { type: 'text', data: { text: 'Live overflow after spacer resize', isFinal: false } },
      });
    });
    streamExtra = 300;
    geom.fireColumnResize();
    expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 240);
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();
  });

  describe('sending from a mobile keyboard', () => {
    const OPEN = 307;
    const CLOSED = 701;
    let growth: number;

    const mountPinned = async (props: Partial<Parameters<typeof StoreBackedThreadView>[0]> = {}) => {
      const store = new ThreadSessionStore(true);
      store.setThreadId(THREAD.id);
      store.setMessages(makeHistory(12));
      growth = 0;
      await act(async () => {
        root.render(<StoreBackedThreadView store={store} {...props} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      const geom = installGeometry(scrollEl, {
        clientHeight: OPEN,
        getRowHeight: (key) => (key === 'm-12' ? 120 + growth : 120),
      });
      geom.fireViewportResize();
      const scroll = () => act(() => void scrollEl.dispatchEvent(new Event('scroll')));
      geom.setScrollTop(geom.getScrollHeight());
      scroll();
      const gap = () => geom.getScrollHeight() - geom.getClientHeight() - geom.getScrollTop();
      const button = () => container.querySelector('.nara-scroll-bottom-btn');
      expect(gap()).toBe(0);
      return { store, scrollEl, geom, scroll, gap, button };
    };

    const send = async () => {
      const editor = (
        container.querySelector('.ProseMirror') as HTMLElement & {
          editor: { commands: { insertContent: (content: string) => boolean } };
        }
      ).editor;
      await act(async () => {
        editor.commands.insertContent('hello');
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('.nara-send-circle')!.click();
      });
    };

    const useSteppedFrames = () => {
      vi.useFakeTimers();
      vi.mocked(window.requestAnimationFrame).mockImplementation(
        (cb) => setTimeout(() => cb(16), 16) as unknown as number,
      );
      vi.mocked(window.cancelAnimationFrame).mockImplementation((id) => clearTimeout(id));
    };
    // Advance fake timers synchronously inside act(): awaiting advanceTimersByTimeAsync inside
    // async act() spans real macrotasks, so a Vitest test timeout can leave React's actScopeDepth
    // open and prevent subsequent tests' act() calls from flushing root.render().
    const advance = (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    };

    beforeEach(() => {
      localStorage.clear();
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    });
    afterEach(() => {
      delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
      vi.useRealTimers();
    });

    it.each(['scroll first', 'ResizeObserver first'])(
      'follows the bottom when the keyboard closes while content grows (%s)',
      async (order) => {
        const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));
        const { scrollEl, geom, scroll, gap, button } = await mountPinned({
          hasMoreOlder: true,
          onLoadOlder,
        });
        onLoadOlder.mockClear();

        geom.setClientHeight(CLOSED);
        growth = 200;
        expect(gap()).toBe(200);
        if (order === 'scroll first') scroll();
        else geom.fireViewportResize();
        expect(gap()).toBe(0);
        expect(button()).toBeNull();

        geom.setClientHeight(CLOSED - 34);
        growth = 300;
        scroll();
        geom.fireViewportResize();
        scroll();
        expect(gap()).toBe(0);
        expect(button()).toBeNull();
        expect(onLoadOlder).not.toHaveBeenCalled();

        act(() => {
          scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -3, bubbles: true }));
        });
        geom.setScrollTop(geom.getScrollTop() - 3);
        scroll();
        growth = 400;
        geom.fireColumnResize();
        expect(gap()).toBeGreaterThan(80);
      },
    );

    it('does not load older messages when closing the keyboard clamps into the load zone', async () => {
      const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));
      const { geom, scroll, gap } = await mountPinned({ hasMoreOlder: true, onLoadOlder });
      onLoadOlder.mockClear();
      geom.setClientHeight(1_200);
      scroll();
      expect(geom.getScrollTop()).toBe(240);
      expect(gap()).toBe(0);
      expect(onLoadOlder).not.toHaveBeenCalled();
    });

    it('loads older messages when the taller viewport is no longer filled', async () => {
      const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));
      const { geom, scroll } = await mountPinned({ hasMoreOlder: true, onLoadOlder });
      onLoadOlder.mockClear();
      geom.setClientHeight(1_500);
      scroll();
      geom.fireViewportResize();
      expect(onLoadOlder).toHaveBeenCalledTimes(1);
    });

    it('follows growth over 120px while waiting for the turn to start', async () => {
      const { store, geom, gap, button } = await mountPinned();
      act(() => store.patch({ awaitingTurnStart: true }));
      growth = 260;
      geom.fireColumnResize();
      expect(gap()).toBe(0);
      expect(button()).toBeNull();
    });

    it('follows growth over 120px while a sent message is still pending', async () => {
      const { geom, gap, button } = await mountPinned({ onSend: () => new Promise(() => undefined) });
      await send();
      growth = 260;
      geom.fireColumnResize();
      expect(gap()).toBe(0);
      expect(button()).toBeNull();
    });

    const wheelUp = (scrollEl: HTMLElement, px: number) =>
      act(() => {
        scrollEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -px, bubbles: true }));
        scrollEl.scrollTop -= px;
        scrollEl.dispatchEvent(new Event('scroll'));
      });

    it('undoes jumps nobody asked for after a send, on every device', async () => {
      const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));
      const { scrollEl, geom, scroll, gap, button } = await mountPinned({
        hasMoreOlder: true,
        onLoadOlder,
      });
      useSteppedFrames();
      await send();
      onLoadOlder.mockClear();

      geom.setScrollTop(0);
      scroll();
      expect(gap()).toBe(0);
      advance(600);
      // The keyboard finishes closing late, and WebKit rolls the scroll position back.
      geom.setClientHeight(CLOSED);
      geom.fireViewportResize();
      advance(600);
      geom.setScrollTop(0);
      scroll();
      expect(gap()).toBe(0);
      expect(button()).toBeNull();
      expect(onLoadOlder).not.toHaveBeenCalled();

      wheelUp(scrollEl, 50);
      advance(50);
      expect(gap()).toBe(50);
    });

    it('stays at the end when ResizeObserver runs before a rolled-back scroll event', async () => {
      const { geom, scroll, gap, button } = await mountPinned();
      useSteppedFrames();
      geom.setClientHeight(CLOSED);
      geom.fireViewportResize();
      geom.setScrollTop(40);
      scroll();
      expect(gap()).toBe(0);
      growth = 500;
      geom.fireColumnResize();
      expect(gap()).toBe(0);
      expect(button()).toBeNull();
    });

    it('holds the end while a touch composer loses focus before the send', async () => {
      const { geom, scroll, gap } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      const editor = container.querySelector<HTMLElement>('.ProseMirror')!;
      act(() => void editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
      geom.setScrollTop(200);
      scroll();
      expect(gap()).toBe(0);
    });

    it('still lets assistive tech and native find scroll a settled transcript', async () => {
      const { geom, scroll, gap, button } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      geom.setScrollTop(300);
      scroll();
      expect(geom.getScrollTop()).toBe(300);
      expect(gap()).toBeGreaterThan(120);
      expect(button()).not.toBeNull();
    });

    it('trims a long history once the send has settled, not in the middle of it', async () => {
      const trim = vi.fn();
      const { store, geom, gap } = await mountPinned({ onTrimToRecentWindow: trim });
      useSteppedFrames();
      act(() => store.setMessages(makeHistory(260)));
      advance(2_000);
      trim.mockClear();
      act(() => store.setMessages(makeHistory(261)));
      expect(trim).toHaveBeenCalledTimes(1);
      trim.mockClear();

      await send();
      act(() => store.setMessages(makeHistory(262)));
      geom.fireColumnResize();
      expect(trim).not.toHaveBeenCalled();
      expect(gap()).toBe(0);
      advance(2_000);
      expect(trim).toHaveBeenCalledTimes(1);
      expect(gap()).toBe(0);
    });

    it('still trims after returning to the end while the viewport is settling', async () => {
      const trim = vi.fn();
      const { store, scrollEl, geom, button } = await mountPinned({ onTrimToRecentWindow: trim });
      useSteppedFrames();
      vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
      wheelUp(scrollEl, 400);
      act(() => store.setMessages(makeHistory(260)));
      advance(2_000);
      expect(trim).not.toHaveBeenCalled();
      geom.setClientHeight(CLOSED);
      geom.fireViewportResize();
      act(() => (button() as HTMLButtonElement).click());
      expect(trim).not.toHaveBeenCalled();
      advance(2_500);
      expect(trim).toHaveBeenCalledTimes(1);
    });

    it('stays put while the reader types inside the transcript, then follows again', async () => {
      const { scrollEl, geom, gap } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      const editor = document.createElement('textarea');
      scrollEl.querySelector('[data-transcript-key="m-12"]')!.appendChild(editor);
      act(() => editor.focus());
      advance(2_000);
      const top = geom.getScrollTop();
      growth = 60;
      geom.fireColumnResize();
      expect(geom.getScrollTop()).toBe(top);
      act(() => editor.blur());
      expect(geom.getScrollTop()).toBe(top);
      advance(600);
      expect(gap()).toBe(0);
      editor.remove();
    });

    it('keeps what the reader opens straight from a field inside the transcript in view', async () => {
      const { scrollEl, geom, button } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      const field = document.createElement('input');
      const row = scrollEl.querySelector('[data-transcript-key="m-12"]')!;
      row.appendChild(field);
      act(() => field.focus());
      advance(1_000);
      const top = geom.getScrollTop();
      act(() => {
        field.blur();
        row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      growth = 400;
      geom.fireColumnResize();
      advance(2_000);
      expect(geom.getScrollTop()).toBe(top);
      expect(button()).not.toBeNull();
      field.remove();
    });

    it('lets a desktop find bar that resizes the page jump to a match right away', async () => {
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
      const { geom, scroll, gap } = await mountPinned();
      useSteppedFrames();
      geom.setClientHeight(OPEN - 40);
      geom.fireViewportResize();
      scroll();
      expect(gap()).toBe(0);
      geom.setScrollTop(300);
      scroll();
      advance(1_500);
      expect(geom.getScrollTop()).toBe(300);
    });

    it('keeps following when commits shorten and restore the transcript during typing inside', async () => {
      const { store, scrollEl, gap } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      const field = document.createElement('input');
      scrollEl.querySelector('.nara-thread-column')!.appendChild(field);
      act(() => field.focus());
      advance(1_500);
      const history = makeHistory(12);
      act(() => store.setMessages(history.slice(0, 9)));
      act(() => store.setMessages(history));
      act(() => field.blur());
      advance(1_000);
      expect(gap()).toBe(0);
      field.remove();
    });

    it('ignores an anchor captured before the send', async () => {
      let capture: (() => void) | null = null;
      const { store, scrollEl, geom, gap } = await mountPinned({
        onRegisterScrollAnchorCapture: (fn) => {
          capture = fn;
        },
      });
      wheelUp(scrollEl, 400);
      expect(gap()).toBe(400);
      capture!();
      await send();
      growth = 300;
      act(() => store.setMessages([...makeHistory(12), { ...makeHistory(1)[0]!, id: 'ack', clientId: 'ack' }]));
      geom.fireColumnResize();
      expect(gap()).toBe(0);
    });

    it('stays at the end when a sent row is swapped for its history row in two commits', async () => {
      const { store, geom, gap, button } = await mountPinned();
      useSteppedFrames();
      advance(2_000);
      const history = makeHistory(12);
      act(() => store.setMessages(history.slice(0, 9)));
      act(() => store.setMessages(history));
      expect(gap()).toBe(0);
      growth = 200;
      geom.fireColumnResize();
      expect(gap()).toBe(0);
      expect(button()).toBeNull();
    });

    it('keeps following after the row under the finger is replaced mid-touch', async () => {
      const { scrollEl, geom, gap } = await mountPinned();
      const row = scrollEl.querySelector<HTMLElement>('[data-transcript-key="m-12"]')!;
      const inner = document.createElement('span');
      row.appendChild(inner);
      act(
        () =>
          void inner.dispatchEvent(
            Object.assign(new Event('touchstart', { bubbles: true }), {
              touches: [{ clientY: 100 }],
            }),
          ),
      );
      inner.remove();
      act(
        () =>
          void inner.dispatchEvent(
            Object.assign(new Event('touchend', { bubbles: true }), { touches: [] }),
          ),
      );
      growth = 300;
      geom.fireColumnResize();
      expect(gap()).toBe(0);
    });

    it.each([
      ['touchstart', new Event('touchstart', { bubbles: true })],
      ['pointerdown', new Event('pointerdown', { bubbles: true })],
      ['wheel', new WheelEvent('wheel', { deltaY: -3, bubbles: true })],
    ])('hands the scroll back to the reader on %s', async (_type, gesture) => {
      const { scrollEl, geom, scroll, gap } = await mountPinned();
      useSteppedFrames();
      await send();
      advance(40);
      Object.assign(gesture, { touches: [{ clientY: 100 }] });
      act(() => void scrollEl.dispatchEvent(gesture));
      geom.setScrollTop(geom.getScrollTop() - 3);
      scroll();
      advance(200);
      expect(gap()).toBe(3);
    });
  });
});
