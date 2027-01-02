// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWorktreeRemovalPreview } from '../net/endpoints';
import {
  askUserDraftStore,
  clearAllInteractionDrafts,
  interactionSubmissionStore,
  planReviewDraftStore,
} from '../interactionQuestionModel';
import { buildThreadScheduleIndex } from '../schedules';
import { openTerminals } from '../remoteTerminal/openTerminals';
import type { LiveTerminal } from '../remoteTerminal/liveTerminal';
import type {
  SchedulesResponse,
  UnifiedSchedule,
  UnifiedThread,
  WorktreeRemovalPreflight,
} from '../types';
import { useThreadActions, type UseThreadActionsParams } from './useThreadActions';

const apiMocks = vi.hoisted(() => ({
  getWorktreeRemovalPreview: vi.fn<() => Promise<WorktreeRemovalPreflight>>(),
  archiveThread: vi.fn<() => Promise<void>>(),
  deleteThread: vi.fn<() => Promise<void>>(),
  listOrcaWorkers: vi.fn<() => Promise<[]>>(),
  listSchedules: vi.fn<() => Promise<SchedulesResponse>>(),
  pauseSchedule: vi.fn<() => Promise<void>>(),
  resumeSchedule: vi.fn<() => Promise<void>>(),
}));

vi.mock('../api', () => ({
  api: apiMocks,
  isRemoteSessionDeletionUnknown: () => false,
}));

const THREAD: UnifiedThread = {
  id: 'dev-1::s1',
  sessionId: 's1',
  executorId: 'dev-1',
  executorName: 'Mac',
  executorOnline: true,
  title: 'Large monorepo task',
  preview: null,
  workingDir: '/repo',
  projectDir: '/repo',
  projectName: 'repo',
  agentKind: 'cc',
  model: null,
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: null,
  pendingInteractionCount: 0,
  createdAt: 0,
  updatedAt: 0,
};

const BOUND_SCHEDULE: UnifiedSchedule = {
  id: 'dev-1::sched-1',
  scheduleId: 'sched-1',
  executorId: 'dev-1',
  executorName: 'Mac',
  executorOnline: true,
  name: 'Nightly sync',
  prompt: 'sync',
  status: 'active',
  source: 'user',
  projectConfigId: null,
  cronExpr: '0 0 * * *',
  timezone: 'UTC',
  recurring: true,
  manual: false,
  intervalMs: null,
  targetSessionId: 's1',
  targetThreadId: 'dev-1::s1',
  persistentSession: true,
  workingDir: '/repo',
  projectName: 'repo',
  agentKind: 'cc',
  model: null,
  executionMode: 'agent',
  silentWhenIdle: false,
  hasWebhook: false,
  hasPreRunHook: false,
  nextFireAt: null,
  lastFiredAt: null,
  lastFinishedAt: null,
  expireAt: null,
  createdAt: 0,
  updatedAt: 0,
  running: false,
  unreadCount: 0,
  unreadFailedCount: 0,
  latestRunStatus: null,
  latestRunAt: null,
  latestRunSessionId: null,
  latestRunThreadId: null,
  recentRuns: [],
};

function makeParams(schedules: UnifiedSchedule[]): UseThreadActionsParams {
  let threads = [THREAD];
  return {
    shared: {
      authScopeKeyRef: { current: 'scope-1' },
      authSessionGenRef: { current: 1 },
      statusModeRef: { current: 'active' },
      threadsRef: { current: threads },
      buddiesRef: { current: [] },
      setThreads: vi.fn((updater) => {
        threads = typeof updater === 'function' ? updater(threads) : updater;
      }),
      setDeepLinkThread: vi.fn(),
      setBuddies: vi.fn(),
    },
    store: {
      getTargetThreadId: () => null,
    },
    prefs: {
      isMobile: false,
      setMobileDrawerOpen: vi.fn(),
    },
    routing: {
      routeRef: { current: { kind: 'threads' } },
      threadTabsRef: { current: {} },
      fragmentScrollCleanupRef: { current: null },
      updateThreadTabs: vi.fn(),
      navigate: vi.fn(),
    },
    routeActions: {
      leaveActiveThread: vi.fn(),
    },
    session: {
      openThread: vi.fn(),
      handleLoadOlderMessages: vi.fn(),
    },
    sync: {
      scheduleThreadsSync: vi.fn(),
      scheduleSchedulesSync: vi.fn(),
    },
    pendingState: {
      pendingCreationsRef: { current: {} },
      setNewThreadOpen: vi.fn(),
      setNewThreadExecutorId: vi.fn(),
      setNewThreadWorkingDir: vi.fn(),
    },
    pendingActions: {
      handleThreadCreated: vi.fn(),
    },
    orca: {
      activeLeadWorkerThreads: [],
      sidebarThreads: [THREAD],
      orcaTeam: { workers: [] },
    },
    authScopeKey: 'scope-1',
    threadDraftScope: 'scope-1',
    threads: [THREAD],
    deepLinkThread: null,
    activeBuddy: null,
    activeThread: null,
    threadById: new Map([[THREAD.id, THREAD]]),
    runners: [],
    scheduleIndex: buildThreadScheduleIndex(schedules),
    setActiveAnnouncementSlug: vi.fn(),
    t: (key) => key,
    tp: (_count, one) => one,
  } as unknown as UseThreadActionsParams;
}

describe('useThreadActions worktree removal preflight', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: ReturnType<typeof useThreadActions>;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    apiMocks.getWorktreeRemovalPreview.mockReset();
    apiMocks.archiveThread.mockReset().mockResolvedValue(undefined);
    apiMocks.listOrcaWorkers.mockReset().mockResolvedValue([]);
    apiMocks.listSchedules.mockReset().mockResolvedValue({ schedules: [], errors: [] });
    apiMocks.pauseSchedule.mockReset().mockResolvedValue(undefined);
    apiMocks.resumeSchedule.mockReset().mockResolvedValue(undefined);
    clearAllInteractionDrafts();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function mount(schedules: UnifiedSchedule[] = [], params = makeParams(schedules)) {
    apiMocks.listSchedules.mockResolvedValue({ schedules, errors: [] });
    function Harness() {
      latest = useThreadActions(params);
      return null;
    }
    act(() => {
      root.render(<Harness />);
    });
  }

  it('archives immediately when preview times out and no schedules are bound', async () => {
    mount();
    apiMocks.getWorktreeRemovalPreview.mockResolvedValueOnce(
      parseWorktreeRemovalPreview({ hasWorktree: true, dirty: true, state: 'timed-out' }),
    );
    await act(async () => {
      await latest.handleRequestArchiveToggle(THREAD);
    });
    expect(apiMocks.archiveThread).toHaveBeenCalledWith('dev-1::s1', 'archived', undefined);
    expect(latest.threadModal).toBeNull();
  });

  it('turns an automation off at once, and back on when the computer refuses', async () => {
    const params = makeParams([BOUND_SCHEDULE]);
    let schedules = [BOUND_SCHEDULE];
    params.shared.setSchedules = (updater) => {
      schedules = typeof updater === 'function' ? updater(schedules) : updater;
    };
    mount(schedules, params);
    let refuse!: (error: Error) => void;
    apiMocks.pauseSchedule.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    const toggled = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
    expect(schedules[0]!.status).toBe('paused');
    refuse(new Error('no'));
    await expect(toggled).rejects.toThrow('no');
    expect(schedules[0]!.status).toBe('active');

    for (const status of ['expired', 'paused'] as const) {
      const late = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
      schedules = [{ ...BOUND_SCHEDULE, status }];
      refuse(new Error('no'));
      await expect(late).rejects.toThrow('no');
      expect(schedules[0]!.status).toBe(status);
    }
  });

  it('rolls back schedule toggle across concurrent shallow copies and preserves authoritative or newer toggle states on success', async () => {
    const params = makeParams([BOUND_SCHEDULE]);
    let schedules = [BOUND_SCHEDULE];
    params.shared.setSchedules = (updater) => {
      schedules = typeof updater === 'function' ? updater(schedules) : updater;
    };
    mount(schedules, params);

    // 1. Unrelated in-flight shallow copy (e.g. device goes offline or renames) must not break rollback.
    let rejectPause!: (error: Error) => void;
    apiMocks.pauseSchedule.mockImplementationOnce(
      () => new Promise((_, reject) => (rejectPause = reject)),
    );
    const offlineFail = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
    expect(schedules[0]!.status).toBe('paused');
    schedules = schedules.map((s) => ({ ...s, executorOnline: false, executorName: 'Renamed Mac' }));
    rejectPause(new Error('offline'));
    await expect(offlineFail).rejects.toThrow('offline');
    expect(schedules[0]!).toMatchObject({
      status: 'active',
      executorOnline: false,
      executorName: 'Renamed Mac',
    });
    expect(Object.getOwnPropertySymbols(schedules[0]!)).toEqual([]);

    // 2. Mid-flight authoritative 'expired' update must not be overwritten when pause resolves.
    schedules = [BOUND_SCHEDULE];
    let resolvePause!: () => void;
    apiMocks.pauseSchedule.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePause = resolve)),
    );
    const expiredWin = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
    schedules = [{ ...BOUND_SCHEDULE, status: 'expired' }];
    resolvePause();
    await expiredWin;
    expect(schedules[0]!.status).toBe('expired');

    // 3. Stale mid-flight sync carrying the pre-toggle status still settles to paused on success.
    schedules = [BOUND_SCHEDULE];
    apiMocks.pauseSchedule.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePause = resolve)),
    );
    const staleSync = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
    schedules = [{ ...BOUND_SCHEDULE, status: 'active', running: true }];
    resolvePause();
    await staleSync;
    expect(schedules[0]!).toMatchObject({ status: 'paused', running: false });
    expect(Object.getOwnPropertySymbols(schedules[0]!)).toEqual([]);

    // 4. Rapid pause -> resume: an older pause settling after resume must not clobber active.
    schedules = [BOUND_SCHEDULE];
    let resolveFirstPause!: () => void;
    let resolveSecondResume!: () => void;
    apiMocks.pauseSchedule.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirstPause = resolve)),
    );
    apiMocks.resumeSchedule.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSecondResume = resolve)),
    );
    const first = latest.handleToggleSchedulePause(BOUND_SCHEDULE);
    const second = latest.handleToggleSchedulePause({ ...BOUND_SCHEDULE, status: 'paused' });
    resolveSecondResume();
    await second;
    expect(schedules[0]!.status).toBe('active');
    resolveFirstPause();
    await first;
    expect(schedules[0]!.status).toBe('active');
    expect(Object.getOwnPropertySymbols(schedules[0]!)).toEqual([]);
  });

  it('clears interaction submission locks on local archive while preserving drafts for undo, and clears both on delete', async () => {
    const worker: UnifiedThread = {
      ...THREAD,
      id: 'dev-1::w1',
      sessionId: 'w1',
      orcaRole: 'worker',
      orcaLeadSessionId: THREAD.sessionId,
    };
    const lead: UnifiedThread = {
      ...THREAD,
      orcaRole: 'lead',
      orcaWorkers: [worker],
    };
    const params = makeParams([]);
    params.shared.threadsRef.current = [lead];
    mount([], params);
    apiMocks.deleteThread.mockResolvedValue(undefined);

    const leadSubKey = interactionSubmissionStore.makeKey(lead.id, 'req-lead', 'interaction');
    const workerSubKey = interactionSubmissionStore.makeKey(worker.id, 'req-worker', 'interaction');
    interactionSubmissionStore.begin(leadSubKey);
    interactionSubmissionStore.begin(workerSubKey);
    askUserDraftStore.set(lead.id, 'req-lead', {
      currentIndex: 0,
      selectedOptions: {},
      customTexts: { q1: 'draft' },
      skippedKeys: [],
    });
    planReviewDraftStore.set(lead.id, 'plan-1', {
      expanded: true,
      requestingChanges: false,
      feedback: 'keep for undo',
    });

    await act(async () => {
      await latest.executeArchiveThread(lead, 'archived', { quiet: true });
    });
    expect(interactionSubmissionStore.get(leadSubKey).submitting).toBe(false);
    expect(interactionSubmissionStore.get(workerSubKey).submitting).toBe(false);
    expect(askUserDraftStore.get(lead.id, 'req-lead')).not.toBeNull();
    expect(planReviewDraftStore.get(lead.id, 'plan-1')).not.toBeNull();

    interactionSubmissionStore.begin(leadSubKey);
    interactionSubmissionStore.begin(workerSubKey);
    params.shared.threadsRef.current = [lead];
    await act(async () => {
      await latest.executeDeleteThread(lead);
    });
    expect(interactionSubmissionStore.get(leadSubKey).submitting).toBe(false);
    expect(interactionSubmissionStore.get(workerSubKey).submitting).toBe(false);
    expect(askUserDraftStore.get(lead.id, 'req-lead')).toBeNull();
    expect(planReviewDraftStore.get(lead.id, 'plan-1')).toBeNull();
  });

  it('ends the terminals of a task that is archived or deleted, and of no other', async () => {
    mount();
    apiMocks.deleteThread.mockResolvedValue(undefined);
    const terminal = (threadId: string) => {
      const end = vi.fn();
      openTerminals.add({ threadId, tabId: 'terminal', end } as unknown as LiveTerminal);
      return end;
    };
    const other = terminal('dev-1::s2');
    const archived = terminal(THREAD.id);
    await act(async () => {
      await latest.executeArchiveThread(THREAD, 'archived', { quiet: true });
    });
    expect(archived).toHaveBeenCalledOnce();
    const deleted = terminal(THREAD.id);
    await act(async () => {
      await latest.executeDeleteThread(THREAD);
    });
    expect(deleted).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    openTerminals.end(() => true);
  });

  it('lets a guarded write decide, and keeps the task listed when it is refused', async () => {
    mount();
    const write = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    let results: boolean[] = [];
    await act(async () => {
      results = [
        await latest.executeArchiveThread(THREAD, 'archived', { quiet: true, write }),
        await latest.executeArchiveThread(THREAD, 'archived', { quiet: true, write }),
      ];
    });
    expect(results).toEqual([false, true]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(apiMocks.archiveThread).not.toHaveBeenCalled();
  });

  it('opens archive confirmation with timed-out preflight when schedules are bound', async () => {
    mount([BOUND_SCHEDULE]);
    apiMocks.getWorktreeRemovalPreview.mockResolvedValueOnce(
      parseWorktreeRemovalPreview({ hasWorktree: true, dirty: true, state: 'timed-out' }),
    );
    await act(async () => {
      await latest.handleRequestArchiveToggle(THREAD);
    });
    expect(apiMocks.archiveThread).not.toHaveBeenCalled();
    expect(latest.threadModal).toMatchObject({
      kind: 'archive',
      threadId: 'dev-1::s1',
      preflight: 'timed-out',
    });
    if (latest.threadModal?.kind === 'archive') {
      expect(latest.threadModal.schedules).toHaveLength(1);
    }
  });

  it.each<[unknown, WorktreeRemovalPreflight]>([
    [{ hasWorktree: true, dirty: true, state: 'check-failed' }, 'unknown'],
    [{ hasWorktree: true, dirty: true, state: 'git-operation' }, 'git-operation'],
    [{ hasWorktree: true, dirty: true, state: 'dirty' }, 'dirty'],
    [null, 'unknown'],
  ])('requires archive confirmation for %o mapped to %s', async (rawPreview, expected) => {
    mount();
    apiMocks.getWorktreeRemovalPreview.mockResolvedValueOnce(
      parseWorktreeRemovalPreview(rawPreview),
    );
    await act(async () => {
      await latest.handleRequestArchiveToggle(THREAD);
    });
    expect(apiMocks.archiveThread).not.toHaveBeenCalled();
    expect(latest.threadModal).toMatchObject({
      kind: 'archive',
      threadId: 'dev-1::s1',
      preflight: expected,
    });
  });

  it('refreshes timed-out preflight hints and reuses git-operation hints on archive', async () => {
    mount();
    apiMocks.getWorktreeRemovalPreview.mockResolvedValueOnce('dirty');
    await act(async () => {
      await latest.handleRequestArchiveToggle(THREAD, 'timed-out');
    });
    expect(apiMocks.getWorktreeRemovalPreview).toHaveBeenCalledTimes(1);
    expect(latest.threadModal).toMatchObject({ kind: 'archive', preflight: 'dirty' });

    act(() => {
      latest.setThreadModal(null);
    });
    await act(async () => {
      await latest.handleRequestArchiveToggle(THREAD, 'git-operation');
    });
    expect(apiMocks.getWorktreeRemovalPreview).toHaveBeenCalledTimes(1);
    expect(latest.threadModal).toMatchObject({ kind: 'archive', preflight: 'git-operation' });
  });

  it.each<[unknown, WorktreeRemovalPreflight]>([
    [{ hasWorktree: true, dirty: true, state: 'timed-out' }, 'timed-out'],
    [{ hasWorktree: true, dirty: true, state: 'check-failed' }, 'unknown'],
    [{ hasWorktree: true, dirty: true, state: 'git-operation' }, 'git-operation'],
    [null, 'unknown'],
  ])('keeps delete confirmation strict for %o mapped to %s', async (rawPreview, expected) => {
    mount();
    apiMocks.getWorktreeRemovalPreview.mockResolvedValueOnce(
      parseWorktreeRemovalPreview(rawPreview),
    );
    await act(async () => {
      await latest.handleRequestDeleteThread(THREAD);
    });
    expect(latest.threadModal).toEqual({
      kind: 'delete',
      threadId: 'dev-1::s1',
      preflight: expected,
    });
  });
});
