/**
 * Browser-side multi-region (`cn` / `global`) Cindy authentication manager.
 *
 * All credentials (`refreshToken`, `deviceId`) live exclusively in the user's browser;
 * HTTP requests route through the thin stateless Cloudflare Worker `/proxy/{region}/auth`.
 */
import {
  AuthApiError,
  CindyAuthClient,
  parseAccountDeletionReceiptRecord,
  serializeAccountDeletionReceiptRecord,
  type AccountDeletionAvailability,
  type AccountDeletionChallenge,
  type AccountDeletionStatus,
  type AuthFetch,
  type AuthMembership,
  type AuthRegion,
  type LoginOutcome,
  type ProviderConfig,
  type SocialProvider,
  type SsoOrgDiscovery,
} from '@cindy/auth-client';
import { toBase64Url } from '@cindy/agent-net/portable';
import { SingleFlight } from '../asyncPrimitives';
import { randomBytes, randomUuid, sha256Base64Url } from './browserCrypto';
import {
  buildWebAuthCallbackUrl,
  getCurrentWebAuthReturnTo,
  sanitizeWebAuthReturnTo,
  saveWebAuthTransaction,
  type CompleteWebAuthCallbackInput,
} from './webAuthCallback';
import { translateRuntime } from '../i18n/runtimeBridge';
import '../modelNameCache';
import { REGION_PUBLIC_ENDPOINTS } from '../regionEndpoints';
import {
  invalidateAccountStores,
  matchesEncodedScopeKey,
  registerAccountStorePrefix,
} from '../scopedStorage';
import '../threadFilters';
import {
  isAccount,
  isSessionRefused,
  normalizeAvatarUrl,
  parseStoredMembership,
  putSavedAccount,
  readSavedAccounts,
  withAccountLock,
  writeSavedAccounts,
  type SavedAccount,
} from './accountVault';

registerAccountStorePrefix('nara_default_permission_mode_v1:');
registerAccountStorePrefix('nara_last_model_selection_v2:');
registerAccountStorePrefix('nara_thread_tabs_v2:', (key, scope) =>
  matchesEncodedScopeKey('nara_thread_tabs_v2:', key, scope, true),
);
registerAccountStorePrefix('nara:agent-net-prompt-dismissed:v1:', (key, scope) =>
  matchesEncodedScopeKey('nara:agent-net-prompt-dismissed:v1:', key, scope),
);
registerAccountStorePrefix('nara.pluginDraft.v1:');
registerAccountStorePrefix('nara.pluginOauthIdentity.v1:');
registerAccountStorePrefix('nara.pluginOauthIdentity.v1.', () => false);
registerAccountStorePrefix('nara_provider_usage_v1:');
import type { AccountScopeTarget } from './runtimeContract';
import type { AuthState, AuthUser, PendingSsoLogin, SsoDiscovery } from '../types';

const STORAGE_DEVICE_ID = 'nara_browser_device_id_v1';
const STORAGE_REGION = 'nara_region_v1';
const STORAGE_SESSION_PREFIX = 'nara_auth_session_v1_';
const STORAGE_DELETION_RECEIPT = 'nara_account_deletion_receipt_v1';
const BROWSER_AUTH_TIMEOUT_MS = 5 * 60_000;
/**
 * Per-request HTTP timeout for Cindy auth API calls (SSO discovery, token refresh, code exchange).
 * Sized above the 15s desktop default so slow cross-border or satellite Wi-Fi links finish TLS +
 * JSON round-trips instead of failing prematurely, while staying below TabSyncHub's 35s RPC limit.
 */
export const AUTH_REQUEST_TIMEOUT_MS = 25_000;

export { REGION_PUBLIC_ENDPOINTS };

export interface PendingCodeChallenge {
  challengeId: string;
  status: 'select_account' | 'sso_verification_required' | 'binding_required' | 'ok' | 'error';
  error?: string;
  accounts?: Array<{ id: string; displayName: string; orgName?: string | null; kind?: string }>;
  verificationTarget?: string;
  verificationChannel?: string;
  bindType?: string;
}

interface PendingAuthInternal {
  view: PendingSsoLogin;
  updatedAt: number;
  loginTicket?: string;
  verificationTicket?: string;
  /** Told at the first step of a sign-in, shown once it is finished. */
  accountDeletionRestored?: boolean;
}

interface StoredBrowserSession {
  version: 1;
  region: AuthRegion;
  deviceId: string;
  refreshToken: string;
  membership?: AuthMembership;
}

function getOrCreateBrowserDeviceId(): string {
  const existing = localStorage.getItem(STORAGE_DEVICE_ID)?.trim();
  if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) return existing;
  const created = randomUuid();
  localStorage.setItem(STORAGE_DEVICE_ID, created);
  return created;
}

export function detectBrowserDeviceName(
  ua = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): string {
  let browser = 'Browser';
  if (/Edg(?:A|iOS)?\//.test(ua)) browser = 'Edge';
  else if (/(?:Chrome|CriOS)\//.test(ua) && !/Chromium\//.test(ua)) browser = 'Chrome';
  else if (/(?:Firefox|FxiOS)\//.test(ua)) browser = 'Firefox';
  else if (/Safari\//.test(ua) && !/Chromium\//.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Linux/.test(ua)) os = 'Linux';

  return os ? `Cindy Web (${browser} · ${os})` : `Cindy Web (${browser})`;
}

function createBrowserAuthFetch(): AuthFetch {
  return async (input, init) => {
    const response = await fetch(input, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal,
      credentials: 'same-origin',
    });
    return {
      ok: response.ok,
      status: response.status,
      headers: { get: (name: string) => response.headers.get(name) },
      json: () => response.json(),
      text: () => response.text(),
    };
  };
}

export function projectUser(membership: AuthMembership): AuthUser {
  return {
    id: membership.id,
    displayName: membership.displayName,
    avatarUrl: normalizeAvatarUrl(membership.avatarUrl),
    email: membership.email,
    kind: membership.kind,
    orgId: membership.orgId,
    orgName: membership.orgName,
    role: membership.role,
  };
}

const otherRegion = (region: AuthRegion): AuthRegion => (region === 'cn' ? 'global' : 'cn');

function readStoredSession(region: AuthRegion, deviceId: string): StoredBrowserSession | null {
  const raw = localStorage.getItem(STORAGE_SESSION_PREFIX + region);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredBrowserSession>;
    if (
      parsed?.version !== 1 ||
      parsed.region !== region ||
      parsed.deviceId !== deviceId ||
      typeof parsed.refreshToken !== 'string' ||
      !parsed.refreshToken
    ) {
      return null;
    }
    const membership = parseStoredMembership(parsed.membership);
    return {
      version: 1,
      region,
      deviceId,
      refreshToken: parsed.refreshToken,
      ...(membership ? { membership } : {}),
    };
  } catch {
    return null;
  }
}

function writeStoredSession(
  region: AuthRegion,
  session: { deviceId: string; refreshToken: string; membership: AuthMembership | null },
): void {
  const membership = parseStoredMembership(session.membership);
  const record: StoredBrowserSession = {
    version: 1,
    region,
    deviceId: session.deviceId,
    refreshToken: session.refreshToken,
    ...(membership ? { membership } : {}),
  };
  localStorage.setItem(STORAGE_SESSION_PREFIX + region, JSON.stringify(record));
}

function hasExplicitStoredRegion(): boolean {
  const saved = localStorage.getItem(STORAGE_REGION);
  return saved === 'global' || saved === 'cn';
}

function isSsoOrgNotFoundError(error: unknown): boolean {
  return (
    error instanceof AuthApiError &&
    (error.code === 'ORG_SSO_NOT_FOUND' || error.code === 'ORG_NOT_FOUND')
  );
}

function getLegacyLocaleRegion(): AuthRegion {
  const lang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : '';
  return lang.startsWith('zh') ? 'cn' : 'global';
}

function readInitialRegionState(deviceId: string): {
  region: AuthRegion;
  skipImplicitAutoRestore: boolean;
} {
  const saved = localStorage.getItem(STORAGE_REGION);
  if (saved === 'global' || saved === 'cn') {
    return { region: saved, skipImplicitAutoRestore: false };
  }
  const legacyRegion = getLegacyLocaleRegion();
  if (readStoredSession(legacyRegion, deviceId) !== null) {
    return { region: legacyRegion, skipImplicitAutoRestore: false };
  }
  // Default unauthenticated startup to Global, but never auto-restore a dormant
  // Global session that the previous locale-based client would not have selected.
  const hasDormantGlobalSession =
    legacyRegion !== 'global' && readStoredSession('global', deviceId) !== null;
  return { region: 'global', skipImplicitAutoRestore: hasDormantGlobalSession };
}

export type AccountLoginPort = Pick<
  BrowserAuth,
  | 'cancelAccountLogin'
  | 'completeAuthCallback'
  | 'discoverSso'
  | 'getAddedAccount'
  | 'getProviders'
  | 'requestSsoVerificationCode'
  | 'requestVerificationCode'
  | 'selectAccount'
  | 'setRegion'
  | 'startSocialLogin'
  | 'startSsoLogin'
  | 'verifyLoginCode'
  | 'verifySsoCode'
>;

export class BrowserAuth {
  private region: AuthRegion;
  private skipImplicitAutoRestore: boolean;
  readonly deviceId: string;
  readonly deviceName: string;
  private client: CindyAuthClient;
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private membership: AuthMembership | null = null;
  private hydratedFromCacheOnly = false;
  private refreshRetryAfterAt = 0;
  private lastError: string | null = null;
  /** The account whose deletion the last sign-in canceled. */
  private restoredAccountId: string | null = null;
  private readonly refreshFlight = new SingleFlight<string, string | null>();
  private sessionGeneration = 0;
  private loginAttemptGen = 0;
  /** The stored token of the account in use, once the one that replaced it could not be stored. */
  private usedUpToken: string | null = null;
  /** The same for a saved account: what should have replaced its token `replaces`. */
  private unsavedRenewal: { replaces: string | null; entry: SavedAccount } | null = null;
  private pendingLogins = new Map<string, PendingAuthInternal>();
  private listeners = new Set<(state: AuthState) => void>();
  /** Set in an object that only signs in another account; see `openAccountLogin`. */
  private adding: { added: AccountScopeTarget | null; cancelled: boolean } | null = null;

  constructor() {
    this.deviceId = getOrCreateBrowserDeviceId();
    const initial = readInitialRegionState(this.deviceId);
    this.region = initial.region;
    this.skipImplicitAutoRestore = initial.skipImplicitAutoRestore;
    this.deviceName = detectBrowserDeviceName();
    this.client = this.buildClient(this.region);
  }

  private buildClient(region: AuthRegion, locale?: string): CindyAuthClient {
    const baseUrl = `${window.location.origin}/proxy/${region}/auth`;
    return new CindyAuthClient({
      baseUrl,
      region,
      deviceId: this.deviceId,
      clientType: 'web',
      locale: locale ?? (region === 'cn' ? 'zh-CN' : 'en-US'),
      timeoutMs: AUTH_REQUEST_TIMEOUT_MS,
      fetch: createBrowserAuthFetch(),
    });
  }

  onChange(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getState();
    for (const listener of [...this.listeners]) {
      try {
        listener(snap);
      } catch {
        // isolate listener failures
      }
    }
  }

  getRegion(): AuthRegion {
    return this.region;
  }

  getPublicEndpoints() {
    return REGION_PUBLIC_ENDPOINTS[this.region];
  }

  /**
   * Synchronizes this instance's region from `localStorage` without clearing persisted
   * credentials (used before a Follower promoted to Leader restores the shared session).
   */
  syncRegionFromStorage(
    preferredRegion?: AuthRegion,
    opts?: { skipSessionRestore?: boolean },
  ): AuthRegion {
    const initial = readInitialRegionState(this.deviceId);
    const target = preferredRegion ?? initial.region;
    if (opts?.skipSessionRestore) {
      this.skipImplicitAutoRestore = true;
    } else if (preferredRegion || !initial.skipImplicitAutoRestore) {
      this.skipImplicitAutoRestore = false;
    }
    if (this.region !== target) {
      this.sessionGeneration += 1;
      this.loginAttemptGen += 1;
      this.pendingLogins.clear();
      this.region = target;
      this.accessToken = null;
      this.refreshToken = null;
      this.membership = null;
      this.hydratedFromCacheOnly = false;
      this.refreshRetryAfterAt = 0;
      this.lastError = null;
      this.refreshFlight.clear();
      this.client = this.buildClient(target);
    }
    return this.region;
  }

  async setRegion(next: AuthRegion, opts?: { skipSessionRestore?: boolean }): Promise<AuthState> {
    if (this.region === next && (opts?.skipSessionRestore || !this.skipImplicitAutoRestore)) {
      return this.getState();
    }
    this.sessionGeneration += 1;
    this.loginAttemptGen += 1;
    this.pendingLogins.clear();
    this.region = next;
    if (opts?.skipSessionRestore) {
      // Keep cross-region SSO switches temporary until authentication succeeds so a reload
      // before completion never auto-restores an unrelated dormant session in the target region.
      this.skipImplicitAutoRestore = true;
    } else {
      this.skipImplicitAutoRestore = false;
      localStorage.setItem(STORAGE_REGION, next);
    }
    this.accessToken = null;
    this.refreshToken = null;
    this.membership = null;
    this.hydratedFromCacheOnly = false;
    this.refreshRetryAfterAt = 0;
    this.lastError = null;
    this.refreshFlight.clear();
    this.client = this.buildClient(next);
    this.emit();
    if (opts?.skipSessionRestore) {
      return this.getState();
    }
    return this.restoreSession();
  }

  getState(): AuthState {
    return {
      authenticated: Boolean(this.membership && (this.accessToken || this.refreshToken)),
      region: this.region,
      ...(this.skipImplicitAutoRestore ? { skipSessionRestore: true } : {}),
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      user: this.membership ? projectUser(this.membership) : null,
      error: this.lastError,
      ...(this.membership && this.membership.id === this.restoredAccountId
        ? { accountDeletionRestored: true }
        : {}),
    };
  }

  /**
   * True when the session was optimistically hydrated from persisted localStorage
   * credentials and has not yet completed a live network token refresh.
   */
  isSessionCachedOnly(): boolean {
    return this.hydratedFromCacheOnly && !this.accessToken;
  }

  /**
   * Synchronously hydrates the last known authenticated membership from localStorage
   * so cold restarts after killing the browser can read IndexedDB caches immediately
   * without blocking on the network token refresh.
   */
  hydratePersistedSession(): AuthState | null {
    if (this.skipImplicitAutoRestore) return null;
    if (this.accessToken && this.membership) return this.getState();
    const stored = readStoredSession(this.region, this.deviceId);
    if (!stored?.membership) return null;
    this.refreshToken = stored.refreshToken;
    this.membership = stored.membership;
    this.hydratedFromCacheOnly = !this.accessToken;
    return this.getState();
  }

  getUserId(): string | null {
    return this.membership?.id ?? null;
  }

  async getAccessToken(): Promise<string | null> {
    if (this.accessToken) return this.accessToken;
    return this.refreshAccessToken();
  }

  async getProviders(): Promise<ProviderConfig> {
    return this.client.getProviders();
  }

  private readPersistedRefreshToken(region: AuthRegion): string | null {
    return readStoredSession(region, this.deviceId)?.refreshToken ?? null;
  }

  hasPersistedSession(): boolean {
    return Boolean(this.readPersistedRefreshToken(this.region));
  }

  /** Remaining milliseconds until the server-mandated refresh cooldown expires (0 if none). */
  getRefreshRetryAfterMs(): number {
    return Math.max(0, this.refreshRetryAfterAt - Date.now());
  }

  async restoreSession(): Promise<AuthState> {
    if (this.skipImplicitAutoRestore) return this.getState();
    const stored = readStoredSession(this.region, this.deviceId);
    if (!stored) return this.getState();
    const startRegion = this.region;
    const startSessionGen = this.sessionGeneration;
    const hadExplicitRegion = hasExplicitStoredRegion();
    try {
      if (!this.refreshToken) {
        this.refreshToken = stored.refreshToken;
      }
      await this.refreshAccessToken();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.emit();
    }
    if (
      startRegion === 'cn' &&
      !hadExplicitRegion &&
      !hasExplicitStoredRegion() &&
      this.region === 'cn' &&
      this.sessionGeneration === startSessionGen &&
      !this.accessToken &&
      this.refreshToken === null &&
      readStoredSession('cn', this.deviceId) === null
    ) {
      this.accessToken = null;
      this.refreshToken = null;
      this.membership = null;
      this.region = 'global';
      this.skipImplicitAutoRestore = readStoredSession('global', this.deviceId) !== null;
      this.lastError = null;
      this.client = this.buildClient('global');
      this.emit();
    }
    return this.getState();
  }

  refreshAccessToken(): Promise<string | null> {
    const existing = this.refreshFlight.get('refresh');
    if (existing) return existing;
    if (this.refreshRetryAfterAt > Date.now()) {
      return Promise.resolve(null);
    }
    const targetRegion = this.region;
    const storedSession = this.readCurrentSession();
    const latestStored = storedSession?.refreshToken ?? null;
    const adoptedRotatedSession = Boolean(latestStored && latestStored !== this.refreshToken);
    if (latestStored) {
      this.refreshToken = latestStored;
    }
    if (!this.refreshToken) return Promise.resolve(null);
    const tokenToRefresh = this.refreshToken;
    const storedMembership = storedSession?.membership ?? null;
    const startSessionGen = this.sessionGeneration;
    return this.refreshFlight.run('refresh', async () => {
      try {
        const pair = await this.client.refresh(tokenToRefresh);
        if (this.region !== targetRegion || this.sessionGeneration !== startSessionGen) {
          return null;
        }
        this.accessToken = pair.accessToken;
        this.refreshToken = pair.refreshToken || tokenToRefresh;
        this.adoptMembership(pair.membership, storedMembership, adoptedRotatedSession);
        this.hydratedFromCacheOnly = false;
        this.refreshRetryAfterAt = 0;
        this.lastError = null;
        this.persistRefreshToken(this.refreshToken);
        this.emit();
        return this.accessToken;
      } catch (error) {
        if (this.region !== targetRegion || this.sessionGeneration !== startSessionGen) {
          return null;
        }
        if (
          error instanceof AuthApiError &&
          typeof error.retryAt === 'number' &&
          error.retryAt > Date.now()
        ) {
          this.refreshRetryAfterAt = Math.max(this.refreshRetryAfterAt, error.retryAt);
        }
        if (error instanceof AuthApiError && (error.statusCode === 401 || error.statusCode === 403)) {
          // If another tab rotated the refresh token concurrently, do not wipe the newer token
          // from `localStorage`; adopt it and retry once.
          const newerSession = readStoredSession(targetRegion, this.deviceId);
          const newerStored = newerSession?.refreshToken ?? null;
          if (newerStored && newerStored !== tokenToRefresh) {
            this.refreshToken = newerStored;
            try {
              const pair = await this.client.refresh(newerStored);
              if (this.region !== targetRegion || this.sessionGeneration !== startSessionGen) {
                return null;
              }
              this.accessToken = pair.accessToken;
              this.refreshToken = pair.refreshToken || newerStored;
              this.adoptMembership(pair.membership, newerSession?.membership ?? null, true);
              this.hydratedFromCacheOnly = false;
              this.refreshRetryAfterAt = 0;
              this.lastError = null;
              this.persistRefreshToken(this.refreshToken);
              this.emit();
              return this.accessToken;
            } catch (retryErr) {
              if (this.region !== targetRegion || this.sessionGeneration !== startSessionGen) {
                return null;
              }
              if (
                retryErr instanceof AuthApiError &&
                typeof retryErr.retryAt === 'number' &&
                retryErr.retryAt > Date.now()
              ) {
                this.refreshRetryAfterAt = Math.max(this.refreshRetryAfterAt, retryErr.retryAt);
              }
              // Only clear persisted credentials if the retry with the newer token ALSO received
              // a definitive 401/403 rejection. Preserve valid credentials on transient 5xx/network errors.
              if (!(retryErr instanceof AuthApiError && (retryErr.statusCode === 401 || retryErr.statusCode === 403))) {
                this.lastError = retryErr instanceof Error ? retryErr.message : String(retryErr);
                this.emit();
                return null;
              }
            }
          }
          this.accessToken = null;
          this.refreshToken = null;
          this.membership = null;
          this.hydratedFromCacheOnly = false;
          this.refreshRetryAfterAt = 0;
          const currentStored = this.readPersistedRefreshToken(targetRegion);
          if (!currentStored || currentStored === tokenToRefresh || currentStored === newerStored) {
            const rejectedSession = readStoredSession(targetRegion, this.deviceId);
            const rejectedUserId = rejectedSession?.membership?.id?.trim();
            if (rejectedUserId) {
              const rejectedScope = `${targetRegion}:${rejectedUserId}`;
              invalidateAccountStores(rejectedScope);
            }
            this.clearPersistedSession();
          }
        }
        this.lastError = error instanceof Error ? error.message : String(error);
        this.emit();
        return null;
      }
    });
  }

  async requestVerificationCode(kind: 'email' | 'phone', identifier: string, captchaToken?: string): Promise<void> {
    const trimmed = identifier.trim();
    if (!trimmed) {
      throw new Error(translateRuntime(kind === 'email' ? 'login.errEnterEmail' : 'login.errEnterPhone'));
    }
    await this.client.requestCode(kind, trimmed, captchaToken ? { captchaToken } : {});
  }

  async verifyLoginCode(kind: 'email' | 'phone', identifier: string, code: string): Promise<PendingSsoLogin> {
    const startRegion = this.region;
    const startSessionGen = this.sessionGeneration;
    const attemptGen = ++this.loginAttemptGen;
    const outcome = await this.client.verifyCode(kind, identifier.trim(), code.trim());
    const loginId = randomUuid();
    if (
      this.region !== startRegion ||
      this.sessionGeneration !== startSessionGen ||
      this.loginAttemptGen !== attemptGen
    ) {
      return {
        loginId,
        org: identifier.trim(),
        orgName: translateRuntime(kind === 'email' ? 'login.provider.email' : 'login.provider.phone'),
        connectionId: kind,
        connectionName: kind,
        authorizeUrl: '',
        status: 'error',
        error: translateRuntime('login.errSessionExpired'),
      };
    }
    this.pendingLogins.clear();
    const entry: PendingAuthInternal = {
      view: {
        loginId,
        org: identifier.trim(),
        orgName: translateRuntime(kind === 'email' ? 'login.provider.email' : 'login.provider.phone'),
        connectionId: kind,
        connectionName: kind,
        authorizeUrl: '',
        status: 'error',
      },
      updatedAt: Date.now(),
    };
    this.pendingLogins.set(loginId, entry);
    this.applyLoginOutcome(entry, outcome);
    return { ...entry.view };
  }

  async startSocialLogin(
    provider: SocialProvider,
    opts?: { returnTo?: string },
  ): Promise<PendingSsoLogin> {
    this.loginAttemptGen += 1;
    this.pendingLogins.clear();

    const verifier = toBase64Url(randomBytes(32));
    const challenge = sha256Base64Url(verifier);
    const clientState = toBase64Url(randomBytes(32));
    const redirectUri = buildWebAuthCallbackUrl();

    const publicEndpoints = REGION_PUBLIC_ENDPOINTS[this.region];
    const directClient = new CindyAuthClient({
      baseUrl: publicEndpoints.authApiBaseUrl,
      region: this.region,
      deviceId: this.deviceId,
      clientType: 'web',
      locale: this.region === 'cn' ? 'zh-CN' : 'en-US',
      fetch: createBrowserAuthFetch(),
    });
    const authorizeUrl = directClient.buildAuthorizeUrl({
      kind: 'social',
      providerOrConnectionId: provider,
      redirectUri,
      codeChallenge: challenge,
      state: clientState,
    });

    const providerLabel: Record<SocialProvider, string> = {
      google: 'Google',
      apple: 'Apple',
      wechat: translateRuntime('login.provider.wechat'),
    };

    const returnTo =
      opts?.returnTo !== undefined
        ? sanitizeWebAuthReturnTo(opts.returnTo)
        : getCurrentWebAuthReturnTo();
    saveWebAuthTransaction({
      version: 1,
      state: clientState,
      codeVerifier: verifier,
      region: this.region,
      deviceId: this.deviceId,
      kind: 'social',
      org: provider,
      orgName: providerLabel[provider],
      connectionId: provider,
      connectionName: providerLabel[provider],
      returnTo,
      createdAt: Date.now(),
      ...(this.adding ? { adding: true } : {}),
    });

    const loginId = randomUuid();
    return {
      loginId,
      org: provider,
      orgName: providerLabel[provider],
      connectionId: provider,
      connectionName: providerLabel[provider],
      authorizeUrl,
      status: 'redirecting',
    };
  }

  async discoverSso(org: string): Promise<SsoOrgDiscovery> {
    const trimmed = org.trim();
    if (!trimmed) throw new Error(translateRuntime('login.errEnterOrg'));
    const currentRegion = this.region;
    const primaryClient = this.client;
    try {
      return await primaryClient.discoverSsoOrg(trimmed);
    } catch (primaryError) {
      if (!isSsoOrgNotFoundError(primaryError)) {
        throw primaryError;
      }
      const fallbackRegion: AuthRegion = currentRegion === 'cn' ? 'global' : 'cn';
      const primaryLocale = currentRegion === 'cn' ? 'zh-CN' : 'en-US';
      try {
        return await this.buildClient(fallbackRegion, primaryLocale).discoverSsoOrg(trimmed);
      } catch (fallbackError) {
        if (isSsoOrgNotFoundError(fallbackError)) {
          throw primaryError;
        }
        throw fallbackError;
      }
    }
  }

  async startSsoLogin(input: {
    org: string;
    connectionId?: string;
    discovery?: SsoDiscovery;
    returnTo?: string;
  }): Promise<PendingSsoLogin> {
    const trimmed = input.org.trim();
    if (!trimmed) throw new Error(translateRuntime('login.errEnterOrg'));
    const discovery =
      input.discovery &&
      input.discovery.region === this.region &&
      input.discovery.connections.length > 0
        ? input.discovery
        : await this.client.discoverSsoOrg(trimmed);
    const connection = input.connectionId
      ? discovery.connections.find((c) => c.connectionId === input.connectionId)
      : discovery.connections[0];
    if (!connection) {
      throw new Error(
        translateRuntime('login.errSsoNotFound', {
          options: discovery.connections.map((c) => c.connectionId).join(', '),
        }),
      );
    }

    this.loginAttemptGen += 1;
    this.pendingLogins.clear();

    const verifier = toBase64Url(randomBytes(32));
    const challenge = sha256Base64Url(verifier);
    const clientState = toBase64Url(randomBytes(32));
    const redirectUri = buildWebAuthCallbackUrl();

    // The authorize URL must open directly on the official auth-server origin (not `/proxy/...`)
    // so IdP cookies, browserBinding, and SSO redirects work naturally in the user's browser tab.
    const publicEndpoints = REGION_PUBLIC_ENDPOINTS[this.region];
    const directClient = new CindyAuthClient({
      baseUrl: publicEndpoints.authApiBaseUrl,
      region: this.region,
      deviceId: this.deviceId,
      clientType: 'web',
      locale: this.region === 'cn' ? 'zh-CN' : 'en-US',
      fetch: createBrowserAuthFetch(),
    });
    const authorizeUrl = directClient.buildAuthorizeUrl({
      kind: 'sso',
      providerOrConnectionId: connection.connectionId,
      redirectUri,
      codeChallenge: challenge,
      state: clientState,
    });

    const returnTo =
      input.returnTo !== undefined
        ? sanitizeWebAuthReturnTo(input.returnTo)
        : getCurrentWebAuthReturnTo();
    saveWebAuthTransaction({
      version: 1,
      state: clientState,
      codeVerifier: verifier,
      region: this.region,
      deviceId: this.deviceId,
      kind: 'sso',
      org: trimmed,
      orgName: discovery.orgName,
      connectionId: connection.connectionId,
      connectionName: connection.connectionName,
      returnTo,
      createdAt: Date.now(),
      ...(this.adding ? { adding: true } : {}),
    });

    const loginId = randomUuid();
    return {
      loginId,
      org: trimmed,
      orgName: discovery.orgName,
      connectionId: connection.connectionId,
      connectionName: connection.connectionName,
      authorizeUrl,
      status: 'redirecting',
    };
  }

  async completeAuthCallback(input: CompleteWebAuthCallbackInput): Promise<PendingSsoLogin> {
    if (input.expectedDeviceId && input.expectedDeviceId !== this.deviceId) {
      throw Object.assign(new Error(translateRuntime('login.errCallbackStateMismatch')), {
        code: 'CALLBACK_STATE_MISMATCH',
      });
    }
    if (this.region !== input.region) {
      await this.setRegion(input.region, { skipSessionRestore: true });
    }
    this.pendingLogins.clear();
    const startRegion = this.region;
    const startSessionGen = this.sessionGeneration;
    const attemptGen = ++this.loginAttemptGen;
    const outcome = await this.client.exchangeAuthorizationCode(input.code, input.codeVerifier);
    const loginId = randomUuid();
    if (
      this.region !== startRegion ||
      this.sessionGeneration !== startSessionGen ||
      this.loginAttemptGen !== attemptGen
    ) {
      return {
        loginId,
        org: input.org ?? '',
        orgName: input.orgName ?? '',
        connectionId: input.connectionId ?? '',
        connectionName: input.connectionName ?? '',
        authorizeUrl: '',
        status: 'error',
        error: translateRuntime('login.errSessionExpired'),
      };
    }
    const entry: PendingAuthInternal = {
      view: {
        loginId,
        org: input.org ?? '',
        orgName: input.orgName ?? '',
        connectionId: input.connectionId ?? '',
        connectionName: input.connectionName ?? '',
        authorizeUrl: '',
        status: 'error',
      },
      updatedAt: Date.now(),
    };
    this.pendingLogins.set(loginId, entry);
    this.applyLoginOutcome(entry, outcome);
    return { ...entry.view };
  }

  hasRefreshInFlight(): boolean {
    return this.refreshFlight.has('refresh');
  }

  async waitForRefreshInFlight(timeoutMs: number): Promise<boolean> {
    const pending = this.refreshFlight.get('refresh');
    if (!pending) return true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        pending.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  hasActivePendingLogin(): boolean {
    const now = Date.now();
    for (const [loginId, entry] of this.pendingLogins.entries()) {
      const status = entry.view.status;
      if (status === 'ok' || status === 'error' || status === 'binding_required') {
        continue;
      }
      if (now - entry.updatedAt >= BROWSER_AUTH_TIMEOUT_MS) {
        this.pendingLogins.delete(loginId);
        continue;
      }
      return true;
    }
    return false;
  }

  async selectAccount(loginId: string, accountId: string): Promise<PendingSsoLogin> {
    const entry = this.pendingLogins.get(loginId);
    if (!entry || !entry.loginTicket) {
      throw new Error(translateRuntime('login.errSessionExpired'));
    }
    const startRegion = this.region;
    const startSessionGen = this.sessionGeneration;
    const attemptGen = this.loginAttemptGen;
    const outcome = await this.client.selectAccount(entry.loginTicket, accountId);
    if (
      this.region !== startRegion ||
      this.sessionGeneration !== startSessionGen ||
      this.loginAttemptGen !== attemptGen ||
      this.pendingLogins.get(loginId) !== entry
    ) {
      return {
        ...entry.view,
        status: 'error',
        error: translateRuntime('login.errSessionExpired'),
      };
    }
    this.applyLoginOutcome(entry, outcome);
    return { ...entry.view };
  }

  async requestSsoVerificationCode(loginId: string): Promise<void> {
    const entry = this.pendingLogins.get(loginId);
    if (!entry || !entry.verificationTicket) {
      throw new Error(translateRuntime('login.errVerifyExpired'));
    }
    entry.updatedAt = Date.now();
    await this.client.requestSsoVerificationCode(entry.verificationTicket);
  }

  async verifySsoCode(loginId: string, code: string): Promise<PendingSsoLogin> {
    const entry = this.pendingLogins.get(loginId);
    if (!entry || !entry.verificationTicket) {
      throw new Error(translateRuntime('login.errVerifyExpired'));
    }
    const startRegion = this.region;
    const startSessionGen = this.sessionGeneration;
    const attemptGen = this.loginAttemptGen;
    const outcome = await this.client.verifySsoVerification(entry.verificationTicket, code.trim());
    if (
      this.region !== startRegion ||
      this.sessionGeneration !== startSessionGen ||
      this.loginAttemptGen !== attemptGen ||
      this.pendingLogins.get(loginId) !== entry
    ) {
      return {
        ...entry.view,
        status: 'error',
        error: translateRuntime('login.errSessionExpired'),
      };
    }
    this.applyLoginOutcome(entry, outcome);
    return { ...entry.view };
  }

  private applyLoginOutcome(entry: PendingAuthInternal, outcome: LoginOutcome): void {
    entry.updatedAt = Date.now();
    if (
      (outcome.status === 'ok' || outcome.status === 'select_account') &&
      outcome.accountDeletionRestored
    ) {
      entry.accountDeletionRestored = true;
    }
    if (outcome.status === 'ok' && this.adding) {
      if (this.adding.cancelled) {
        void this.client.logout(outcome.accessToken).catch(() => undefined);
        return;
      }
      const { region, deviceId } = this;
      const { refreshToken, membership } = outcome;
      writeSavedAccounts(
        putSavedAccount(readSavedAccounts(deviceId), { region, deviceId, refreshToken, membership }),
      );
      this.restoredAccountId = entry.accountDeletionRestored ? membership.id : null;
      this.forgetDeletionEndedBySignIn(membership.id);
      this.adding.added = { region, userId: membership.id };
      entry.view.status = 'ok';
      return;
    }
    if (outcome.status === 'ok') {
      this.sessionGeneration += 1;
      this.loginAttemptGen += 1;
      this.refreshFlight.clear();
      for (const id of [...this.pendingLogins.keys()]) {
        if (id !== entry.view.loginId) {
          this.pendingLogins.delete(id);
        }
      }
      this.accessToken = outcome.accessToken;
      this.refreshToken = outcome.refreshToken;
      this.adoptMembership(outcome.membership);
      this.restoredAccountId = entry.accountDeletionRestored ? outcome.membership.id : null;
      this.forgetDeletionEndedBySignIn(outcome.membership.id);
      this.forgetSavedAccounts((saved) =>
        isAccount(saved, { region: this.region, userId: outcome.membership.id }),
      );
      this.hydratedFromCacheOnly = false;
      this.refreshRetryAfterAt = 0;
      this.lastError = null;
      localStorage.setItem(STORAGE_REGION, this.region);
      this.persistRefreshToken(outcome.refreshToken);
      entry.view.status = 'ok';
      delete entry.view.error;
      this.emit();
      return;
    }
    if (outcome.status === 'select_account') {
      entry.loginTicket = outcome.loginTicket;
      entry.view.status = 'select_account';
      entry.view.accounts = outcome.accounts.map((acc) => ({
        id: acc.id,
        displayName: acc.displayName,
        orgName: acc.orgName,
        kind: acc.kind,
      }));
      return;
    }
    if (outcome.status === 'sso_verification_required') {
      entry.verificationTicket = outcome.verificationTicket;
      entry.view.status = 'sso_verification_required';
      entry.view.verificationChannel = outcome.channel;
      entry.view.verificationTarget = outcome.targetMasked;
      return;
    }
    if (outcome.status === 'binding_required') {
      entry.view.status = 'binding_required';
      entry.view.bindType = outcome.bindType;
      entry.view.error = translateRuntime('login.errBindTypeRequired', {
        bindType: outcome.bindType,
      });
      return;
    }
    entry.view.status = 'error';
    entry.view.error = translateRuntime('login.errUnsupportedOutcome', {
      status: String((outcome as { status?: unknown }).status),
    });
  }

  /** Runs a request as `account` only; a switch or sign-out in between rejects it. */
  private async requestAs<T>(
    account: AccountScopeTarget,
    request: (client: CindyAuthClient, token: string) => Promise<T>,
  ): Promise<T> {
    const generation = this.sessionGeneration;
    const assertAccount = (): void => {
      if (
        this.sessionGeneration !== generation ||
        this.region !== account.region ||
        this.membership?.id !== account.userId
      ) {
        throw Object.assign(new Error('Account scope changed'), { code: 'ACCOUNT_SCOPE_CHANGED' });
      }
    };
    const fresh = async (refresh: boolean): Promise<string> => {
      const token = await (refresh ? this.refreshAccessToken() : this.getAccessToken());
      assertAccount();
      if (!token) throw new AuthApiError('UNAUTHENTICATED', 401, 'Not signed in');
      return token;
    };
    assertAccount();
    const token = await fresh(false);
    try {
      return await request(this.client, token);
    } catch (error) {
      // Only an expired token is worth another try; a refused code must not be spent twice.
      if (
        !(error instanceof AuthApiError) ||
        error.statusCode !== 401 ||
        /^(ACCOUNT_DELETION|CODE)_/.test(error.code)
      ) {
        throw error;
      }
    }
    return request(this.client, await fresh(true));
  }

  getAccountDeletionAvailability(account: AccountScopeTarget): Promise<AccountDeletionAvailability> {
    return this.requestAs(account, (client, token) => client.getAccountDeletionAvailability(token));
  }

  requestAccountDeletionChallenge(account: AccountScopeTarget): Promise<AccountDeletionChallenge> {
    return this.requestAs(account, (client, token) => client.requestAccountDeletionChallenge(token));
  }

  async confirmAccountDeletion(
    account: AccountScopeTarget,
    challenge: Pick<AccountDeletionChallenge, 'challengeId' | 'receiptToken'>,
    code: string,
  ): Promise<void> {
    await this.requestAs(account, (client, token) => {
      // Saved first: it is the only way to learn what became of a request whose answer got lost.
      localStorage.setItem(
        STORAGE_DELETION_RECEIPT,
        serializeAccountDeletionReceiptRecord(account.region, challenge.receiptToken, account.userId),
      );
      return client.confirmAccountDeletion(token, {
        challengeId: challenge.challengeId,
        receiptToken: challenge.receiptToken,
        code,
        acknowledged: true,
      });
    });
  }

  /** What became of the last deletion confirmed in this browser; null when the server has none. */
  async getAccountDeletionStatus(account?: AccountScopeTarget): Promise<AccountDeletionStatus | null> {
    const receipt = parseAccountDeletionReceiptRecord(
      localStorage.getItem(STORAGE_DELETION_RECEIPT),
    );
    if (!receipt) return null;
    if (
      account &&
      (receipt.version !== 2 ||
        receipt.realm !== account.region ||
        receipt.authIdentity !== account.userId)
    ) {
      return null;
    }
    try {
      const status = await this.buildClient(receipt.realm).getAccountDeletionStatus(
        receipt.receiptToken,
      );
      return status.status === 'cancelled' ? null : status;
    } catch (error) {
      if (error instanceof AuthApiError && error.code === 'ACCOUNT_DELETION_RECEIPT_INVALID') {
        return null;
      }
      throw error;
    }
  }

  clearAccountDeletionReceipt(): void {
    localStorage.removeItem(STORAGE_DELETION_RECEIPT);
  }

  /** Another person's deletion goes on, so the sign-in page must still tell about it later. */
  private forgetDeletionEndedBySignIn(userId: string): void {
    const receipt = parseAccountDeletionReceiptRecord(
      localStorage.getItem(STORAGE_DELETION_RECEIPT),
    );
    const isSameAccount = receipt?.version === 2 && receipt.authIdentity === userId;
    if (receipt?.realm === this.region && (isSameAccount || this.restoredAccountId === userId)) {
      this.clearAccountDeletionReceipt();
    }
  }

  /**
   * Clears in-memory auth state and persisted local session without issuing a
   * server logout request (used when a sibling tab has already signed out).
   */
  clearLocalSession(): boolean {
    this.sessionGeneration += 1;
    this.loginAttemptGen += 1;
    this.refreshFlight.clear();
    this.pendingLogins.clear();
    const wasAuthed = Boolean(this.accessToken || this.refreshToken || this.membership);
    this.accessToken = null;
    this.refreshToken = null;
    this.membership = null;
    this.hydratedFromCacheOnly = false;
    this.refreshRetryAfterAt = 0;
    this.lastError = null;
    try {
      this.clearPersistedSession();
    } catch {
      // ignore storage errors
    }
    if (wasAuthed) {
      this.emit();
      return true;
    }
    return false;
  }

  /** The stored session of the region in use, with the token that is good now. */
  private readCurrentSession(): StoredBrowserSession | null {
    const stored = readStoredSession(this.region, this.deviceId);
    return stored && stored.refreshToken === this.usedUpToken && this.refreshToken
      ? { ...stored, refreshToken: this.refreshToken }
      : stored;
  }

  private readVault(): SavedAccount[] {
    const renewal = this.unsavedRenewal;
    return readSavedAccounts(this.deviceId).map((saved) =>
      renewal &&
      renewal.replaces === saved.refreshToken &&
      renewal.entry.region === saved.region &&
      renewal.entry.membership.id === saved.membership.id
        ? renewal.entry
        : saved,
    );
  }

  /** The vault, with the session that this browser may have at the other region since before it. */
  private readOtherAccounts(): SavedAccount[] {
    const saved = this.readVault();
    const region = otherRegion(this.region);
    const session = readStoredSession(region, this.deviceId);
    if (!session?.membership) return saved;
    const { deviceId, refreshToken, membership } = session;
    const account = { region, userId: membership.id };
    return saved.some((item) => item.refreshToken && isAccount(item, account))
      ? saved
      : putSavedAccount(saved, { region, deviceId, refreshToken, membership });
  }

  /** Signs in one more account, which is only saved; the one in use and its tabs notice nothing. */
  openAccountLogin(): AccountLoginPort {
    const login = new BrowserAuth();
    login.adding = { added: null, cancelled: false };
    return login;
  }

  getAddedAccount(): AccountScopeTarget | null {
    return this.adding?.added ?? null;
  }

  cancelAccountLogin(): void {
    if (this.adding) this.adding.cancelled = true;
  }

  /** The other accounts of this browser. */
  listSavedAccounts(): SavedAccount[] {
    const userId = this.membership?.id;
    return this.readOtherAccounts().filter(
      (saved) => !userId || !isAccount(saved, { region: this.region, userId }),
    );
  }

  private forgetSavedAccounts(matches: (saved: SavedAccount) => boolean): SavedAccount[] {
    const saved = readSavedAccounts(this.deviceId);
    const forgotten = saved.filter(matches);
    if (forgotten.length > 0) writeSavedAccounts(saved.filter((item) => !matches(item)));
    return forgotten;
  }

  /**
   * Changes the account in use to a saved one. Nothing changes until the server has accepted that
   * one; `beforeChange` then gets the time to put away what belongs to the current account.
   */
  async switchAccount(
    target: AccountScopeTarget,
    beforeChange: () => Promise<void>,
  ): Promise<void> {
    const generation = this.sessionGeneration;
    const current = this.membership;
    const assertCurrent = (): void => {
      const stored = readStoredSession(this.region, this.deviceId);
      if (
        this.sessionGeneration !== generation ||
        this.membership?.id !== current?.id ||
        stored?.membership?.id !== current?.id
      ) {
        throw Object.assign(new Error('Account scope changed'), { code: 'ACCOUNT_SCOPE_CHANGED' });
      }
    };
    await withAccountLock(async () => {
      assertCurrent();
      const other = otherRegion(this.region);
      if (readStoredSession(other, this.deviceId)?.membership) {
        writeSavedAccounts(this.readOtherAccounts());
        localStorage.removeItem(STORAGE_SESSION_PREFIX + other);
      }
      const { accessToken, saved } = await this.refreshSavedAccount(target);
      assertCurrent();
      await beforeChange();
      // The current account is put away with its last token, not with one that is used up by then.
      for (let refresh; (refresh = this.refreshFlight.get('refresh')); ) await refresh;
      assertCurrent();

      let others = this.readVault();
      const session = this.readCurrentSession();
      if (session?.membership) {
        const { region, deviceId, refreshToken, membership } = session;
        const entry = { region, deviceId, refreshToken, membership };
        if (!isAccount(entry, target)) others = putSavedAccount(others, entry);
      }
      // Saved before the one in use is replaced: an account may be there twice, but never lost.
      // All of it comes before the change in memory, as writing fails when the storage is full.
      writeSavedAccounts(others);
      writeStoredSession(target.region, saved);
      localStorage.setItem(STORAGE_REGION, target.region);

      this.sessionGeneration += 1;
      this.loginAttemptGen += 1;
      this.pendingLogins.clear();
      this.region = target.region;
      this.client = this.buildClient(target.region);
      this.accessToken = accessToken;
      this.refreshToken = saved.refreshToken;
      this.membership = saved.membership;
      this.hydratedFromCacheOnly = false;
      this.refreshRetryAfterAt = 0;
      this.lastError = null;
      this.restoredAccountId = null;
      this.skipImplicitAutoRestore = false;
      localStorage.removeItem(STORAGE_SESSION_PREFIX + otherRegion(target.region));
      this.forgetSavedAccounts((item) => isAccount(item, target));
    });
    this.emit();
  }

  private async refreshSavedAccount(
    target: AccountScopeTarget,
  ): Promise<{ accessToken: string; saved: SavedAccount & { refreshToken: string } }> {
    const find = (): SavedAccount | undefined =>
      this.readVault().find((saved) => isAccount(saved, target));
    const put = (entry: SavedAccount): void => {
      const stored = readSavedAccounts(this.deviceId);
      const replaced = stored.find((item) => isAccount(item, target));
      // Gone when the browser was signed out meanwhile; it must not come back then.
      if (!replaced) return;
      this.unsavedRenewal = { replaces: replaced.refreshToken, entry };
      writeSavedAccounts(putSavedAccount(stored, entry));
      this.unsavedRenewal = null;
    };
    const signInAgain = (): Error =>
      Object.assign(new Error('The saved account has to sign in again'), {
        code: 'SAVED_ACCOUNT_EXPIRED',
      });
    const saved = find();
    if (!saved?.refreshToken) throw signInAgain();
    const client = this.buildClient(target.region);
    let used = saved.refreshToken;
    let pair;
    try {
      pair = await client.refresh(used).catch((error: unknown) => {
        // Without the lock (no secure origin) another tab may have renewed it meanwhile.
        const newer = find()?.refreshToken;
        if (!isSessionRefused(error) || !newer || newer === used) throw error;
        used = newer;
        return client.refresh(newer);
      });
    } catch (error) {
      if (!isSessionRefused(error)) throw error;
      put({ ...saved, refreshToken: null });
      throw signInAgain();
    }
    const membership = parseStoredMembership({
      ...(saved.membership.avatarUrl !== undefined
        ? { avatarUrl: saved.membership.avatarUrl }
        : {}),
      ...pair.membership,
    });
    if (membership?.id !== target.userId) {
      put({ ...saved, refreshToken: null });
      throw signInAgain();
    }
    const entry = { ...saved, refreshToken: pair.refreshToken || used, membership };
    put(entry);
    return { accessToken: pair.accessToken, saved: entry };
  }

  /**
   * Signs out every account but the one in use, or with `samePerson` only the other memberships of
   * that person. Returns them; ending their sessions at the server goes on in the background.
   */
  signOutSavedAccounts(opts?: { samePerson?: boolean }): AccountScopeTarget[] {
    const person = this.membership?.passportId;
    const matches = (saved: SavedAccount): boolean =>
      !opts?.samePerson ||
      (person !== undefined &&
        saved.region === this.region &&
        saved.membership.passportId === person);
    const signedOut = this.readOtherAccounts().filter(matches);
    const sessions: { region: AuthRegion; refreshToken: string | null }[] = [...signedOut];
    if (!opts?.samePerson) {
      const other = otherRegion(this.region);
      const session = readStoredSession(other, this.deviceId);
      // One without a membership is no account to show, but it is a session.
      if (session && !session.membership) sessions.push(session);
      localStorage.removeItem(STORAGE_SESSION_PREFIX + other);
    }
    this.forgetSavedAccounts(matches);
    for (const { region, refreshToken } of sessions) {
      if (!refreshToken) continue;
      const client = this.buildClient(region);
      void client
        .refresh(refreshToken)
        .then((pair) => client.logout(pair.accessToken))
        .catch(() => undefined);
    }
    return signedOut.map(({ region, membership }) => ({ region, userId: membership.id }));
  }

  async logout(): Promise<void> {
    this.sessionGeneration += 1;
    this.loginAttemptGen += 1;
    this.refreshFlight.clear();
    this.pendingLogins.clear();
    const token = this.accessToken;
    this.accessToken = null;
    this.refreshToken = null;
    this.membership = null;
    this.hydratedFromCacheOnly = false;
    this.refreshRetryAfterAt = 0;
    this.lastError = null;
    this.clearPersistedSession();
    if (token) {
      await this.client.logout(token).catch(() => undefined);
    }
    this.emit();
  }

  private adoptMembership(
    incoming: AuthMembership,
    fallback: AuthMembership | null = null,
    preferFallback = false,
  ): void {
    const candidates = preferFallback ? [fallback, this.membership] : [this.membership, fallback];
    const previousAvatar = candidates.find(
      (candidate) => candidate?.id === incoming.id && candidate.avatarUrl !== undefined,
    )?.avatarUrl;
    const avatarUrl =
      incoming.avatarUrl !== undefined ? normalizeAvatarUrl(incoming.avatarUrl) : previousAvatar;
    this.membership = avatarUrl !== undefined ? { ...incoming, avatarUrl } : { ...incoming };
  }

  private persistRefreshToken(refreshToken: string): void {
    this.skipImplicitAutoRestore = false;
    if (!hasExplicitStoredRegion()) {
      localStorage.setItem(STORAGE_REGION, this.region);
    }
    const { deviceId, membership } = this;
    try {
      writeStoredSession(this.region, { deviceId, refreshToken, membership });
      this.usedUpToken = null;
    } catch (error) {
      this.usedUpToken = readStoredSession(this.region, deviceId)?.refreshToken ?? null;
      throw error;
    }
  }

  private clearPersistedSession(): void {
    localStorage.removeItem(STORAGE_SESSION_PREFIX + this.region);
  }
}
