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

function StoreBackedThreadView({ store }: { store: ThreadSessionStore }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <I18nProvider initialLocale="en">
      <ThreadView
        activeThread={THREAD}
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
});
