// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import type { NaraRuntimeEvent } from '../net/runtime';
import { ThreadSessionStore } from '../threadSessionStore';
import { useRuntimeEvents } from './useRuntimeEvents';

const THREAD = 'dev-1::s-1';
const idle = { pendingQueue: [], queuePaused: false, error: null, errorRetryText: null };

describe('a task that is open while its computer goes away and returns', () => {
  let root: Root;
  let emit: (event: NaraRuntimeEvent) => void;
  let store: ThreadSessionStore;
  const loadMessagesForThread = vi.fn(async () => undefined);
  const subscribeActiveThread = vi.fn(async () => undefined);

  function Harness() {
    const leaveDeletedThreadRef = useRef(vi.fn());
    useRuntimeEvents({
      shared: {
        threadsRef: { current: [] },
        setThreads: vi.fn(),
        buddiesRef: { current: [] },
        setBuddies: vi.fn(),
        setRunners: vi.fn(),
        setSchedules: vi.fn(),
        setSyncDiag: vi.fn(),
        setPresenceCheck: vi.fn(),
        setLiveOnlineDeviceIds: vi.fn(),
        recentPresenceByDeviceRef: { current: new Map() },
        presenceEpochRef: { current: 0 },
        controllerStatusRef: { current: 'online' },
        diagSeqRef: { current: 1 },
      } as never,
      store,
      liveInteractionIds: {} as never,
      unsentRetryTracker: {} as never,
      tRef: { current: (key) => key },
      threadTabsRef: { current: {} },
      setThreadTabsByThread: vi.fn(),
      session: {
        pendingSubscribeThreadIdRef: { current: null },
        loadMessagesForThread,
        subscribeActiveThread,
      } as never,
      sync: { scheduleThreadsSync: vi.fn(), scheduleSchedulesSync: vi.fn() } as never,
      notifications: {} as never,
      pending: {} as never,
      leaveDeletedThreadRef,
    });
    return null;
  }

  const presence = (deviceId: string, online: boolean, becameConnectable = false) =>
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId, online, remoteControlEnabled: true, becameConnectable },
      } as NaraRuntimeEvent),
    );

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
      emit = listener;
      return () => undefined;
    });
    store = new ThreadSessionStore();
    store.setThreadId(THREAD);
    store.markFreshHistory(THREAD, { session: { status: 'active' } });
    store.applyReadInputProjection(THREAD, idle);
    root = createRoot(document.createElement('div'));
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('does not take a late answer from the old connection for the current state', () => {
    const readEpoch = store.readEpoch;
    presence('dev-1', false);
    presence('dev-1', true, true);
    expect(store.applyReadInputProjection(THREAD, idle, readEpoch)).toBe(false);
    store.markFreshHistory(THREAD, { session: { status: 'active' } }, readEpoch);
    expect(store.getSnapshot().turnTail).toBeNull();
    expect(store.getSnapshot().inputProjectionRead).toBe(false);
    store.applyReadInputProjection(THREAD, idle, store.readEpoch);
    expect(store.getSnapshot().inputProjectionRead).toBe(true);
  });

  it('is read again, because its turn may have ended with the app', () => {
    presence('dev-1', false);
    expect(store.getSnapshot()).toMatchObject({ turnTail: null, inputProjectionRead: false });
    // A copy from the live-state cache does not say what is queued now.
    store.applyInputProjection(THREAD, { ...idle });
    expect(store.getSnapshot().inputProjectionRead).toBe(false);
    expect(loadMessagesForThread).not.toHaveBeenCalled();
    presence('dev-1', true, true);
    expect(loadMessagesForThread).toHaveBeenCalledTimes(1);
    expect(loadMessagesForThread).toHaveBeenCalledWith(THREAD, expect.any(String), { silent: true });
    expect(subscribeActiveThread).toHaveBeenCalledWith(THREAD);
  });

  it('is read again when only the link was replaced', () => {
    const link = (type: 'link-closed' | 'link-accept', deviceId = 'dev-1') =>
      act(() =>
        emit({
          type,
          data: { deviceId, payload: { reason: 'transport-timeout' } },
        } as NaraRuntimeEvent),
      );
    link('link-accept');
    link('link-closed', 'dev-2');
    link('link-accept', 'dev-2');
    expect(store.getSnapshot().turnTail).not.toBeNull();
    link('link-closed');
    expect(store.getSnapshot()).toMatchObject({ turnTail: null, inputProjectionRead: false });
    expect(loadMessagesForThread).not.toHaveBeenCalled();
    link('link-accept');
    link('link-accept');
    expect(loadMessagesForThread).toHaveBeenCalledTimes(1);
  });

  it('is left alone by other computers and by repeated online reports', () => {
    presence('dev-2', false);
    presence('dev-2', true, true);
    presence('dev-1', true);
    expect(store.getSnapshot().turnTail).not.toBeNull();
    expect(loadMessagesForThread).not.toHaveBeenCalled();
  });
});
