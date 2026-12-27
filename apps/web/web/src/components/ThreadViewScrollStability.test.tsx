// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { decodeRemotePush } from '../net/remoteEvents';
import { ThreadLiveStateStore } from '../net/threadLiveState';
import { ThreadSessionStore, type ThreadSessionRemotePushCallbacks } from '../threadSessionStore';
import type { RawMessage, UnifiedThread } from '../types';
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
  onSend = async () => undefined,
  onRegisterScrollAnchorCapture,
  hasMoreOlder = false,
  onLoadOlder,
}: {
  store: ThreadSessionStore;
  thread?: UnifiedThread;
  onSend?: Parameters<typeof ThreadView>[0]['onSend'];
  onRegisterScrollAnchorCapture?: Parameters<typeof ThreadView>[0]['onRegisterScrollAnchorCapture'];
  hasMoreOlder?: boolean;
  onLoadOlder?: Parameters<typeof ThreadView>[0]['onLoadOlder'];
}) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <I18nProvider initialLocale="en">
      <ThreadView
        activeThread={thread}
        featureTabs={[]}
        activeTabId="chat"
        messages={snap.messages}
        streaming={snap.streaming}
        pendingInteractions={snap.pendingInteractions}
        inputProjection={snap.inputProjection}
        inTurn={snap.inTurn}
        loadingMessages={false}
        hasMoreOlder={hasMoreOlder}
        onLoadOlder={onLoadOlder}
        shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
        shortcutBindings={{ findInThread: 'Mod+F' } as Parameters<typeof ThreadView>[0]['shortcutBindings']}
        onSelectTab={() => undefined}
        onCloseTab={() => undefined}
        onSend={onSend}
        onAbort={async () => undefined}
        onRegisterScrollAnchorCapture={onRegisterScrollAnchorCapture}
      />
    </I18nProvider>
  );
}

describe('ThreadView scroll stability during updates', () => {
  let container: HTMLDivElement;
  let root: Root;
  let resizeCallbacks: Map<Element, () => void>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.scrollIntoView = () => {};
    resizeCallbacks = new Map();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly cb: () => void) {}
        observe(el: Element) {
          resizeCallbacks.set(el, this.cb);
        }
        unobserve() {}
        disconnect() {}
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

  function installGeometry(
    scrollEl: HTMLDivElement,
    opts: {
      clientHeight?: number;
      getRowHeight?: (key: string) => number;
    } = {},
  ) {
    const clientHeight = opts.clientHeight ?? 600;
    const getRowHeight = opts.getRowHeight ?? (() => 120);
    let scrollTop = 0;

    const getRows = () =>
      [...scrollEl.querySelectorAll<HTMLElement>('[data-transcript-key]')].filter((node, i, arr) => {
        return !(i + 1 < arr.length && node.contains(arr[i + 1]!));
      });

    const getScrollHeight = () => {
      const rows = getRows();
      return Math.max(
        clientHeight,
        rows.reduce((sum, node) => sum + getRowHeight(node.dataset.transcriptKey ?? ''), 0),
      );
    };

    const getRowContentTop = (target: HTMLElement) => {
      let y = 0;
      for (const node of getRows()) {
        if (node === target) return y;
        y += getRowHeight(node.dataset.transcriptKey ?? '');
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
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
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
      if (this.hasAttribute('data-transcript-key') && scrollEl.contains(this)) {
        const h = getRowHeight(this.dataset.transcriptKey ?? '');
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
      return origGetRect.call(this);
    });

    return {
      col,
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
          resizeCallbacks.get(col)?.();
        });
      },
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

  it('detaches cleanly instead of tearing state when idle content grows >120px in ResizeObserver', () => {
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(12));
    const callbacks = makePushCallbacks();

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} />);
    });
    const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
    let m2Height = 120;
    let m12Height = 120;
    const geom = installGeometry(scrollEl, {
      getRowHeight: (key) => (key === 'm-2' ? m2Height : key === 'm-12' ? m12Height : 120),
    });

    // Pin to bottom in an idle (finished) turn and baseline the ResizeObserver viewport dimensions.
    geom.fireColumnResize();
    act(() => {
      geom.setScrollTop(geom.getScrollHeight());
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    const pinnedTop = geom.getScrollTop();
    expect(container.querySelector('.nara-scroll-bottom-btn')).toBeNull();

    // Async image/card in the finished turn grows m-12 by +260px (> 120px) without viewport change.
    m12Height = 380;
    geom.fireColumnResize();
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
    expect(geom.getScrollTop()).toBe(pinnedTop);

    // State must NOT be torn:
    // 1) Above-viewport layout change must keep the visible reading anchor (m-8) pinned.
    const m8Before = geom.offsetOf('m-8');
    expect(m8Before).not.toBeNull();
    m2Height = 300;
    geom.fireColumnResize();
    expect(geom.offsetOf('m-8')).toBe(m8Before);
    const anchoredTop = geom.getScrollTop();

    // 2) Starting a new streaming turn must NOT yank the reader to the bottom while the button is shown.
    act(() => {
      pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
        sessionId: THREAD.sessionId,
        persistId: 'after-idle-growth-1',
        event: { type: 'text', data: { text: 'New turn reply', isFinal: false } },
      });
    });
    expect(geom.getScrollTop()).toBe(anchoredTop);
    expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();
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
    const m2Row = scrollEl.querySelector<HTMLElement>('[data-transcript-key="m-2"]')!;
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => {
      toggle.setAttribute(
        'aria-expanded',
        toggle.getAttribute('aria-expanded') === 'true' ? 'false' : 'true',
      );
    };
    toggle.getBoundingClientRect = () => {
      const rowRect = m2Row.getBoundingClientRect();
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
    m2Row.appendChild(toggle);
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

      const m2Row = scrollEl.querySelector<HTMLElement>('[data-transcript-key="m-2"]')!;
      const toggle = document.createElement('button');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.onclick = () => {
        toggle.setAttribute(
          'aria-expanded',
          toggle.getAttribute('aria-expanded') === 'true' ? 'false' : 'true',
        );
      };
      toggle.getBoundingClientRect = () => {
        const rowRect = m2Row.getBoundingClientRect();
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
      m2Row.appendChild(toggle);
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

  it('aborts fallback submission if the draft changes while awaiting slash command ownership', async () => {
    let resolveCommands:
      | ((res: { commands: Array<{ name: string; description: string; source: 'builtin' }> }) => void)
      | null = null;
    vi.mocked(api.listSlashCommands).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCommands = resolve;
        }),
    );

    const slashThread: UnifiedThread = {
      ...THREAD,
      id: 'dev-1::sess-slash-race',
      sessionId: 'sess-slash-race',
      workingDir: '/work/cindy-slash-race',
      projectDir: '/work/cindy-slash-race',
    };
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(slashThread.id);
    sessionStore.setMessages(makeHistory(2));
    const onSend = vi.fn(async () => undefined);

    act(() => {
      root.render(<StoreBackedThreadView store={sessionStore} thread={slashThread} onSend={onSend} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const proseMirror = container.querySelector('.ProseMirror') as HTMLElement & {
      editor: { commands: { insertContent: (t: string) => boolean; clearContent: () => boolean } };
    };
    const sendBtn = container.querySelector<HTMLButtonElement>('.nara-send-circle')!;

    await act(async () => {
      proseMirror.editor.commands.insertContent('/plan');
    });
    // Click send while listSlashCommands is still pending (so ownsCommand awaits).
    act(() => {
      sendBtn.click();
    });
    expect(resolveCommands).not.toBeNull();
    // User edits the draft before slash command ownership resolves as runtime-owned (false).
    await act(async () => {
      proseMirror.editor.commands.clearContent();
      proseMirror.editor.commands.insertContent('edited while waiting');
    });
    await act(async () => {
      resolveCommands!({
        commands: [{ name: 'plan', description: 'Runtime plan', source: 'builtin' }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT send the newly typed draft on the stale submission!
    expect(onSend).not.toHaveBeenCalled();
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
      let clientHeight = 400;
      let streamExtra = 0;
      const geom = installGeometry(scrollEl, {
        clientHeight: 400,
        getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
      });
      Object.defineProperty(scrollEl, 'clientHeight', {
        get: () => clientHeight,
        configurable: true,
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
      clientHeight = 718;
      scrollEl.scrollTop = 2;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      clientHeight = 900;
      scrollEl.scrollTop = 0;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.fireColumnResize();

      // First streaming commit still fits (840 <= 900), then overflows (1440 > 900):
      // linked message c-1 stays pinned at top (scrollTop = 0).
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'deeplink-turn',
          event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
        });
      });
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

  it('keeps an active ThreadFindBar match detached when transcript fits initially OR when viewport grows to fit', () => {
    vi.useFakeTimers();
    const liveStore = new ThreadLiveStateStore();
    const sessionStore = new ThreadSessionStore(true);
    sessionStore.setThreadId(THREAD.id);
    sessionStore.setMessages(makeHistory(6));
    const callbacks = makePushCallbacks();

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
    try {
      act(() => {
        root.render(<StoreBackedThreadView store={sessionStore} />);
      });
      const scrollEl = container.querySelector<HTMLDivElement>('.nara-thread-scroll')!;
      let clientHeight = 400;
      let streamExtra = 0;
      const geom = installGeometry(scrollEl, {
        clientHeight: 400,
        getRowHeight: (key) => (key.startsWith('live') ? 120 + streamExtra : 120),
      });
      Object.defineProperty(scrollEl, 'clientHeight', {
        get: () => clientHeight,
        configurable: true,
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
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(findInput, 'Message 1');
        findInput!.dispatchEvent(new Event('input', { bubbles: true }));
      });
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
      clientHeight = 718;
      scrollEl.scrollTop = 2;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      clientHeight = 900;
      scrollEl.scrollTop = 0;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      geom.fireColumnResize();

      // Streaming commit fits (840 <= 900), then overflows (1440 > 900):
      // selected search match stays in view (scrollTop = 0), NOT jumped to bottom.
      act(() => {
        pushThroughRuntime(liveStore, sessionStore, callbacks, 'maker:event', {
          sessionId: THREAD.sessionId,
          persistId: 'find-turn',
          event: { type: 'text', data: { text: 'Initial live chunk', isFinal: false } },
        });
      });
      streamExtra = 600;
      geom.fireColumnResize();
      expect(geom.getScrollHeight()).toBe(1440);
      expect(geom.getScrollTop()).toBe(0);
      expect(container.querySelector('.nara-scroll-bottom-btn')).not.toBeNull();

      // Clearing the search query releases the active-find guard so viewport growth re-attaches cleanly.
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(findInput, '');
        findInput!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      streamExtra = 0;
      clientHeight = 900;
      geom.fireColumnResize();
      streamExtra = 600;
      geom.fireColumnResize();
      expect(geom.getScrollTop()).toBe(geom.getScrollHeight() - 900);
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
      vi.useRealTimers();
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
});
