// @vitest-environment jsdom
import { act, createElement, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppPreferences } from './app/useAppPreferences';
import { trackPointerDrag } from './pointerDrag';
import {
  RIGHT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_WIDTH_STORAGE_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  loadSidebarWidth,
} from './responsive';

function send(type: string, pointerId: number, extra: Record<string, unknown> = {}) {
  window.dispatchEvent(Object.assign(new Event(type), { pointerId, ...extra }));
}

describe('trackPointerDrag', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['pointerup', true],
    ['pointercancel', false],
  ])('ends once on %s with committed=%s and ignores other pointers', (type, committed) => {
    const onMove = vi.fn();
    const onEnd = vi.fn();
    trackPointerDrag(1, onMove, onEnd);
    send('pointermove', 2, { buttons: 1 });
    send('pointercancel', 2);
    send('pointerup', 2);
    expect(onEnd).not.toHaveBeenCalled();
    send('pointermove', 1, { buttons: 1 });
    send(type, 1);
    send('pointermove', 1, { buttons: 1 });
    send('pointerup', 1);
    send('pointercancel', 1);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onEnd.mock.calls).toEqual([[committed]]);
  });

  it.each([
    ['a move without a pressed button', () => send('pointermove', 1, { buttons: 0 })],
    ['the window losing focus', () => window.dispatchEvent(new Event('blur'))],
    [
      'the document becoming hidden',
      () => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      },
    ],
  ])('cancels once on %s', (_name, interrupt) => {
    const onMove = vi.fn();
    const onEnd = vi.fn();
    try {
      trackPointerDrag(1, onMove, onEnd);
      interrupt();
      interrupt();
      send('pointerup', 1);
      expect(onMove).not.toHaveBeenCalled();
      expect(onEnd.mock.calls).toEqual([[false]]);
    } finally {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    }
  });

  it('returns an idempotent cancel handle that detaches all global listeners', () => {
    const addWin = vi.spyOn(window, 'addEventListener');
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const addDoc = vi.spyOn(document, 'addEventListener');
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    const onMove = vi.fn();
    const onEnd = vi.fn();

    const cancel = trackPointerDrag(7, onMove, onEnd);
    expect(addWin).toHaveBeenCalledTimes(4);
    expect(addDoc).toHaveBeenCalledTimes(1);

    cancel();
    cancel();
    expect(removeWin).toHaveBeenCalledTimes(4);
    expect(removeDoc).toHaveBeenCalledTimes(1);

    send('pointermove', 7, { buttons: 1 });
    send('pointerup', 7);
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd.mock.calls).toEqual([[false]]);
  });
});

describe('sidebar resize pointer drag lifecycle', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useAppPreferences> | null = null;

  function Harness() {
    const authScopeKeyRef = useRef('u1');
    const signingOutScopeRef = useRef<string | null>(null);
    const shellSwipeBlockedRef = useRef(false);
    latest = useAppPreferences({
      authScopeKey: 'u1',
      authScopeKeyRef,
      isMac: true,
      signingOutScopeRef,
      shellSwipeBlockedRef,
      setAccountOpen: () => {},
    });
    return null;
  }

  function pointerEvent(overrides: {
    button?: number;
    pointerId?: number;
    pointerType?: string;
    clientX?: number;
    setPointerCapture?: ReturnType<typeof vi.fn>;
    releasePointerCapture?: ReturnType<typeof vi.fn>;
  } = {}) {
    const preventDefault = vi.fn();
    const currentTarget = {
      setPointerCapture: overrides.setPointerCapture ?? vi.fn(),
      releasePointerCapture: overrides.releasePointerCapture ?? vi.fn(),
    } as unknown as HTMLDivElement;
    return {
      button: overrides.button ?? 0,
      pointerId: overrides.pointerId ?? 1,
      pointerType: overrides.pointerType ?? 'mouse',
      clientX: overrides.clientX ?? 200,
      preventDefault,
      currentTarget,
    } as unknown as ReactPointerEvent<HTMLDivElement>;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(createElement(Harness)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    latest = null;
    vi.restoreAllMocks();
  });

  it('ignores secondary mouse buttons without mounting listeners or entering drag state', () => {
    const addWin = vi.spyOn(window, 'addEventListener');
    const rightClick = pointerEvent({ button: 2, pointerId: 3 });
    const middleClick = pointerEvent({ button: 1, pointerId: 4 });

    act(() => {
      latest!.startSidebarResize(rightClick);
      latest!.startRightSidebarResize(middleClick);
    });

    expect(rightClick.preventDefault).not.toHaveBeenCalled();
    expect(middleClick.preventDefault).not.toHaveBeenCalled();
    expect(latest!.resizingSidebar).toBe(false);
    expect(latest!.resizingRightSidebar).toBe(false);
    expect(addWin).not.toHaveBeenCalled();
  });

  it('supports touch/pen button=0 dragging, commits once on pointerup, and rolls back on cancel without saving', () => {
    const touchDown = pointerEvent({ button: 0, pointerId: 5, pointerType: 'touch', clientX: 200 });
    act(() => latest!.startSidebarResize(touchDown));
    expect(latest!.resizingSidebar).toBe(true);
    act(() => send('pointermove', 5, { clientX: 240, buttons: 1 }));
    expect(latest!.sidebarWidth).toBe(SIDEBAR_DEFAULT_WIDTH + 40);
    act(() => send('pointercancel', 5));
    expect(latest!.resizingSidebar).toBe(false);
    expect(latest!.sidebarWidth).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(loadSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);

    const penDown = pointerEvent({ button: 0, pointerId: 6, pointerType: 'pen', clientX: 200 });
    act(() => latest!.startSidebarResize(penDown));
    act(() => send('pointermove', 6, { clientX: 230, buttons: 1 }));
    act(() => send('pointerup', 6));
    expect(latest!.resizingSidebar).toBe(false);
    expect(latest!.sidebarWidth).toBe(SIDEBAR_DEFAULT_WIDTH + 30);
    expect(loadSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH + 30);
  });

  it('cancels the prior drag on overlapping pointerdown and cleans up listeners on unmount', () => {
    const setCapture = vi.fn();
    const releaseCapture = vi.fn();
    const first = pointerEvent({
      button: 0,
      pointerId: 10,
      clientX: 600,
      setPointerCapture: setCapture,
      releasePointerCapture: releaseCapture,
    });
    const second = pointerEvent({
      button: 0,
      pointerId: 11,
      clientX: 600,
      setPointerCapture: setCapture,
      releasePointerCapture: releaseCapture,
    });

    act(() => latest!.startRightSidebarResize(first));
    act(() => send('pointermove', 10, { clientX: 550, buttons: 1 }));
    expect(latest!.rightSidebarWidth).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH + 50);

    // Overlapping pointerdown cancels drag 10 (releasing its capture) and starts drag 11 cleanly.
    act(() => latest!.startRightSidebarResize(second));
    expect(releaseCapture).toHaveBeenCalledWith(10);
    expect(setCapture).toHaveBeenCalledWith(11);
    expect(latest!.resizingRightSidebar).toBe(true);

    // Events from drag 10 are now ignored; drag 11 moves from the original committed width.
    act(() => send('pointermove', 10, { clientX: 400, buttons: 1 }));
    act(() => send('pointermove', 11, { clientX: 570, buttons: 1 }));
    expect(latest!.rightSidebarWidth).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH + 30);

    // Unmounting mid-drag removes listeners, releases capture, and does not persist width.
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    act(() => root.unmount());
    expect(releaseCapture).toHaveBeenCalledWith(11);
    expect(removeWin).toHaveBeenCalledWith('pointermove', expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('pointerup', expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('pointercancel', expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('blur', expect.any(Function));
    expect(removeDoc).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(localStorage.getItem(RIGHT_SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it('cancels a delegated right-sidebar drag when cancelRightSidebarResize is called', () => {
    const setCapture = vi.fn();
    const releaseCapture = vi.fn();
    const down = pointerEvent({
      button: 0,
      pointerId: 12,
      clientX: 600,
      setPointerCapture: setCapture,
      releasePointerCapture: releaseCapture,
    });

    act(() => latest!.startRightSidebarResize(down));
    act(() => send('pointermove', 12, { clientX: 540, buttons: 1 }));
    expect(latest!.rightSidebarWidth).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH + 60);

    act(() => latest!.cancelRightSidebarResize());
    expect(latest!.resizingRightSidebar).toBe(false);
    expect(latest!.rightSidebarWidth).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH);
    expect(releaseCapture).toHaveBeenCalledWith(12);

    // Subsequent pointermove/pointerup after cancel do nothing and never persist.
    act(() => send('pointermove', 12, { clientX: 500, buttons: 1 }));
    act(() => send('pointerup', 12, { clientX: 500 }));
    expect(latest!.rightSidebarWidth).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH);
    expect(localStorage.getItem(RIGHT_SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
  });
});
