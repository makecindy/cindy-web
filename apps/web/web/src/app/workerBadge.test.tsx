// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import * as pwa from '../pwa';
import { LiveInteractionIds } from '../threadMarkRead';
import { SessionModelFieldRevisions } from '../threadSessionStore';
import type { UnifiedThread } from '../types';

const apiMocks = vi.hoisted(() => ({
  subscribeEvents: vi.fn<(listener: (event: NaraRuntimeEvent) => void) => () => void>(),
  listThreads: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  getCachedThreads: vi.fn<() => { threads: UnifiedThread[] } | null>(() => null),
  getInFlightLocalThreadDelete: vi.fn<() => Promise<void> | null>(() => null),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('./reloadAtHome', () => ({ reloadAtHome: vi.fn() }));

import { reloadAtHome } from './reloadAtHome';
import { useAppNotifications } from './useAppNotifications';
import {
  askUserDraftStore,
  clearAllInteractionDrafts,
  inputHandoffDraftStore,
  interactionSubmissionStore,
  issueConfirmDraftStore,
  planReviewDraftStore,
} from '../interactionQuestionModel';
import { withdrawnQuestionStore } from '../withdrawnQuestionStore';
import { useRuntimeEvents } from './useRuntimeEvents';

const REMOTE_LEAD = {
  leadDeviceId: 'dev-2',
  leadDeviceName: 'Office',
  leadSessionId: 'lead',
  leadTitle: 'Lead',
  workerLabel: 'W',
  releasedAt: null,
} as unknown as NonNullable<UnifiedThread['orcaRemoteLead']>;

function makeThread(sessionId: string, overrides: Partial<UnifiedThread> = {}): UnifiedThread {
  return {
    id: `dev-1::${sessionId}`,
    sessionId,
    executorId: 'dev-1',
    executorName: 'Mac',
    executorOnline: true,
    title: sessionId,
    preview: null,
    workingDir: '/repo',
    projectDir: '/repo',
    projectName: 'repo',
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
    ...overrides,
  };
}

const COMPLETED = { phase: 'completed', attention: true };
const QUESTION = { phase: 'needs-interaction', attention: true };

describe('app badge and Orca Workers', () => {
  let host: HTMLDivElement;
  let root: Root;
  let emit: (event: NaraRuntimeEvent) => void = () => {};
  let notifications: ReturnType<typeof useAppNotifications>;
  let scheduleThreadsSync: ReturnType<typeof vi.fn>;
  let setThreads: ReturnType<typeof vi.fn>;
  let threadState: UnifiedThread[];
  let forgetThreadSessionState: ReturnType<typeof vi.fn>;
  let forgetDeviceSessionState: ReturnType<typeof vi.fn>;
  let clearThreadSessionState: ReturnType<typeof vi.fn>;
  let threadsRef: { current: UnifiedThread[] };
  let runnersRef: { current: Array<{ deviceId: string; online: boolean; remoteControlEnabled: boolean }> };
  let rosterRef: { current: ReadonlySet<string> };
  let scopeRef: { current: string };
  let deepLinkRef: { current: UnifiedThread | null };
  let statusModeRef: { current: 'active' | 'archived' };

  function Harness() {
    const liveInteractionIds = useRef(new LiveInteractionIds()).current;
    const modelFieldRevisions = useRef(new SessionModelFieldRevisions()).current;
    const leaveDeletedThreadRef = useRef(vi.fn());
    notifications = useAppNotifications({
      authScopeKeyRef: { current: 'scope' },
      tabLeadershipRef: { current: 'leader' },
      routeRef: { current: { kind: 'threads', statusMode: 'active' } },
      threadTabsRef: { current: {} },
      getActiveThreadId: () => null,
      threadsRef,
      buddiesRef: { current: [] },
      orcaWorkerViewRef: { current: null },
      orcaRosterWorkerThreadIdsRef: rosterRef,
      tRef: { current: (key: string) => key },
      setAccountOpen: vi.fn(),
      setMobileDrawerOpen: vi.fn(),
      navigate: vi.fn(),
    } as never);
    useRuntimeEvents({
      shared: {
        threadsRef,
        setThreads,
        buddiesRef: { current: [] },
        setBuddies: vi.fn(),
        runnersRef,
        setRunners: vi.fn((update) => {
          runnersRef.current = typeof update === 'function' ? update(runnersRef.current) : update;
        }),
        setSchedules: vi.fn(),
        setFailedScheduleRunnerIds: vi.fn(),
        setScheduleListState: vi.fn(),
        setDeviceListState: vi.fn(),
        setLogs: vi.fn(),
        setSyncDiag: vi.fn(),
        diagSeqRef: { current: 1 },
        orcaRosterWorkerThreadIdsRef: rosterRef,
        authRef: { current: { authenticated: true, region: 'global', user: { id: 'u1', orgId: '' } } },
        setAuth: vi.fn(),
        authScopeKeyRef: scopeRef,
        authSessionGenRef: { current: 1 },
        lastControllerIssueSigRef: { current: null },
        deepLinkThreadRef: deepLinkRef,
        setDeepLinkThread: vi.fn(),
        setDeepLinkUnavailableId: vi.fn(),
        deepLinkInFlightRef: { current: new Set<string>() },
        deepLinkFailedKeyRef: { current: new Map<string, string>() },
        deepLinkCacheCheckedRef: { current: new Set<string>() },
        onlineEpochRef: { current: 1 },
        presenceEpochRef: { current: 1 },
        directoryEvidenceEpochRef: { current: 0 },
        runnersFreshRef: { current: true },
        recentPresenceByDeviceRef: { current: new Map() },
        setRunnersFreshTracked: vi.fn(),
        setLiveOnlineDeviceIds: vi.fn(),
        setPresenceCheck: vi.fn(),
        setCommandPaletteOpen: vi.fn(),
        setSearchOpen: vi.fn(),
        setSearchQuery: vi.fn(),
        setLoadingStatusSwitch: vi.fn(),
        controllerStatusRef: { current: 'online' },
        activeBuddyIdRef: { current: null },
        statusModeRef,
        limitPerRunnerRef: { current: 80 },
      } as never,
      store: {
        getTargetThreadId: () => null,
        applyRemotePush: vi.fn(() => false),
        freshRevision: 0,
      } as never,
      liveInteractionIds,
      unsentRetryTracker: {} as never,
      tRef: { current: (key) => key },
      threadTabsRef: { current: {} },
      setThreadTabsByThread: vi.fn(),
      session: {
        pendingSubscribeThreadIdRef: { current: null },
        subscribedThreadIdRef: { current: null },
        threadOpenEpochRef: { current: 1 },
        clearActiveThreadView: vi.fn(),
        forgetThreadSessionState,
        forgetDeviceSessionState,
        clearThreadSessionState,
        applySessionModelFieldsToThread: (
          targetThreadId: string,
          rawPatch: Record<string, unknown> | null | undefined,
          opts?: { authoritative?: boolean; readStartedAtRev?: number; freshRead?: true },
        ) => {
          const patchThread = modelFieldRevisions.preparePatch(targetThreadId, rawPatch, opts);
          if (!patchThread) return;
          threadsRef.current = threadsRef.current.map((item) => patchThread(item));
          if (deepLinkRef.current?.id === targetThreadId) {
            deepLinkRef.current = patchThread(deepLinkRef.current);
          }
          setThreads((prev: UnifiedThread[]) => {
            let anyChanged = false;
            const next = prev.map((item) => {
              const updated = patchThread(item);
              if (updated !== item) anyChanged = true;
              return updated;
            });
            return anyChanged ? next : prev;
          });
        },
      } as never,
      sync: {
        threadsSyncSeqRef: { current: 1 },
        liveSyncedStatusesRef: { current: new Set() },
        cleanSyncedStatusesRef: { current: new Set() },
        schedulesLiveSyncedRef: { current: false },
        resetScheduleSyncState: vi.fn(),
        scheduleThreadsSync,
        scheduleSchedulesSync: vi.fn(),
      } as never,
      notifications,
      pending: {} as never,
      leaveDeletedThreadRef,
    });
    return null;
  }

  const start = (threads: UnifiedThread[], roster: string[] = []) => {
    threadState = threads;
    threadsRef = { current: threads };
    rosterRef = { current: new Set(roster) };
    act(() => root.render(<Harness />));
    act(() => notifications.syncActiveAttentionSnapshot(threadsRef.current));
  };
  const push = (sessionId: string, payload: Record<string, unknown>) =>
    act(() =>
      emit({
        type: 'remote-push',
        data: { deviceId: 'dev-1', channel: 'local-db:sessions:activity', payload: { sessionId, ...payload } },
      }),
    );
  const settle = () => vi.setSystemTime(Date.now() + 1_000);
  const count = () => notifications.activeAttentionCount;
  const expectBadge = (expected: number) => {
    expect(count()).toBe(expected);
    act(() => notifications.syncActiveAttentionSnapshot(threadsRef.current));
    expect(count()).toBe(expected);
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    apiMocks.subscribeEvents.mockImplementation((listener) => {
      emit = listener;
      return () => {};
    });
    apiMocks.getCachedThreads.mockReturnValue(null);
    scheduleThreadsSync = vi.fn();
    runnersRef = {
      current: [{ deviceId: 'dev-1', online: true, remoteControlEnabled: true }],
    };
    threadState = [];
    setThreads = vi.fn((update: UnifiedThread[] | ((prev: UnifiedThread[]) => UnifiedThread[])) => {
      threadState = typeof update === 'function' ? update(threadState) : update;
    });
    forgetThreadSessionState = vi.fn();
    forgetDeviceSessionState = vi.fn();
    clearThreadSessionState = vi.fn();
    statusModeRef = { current: 'active' };
    scopeRef = { current: 'scope' };
    deepLinkRef = { current: null };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => root.unmount());
    host.remove();
  });

  it.each([
    ['a Worker on the same computer', { orcaRole: 'worker' as const, orcaLeadSessionId: 'lead' }],
    ['a Worker led from another computer', { orcaRemoteLead: REMOTE_LEAD }],
  ])('counts the question but not the completion of %s', (_name, worker) => {
    start([makeThread('w', worker), makeThread('plain')]);
    push('w', COMPLETED);
    expect(threadsRef.current[0]).toMatchObject({ needsYou: true, unreadAttention: true });
    expectBadge(0);
    push('plain', COMPLETED);
    expectBadge(1);
    push('w', QUESTION);
    expectBadge(2);
    push('w', COMPLETED);
    expectBadge(2);
    push('w', { phase: 'running', attention: false });
    expectBadge(1);
    push('w', { phase: 'error', attention: true, lastActivityAtMs: Date.now() });
    expectBadge(2);
  });

  it('counts a waiting plugin page once and never notifies for its phases', () => {
    vi.useFakeTimers();
    const show = vi.spyOn(pwa, 'showNaraNotification').mockResolvedValue(undefined as never);
    start([makeThread('page', { source: 'plugin-page' })]);
    const patchPhase = (pluginPageActivityPhase: string) =>
      act(() =>
        emit({
          type: 'remote-push',
          data: {
            deviceId: 'dev-1',
            channel: 'local-db:sessions:patched',
            payload: { sessionId: 'page', patch: { pluginPageActivityPhase } },
          },
        }),
      );
    patchPhase('running');
    expectBadge(0);
    patchPhase('needs-interaction');
    expectBadge(1);
    patchPhase('needs-interaction');
    expectBadge(1);
    push('page', { phase: 'completed', attention: false });
    expectBadge(1);
    push('page', { ...COMPLETED, completionNotification: 'silent' });
    expectBadge(1);
    patchPhase('running');
    expectBadge(0);
    patchPhase('idle');
    expectBadge(1);
    settle();
    push('page', { phase: 'completed', attention: false });
    expectBadge(0);
    expect(show).not.toHaveBeenCalled();
    expect(threadsRef.current[0]).toMatchObject({ running: false, pluginPageActivityPhase: 'idle' });
  });

  it('keeps a waiting plugin page counted while the archived list is shown', () => {
    statusModeRef.current = 'archived';
    start([]);
    const page = makeThread('page', {
      source: 'plugin-page',
      pluginPageActivityPhase: 'needs-interaction',
    });
    apiMocks.getCachedThreads.mockReturnValue({ threads: [page] });
    act(() => notifications.syncActiveAttentionSnapshot([page]));
    push('page', { phase: 'completed', attention: false });
    expect(count()).toBe(1);
  });

  it('ignores phases patched onto an archived page', () => {
    start([]);
    apiMocks.getCachedThreads.mockReturnValue({
      threads: [makeThread('page', { source: 'plugin-page', status: 'archived' })],
    });
    act(() =>
      emit({
        type: 'remote-push',
        data: {
          deviceId: 'dev-1',
          channel: 'local-db:sessions:patched',
          payload: { sessionId: 'page', patch: { pluginPageActivityPhase: 'needs-interaction' } },
        },
      }),
    );
    expect(count()).toBe(0);
  });

  it('looks up a page that starts waiting outside the cached active list', async () => {
    statusModeRef.current = 'archived';
    start([]);
    const waitingPatch = () =>
      act(async () =>
        emit({
          type: 'remote-push',
          data: {
            deviceId: 'dev-1',
            channel: 'local-db:sessions:patched',
            payload: { sessionId: 'page', patch: { pluginPageActivityPhase: 'needs-interaction' } },
          },
        }),
      );
    apiMocks.listThreads.mockResolvedValueOnce({
      threads: [
        makeThread('page', { source: 'plugin-page', pluginPageActivityPhase: 'needs-interaction' }),
      ],
      errors: [],
    });
    await waitingPatch();
    expect(apiMocks.listThreads).toHaveBeenLastCalledWith('active', 80, null, false, ['dev-1']);
    expect(count()).toBe(1);

    apiMocks.listThreads.mockResolvedValueOnce({ threads: [], errors: [] });
    await waitingPatch();
    expect(count()).toBe(0);
  });

  it('keeps a waiting page counted when its old error expires in the archived list', () => {
    statusModeRef.current = 'archived';
    start([]);
    act(() =>
      notifications.syncActiveAttentionSnapshot([
        makeThread('page', {
          source: 'plugin-page',
          pluginPageActivityPhase: 'needs-interaction',
          needsYou: true,
          hasError: true,
          unreadAttention: true,
        }),
      ]),
    );
    act(() =>
      emit({ type: 'thread-error-attention-expired', data: { threadIds: ['dev-1::page'] } }),
    );
    expect(count()).toBe(1);
  });

  it('forgets a running plugin page phase when its device goes offline', () => {
    const running = { source: 'plugin-page', pluginPageActivityPhase: 'running' } as const;
    start([makeThread('page', { ...running, needsYou: true, unreadAttention: true })]);
    deepLinkRef.current = makeThread('linked', running);
    expectBadge(0);
    const presence = (online: boolean) =>
      act(() =>
        emit({
          type: 'presence',
          data: { deviceId: 'dev-1', online, remoteControlEnabled: true } as never,
        }),
      );
    presence(false);
    expectBadge(1);
    expect(deepLinkRef.current.pluginPageActivityPhase).toBeUndefined();
    expect(threadsRef.current[0]).toMatchObject({ executorOnline: false });
    expect(threadsRef.current[0]!.pluginPageActivityPhase).toBeUndefined();
    presence(true);
    expect(threadsRef.current[0]!.pluginPageActivityPhase).toBeUndefined();
  });

  it('counts a released remote Worker as an ordinary task', () => {
    start([makeThread('w', { orcaRemoteLead: { ...REMOTE_LEAD, releasedAt: 5 } })]);
    push('w', COMPLETED);
    expectBadge(1);
  });

  it('waits for the list before counting a completion it cannot place', () => {
    start([]);
    push('new', COMPLETED);
    expectBadge(0);
    expect(scheduleThreadsSync).toHaveBeenCalledWith('activity-unlisted', false, ['dev-1']);
    const unread = { needsYou: true, unreadAttention: true };
    act(() => notifications.syncActiveAttentionSnapshot([makeThread('new', { ...unread, orcaRole: 'worker' })]));
    expect(count()).toBe(0);
    act(() => notifications.syncActiveAttentionSnapshot([makeThread('new', unread)]));
    expect(count()).toBe(1);
  });

  it('recognises an unlisted Worker from the open roster', () => {
    start([], ['dev-1::rostered']);
    push('rostered', COMPLETED);
    expect(count()).toBe(0);
    expect(scheduleThreadsSync).not.toHaveBeenCalled();
  });

  it('places a completion missing from the shown list through the cached active list', () => {
    start([]);
    apiMocks.getCachedThreads.mockReturnValue({ threads: [makeThread('plain'), makeThread('w', { orcaRole: 'worker' })] });
    push('w', COMPLETED);
    expect(count()).toBe(0);
    push('plain', COMPLETED);
    expect(count()).toBe(1);
    expect(scheduleThreadsSync).not.toHaveBeenCalled();
  });

  it('keeps an approval known only from the cached active list', () => {
    start([]);
    apiMocks.getCachedThreads.mockReturnValue({
      threads: [makeThread('w', { orcaRole: 'worker', needsYou: true, pendingInteractionCount: 1 })],
    });
    push('w', COMPLETED);
    expect(count()).toBe(1);
  });

  it('forgets a dismissed question through interaction-dismissed before a roster-only Worker fails and completes', () => {
    vi.useFakeTimers();
    start([], ['dev-1::w']);
    push('w', QUESTION);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() =>
      emit({
        type: 'remote-push',
        data: {
          deviceId: 'dev-1',
          channel: 'maker:interaction-dismissed',
          payload: { sessionId: 'w', requestId: 'req-1' },
        },
      }),
    );
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(false);
    push('w', { phase: 'error', attention: true, lastActivityAtMs: Date.now() });
    expect(count()).toBe(1);
    settle();
    push('w', COMPLETED);
    expect(count()).toBe(0);
  });

  it('starts the page again when another account takes over, but not after a sign-out', () => {
    start([]);
    const signIn = (id: string, avatarUrl?: string) =>
      act(() =>
        emit({
          type: 'auth',
          data: { authenticated: true, region: 'global', user: { id, orgId: '', avatarUrl } } as never,
        }),
      );
    signIn('u1', 'https://example.com/new.png');
    act(() =>
      emit({ type: 'auth', data: { authenticated: false, region: 'global', user: null } as never }),
    );
    signIn('u2');
    expect(reloadAtHome).not.toHaveBeenCalled();
    signIn('u3');
    expect(reloadAtHome).toHaveBeenCalledTimes(1);
  });

  it('clears open-question badge state on auth reset, delete, archive, error expiry, and runner removal', async () => {
    start([], ['dev-1::w']);

    push('w', QUESTION);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() =>
      emit({
        type: 'auth',
        data: { authenticated: false, region: 'global', user: null } as never,
      }),
    );
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.size).toBe(0);

    scopeRef.current = 'scope';
    push('w', QUESTION);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() =>
      emit({
        type: 'remote-push',
        data: {
          deviceId: 'dev-1',
          channel: 'local-db:sessions:patched',
          payload: { sessionId: 'w', patch: { status: 'deleted' } },
        },
      }),
    );
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(false);

    push('w', QUESTION);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() =>
      emit({
        type: 'remote-push',
        data: {
          deviceId: 'dev-1',
          channel: 'local-db:sessions:patched',
          payload: { sessionId: 'w', patch: { status: 'archived' } },
        },
      }),
    );
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(false);

    push('w', QUESTION);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() => emit({ type: 'thread-error-attention-expired', data: { threadIds: ['dev-1::w'] } }));
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(false);

    let resolveLookup!: (value: unknown) => void;
    apiMocks.listThreads.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );
    statusModeRef.current = 'archived';
    push('w', QUESTION);
    push('x', COMPLETED);
    expect(notifications.questionAttentionThreadIdsRef.current.has('dev-1::w')).toBe(true);
    act(() => emit({ type: 'runner-removed', data: { deviceId: 'dev-1' } }));
    expect(count()).toBe(0);
    expect(notifications.questionAttentionThreadIdsRef.current.size).toBe(0);
    await act(async () => {
      resolveLookup({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    expect(count()).toBe(0);
  });

  it('suppresses both app badge and OS notifications for a cached active Orca Worker while viewing archived tasks', () => {
    const showSpy = vi.spyOn(pwa, 'showNaraNotification').mockResolvedValue(undefined);
    const hiddenSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const origNotification = globalThis.Notification;
    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'granted' },
      configurable: true,
    });
    try {
      start([]);
      notifications.notificationsEnabledRef.current = true;
      statusModeRef.current = 'archived';
      apiMocks.getCachedThreads.mockReturnValue({
        threads: [
          makeThread('w-active', { orcaRole: 'worker', orcaLeadSessionId: 'lead' }),
          makeThread('plain-active'),
        ],
      });
      apiMocks.getCachedThreads.mockClear();
      push('w-active', { phase: 'running', attention: false });
      expect(apiMocks.getCachedThreads).not.toHaveBeenCalled();
      push('w-active', COMPLETED);
      expect(count()).toBe(0);
      expect(showSpy).not.toHaveBeenCalled();

      push('plain-active', { phase: 'running', attention: false });
      push('plain-active', COMPLETED);
      expect(count()).toBe(1);
      expect(showSpy).toHaveBeenCalledTimes(1);
      expect(showSpy.mock.calls[0]?.[0]).toMatchObject({ threadId: 'dev-1::plain-active' });
    } finally {
      Object.defineProperty(globalThis, 'Notification', {
        value: origNotification,
        configurable: true,
      });
      hiddenSpy.mockRestore();
      showSpy.mockRestore();
    }
  });

  describe('while archived tasks are shown', () => {
    const unread = { needsYou: true, unreadAttention: true };
    let answer: (res: unknown) => Promise<void>;
    const rows = (threads: UnifiedThread[], extra = {}) => ({ threads, errors: [], ...extra });

    beforeEach(() => {
      apiMocks.listThreads.mockReset().mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = (res) =>
              act(async () => {
                resolve(res);
              });
          }),
      );
      start([]);
      statusModeRef.current = 'archived';
      push('x', COMPLETED);
      expect(count()).toBe(0);
    });

    it.each([
      ['a Worker', { ...unread, orcaRole: 'worker' as const }, 0],
      ['an ordinary task', unread, 1],
      ['a Worker with an open approval', { needsYou: true, orcaRole: 'worker' as const, pendingInteractionCount: 1 }, 1],
      ['a task read meanwhile', {}, 0],
    ])('reads the active row before counting %s, leaving the shown list alone', async (_name, row, expected) => {
      expect(apiMocks.listThreads).toHaveBeenCalledWith('active', 80, null, false, ['dev-1']);
      await answer(rows([makeThread('x', row)]));
      expect(count()).toBe(expected);
      expect(threadsRef.current).toEqual([]);
      expect(scheduleThreadsSync).not.toHaveBeenCalled();
    });

    it.each([
      ['counts it when the device cannot answer', rows([], { errors: [{ executorId: 'dev-1' }] }), 1],
      ['counts it when the read is cancelled', rows([], { cancelled: true }), 1],
      ['leaves it out when the device has no such active task', rows([]), 0],
    ])('%s', async (_name, res, expected) => {
      await answer(res);
      expect(count()).toBe(expected);
    });

    it('lets newer activity win over a late answer', async () => {
      push('x', { phase: 'running', attention: false });
      await answer(rows([makeThread('x', unread)]));
      expect(count()).toBe(0);
    });

    it('drops the answer after the account changes', async () => {
      scopeRef.current = 'other';
      await answer(rows([makeThread('x', unread)]));
      expect(count()).toBe(0);
    });
  });

  it('keeps an open question of a Worker known only from the roster', () => {
    start([], ['dev-1::w']);
    push('w', QUESTION);
    push('w', COMPLETED);
    expect(count()).toBe(1);
    push('w', { phase: 'running', attention: false });
    expect(count()).toBe(0);
  });

  it('drops the error of a Worker known only from the roster once it completes, but not its question', () => {
    vi.useFakeTimers();
    const error = { phase: 'error', attention: true, lastActivityAtMs: Date.now() };
    start([], ['dev-1::w']);
    push('w', error);
    push('w', error);
    expect(count()).toBe(1);
    settle();
    push('w', COMPLETED);
    expect(count()).toBe(0);
    push('w', QUESTION);
    push('w', error);
    settle();
    push('w', COMPLETED);
    expect(count()).toBe(1);
  });

  it('still counts a question from a task the list has not brought yet', () => {
    start([]);
    push('new', QUESTION);
    expect(count()).toBe(1);
  });

  it('applies pluginPageActivityPhase patches once without duplicate setThreads updates', () => {
    start([makeThread('page', { source: 'plugin-page' })]);
    setThreads.mockClear();
    const patchPhase = (pluginPageActivityPhase: string) =>
      act(() =>
        emit({
          type: 'remote-push',
          data: {
            deviceId: 'dev-1',
            channel: 'local-db:sessions:patched',
            payload: { sessionId: 'page', patch: { pluginPageActivityPhase } },
          },
        }),
      );
    patchPhase('running');
    expect(setThreads).toHaveBeenCalledTimes(1);
    const afterFirst = threadState;
    expect(afterFirst[0]?.pluginPageActivityPhase).toBe('running');

    patchPhase('running');
    expect(setThreads).toHaveBeenCalledTimes(2);
    expect(threadState).toBe(afterFirst);
    expect(threadState[0]).toBe(afterFirst[0]);
  });

  it('cancels stale plugin page waiting lookups on idle without dropping in-flight unread lookups', async () => {
    statusModeRef.current = 'archived';
    start([]);
    const resolvers: Array<(value: unknown) => void> = [];
    apiMocks.listThreads.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const patchPhase = (sessionId: string, pluginPageActivityPhase: string) =>
      act(() =>
        emit({
          type: 'remote-push',
          data: {
            deviceId: 'dev-1',
            channel: 'local-db:sessions:patched',
            payload: { sessionId, patch: { pluginPageActivityPhase } },
          },
        }),
      );

    patchPhase('page-stale', 'needs-interaction');
    patchPhase('page-stale', 'idle');
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-stale', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);

    resolvers.length = 0;
    push('page-unread', COMPLETED);
    patchPhase('page-unread', 'needs-interaction');
    patchPhase('page-unread', 'idle');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-unread', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-unread', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    push('page-unread', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-waiting', COMPLETED);
    patchPhase('page-waiting', 'needs-interaction');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[0]!({ threads: [], errors: [] });
    });
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-waiting', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    patchPhase('page-waiting', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-external-fresh-read', COMPLETED);
    patchPhase('page-external-fresh-read', 'idle');
    act(() => {
      notifications.setPluginPageAttentionPhase('dev-1::page-external-fresh-read', 'needs-interaction');
    });
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-external-fresh-read', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'idle',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    patchPhase('page-external-fresh-read', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-pre-disconnect-running', COMPLETED);
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: false, remoteControlEnabled: true } as never,
      }),
    );
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: true, remoteControlEnabled: true } as never,
      }),
    );
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-pre-disconnect-running', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
            pluginPageActivityPhase: 'running',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    push('page-pre-disconnect-running', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-running-replaces-unread', COMPLETED);
    patchPhase('page-running-replaces-unread', 'running');
    patchPhase('page-running-replaces-unread', 'running');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-running-replaces-unread', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
            pluginPageActivityPhase: 'running',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[0]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    expect(count()).toBe(0);
    patchPhase('page-running-replaces-unread', 'idle');
    push('page-running-replaces-unread', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-post-reconnect-external-running', COMPLETED);
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: false, remoteControlEnabled: true } as never,
      }),
    );
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: true, remoteControlEnabled: true } as never,
      }),
    );
    act(() => {
      notifications.setPluginPageAttentionPhase('dev-1::page-post-reconnect-external-running', 'running');
    });
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-post-reconnect-external-running', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    patchPhase('page-post-reconnect-external-running', 'idle');
    push('page-post-reconnect-external-running', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-absent-supersedes-unread', COMPLETED);
    patchPhase('page-absent-supersedes-unread', 'needs-interaction');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [] });
    });
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[0]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-running-fallback', COMPLETED);
    patchPhase('page-running-fallback', 'running');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-running-fallback', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
            pluginPageActivityPhase: 'idle',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    patchPhase('page-running-fallback', 'idle');
    push('page-running-fallback', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-non-authoritative-plugin-lookup', COMPLETED);
    patchPhase('page-non-authoritative-plugin-lookup', 'needs-interaction');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [], authoritative: false });
    });
    await act(async () => {
      resolvers[0]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    expect(count()).toBe(1);
    push('page-non-authoritative-plugin-lookup', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-non-authoritative-cached-row', COMPLETED);
    patchPhase('page-non-authoritative-cached-row', 'running');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-non-authoritative-cached-row', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
            pluginPageActivityPhase: 'running',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-non-authoritative-cached-row', {
            source: 'plugin-page',
            needsYou: false,
            unreadAttention: false,
            executorOnline: true,
            pluginPageActivityPhase: 'running',
          }),
        ],
        errors: [],
        authoritative: false,
      });
    });
    patchPhase('page-non-authoritative-cached-row', 'idle');
    expect(count()).toBe(1);
    push('page-non-authoritative-cached-row', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-waiting-fallback', COMPLETED);
    patchPhase('page-waiting-fallback', 'needs-interaction');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [], authoritative: false });
    });
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-waiting-fallback', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'idle',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    patchPhase('page-waiting-fallback', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    patchPhase('page-sibling-a', 'needs-interaction');
    patchPhase('page-sibling-b', 'needs-interaction');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-sibling-a', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
          makeThread('page-sibling-b', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(2);
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-sibling-a', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
          makeThread('page-sibling-b', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
        authoritative: false,
      });
    });
    expect(count()).toBe(2);
    patchPhase('page-sibling-a', 'idle');
    patchPhase('page-sibling-b', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-deeplink-fresh-waiting', COMPLETED);
    patchPhase('page-deeplink-fresh-waiting', 'running');
    expect(resolvers).toHaveLength(2);
    deepLinkRef.current = makeThread('page-deeplink-fresh-waiting', {
      source: 'plugin-page',
      pluginPageActivityPhase: 'needs-interaction',
    });
    act(() => {
      notifications.setPluginPageAttentionPhase(
        'dev-1::page-deeplink-fresh-waiting',
        'needs-interaction',
      );
    });
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [], authoritative: false });
    });
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-deeplink-fresh-waiting', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    deepLinkRef.current = null;
    patchPhase('page-deeplink-fresh-waiting', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    patchPhase('page-sibling-cancelled-a', 'needs-interaction');
    patchPhase('page-sibling-cancelled-b', 'needs-interaction');
    patchPhase('page-sibling-cancelled-b', 'idle');
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[1]!({
        threads: [
          makeThread('page-sibling-cancelled-a', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(1);
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-sibling-cancelled-a', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
        authoritative: false,
      });
    });
    expect(count()).toBe(1);
    patchPhase('page-sibling-cancelled-a', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-deeplink-omitted', COMPLETED);
    patchPhase('page-deeplink-omitted', 'running');
    deepLinkRef.current = makeThread('page-deeplink-omitted', {
      source: 'plugin-page',
      pluginPageActivityPhase: 'needs-interaction',
    });
    act(() => {
      notifications.setPluginPageAttentionPhase('dev-1::page-deeplink-omitted', 'needs-interaction');
    });
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [] });
    });
    expect(count()).toBe(1);
    deepLinkRef.current = null;
    patchPhase('page-deeplink-omitted', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-sibling-fallback-a', COMPLETED);
    patchPhase('page-sibling-fallback-a', 'running');
    patchPhase('page-sibling-fallback-b', 'needs-interaction');
    expect(resolvers).toHaveLength(3);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    await act(async () => {
      resolvers[2]!({
        threads: [
          makeThread('page-sibling-fallback-a', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
          makeThread('page-sibling-fallback-b', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(2);
    patchPhase('page-sibling-fallback-a', 'idle');
    patchPhase('page-sibling-fallback-b', 'idle');
    expect(count()).toBe(0);

    resolvers.length = 0;
    settle();
    push('page-reuse-running-keep', COMPLETED);
    patchPhase('page-reuse-running-keep', 'running');
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-reuse-running-keep', {
            source: 'plugin-page',
            needsYou: true,
            unreadAttention: true,
            executorOnline: true,
            pluginPageActivityPhase: 'running',
          }),
        ],
        errors: [],
      });
    });
    expect(count()).toBe(0);
    patchPhase('page-reuse-running-keep', 'running');
    expect(resolvers).toHaveLength(2);
    expect(count()).toBe(0);
    await act(async () => {
      resolvers[1]!({ threads: [], errors: [{ executorId: 'dev-1' }] });
    });
    expect(count()).toBe(0);
    patchPhase('page-reuse-running-keep', 'running');
    expect(count()).toBe(0);
    patchPhase('page-reuse-running-keep', 'idle');
    expect(count()).toBe(1);
    push('page-reuse-running-keep', { phase: 'completed', attention: false });
    expect(count()).toBe(0);

    resolvers.length = 0;
    patchPhase('page-superseded-waiting', 'needs-interaction');
    await act(async () => {
      resolvers[0]!({
        threads: [
          makeThread('page-superseded-waiting', {
            source: 'plugin-page',
            pluginPageActivityPhase: 'needs-interaction',
          }),
        ],
        errors: [],
        authoritative: false,
      });
    });
    expect(count()).toBe(1);
    patchPhase('page-superseded-waiting', 'idle');
    expect(count()).toBe(0);
  });

  it('clears stale running plugin page phase across offline and online transitions', () => {
    start([
      makeThread('page', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'running',
      }),
      makeThread('waiting', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'needs-interaction',
      }),
    ]);

    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: false, remoteControlEnabled: true } as never,
      }),
    );
    expect(threadsRef.current[0]?.pluginPageActivityPhase).toBeUndefined();
    expect(threadsRef.current[1]?.pluginPageActivityPhase).toBe('needs-interaction');

    threadsRef.current = [
      makeThread('page', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'running',
      }),
      makeThread('waiting', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'needs-interaction',
      }),
    ];
    act(() =>
      emit({
        type: 'presence',
        data: { deviceId: 'dev-1', online: true, remoteControlEnabled: true } as never,
      }),
    );
    expect(threadsRef.current[0]).toMatchObject({ executorOnline: true, running: false });
    expect(threadsRef.current[0]?.pluginPageActivityPhase).toBeUndefined();
    expect(threadsRef.current[1]?.pluginPageActivityPhase).toBe('needs-interaction');

    threadsRef.current = [
      makeThread('page', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'running',
      }),
    ];
    act(() =>
      emit({
        type: 'devices',
        data: {
          runners: [{ deviceId: 'dev-1', online: false, remoteControlEnabled: true }],
          directoryConfirmed: true,
          directoryComplete: true,
        } as never,
      }),
    );
    expect(threadsRef.current[0]?.pluginPageActivityPhase).toBeUndefined();

    threadsRef.current = [
      makeThread('page', {
        source: 'plugin-page',
        executorOnline: false,
        running: false,
        pluginPageActivityPhase: 'running',
      }),
    ];
    act(() =>
      emit({
        type: 'devices',
        data: {
          runners: [{ deviceId: 'dev-1', online: true, remoteControlEnabled: true }],
          directoryConfirmed: true,
          directoryComplete: true,
        } as never,
      }),
    );
    expect(threadsRef.current[0]).toMatchObject({ executorOnline: true, running: false });
    expect(threadsRef.current[0]?.pluginPageActivityPhase).toBeUndefined();
  });

  it('forgets per-thread and per-device session state, interaction drafts, and withdrawn questions on delete, runner removal, and auth reset', () => {
    clearAllInteractionDrafts();
    withdrawnQuestionStore.clear();
    start([makeThread('t-1'), makeThread('t-2', { executorId: 'dev-2' })]);

    askUserDraftStore.set(
      'dev-1::t-1',
      'q-del',
      { currentIndex: 0, selectedOptions: {}, customTexts: { 'q-del': 'a' }, skippedKeys: [] },
      {
        request: {
          kind: 'ask_user_question',
          requestId: 'q-del',
          questions: [{ id: 'q-del', question: 'Q?' }],
        },
      },
    );
    planReviewDraftStore.set('dev-1::t-1', 'p-del', {
      expanded: false,
      requestingChanges: true,
      feedback: 'fix',
    });
    inputHandoffDraftStore.set('dev-1::t-1', 'h-del', {
      stepKey: 'h-del:1:abc',
      place: '["Chrome","https://example.com",null]',
      values: { company: 'Acme' },
    });

    act(() =>
      emit({
        type: 'threads-changed',
        data: { reason: 'delete', threadId: 'dev-1::t-1' },
      }),
    );
    expect(forgetThreadSessionState).toHaveBeenCalledWith('dev-1::t-1');
    expect(askUserDraftStore.get('dev-1::t-1', 'q-del')).toBeNull();
    expect(planReviewDraftStore.get('dev-1::t-1', 'p-del')).toBeNull();
    expect(inputHandoffDraftStore.get('dev-1::t-1', 'h-del')).toBeNull();

    // Seed withdrawn and interaction drafts on dev-1 and dev-2, then remove dev-1.
    for (const threadId of ['dev-1::t-1', 'dev-2::t-2']) {
      askUserDraftStore.set(
        threadId,
        'q-rem',
        { currentIndex: 0, selectedOptions: {}, customTexts: { 'q-rem': 'kept' }, skippedKeys: [] },
        {
          request: {
            kind: 'ask_user_question',
            requestId: 'q-rem',
            questions: [{ id: 'q-rem', question: 'Q?' }],
          },
        },
      );
      withdrawnQuestionStore.retain(threadId, 'q-rem', 'withdrawn');
      askUserDraftStore.set(
        threadId,
        'q-live',
        { currentIndex: 0, selectedOptions: {}, customTexts: { 'q-live': 'live' }, skippedKeys: [] },
        {
          request: {
            kind: 'ask_user_question',
            requestId: 'q-live',
            questions: [{ id: 'q-live', question: 'Live?' }],
          },
        },
      );
      planReviewDraftStore.set(threadId, 'p-live', {
        expanded: false,
        requestingChanges: true,
        feedback: 'fb',
      });
      issueConfirmDraftStore.set(threadId, 'i-live', {
        title: 't',
        body: 'b',
        type: 'bug',
        identityKind: 'platform',
        publicName: 'p',
      });
      inputHandoffDraftStore.set(threadId, 'h-live', {
        stepKey: 'h-live:1:abc',
        place: '["Chrome","https://example.com",null]',
        values: { company: 'Acme' },
      });
      interactionSubmissionStore.set(
        interactionSubmissionStore.makeKey(threadId, 'q-rem', 'withdrawn'),
        { submitting: true, error: null },
      );
    }

    act(() => emit({ type: 'runner-removed', data: { deviceId: 'dev-1' } }));
    expect(forgetDeviceSessionState).toHaveBeenCalledWith('dev-1');
    expect(withdrawnQuestionStore.list('dev-1::t-1')).toEqual([]);
    expect(askUserDraftStore.get('dev-1::t-1', 'q-live')).toBeNull();
    expect(planReviewDraftStore.get('dev-1::t-1', 'p-live')).toBeNull();
    expect(issueConfirmDraftStore.get('dev-1::t-1', 'i-live')).toBeNull();
    expect(inputHandoffDraftStore.get('dev-1::t-1', 'h-live')).toBeNull();
    expect(
      interactionSubmissionStore.get(
        interactionSubmissionStore.makeKey('dev-1::t-1', 'q-rem', 'withdrawn'),
      ).submitting,
    ).toBe(false);
    // dev-2 drafts must remain intact until dev-2 is removed.
    expect(withdrawnQuestionStore.list('dev-2::t-2')).toHaveLength(1);
    expect(askUserDraftStore.get('dev-2::t-2', 'q-live')).not.toBeNull();
    expect(inputHandoffDraftStore.get('dev-2::t-2', 'h-live')).not.toBeNull();

    act(() => emit({ type: 'runner-removed', data: { deviceId: 'dev-2' } }));
    expect(withdrawnQuestionStore.hasAny()).toBe(false);
    expect(inputHandoffDraftStore.get('dev-2::t-2', 'h-live')).toBeNull();

    act(() =>
      emit({
        type: 'auth',
        data: { authenticated: false, region: 'global', user: null } as never,
      }),
    );
    expect(clearThreadSessionState).toHaveBeenCalledTimes(1);

    act(() =>
      emit({
        type: 'auth',
        data: { authenticated: true, region: 'global', user: { id: 'u2', orgId: '' } } as never,
      }),
    );
    expect(clearThreadSessionState).toHaveBeenCalledTimes(2);
    expect(clearThreadSessionState).toHaveBeenLastCalledWith(
      'global:u2:\0["global","u2"]',
      { force: false },
    );
    clearAllInteractionDrafts();
    withdrawnQuestionStore.clear();
  });

  it('clears interaction submission locks on remote archive push while keeping drafts intact', () => {
    clearAllInteractionDrafts();
    const worker = makeThread('w-arch', {
      orcaRole: 'worker',
      orcaLeadSessionId: 't-arch',
    });
    const lead = makeThread('t-arch', {
      orcaRole: 'lead',
      orcaWorkers: [worker],
    });
    start([lead]);

    const leadSubKey = interactionSubmissionStore.makeKey(lead.id, 'req-1', 'interaction');
    const workerSubKey = interactionSubmissionStore.makeKey(worker.id, 'req-2', 'interaction');
    interactionSubmissionStore.begin(leadSubKey);
    interactionSubmissionStore.begin(workerSubKey);
    askUserDraftStore.set(lead.id, 'req-1', {
      currentIndex: 0,
      selectedOptions: {},
      customTexts: { q1: 'keep' },
      skippedKeys: [],
    });
    planReviewDraftStore.set(lead.id, 'plan-1', {
      expanded: false,
      requestingChanges: false,
      feedback: 'keep',
    });

    act(() =>
      emit({
        type: 'remote-push',
        data: {
          deviceId: 'dev-1',
          channel: 'local-db:sessions:patched',
          payload: { sessionId: 't-arch', patch: { status: 'archived' } },
        },
      }),
    );

    expect(interactionSubmissionStore.get(leadSubKey)).toEqual({ submitting: false, error: null });
    expect(interactionSubmissionStore.get(workerSubKey)).toEqual({ submitting: false, error: null });
    expect(askUserDraftStore.get(lead.id, 'req-1')).not.toBeNull();
    expect(planReviewDraftStore.get(lead.id, 'plan-1')).not.toBeNull();

    // Authoritative active-threads-pruned (offline delete/archive without push) also releases locks.
    const prunedKey = interactionSubmissionStore.makeKey('dev-1::t-offline', 'req-off', 'interaction');
    interactionSubmissionStore.begin(prunedKey);
    act(() =>
      emit({
        type: 'active-threads-pruned',
        data: { threadIds: ['dev-1::t-offline'] },
      }),
    );
    expect(interactionSubmissionStore.get(prunedKey)).toEqual({ submitting: false, error: null });
    clearAllInteractionDrafts();
  });
});
