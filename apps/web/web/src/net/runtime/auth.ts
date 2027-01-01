import { translateRuntime } from '../../i18n/runtimeBridge';
import type { BrowserRuntimeContext } from './context';
import { createRuntimeError } from './helpers';
import type {
  AccountDeletionChallenge,
  AccountDeletionStatus,
  AuthRegion,
  SocialProvider,
} from '@cindy/auth-client';
import {
  beginAccountStoreSignOut,
  endAccountStoreSignOut,
  invalidateAccountStores,
} from '../../scopedStorage';
import { resolveAuthCacheScope, type CacheInvalidationSnapshot } from '../localCache';
import { projectUser } from '../browserAuth';
import { HOST_ENDPOINTS, type EndpointHost } from '../endpoints';
import type {
  AccountLogin,
  AccountScopeTarget,
  CloudAuthContext,
  SavedAccountView,
} from '../runtimeContract';
import { threadDraftSync } from '../../draftSync';
import { newThreadDraftStore } from '../../newThreadDraftStore';
import { clearRichAnswerViewState } from '../../richAnswerStore';
import { clearThreadPrStatusCache } from '../../threadPrStatusCache';
import { draftCloudSocket, makeDraftScopeFromAuth } from '../../draftCloudSocket';
import { resetSlashCommandCache } from '../../slashCommands';
import { resetThreadUsageCache } from '../../threadUsageCache';
import type { AppStateResponse, PendingSsoLogin, SsoDiscovery } from '../../types';
import type { CompleteWebAuthCallbackInput } from '../webAuthCallback';

export function clearBackgroundAuthRetry(runtime: BrowserRuntimeContext, resetAttempt = false): void {
  if (runtime.backgroundAuthRetryTimer !== null) {
    clearTimeout(runtime.backgroundAuthRetryTimer);
    runtime.backgroundAuthRetryTimer = null;
  }
  if (resetAttempt) {
    runtime.backgroundAuthRetryAttempt = 0;
  }
}

export function scheduleBackgroundAuthRetry(runtime: BrowserRuntimeContext): void {
  if (
    runtime.disposed ||
    runtime.tabLeader.getState() !== 'leader' ||
    !runtime.auth.getState().authenticated ||
    !runtime.auth.isSessionCachedOnly()
  ) {
    runtime.clearBackgroundAuthRetry(true);
    return;
  }
  runtime.clearBackgroundAuthRetry(false);
  const backoffMs = Math.min(60_000, 5_000 * 2 ** Math.min(runtime.backgroundAuthRetryAttempt, 4));
  const retryAfterMs = runtime.auth.getRefreshRetryAfterMs();
  const delayMs = Math.max(backoffMs, retryAfterMs);
  runtime.backgroundAuthRetryAttempt += 1;
  runtime.backgroundAuthRetryTimer = setTimeout(() => {
    runtime.backgroundAuthRetryTimer = null;
    if (
      runtime.disposed ||
      runtime.tabLeader.getState() !== 'leader' ||
      !runtime.auth.getState().authenticated ||
      !runtime.auth.isSessionCachedOnly() ||
      runtime.backgroundAuthRestorePromise
    ) {
      return;
    }
    runtime.startBackgroundAuthRestore(
      runtime.activeScope ?? runtime.getCurrentScope(),
      runtime.localCache.snapshotInvalidationState(),
    );
  }, delayMs);
}

export function startBackgroundAuthRestore(
  runtime: BrowserRuntimeContext,
  expectedScope: string | null,
  snapshot: CacheInvalidationSnapshot | null,
): void {
  if (runtime.disposed || runtime.backgroundAuthRestorePromise || runtime.isFollowerProxy()) {
    return;
  }
  runtime.clearBackgroundAuthRetry(false);
  runtime.isRestoringSession = true;
  runtime.restoreInvalidationSnapshot = snapshot ?? runtime.localCache.snapshotInvalidationState();
  const startRegion = runtime.auth.getRegion();
  let work: Promise<void> | null = null;
  work = (async () => {
    try {
      await runtime.runTrackedLeaderOp(() => runtime.auth.restoreSession());
      if (runtime.disposed) return;
      if (runtime.auth.getRegion() !== startRegion) {
        if (!runtime.auth.getState().authenticated) {
          runtime.inFlightListThreads.clear();
          if (!runtime.auth.hasPersistedSession()) {
            runtime.scopeGeneration += 1;
            runtime.activeScope = null;
            runtime.hydrationPromise = null;
            runtime.aggregator.clear();
            runtime.clearMemoryCaches();
          } else {
            runtime.aggregator.cancelInFlightSyncs();
          }
          void runtime.controller.stop();
        } else if (
          !runtime.auth.isSessionCachedOnly() &&
          runtime.tabLeader.getState() === 'leader' &&
          !runtime.isFollowerProxy()
        ) {
          const currentScope = runtime.getCurrentScope();
          if (
            currentScope &&
            (currentScope !== runtime.activeScope || currentScope !== runtime.activeMediaScope)
          ) {
            await runtime.activateScope(currentScope);
          }
          void runtime.controller.start();
          runtime.tabHub.announceLeaderReady();
        }
        return;
      }
      if (runtime.auth.getState().authenticated) {
        const restoredScope = runtime.getCurrentScope();
        if (runtime.wasRestoredScopeInvalidated(restoredScope)) {
          runtime.clearBackgroundAuthRetry(true);
          runtime.inFlightListThreads.clear();
          runtime.scopeGeneration += 1;
          runtime.hydrationPromise = null;
          runtime.aggregator.clear();
          runtime.clearMemoryCaches();
          void runtime.controller.stop();
          const emitted = runtime.auth.clearLocalSession();
          if (!emitted) {
            runtime.activeScope = null;
            runtime.emit({
              type: 'auth',
              data: { ...runtime.auth.getState(), authenticated: false, user: null },
            });
          }
          return;
        }
        if (
          restoredScope &&
          (restoredScope !== runtime.activeScope || restoredScope !== runtime.activeMediaScope)
        ) {
          await runtime.activateScope(restoredScope);
        }
        if (!runtime.auth.isSessionCachedOnly() && runtime.tabLeader.getState() === 'leader') {
          runtime.clearBackgroundAuthRetry(true);
          void runtime.controller.start();
          runtime.tabHub.announceLeaderReady();
        }
      } else if (expectedScope && runtime.tabLeader.getState() === 'leader') {
        runtime.clearBackgroundAuthRetry(true);
        runtime.inFlightListThreads.clear();
        if (!runtime.auth.hasPersistedSession()) {
          runtime.scopeGeneration += 1;
          runtime.activeScope = null;
          runtime.hydrationPromise = null;
          runtime.aggregator.clear();
          runtime.clearMemoryCaches();
        } else {
          runtime.aggregator.cancelInFlightSyncs();
        }
        void runtime.controller.stop();
        runtime.tabHub.announceLeaderReady();
      }
    } catch {
    } finally {
      runtime.isRestoringSession = false;
      runtime.restoreInvalidationSnapshot = null;
      runtime.invalidatedAllDuringRestore = false;
      runtime.invalidatedDuringRestore.clear();
      if (runtime.backgroundAuthRestorePromise === work) {
        runtime.backgroundAuthRestorePromise = null;
      }
      if (
        !runtime.disposed &&
        runtime.auth.getRegion() === startRegion &&
        runtime.tabLeader.getState() === 'leader' &&
        runtime.auth.getState().authenticated &&
        runtime.auth.isSessionCachedOnly()
      ) {
        runtime.scheduleBackgroundAuthRetry();
      }
    }
  })();
  runtime.backgroundAuthRestorePromise = work;
}

export async function bootstrap(runtime: BrowserRuntimeContext): Promise<AppStateResponse> {
  if (!runtime.initPromise) {
    runtime.isRestoringSession = true;
    runtime.invalidatedAllDuringRestore = false;
    runtime.invalidatedDuringRestore.clear();
    runtime.restoreInvalidationSnapshot = runtime.localCache.snapshotInvalidationState();
    runtime.initPromise = (async () => {
      runtime.tabLeader.start();
      runtime.tabHub.start();
      const initialLeadership = await runtime.tabLeader.waitForInitialElection();
      runtime.emitLocal({ type: 'tab-leadership', data: initialLeadership });

      if (initialLeadership === 'standby' && runtime.tabHub.hasChannel()) {
        runtime.isRestoringSession = false;
        const synced = await runtime.syncFromLeader('bootstrap');
        if (synced) {
          runtime.restoreInvalidationSnapshot = null;
          runtime.invalidatedAllDuringRestore = false;
          runtime.invalidatedDuringRestore.clear();
          return;
        }
        if (runtime.tabLeader.getState() !== 'leader') {
          runtime.restoreInvalidationSnapshot = null;
          runtime.invalidatedAllDuringRestore = false;
          runtime.invalidatedDuringRestore.clear();
          return;
        }
        runtime.isRestoringSession = true;
      }

      const hydrated = runtime.auth.hydratePersistedSession();
      if (hydrated?.authenticated) {
        const hydratedScope = resolveAuthCacheScope(hydrated);
        if (runtime.wasRestoredScopeInvalidated(hydratedScope)) {
          runtime.isRestoringSession = false;
          runtime.invalidatedAllDuringRestore = false;
          runtime.invalidatedDuringRestore.clear();
          runtime.restoreInvalidationSnapshot = null;
          runtime.aggregator.clear();
          runtime.clearMemoryCaches();
          void runtime.controller.stop();
          const emitted = runtime.auth.clearLocalSession();
          if (!emitted) {
            runtime.emit({
              type: 'auth',
              data: { ...runtime.auth.getState(), authenticated: false, user: null },
            });
          }
          return;
        }
        const activatePromise = runtime.activateScope(hydratedScope);
        const bgSnapshot = runtime.restoreInvalidationSnapshot;
        const isLeaderBeforeHydration =
          runtime.tabLeader.getState() === 'leader' && !runtime.isFollowerProxy();
        if (
          isLeaderBeforeHydration &&
          runtime.controller.hasValidCachedAgentNetCertificate(hydrated.region, hydrated.user?.id ?? null)
        ) {
          void runtime.controller.start();
        }
        if (isLeaderBeforeHydration) {
          runtime.startBackgroundAuthRestore(hydratedScope, bgSnapshot);
        }
        await activatePromise;
        if (runtime.isFollowerProxy()) {
          runtime.isRestoringSession = false;
          runtime.restoreInvalidationSnapshot = null;
          return;
        }
        if (runtime.tabLeader.getState() === 'leader') {
          runtime.tabHub.announceLeaderReady();
        }
        return;
      }

      if (runtime.isFollowerProxy()) {
        runtime.isRestoringSession = false;
        runtime.restoreInvalidationSnapshot = null;
        return;
      }
      try {
        await runtime.runTrackedLeaderOp(() => runtime.auth.restoreSession());
      } finally {
        runtime.isRestoringSession = false;
      }
      if (runtime.auth.getState().authenticated) {
        const restoredScope = runtime.getCurrentScope();
        if (runtime.wasRestoredScopeInvalidated(restoredScope)) {
          runtime.invalidatedAllDuringRestore = false;
          runtime.invalidatedDuringRestore.clear();
          runtime.restoreInvalidationSnapshot = null;
          runtime.aggregator.clear();
          runtime.clearMemoryCaches();
          void runtime.controller.stop();
          const emitted = runtime.auth.clearLocalSession();
          if (!emitted) {
            runtime.emit({
              type: 'auth',
              data: { ...runtime.auth.getState(), authenticated: false, user: null },
            });
          }
          return;
        }
        runtime.restoreInvalidationSnapshot = null;
        runtime.invalidatedAllDuringRestore = false;
        runtime.invalidatedDuringRestore.clear();
        if (runtime.tabLeader.getState() === 'leader') {
          void runtime.controller.start();
          runtime.tabHub.announceLeaderReady();
        }
        await runtime.activateScope(restoredScope);
      } else {
        runtime.restoreInvalidationSnapshot = null;
        runtime.invalidatedAllDuringRestore = false;
        runtime.invalidatedDuringRestore.clear();
        if (runtime.tabLeader.getState() === 'leader') {
          runtime.tabHub.announceLeaderReady();
        }
      }
    })()
      .then(async () => {
        runtime.hasCompletedInitialBootstrap = true;
        if (runtime.deferredLeaderConfirm && runtime.isFollowerProxy()) {
          const deferred = runtime.deferredLeaderConfirm;
          runtime.deferredLeaderConfirm = null;
          if (runtime.tabLeader.getLeaderTabId() === deferred.leaderTabId) {
            if (deferred.overflowed) {
              runtime.threadMessagesMemCache.clear();
              runtime.speculativeThreadKeys.clear();
              runtime.localTranscriptReadEpoch += 1;
            }
            if (runtime.pendingLeaderSyncTabId === deferred.leaderTabId) {
              runtime.pendingLeaderSyncTabId = null;
            }
            if (deferred.overflowed) {
              await runtime.runOverflowRecoverySync(deferred.leaderTabId);
            } else {
              await runtime.syncFromLeader('leader-elected', deferred.leaderTabId);
            }
          }
        }
      })
      .catch((err) => {
      runtime.isRestoringSession = false;
      runtime.restoreInvalidationSnapshot = null;
      runtime.invalidatedAllDuringRestore = false;
      runtime.invalidatedDuringRestore.clear();
      runtime.initPromise = null;
      throw err;
    });
  }
  await runtime.initPromise;
  const currentScope = runtime.getCurrentScope();
  if (
    currentScope &&
    (currentScope !== runtime.activeScope || currentScope !== runtime.activeMediaScope)
  ) {
    await runtime.activateScope(currentScope);
  }
  runtime.syncDraftCloudSocket();
  return runtime.getStateSnapshot();
}

export function syncDraftCloudSocket(runtime: BrowserRuntimeContext): void {
  const isLeader = runtime.tabLeader.getState() === 'leader';
  if (!isLeader) {
    draftCloudSocket.setSession(null);
    return;
  }
  const resolved = makeDraftScopeFromAuth(runtime.auth.getState());
  if (!resolved) {
    draftCloudSocket.setSession(null);
    return;
  }
  draftCloudSocket.setSession({
    scope: resolved.scope,
    threadScope: resolved.threadScope,
    region: resolved.region,
    isLeader: true,
  });
}

export async function getCloudAuthContext(
  runtime: BrowserRuntimeContext,
  opts?: {
      forceRefresh?: boolean;
    },
): Promise<CloudAuthContext | null> {
  if (!runtime.isFollowerProxy() && !runtime.auth.getState().authenticated) {
    await runtime.facade.bootstrap().catch(() => undefined);
  }
  return runtime.runOrProxy(
    'getDiagnosticsAuthContext',
    [opts],
    async () => {
      if (!runtime.auth.getState().authenticated) {
        await runtime.facade.bootstrap().catch(() => undefined);
      }
      if (!runtime.auth.getState().authenticated) return null;
      const region = runtime.auth.getRegion();
      if (region !== 'cn' && region !== 'global') return null;
      const token = opts?.forceRefresh
        ? await runtime.auth.refreshAccessToken()
        : await runtime.auth.getAccessToken();
      if (!token || !runtime.auth.getState().authenticated) return null;
      return { token, region, accountScope: runtime.getCurrentScope() };
    },
    { retryOnFailover: true },
  );
}

export function getStateSnapshot(runtime: BrowserRuntimeContext): AppStateResponse {
  if (runtime.mirroredAppState && runtime.isFollowerProxy()) {
    return runtime.mirroredAppState;
  }
  const endpoints = runtime.auth.getPublicEndpoints();
  return {
    auth: runtime.auth.getState(),
    controller: runtime.controller.getStatusSnapshot(),
    credentialStorageMode: 'browser',
    endpoints: {
      region: runtime.auth.getRegion(),
      authApiBaseUrl: endpoints.authApiBaseUrl,
      agentNetApiBaseUrl: endpoints.agentNetApiBaseUrl,
      deviceLinkApiBaseUrl: endpoints.deviceLinkApiBaseUrl,
    },
  };
}

function syncLocalAuthRegionFromMirror(runtime: BrowserRuntimeContext): void {
  const mirroredAuth = runtime.isFollowerProxy() ? runtime.mirroredAppState?.auth : null;
  if (!mirroredAuth) return;
  runtime.auth.syncRegionFromStorage(
    mirroredAuth.region,
    mirroredAuth.skipSessionRestore ? { skipSessionRestore: true } : undefined,
  );
}

/**
 * Initiates social OAuth login in the current tab so the one-time PKCE verifier and
 * `state` are stored in this tab's `sessionStorage` before the top-level redirect.
 */
export async function startSocial(
  runtime: BrowserRuntimeContext,
  provider: SocialProvider,
): Promise<PendingSsoLogin> {
  syncLocalAuthRegionFromMirror(runtime);
  return runtime.auth.startSocialLogin(provider);
}

/**
 * Initiates Enterprise SSO login in the current tab so the one-time PKCE verifier and
 * `state` are stored in this tab's `sessionStorage` before the top-level redirect.
 */
export async function startSso(
  runtime: BrowserRuntimeContext,
  org: string,
  connectionId?: string,
  discovery?: SsoDiscovery,
): Promise<PendingSsoLogin> {
  syncLocalAuthRegionFromMirror(runtime);
  return runtime.auth.startSsoLogin({ org, connectionId, discovery });
}

async function detachActiveScopeForRegionSwitch(runtime: BrowserRuntimeContext): Promise<void> {
  runtime.clearBackgroundAuthRetry(true);
  const hadActiveScope = Boolean(runtime.activeScope ?? runtime.getCurrentScope());
  if (runtime.activeScope) {
    await runtime.localCache.flushPendingWrites(runtime.activeScope);
  }
  runtime.scopeGeneration += 1;
  resetSlashCommandCache();
  resetThreadUsageCache();
  runtime.activeScope = null;
  runtime.hydrationPromise = null;
  runtime.tabHub.clearAccountScopedSubscriptions({ markBoundary: hadActiveScope });
  runtime.releaseAllLeaderConfigRetainers();
  runtime.aggregator.clear();
  runtime.controller.clearLogs();
  runtime.clearMemoryCaches();
  clearThreadPrStatusCache();
  await runtime.controller.stop();
}

/**
 * Exchanges a one-time OAuth/SSO authorization code on the active tab leader.
 * If an older pre-deployment leader rejects the new RPC with `UNKNOWN_RPC` (definite
 * pre-dispatch failure, code untouched), requests an upgrade handoff and retries once.
 */
export async function completeAuthCallback(
  runtime: BrowserRuntimeContext,
  input: CompleteWebAuthCallbackInput,
): Promise<PendingSsoLogin> {
  const localComplete = async () => {
    if (input.expectedDeviceId && input.expectedDeviceId !== runtime.auth.getState().deviceId) {
      throw Object.assign(new Error(translateRuntime('login.errCallbackStateMismatch')), {
        code: 'CALLBACK_STATE_MISMATCH',
      });
    }
    if (runtime.auth.getRegion() !== input.region) {
      await detachActiveScopeForRegionSwitch(runtime);
    }
    const result = await runtime.auth.completeAuthCallback(input);
    if (
      result.status === 'ok' &&
      runtime.auth.getState().authenticated &&
      !runtime.auth.isSessionCachedOnly() &&
      runtime.tabLeader.getState() === 'leader' &&
      !runtime.isFollowerProxy()
    ) {
      const currentScope = runtime.getCurrentScope();
      if (
        currentScope &&
        (currentScope !== runtime.activeScope || currentScope !== runtime.activeMediaScope)
      ) {
        await runtime.activateScope(currentScope);
      }
      void runtime.controller.start();
      runtime.tabHub.announceLeaderReady();
    }
    return result;
  };
  const initialLeaderTabId = runtime.tabLeader.getLeaderTabId();
  let attemptedLeaderTabId: string | null = null;
  try {
    return await runtime.runOrProxy('completeAuthCallback', [input], localComplete, {
      onLeaderId: (leaderTabId) => {
        attemptedLeaderTabId = leaderTabId;
      },
    });
  } catch (err) {
    const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    const preDispatch =
      err && typeof err === 'object'
        ? (err as { uncertainDelivery?: unknown }).uncertainDelivery === false
        : false;
    const incompatibleLeader =
      code === 'UNKNOWN_RPC' || (code === 'ACCOUNT_SCOPE_CHANGED' && preDispatch);
    if (!incompatibleLeader) {
      throw err;
    }
    const excludeLeaderTabId = attemptedLeaderTabId ?? initialLeaderTabId;
    const currentLeaderId = runtime.tabLeader.getLeaderTabId();
    let nextRole: 'leader' | 'follower' | null = null;
    if (!runtime.isFollowerProxy()) {
      nextRole = 'leader';
    } else if (excludeLeaderTabId && currentLeaderId && currentLeaderId !== excludeLeaderTabId) {
      nextRole = 'follower';
    } else if (runtime.tabLeader.requestUpgradeHandoff()) {
      nextRole = await runtime.tabHub
        .waitForLeader(22_000, excludeLeaderTabId ? { excludeLeaderTabId } : undefined)
        .catch(() => null);
    } else {
      const afterLeaderId = runtime.tabLeader.getLeaderTabId();
      if (!runtime.isFollowerProxy()) {
        nextRole = 'leader';
      } else if (excludeLeaderTabId && afterLeaderId && afterLeaderId !== excludeLeaderTabId) {
        nextRole = 'follower';
      }
    }
    if (nextRole === 'leader') {
      if (runtime.promotionPromise) await runtime.promotionPromise;
      if (runtime.isFollowerProxy()) {
        return runtime.runOrProxy('completeAuthCallback', [input], localComplete);
      }
      return runtime.runTrackedLeaderOp(localComplete);
    }
    if (nextRole === 'follower') {
      return runtime.runOrProxy('completeAuthCallback', [input], localComplete);
    }
    throw err;
  }
}

export async function setRegion(
  runtime: BrowserRuntimeContext,
  region: AuthRegion,
  opts?: { skipSessionRestore?: boolean },
): Promise<AppStateResponse> {
  return runtime.runOrProxy('setRegion', [region, opts], async () => {
    await detachActiveScopeForRegionSwitch(runtime);
    await runtime.auth.setRegion(region, opts);
    if (runtime.auth.getState().authenticated) {
      if (runtime.tabLeader.getState() === 'leader') {
        void runtime.controller.start();
      }
      await runtime.activateScope(runtime.getCurrentScope());
    }
    return runtime.getStateSnapshot();
  });
}

export function listSavedAccounts(runtime: BrowserRuntimeContext): SavedAccountView[] {
  const scope = runtime.activeScope ?? runtime.getCurrentScope();
  return runtime.auth
    .listSavedAccounts()
    .filter(({ region, membership }) => `${region}:${membership.id}` !== scope)
    .map(({ region, membership, refreshToken }) => ({
      region,
      user: projectUser(membership),
      expired: refreshToken === null,
    }));
}

export function openAccountLogin(runtime: BrowserRuntimeContext, region: AuthRegion): AccountLogin {
  const login = runtime.auth.openAccountLogin();
  // The same steps as the sign-in page, run in this tab on an object of their own.
  const host = { auth: login } as unknown as EndpointHost;
  const step =
    <TArgs extends readonly unknown[], TResult>(endpoint: {
      local: (host: EndpointHost, ...args: TArgs) => Promise<TResult> | TResult;
    }) =>
    async (...args: TArgs): Promise<TResult> =>
      endpoint.local(host, ...args);
  const setRegion = async (next: AuthRegion): Promise<void> => {
    await login.setRegion(next, { skipSessionRestore: true });
  };
  void setRegion(region);
  return {
    getProviders: step(HOST_ENDPOINTS.getProviders),
    startSocial: (provider) => login.startSocialLogin(provider),
    discoverSso: step(HOST_ENDPOINTS.discoverSso),
    startSso: (org, connectionId, discovery) =>
      login.startSsoLogin({ org, connectionId, discovery }),
    completeAuthCallback: (input) => login.completeAuthCallback(input),
    requestCode: step(HOST_ENDPOINTS.requestCode),
    verifyCode: step(HOST_ENDPOINTS.verifyCode),
    selectAccount: step(HOST_ENDPOINTS.selectAccount),
    requestSsoCode: step(HOST_ENDPOINTS.requestSsoCode),
    verifySsoCode: step(HOST_ENDPOINTS.verifySsoCode),
    setRegion,
    getAddedAccount: () => login.getAddedAccount(),
    cancel: () => login.cancelAccountLogin(),
  };
}

/**
 * Goes on as another account without signing the current one out: its drafts, caches and session
 * stay. The change itself reaches every tab as an `auth` event, as after a sign-in.
 */
export async function switchAccount(
  runtime: BrowserRuntimeContext,
  target: AccountScopeTarget,
): Promise<void> {
  const originScope = runtime.activeScope ?? runtime.getCurrentScope();
  const switchLocally = async (): Promise<void> => {
    let stopped = false;
    try {
      await runtime.auth.switchAccount(target, async () => {
        runtime.clearBackgroundAuthRetry(true);
        await runtime.localCache.flushPendingWrites(originScope ?? undefined);
        stopped = true;
        await runtime.controller.stop();
      });
    } catch (err) {
      if (
        stopped &&
        runtime.tabLeader.getState() === 'leader' &&
        runtime.auth.getState().authenticated
      ) {
        void runtime.controller.start();
      }
      throw err;
    }
    await runtime.activateScope(runtime.getCurrentScope());
  };
  const attempt = () => runtime.runOrProxy('switchAccount', [target], switchLocally);
  try {
    await attempt();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== 'UNKNOWN_RPC') throw err;
    // An older tab is in charge, which cannot switch. It hands over to a newer one when asked.
    const excludeLeaderTabId = runtime.tabLeader.getLeaderTabId() ?? undefined;
    const handedOver =
      runtime.tabLeader.requestUpgradeHandoff() &&
      (await runtime.tabHub.waitForLeader(22_000, { excludeLeaderTabId }).catch(() => null));
    if (runtime.promotionPromise) await runtime.promotionPromise;
    if ((runtime.activeScope ?? runtime.getCurrentScope()) !== originScope) {
      throw createRuntimeError('Account scope changed', { code: 'ACCOUNT_SCOPE_CHANGED' });
    }
    if (!handedOver) throw createSwitchUnavailableError();
    await attempt().catch((retryErr: unknown) => {
      throw (retryErr as { code?: unknown } | null)?.code === 'UNKNOWN_RPC'
        ? createSwitchUnavailableError()
        : retryErr;
    });
  }
}

const createSwitchUnavailableError = (): Error =>
  createRuntimeError('Reload older tabs to switch accounts', {
    code: 'ACCOUNT_SWITCH_HANDOFF_UNAVAILABLE',
  });

export async function logout(
  runtime: BrowserRuntimeContext,
  opts?: { samePerson?: boolean },
): Promise<void> {
  const originScopeGen = runtime.scopeGeneration;
  const originScope = runtime.activeScope ?? runtime.getCurrentScope();
  const originInvalidationSig = runtime.localCache.getPersistedInvalidationSignature(originScope);
  const followerScope = runtime.isFollowerProxy() ? originScope : null;
  const assertLogoutScopeIntact = (): void => {
    if (
      runtime.scopeGeneration !== originScopeGen ||
      (runtime.activeScope ?? runtime.getCurrentScope()) !== originScope ||
      runtime.localCache.getPersistedInvalidationSignature(originScope) !== originInvalidationSig
    ) {
      throw createRuntimeError('Account scope changed before RPC dispatch', {
        code: 'ACCOUNT_SCOPE_CHANGED',
        uncertainDelivery: false,
      });
    }
  };
  const localLogout = async (): Promise<void> => {
    if (runtime.isFollowerProxy()) {
      throw createRuntimeError('Tab leader changed before logout', {
        code: 'LEADER_CHANGED_BEFORE_DISPATCH',
        uncertainDelivery: false,
      });
    }
    runtime.clearBackgroundAuthRetry(true);
    const prevScope = runtime.activeScope ?? runtime.getCurrentScope();
    if (prevScope) {
      beginAccountStoreSignOut(prevScope);
    }
    try {
      runtime.scopeGeneration += 1;
      resetSlashCommandCache();
      resetThreadUsageCache();
      runtime.activeScope = null;
      runtime.hydrationPromise = null;
      runtime.mirroredAppState = null;
      runtime.mirroredAppStateLeaderTabId = null;
      runtime.tabHub.clearAccountScopedSubscriptions({ markBoundary: Boolean(prevScope) });
      runtime.releaseAllLeaderConfigRetainers();
      runtime.aggregator.clear();
      runtime.controller.clearLogs();
      runtime.clearMemoryCaches();
      draftCloudSocket.disconnect();
      if (prevScope) {
        threadDraftSync.clearScope(prevScope);
        newThreadDraftStore.clearScope(prevScope);
        invalidateAccountStores(prevScope);
        clearRichAnswerViewState();
        clearThreadPrStatusCache();
      }
      const savedScopes = runtime.auth
        .signOutSavedAccounts(opts)
        .map(({ region, userId }) => `${region}:${userId}`);
      for (const scope of savedScopes) {
        threadDraftSync.clearScope(scope);
        newThreadDraftStore.clearScope(scope);
        invalidateAccountStores(scope);
      }
      const clearScopePromise = Promise.all(
        [prevScope, ...savedScopes].map((scope) => scope && runtime.localCache.clearScope(scope)),
      );
      const authLogoutPromise = runtime.auth.logout();
      const [clearResult, authResult] = await Promise.allSettled([
        clearScopePromise,
        authLogoutPromise,
      ]);
      if (clearResult.status === 'rejected') {
        throw clearResult.reason;
      }
      if (authResult.status === 'rejected') {
        throw authResult.reason;
      }
    } finally {
      if (prevScope) {
        endAccountStoreSignOut(prevScope);
      }
    }
  };
  const initialLeaderTabId = runtime.tabLeader.getLeaderTabId();
  let attemptedLeaderTabId: string | null = null;
  const proxyScopedLogout = (captureLeader: boolean) =>
    runtime.runOrProxy(
      'signOutAccounts',
      opts ? [originScope, originInvalidationSig, opts] : [originScope, originInvalidationSig],
      localLogout,
      captureLeader
        ? {
            onLeaderId: (leaderTabId) => {
              attemptedLeaderTabId = leaderTabId;
            },
          }
        : undefined,
    );
  const proxyScopedLogoutAfterHandoff = () =>
    proxyScopedLogout(false).catch((retryErr) => {
      const retryCode =
        retryErr && typeof retryErr === 'object'
          ? (retryErr as { code?: unknown }).code
          : undefined;
      if (retryCode === 'UNKNOWN_RPC') {
        throw createRuntimeError('Reload older tabs to finish signing out', {
          code: 'LOGOUT_HANDOFF_UNAVAILABLE',
          uncertainDelivery: false,
        });
      }
      throw retryErr;
    });
  try {
    await proxyScopedLogout(true);
  } catch (err) {
    const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    const preDispatch =
      err && typeof err === 'object'
        ? (err as { uncertainDelivery?: unknown }).uncertainDelivery === false
        : false;
    if (code === 'LEADER_CHANGED_BEFORE_DISPATCH' && preDispatch) {
      assertLogoutScopeIntact();
      const nextRole = await runtime.tabHub
        .waitForLeader(undefined, { excludeLeaderTabId: runtime.tabLeader.tabId })
        .catch(() => null);
      assertLogoutScopeIntact();
      if (nextRole === 'leader') {
        if (runtime.promotionPromise) await runtime.promotionPromise;
        assertLogoutScopeIntact();
        if (runtime.isFollowerProxy()) {
          await proxyScopedLogoutAfterHandoff();
        } else {
          await runtime.runTrackedLeaderOp(localLogout);
        }
      } else if (nextRole === 'follower') {
        await proxyScopedLogoutAfterHandoff();
      } else {
        throw err;
      }
    } else if (code === 'UNKNOWN_RPC') {
      assertLogoutScopeIntact();
      const excludeLeaderTabId = attemptedLeaderTabId ?? initialLeaderTabId;
      const currentLeaderId = runtime.tabLeader.getLeaderTabId();
      let nextRole: 'leader' | 'follower' | null = null;
      if (!runtime.isFollowerProxy()) {
        nextRole = 'leader';
      } else if (excludeLeaderTabId && currentLeaderId && currentLeaderId !== excludeLeaderTabId) {
        nextRole = 'follower';
      } else if (runtime.tabLeader.requestUpgradeHandoff()) {
        nextRole = await runtime.tabHub
          .waitForLeader(22_000, excludeLeaderTabId ? { excludeLeaderTabId } : undefined)
          .catch(() => null);
      } else {
        const afterLeaderId = runtime.tabLeader.getLeaderTabId();
        if (!runtime.isFollowerProxy()) {
          nextRole = 'leader';
        } else if (excludeLeaderTabId && afterLeaderId && afterLeaderId !== excludeLeaderTabId) {
          nextRole = 'follower';
        }
      }
      assertLogoutScopeIntact();
      if (nextRole === 'leader') {
        if (runtime.promotionPromise) await runtime.promotionPromise;
        assertLogoutScopeIntact();
        if (runtime.isFollowerProxy()) {
          await proxyScopedLogoutAfterHandoff();
        } else {
          await runtime.runTrackedLeaderOp(localLogout);
        }
      } else if (nextRole === 'follower') {
        await proxyScopedLogoutAfterHandoff();
      } else {
        throw createRuntimeError('Reload older tabs to finish signing out', {
          code: 'LOGOUT_HANDOFF_UNAVAILABLE',
          uncertainDelivery: false,
        });
      }
    } else {
      throw err;
    }
  }
  if (followerScope) {
    runtime.auth.syncRegionFromStorage(
      runtime.mirroredAppState?.auth.region,
      runtime.mirroredAppState?.auth.skipSessionRestore ? { skipSessionRestore: true } : undefined,
    );
    if (!runtime.auth.hasPersistedSession()) {
      if (runtime.activeScope === followerScope) {
        runtime.scopeGeneration += 1;
        runtime.activeScope = null;
        runtime.hydrationPromise = null;
        runtime.tabHub.clearAccountScopedSubscriptions({ markBoundary: true });
        runtime.aggregator.clear();
        runtime.clearMemoryCaches();
        threadDraftSync.clearScope(followerScope);
      }
      invalidateAccountStores(followerScope);
      await runtime.localCache.purgeScopeFromStorage(
        followerScope,
        () => !runtime.auth.hasPersistedSession() && runtime.activeScope !== followerScope,
      );
    }
  }
}

/** Answers that say for certain that the server took no deletion request. */
const DELETION_REFUSALS: ReadonlySet<unknown> = new Set([
  'ACCOUNT_DELETION_CHALLENGE_INVALID',
  'ACCOUNT_DELETION_UNAVAILABLE',
  'ACCOUNT_SCOPE_CHANGED',
  'CODE_ATTEMPTS_EXCEEDED',
  'RATE_LIMITED',
  'UNAUTHENTICATED',
  'UNKNOWN_RPC',
]);

export async function confirmAccountDeletion(
  runtime: BrowserRuntimeContext,
  account: AccountScopeTarget,
  challenge: AccountDeletionChallenge,
  code: string,
): Promise<void> {
  try {
    await runtime.facade.submitAccountDeletion(account, challenge, code);
  } catch (err) {
    if (DELETION_REFUSALS.has((err as { code?: unknown } | null)?.code)) throw err;
    if (!(await runtime.auth.getAccountDeletionStatus(account).catch(() => null))) {
      throw createRuntimeError('The account deletion got no clear answer', {
        code: 'ACCOUNT_DELETION_UNCLEAR',
      });
    }
  }
  await signOutDeletedAccount(runtime, account);
}

export async function settleAccountDeletion(
  runtime: BrowserRuntimeContext,
  account: AccountScopeTarget,
): Promise<boolean> {
  if (!(await runtime.auth.getAccountDeletionStatus(account))) return false;
  await signOutDeletedAccount(runtime, account);
  return true;
}

async function signOutDeletedAccount(
  runtime: BrowserRuntimeContext,
  account: AccountScopeTarget,
): Promise<void> {
  const isCurrent = (): boolean =>
    (runtime.activeScope ?? runtime.getCurrentScope()) === `${account.region}:${account.userId}`;
  if (!isCurrent()) return;
  try {
    await runtime.facade.logout({ samePerson: true });
  } catch (err) {
    // The server ends the sessions of the account too, which may have signed it out meanwhile.
    // Trying again must only finish the sign-out, never send the request once more.
    if (isCurrent()) throw Object.assign(err as Error, { deletionTaken: true });
  }
}

export function getAccountDeletionStatus(
  runtime: BrowserRuntimeContext,
): Promise<AccountDeletionStatus | null> {
  return runtime.auth.getAccountDeletionStatus();
}

export function dismissAccountDeletion(runtime: BrowserRuntimeContext): void {
  runtime.auth.clearAccountDeletionReceipt();
}
