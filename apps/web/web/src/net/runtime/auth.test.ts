import { describe, expect, it, vi } from 'vitest';
import { completeAuthCallback, startBackgroundAuthRestore } from './auth';
import type { BrowserRuntimeContext } from './context';

function createMockRuntime(initialRegion: 'cn' | 'global' = 'global') {
  let region: 'cn' | 'global' = initialRegion;
  let authenticated = true;
  let cachedOnly = true;
  let activeScope: string | null = `${initialRegion}:user-old:org-old`;
  let activeMediaScope: string | null = activeScope;

  const controller = {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    clearLogs: vi.fn(),
  };
  const tabHub = {
    clearAccountScopedSubscriptions: vi.fn(),
    announceLeaderReady: vi.fn(),
  };
  const activateScope = vi.fn(async (scope: string) => {
    activeScope = scope;
    activeMediaScope = scope;
  });

  const runtime = {
    disposed: false,
    isRestoringSession: false,
    restoreInvalidationSnapshot: null,
    invalidatedAllDuringRestore: false,
    invalidatedDuringRestore: new Set<string>(),
    backgroundAuthRestorePromise: null as Promise<void> | null,
    backgroundAuthRetryTimer: null,
    backgroundAuthRetryAttempt: 0,
    scopeGeneration: 1,
    get activeScope() {
      return activeScope;
    },
    set activeScope(v: string | null) {
      activeScope = v;
    },
    get activeMediaScope() {
      return activeMediaScope;
    },
    set activeMediaScope(v: string | null) {
      activeMediaScope = v;
    },
    hydrationPromise: null,
    inFlightListThreads: new Map(),
    tabLeader: {
      getState: () => 'leader' as const,
      getLeaderTabId: () => 'tab-1',
      requestUpgradeHandoff: vi.fn(() => false),
    },
    tabHub,
    controller,
    aggregator: {
      clear: vi.fn(),
      cancelInFlightSyncs: vi.fn(),
    },
    localCache: {
      snapshotInvalidationState: () => ({ all: 0, scopes: new Map() }),
      flushPendingWrites: vi.fn().mockResolvedValue(undefined),
    },
    auth: {
      getRegion: () => region,
      getState: () => ({
        authenticated,
        region,
        deviceId: 'dev-1',
        user: authenticated ? { id: region === 'cn' ? 'user-cn' : 'user-old', orgId: null } : null,
      }),
      isSessionCachedOnly: () => cachedOnly,
      hasPersistedSession: () => authenticated,
      getRefreshRetryAfterMs: () => 0,
      restoreSession: vi.fn(),
      completeAuthCallback: vi.fn(async (input: { region: 'cn' | 'global' }) => {
        region = input.region;
        authenticated = true;
        cachedOnly = false;
        return {
          loginId: 'login-cn',
          org: 'xd',
          orgName: 'XD',
          connectionId: 'conn-xd',
          connectionName: 'Feishu',
          authorizeUrl: '',
          status: 'ok' as const,
        };
      }),
    },
    isFollowerProxy: () => false,
    getCurrentScope: () => (authenticated ? `${region}:${region === 'cn' ? 'user-cn' : 'user-old'}` : null),
    clearBackgroundAuthRetry: vi.fn(),
    scheduleBackgroundAuthRetry: vi.fn(),
    releaseAllLeaderConfigRetainers: vi.fn(),
    clearMemoryCaches: vi.fn(),
    activateScope,
    runTrackedLeaderOp: async <T,>(fn: () => Promise<T>) => fn(),
    runOrProxy: async <T,>(_method: string, _args: unknown[], localFn: () => Promise<T>) => localFn(),
  };

  return {
    runtime: runtime as unknown as BrowserRuntimeContext,
    controller,
    tabHub,
    activateScope,
    setRegionState(next: { region: 'cn' | 'global'; authenticated: boolean; cachedOnly: boolean }) {
      region = next.region;
      authenticated = next.authenticated;
      cachedOnly = next.cachedOnly;
    },
  };
}

describe('runtime/auth cross-region callback controller restart', () => {
  it('starts the leader controller when a cross-region callback succeeds while an earlier background restore is still running', async () => {
    const { runtime, controller, tabHub, activateScope } = createMockRuntime('global');
    let finishOldRestore!: () => void;
    (runtime.auth.restoreSession as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishOldRestore = resolve;
        }),
    );

    startBackgroundAuthRestore(runtime, 'global:user-old:org-old', null);
    expect(runtime.isRestoringSession).toBe(true);

    const outcome = await completeAuthCallback(runtime, {
      code: 'code-cn',
      codeVerifier: 'verifier-cn',
      region: 'cn',
      expectedDeviceId: 'dev-1',
    });

    expect(outcome.status).toBe('ok');
    expect(controller.stop).toHaveBeenCalledTimes(1);
    expect(activateScope).toHaveBeenCalledWith('cn:user-cn');
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(tabHub.announceLeaderReady).toHaveBeenCalledTimes(1);

    finishOldRestore();
    await runtime.backgroundAuthRestorePromise;
    expect(runtime.isRestoringSession).toBe(false);
  });

  it('ensures controller starts if a superseded background restore finishes after a fresh login in another region', async () => {
    const { runtime, controller, tabHub, setRegionState } = createMockRuntime('global');
    let finishOldRestore!: () => void;
    (runtime.auth.restoreSession as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishOldRestore = resolve;
        }),
    );

    startBackgroundAuthRestore(runtime, 'global:user-old:org-old', null);
    setRegionState({ region: 'cn', authenticated: true, cachedOnly: false });

    finishOldRestore();
    await runtime.backgroundAuthRestorePromise;

    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(tabHub.announceLeaderReady).toHaveBeenCalledTimes(1);
  });
});
