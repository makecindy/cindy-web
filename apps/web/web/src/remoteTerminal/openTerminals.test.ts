// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_TERMINAL_PING_INTERVAL_MS } from '@cindy/device-link';
import { api } from '../api';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  type RemoteTerminalEvent,
  type WebTerminalRequest,
} from '../net/remoteTerminal';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import type { LiveTerminal } from './liveTerminal';
import { OpenTerminals, openTerminals } from './openTerminals';

const KEY = 'nara_kept_terminals_v1';

interface MockLiveTerminalOptions {
  threadId?: string;
  tabId?: string;
  deviceId?: string;
  sessionId?: string | null;
  title?: string;
  busy?: boolean;
  keptState?: 'exited' | 'unencrypted';
}

function makeLive(options: MockLiveTerminalOptions = {}) {
  const end = vi.fn();
  const leave = vi.fn();
  const terminal = {
    threadId: options.threadId ?? 't1',
    tabId: options.tabId ?? 'terminal',
    deviceId: options.deviceId ?? 'dev-1',
    sessionId: options.sessionId === undefined ? 'sess-1' : options.sessionId,
    title: options.title ?? 'Fix the build',
    busy: options.busy ?? true,
    keptState: options.keptState,
    end,
    leave,
  };
  return { terminal: terminal as unknown as LiveTerminal, end, leave };
}

describe('OpenTerminals', () => {
  let requests: Array<{ deviceId: string; request: WebTerminalRequest }>;
  let eventListeners: Set<(event: NaraRuntimeEvent) => void>;
  let requestHandler: (deviceId: string, request: WebTerminalRequest) => unknown;
  let instances: OpenTerminals[];

  const createManager = () => {
    const manager = new OpenTerminals();
    instances.push(manager);
    return manager;
  };
  const emit = (data: RemoteTerminalEvent) => {
    const payload: NaraRuntimeEvent = { type: 'remote-terminal', data };
    for (const listener of [...eventListeners]) listener(payload);
  };
  const reload = (page: OpenTerminals) => {
    page.leave();
    const next = createManager();
    next.start();
    return next;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    requests = [];
    eventListeners = new Set();
    instances = [];
    requestHandler = () => ({ ok: true });
    vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    });
    vi.spyOn(api, 'remoteTerminalRequest').mockImplementation(async (deviceId, request) => {
      requests.push({ deviceId, request });
      return requestHandler(deviceId, request);
    });
  });

  afterEach(() => {
    for (const manager of instances) manager.leave();
    openTerminals.end(() => true);
    openTerminals.leave();
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('hands shells across reloads, takes each once, and closes kept shells on end', () => {
    const page = createManager();
    const first = makeLive({ threadId: 't1', sessionId: 's-1', title: 'Fix the build' });
    const second = makeLive({ threadId: 't2', sessionId: 's-2', title: 'Fix the build' });
    page.add(first.terminal);
    page.add(second.terminal);
    expect(sessionStorage).toHaveLength(0);

    const next = reload(page);
    expect(sessionStorage).toHaveLength(0);
    // Shells not opened on the first reload are handed on again.
    const last = reload(next);
    expect(last.titlesOn('dev-1')).toEqual(['Fix the build']);
    const at = (threadId: string) => ({ threadId, tabId: 'terminal' });
    expect(last.takeKept(at('t3'), 'dev-1')).toBeNull();
    expect(last.takeKept(at('t2'), 'dev-1')).toBe('s-2');
    expect(last.takeKept(at('t2'), 'dev-1')).toBeNull();
    last.end(({ threadId }) => threadId === 't1');
    expect(requests.at(-1)).toEqual({
      deviceId: 'dev-1',
      request: { op: 'close', sessionId: 's-1' },
    });
    expect(last.takeKept(at('t1'), 'dev-1')).toBeNull();
    expect(eventListeners.size).toBe(0);
  });

  it('keeps a shell alive until the computer answers it is gone, and preserves gone across another reload', async () => {
    const page = createManager();
    page.add(makeLive({ sessionId: 's-1' }).terminal);

    const next = reload(page);
    const pings = () => requests.filter(({ request }) => request.op === 'ping').length;
    requestHandler = () => {
      throw Object.assign(new Error('timeout'), { code: 'INVOKE_TIMEOUT' });
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(pings()).toBe(1);
    expect(next.busy).toBe(true);

    requestHandler = () => {
      throw Object.assign(new Error('[IPC_ERROR] [REMOTE_TERMINAL_UNAVAILABLE] busy'), {
        code: 'IPC_ERROR',
        deviceAnswered: true,
      });
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(pings()).toBe(2);
    expect(next.busy).toBe(true);
    expect(next.titlesOn('dev-1')).toEqual(['Fix the build']);

    requestHandler = () => {
      throw Object.assign(new Error('[REMOTE_TERMINAL_NOT_FOUND] gone'), { deviceAnswered: true });
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(next.busy).toBe(false);
    expect(next.titlesOn('dev-1')).toEqual([]);
    expect(eventListeners.size).toBe(0);

    const before = pings();
    await vi.advanceTimersByTimeAsync(5 * REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(pings()).toBe(before);

    // Reloading again or hot-swapping must NOT resurrect a gone shell as running.
    const afterSwap = reload(next);
    expect(afterSwap.busy).toBe(false);
    expect(afterSwap.titlesOn('dev-1')).toEqual([]);
    expect(eventListeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(pings()).toBe(before);
    // Its tab still learns that there was a previous shell, so it can show the idle-closed banner.
    expect(afterSwap.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).toBe('s-1');
  });

  it.each([
    ['REMOTE_TERMINAL_DISABLED', '[IPC_ERROR] [REMOTE_TERMINAL_DISABLED] disabled'],
    ['REMOTE_DISABLED', '[IPC_ERROR] [REMOTE_DISABLED] disabled'],
    ['ACCESS_REVOKED', '[IPC_ERROR] [ACCESS_REVOKED] revoked'],
    ['CHANNEL_NOT_ALLOWED', '[IPC_ERROR] [CHANNEL_NOT_ALLOWED] unsupported'],
  ])('stops pinging kept terminals after definitive access refusal (%s)', async (_code, message) => {
    const page = createManager();
    page.add(makeLive({ sessionId: 's-1' }).terminal);
    const next = reload(page);

    requestHandler = () => {
      throw Object.assign(new Error(message), { code: 'IPC_ERROR', deviceAnswered: true });
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(next.busy).toBe(false);
    expect(next.titlesOn('dev-1')).toEqual([]);
    expect(eventListeners.size).toBe(0);

    const pingsBefore = requests.filter(({ request }) => request.op === 'ping').length;
    await vi.advanceTimersByTimeAsync(3 * REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(requests.filter(({ request }) => request.op === 'ping')).toHaveLength(pingsBefore);
  });

  it('preserves exited state from both ping replies and live terminals across reloads', async () => {
    const page = createManager();
    page.add(
      makeLive({
        threadId: 't-live',
        sessionId: 's-live',
        title: 'Live exited',
        busy: false,
        keptState: 'exited',
      }).terminal,
    );
    page.add(makeLive({ threadId: 't-kept', sessionId: 's-kept', title: 'Kept running' }).terminal);

    const afterFirst = reload(page);
    expect(afterFirst.busy).toBe(true);
    expect(afterFirst.titlesOn('dev-1')).toEqual(['Live exited', 'Kept running']);

    requestHandler = () => ({ ok: true, status: 'exited' });
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(afterFirst.busy).toBe(false);

    // Both exited shells survive a second reload without becoming busy again.
    const afterSecond = reload(afterFirst);
    expect(afterSecond.busy).toBe(false);
    expect(afterSecond.titlesOn('dev-1')).toEqual(['Live exited', 'Kept running']);
  });

  it('clears stale sessionStorage when onPageHide has no shells and validates stored entries', () => {
    sessionStorage.setItem(KEY, '[{"stale":true}]');
    const page = createManager();
    page.onPageHide();
    expect(sessionStorage.getItem(KEY)).toBeNull();

    sessionStorage.setItem(KEY, '{malformed json');
    page.start();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(page.busy).toBe(false);
    expect(eventListeners.size).toBe(0);

    sessionStorage.setItem(
      KEY,
      JSON.stringify([
        { threadId: 't1', tabId: 'terminal', deviceId: 'dev-1', sessionId: 's-1', title: 'Bad', state: 'bogus' },
        { threadId: 't2', tabId: 'terminal', deviceId: 'dev-1', sessionId: '', title: 'Empty' },
        { threadId: 't3', tabId: 'terminal', deviceId: 'dev-1', sessionId: 's-3', title: 'Good', state: 'gone' },
        { threadId: 't4', tabId: 'terminal', deviceId: 'dev-1', sessionId: 'ignored', title: 'Lost', state: 'unencrypted' },
      ]),
    );
    page.start();
    expect(page.busy).toBe(false);
    expect(page.titlesOn('dev-1')).toEqual([]);
    expect(page.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).toBeNull();
    expect(page.takeKept({ threadId: 't2', tabId: 'terminal' }, 'dev-1')).toBeNull();
    expect(page.takeKept({ threadId: 't3', tabId: 'terminal' }, 'dev-1')).toBe('s-3');
    expect(page.takeUnencrypted({ threadId: 't4', tabId: 'terminal' }, 'dev-1')).toBe(true);
  });

  it('detaches window listeners on leave and cleans up watchers on repeated start or empty kept list', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const page = createManager();
    page.add(makeLive({ sessionId: 's-1' }).terminal);
    page.onPageHide();

    const next = createManager();
    next.start();
    expect(eventListeners.size).toBe(1);

    // Repeating start() directly must preserve already-loaded shells and not leak timers or listeners.
    next.start();
    expect(eventListeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(requests.filter(({ request }) => request.op === 'ping')).toHaveLength(1);

    // Draining kept stops both timers and event subscriptions.
    expect(next.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).toBe('s-1');
    expect(eventListeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(requests.filter(({ request }) => request.op === 'ping')).toHaveLength(1);

    // leave() detaches both pagehide and pageshow listeners so old UI bundles do not linger.
    next.leave();
    const removedTypes = removeSpy.mock.calls.map(([type]) => type);
    expect(removedTypes).toContain('pagehide');
    expect(removedTypes).toContain('pageshow');
    expect(addSpy.mock.calls.filter(([type]) => type === 'pagehide').length).toBeGreaterThan(0);

    // Dispatching pagehide after leave() does not resurrect data from the left instance.
    sessionStorage.setItem(KEY, 'keep-me');
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage.getItem(KEY)).toBe('keep-me');
  });

  it('closes the old device shell on takeKept deviceId mismatch and checks deviceId in takeUnencrypted', () => {
    const page = createManager();
    page.add(makeLive({ threadId: 't1', deviceId: 'dev-1', sessionId: 's-1' }).terminal);
    page.add(
      makeLive({
        threadId: 't2',
        deviceId: 'dev-1',
        sessionId: null,
        busy: false,
        keptState: 'unencrypted',
      }).terminal,
    );

    const next = reload(page);
    expect(next.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-2')).toBeNull();
    expect(requests).toContainEqual({
      deviceId: 'dev-1',
      request: { op: 'close', sessionId: 's-1' },
    });
    expect(eventListeners.size).toBe(0);

    // Unencrypted entry for dev-1 must not alert dev-2, and is consumed cleanly.
    expect(next.takeUnencrypted({ threadId: 't2', tabId: 'terminal' }, 'dev-2')).toBe(false);
    expect(next.takeUnencrypted({ threadId: 't2', tabId: 'terminal' }, 'dev-1')).toBe(false);
  });

  it('stops watching when encryption is lost and sends no close for unencrypted or gone shells', async () => {
    const page = createManager();
    page.add(makeLive({ threadId: 't1', sessionId: 's-1' }).terminal);
    page.add(makeLive({ threadId: 't2', sessionId: 's-2' }).terminal);

    const next = reload(page);
    expect(eventListeners.size).toBe(1);
    emit({ deviceId: 'dev-1', sessionId: 's-1', event: { type: 'encryption-lost' } });
    expect(next.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).toBeNull();

    // Ping refuses s-2 for lack of encryption; watchers tear down automatically.
    requestHandler = () => {
      throw Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED });
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(eventListeners.size).toBe(0);
    expect(next.busy).toBe(false);
    expect(next.titlesOn('dev-1')).toEqual([]);

    const sentBeforeEnd = requests.length;
    next.end(() => true);
    expect(requests).toHaveLength(sentBeforeEnd);
    expect(next.takeUnencrypted({ threadId: 't2', tabId: 'terminal' }, 'dev-1')).toBe(false);
  });

  it('ignores stale in-flight ping replies after a kept shell was already taken', async () => {
    const page = createManager();
    page.add(makeLive({ sessionId: 's-1' }).terminal);
    const next = reload(page);

    let rejectPing!: (error: unknown) => void;
    requestHandler = () => new Promise((_, reject) => (rejectPing = reject));
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(next.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).toBe('s-1');

    rejectPing(Object.assign(new Error('gone'), { deviceAnswered: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(next.busy).toBe(false);
    expect(eventListeners.size).toBe(0);
  });

  it('clears persisted handoff when the browser restores the same page from bfcache', () => {
    const page = createManager();
    page.add(makeLive({ sessionId: 's-1' }).terminal);
    page.onPageHide();
    page.onPageShow(new Event('pageshow') as PageTransitionEvent);
    expect(sessionStorage).toHaveLength(1);
    page.onPageShow(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(sessionStorage).toHaveLength(0);
  });
});
