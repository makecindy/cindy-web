import type { AuthRegion } from '@cindy/auth-client';
import { translateRuntime } from '../i18n/runtimeBridge';
import type { PendingSsoLogin } from '../types';

export const AUTH_CALLBACK_PATH = '/auth/callback';
export const WEB_AUTH_TX_STORAGE_KEY = 'nara_web_auth_tx_v1';
export const WEB_AUTH_TX_TTL_MS = 15 * 60_000;

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

export interface StoredWebAuthTransaction {
  version: 1;
  state: string;
  codeVerifier: string;
  region: AuthRegion;
  deviceId: string;
  kind: 'social' | 'sso';
  org: string;
  orgName: string;
  connectionId: string;
  connectionName: string;
  returnTo: string;
  createdAt: number;
  /** Signs in one more account next to the one in use. */
  adding?: true;
}

export interface CompleteWebAuthCallbackInput {
  code: string;
  codeVerifier: string;
  region: AuthRegion;
  expectedDeviceId?: string;
  org?: string;
  orgName?: string;
  connectionId?: string;
  connectionName?: string;
}

export type CapturedWebAuthCallback =
  | {
      kind: 'exchange';
      id: string;
      code: string;
      codeVerifier: string;
      region: AuthRegion;
      expectedDeviceId: string;
      org: string;
      orgName: string;
      connectionId: string;
      connectionName: string;
      returnTo: string;
      adding?: true;
    }
  | {
      kind: 'error';
      id: string;
      region?: AuthRegion;
      errorKey: 'login.errCallbackStateMismatch' | 'login.errAuthExpired' | 'login.errSsoFailed';
      errorCode?: string;
      returnTo: string;
      adding?: true;
    };

/**
 * Whether a captured callback matched a PKCE transaction initiated by this tab
 * (either an authorization code exchange or a provider/expiry error tied to a stored transaction).
 */
export function isMatchedWebAuthCallback(
  callback: CapturedWebAuthCallback | null | undefined,
): boolean {
  if (!callback) return false;
  return callback.kind === 'exchange' || callback.region !== undefined;
}

/** Injectable wrapper around `window.location.assign` so tests can assert redirects cleanly. */
export const webAuthNavigator = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

export function isAuthCallbackPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '').toLowerCase();
  return normalized === AUTH_CALLBACK_PATH;
}

export function buildWebAuthCallbackUrl(
  origin = typeof window !== 'undefined' ? window.location.origin : '',
): string {
  const parsed = new URL(origin);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported web auth callback origin: ${origin}`);
  }
  return `${parsed.origin}${AUTH_CALLBACK_PATH}`;
}

export function sanitizeWebAuthReturnTo(
  raw?: string | null,
  currentOrigin?: string,
): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
  const baseOrigin =
    currentOrigin && currentOrigin !== 'null'
      ? currentOrigin
      : typeof window !== 'undefined' &&
          window.location?.origin &&
          window.location.origin !== 'null'
        ? window.location.origin
        : 'https://placeholder.invalid';
  try {
    const baseUrl = new URL(baseOrigin);
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.origin !== baseUrl.origin) return '/';
    if (
      isAuthCallbackPath(resolved.pathname) ||
      resolved.pathname === '/proxy' ||
      resolved.pathname.startsWith('/proxy/')
    ) {
      return buildFallbackReturnTo(resolved.searchParams);
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return '/';
  }
}

function buildFallbackReturnTo(params: URLSearchParams): string {
  const demo = params.get('demo')?.trim();
  if (!demo) return '/';
  const next = new URLSearchParams({ demo });
  const buddies = params.get('buddies')?.trim();
  if (buddies && ['1', '3', '10'].includes(buddies)) {
    next.set('buddies', buddies);
  }
  return `/?${next.toString()}`;
}

export function getCurrentWebAuthReturnTo(): string {
  if (typeof window === 'undefined' || !window.location) return '/';
  const path = `${window.location.pathname ?? '/'}${window.location.search ?? ''}${window.location.hash ?? ''}`;
  return sanitizeWebAuthReturnTo(path, window.location.origin);
}

function getSessionStorage(): Storage | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

export function saveWebAuthTransaction(tx: StoredWebAuthTransaction): void {
  const storage = getSessionStorage();
  if (!storage) {
    throw Object.assign(new Error(translateRuntime('login.errStorageUnavailable')), {
      code: 'STORAGE_UNAVAILABLE',
    });
  }
  try {
    storage.setItem(WEB_AUTH_TX_STORAGE_KEY, JSON.stringify(tx));
  } catch {
    throw Object.assign(new Error(translateRuntime('login.errStorageUnavailable')), {
      code: 'STORAGE_UNAVAILABLE',
    });
  }
}

export function readWebAuthTransaction(): StoredWebAuthTransaction | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(WEB_AUTH_TX_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredWebAuthTransaction>;
    if (
      parsed?.version !== 1 ||
      typeof parsed.state !== 'string' ||
      !parsed.state ||
      typeof parsed.codeVerifier !== 'string' ||
      !parsed.codeVerifier ||
      (parsed.region !== 'cn' && parsed.region !== 'global') ||
      typeof parsed.deviceId !== 'string' ||
      !parsed.deviceId ||
      (parsed.kind !== 'social' && parsed.kind !== 'sso') ||
      typeof parsed.org !== 'string' ||
      typeof parsed.orgName !== 'string' ||
      typeof parsed.connectionId !== 'string' ||
      typeof parsed.connectionName !== 'string' ||
      typeof parsed.returnTo !== 'string' ||
      typeof parsed.createdAt !== 'number' ||
      !Number.isFinite(parsed.createdAt)
    ) {
      return null;
    }
    return {
      version: 1,
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      region: parsed.region,
      deviceId: parsed.deviceId,
      kind: parsed.kind,
      org: parsed.org,
      orgName: parsed.orgName,
      connectionId: parsed.connectionId,
      connectionName: parsed.connectionName,
      returnTo: sanitizeWebAuthReturnTo(parsed.returnTo),
      createdAt: parsed.createdAt,
      ...(parsed.adding === true ? { adding: true } : {}),
    };
  } catch {
    return null;
  }
}

export function clearWebAuthTransaction(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(WEB_AUTH_TX_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeCallbackErrorCode(raw: string): string | null {
  const trimmed = raw.trim();
  return SAFE_ERROR_CODE_RE.test(trimmed) ? trimmed : null;
}

let cachedCapturedCallback: CapturedWebAuthCallback | null = null;
let inFlightExchange: { id: string; promise: Promise<PendingSsoLogin> } | null = null;
let captureSequence = 0;

function replaceCallbackUrl(target: string): void {
  try {
    window.history?.replaceState?.(null, '', target);
  } catch {
    // ignore history errors in restricted environments
  }
}

/**
 * Synchronously captures OAuth/SSO callback parameters from `/auth/callback`, validates
 * the one-time `sessionStorage` PKCE transaction, consumes it, and immediately strips
 * `code`/`state`/`error` from the address bar via `history.replaceState`.
 *
 * Cached in memory until `clearCapturedAuthCallback()` so React StrictMode double-renders
 * observe the exact same captured result without losing one-time state.
 */
export function captureAuthCallbackFromLocation(now = Date.now()): CapturedWebAuthCallback | null {
  if (cachedCapturedCallback) return cachedCapturedCallback;
  if (typeof window === 'undefined' || !window.location) return null;
  if (!isAuthCallbackPath(window.location.pathname ?? '')) return null;

  const params = new URLSearchParams(window.location.search ?? '');
  const code = params.get('code')?.trim() ?? '';
  const state = params.get('state')?.trim() ?? '';
  const error = params.get('error')?.trim() ?? '';
  const fallbackReturnTo = buildFallbackReturnTo(params);
  const storedTx = readWebAuthTransaction();
  const adding = storedTx?.adding ? { adding: true as const } : {};
  const matchesStoredState = Boolean(storedTx && state && constantTimeEqual(storedTx.state, state));
  const isExpired = storedTx
    ? now < storedTx.createdAt - 60_000 || now - storedTx.createdAt > WEB_AUTH_TX_TTL_MS
    : false;
  const id = `cb-${++captureSequence}`;

  if (error) {
    if (matchesStoredState && storedTx) {
      clearWebAuthTransaction();
      const returnTo = sanitizeWebAuthReturnTo(storedTx.returnTo, window.location.origin);
      replaceCallbackUrl(returnTo);
      if (isExpired) {
        cachedCapturedCallback = {
          kind: 'error',
          id,
          region: storedTx.region,
          errorKey: 'login.errAuthExpired',
          returnTo,
          ...adding,
        };
        return cachedCapturedCallback;
      }
      const safeCode = sanitizeCallbackErrorCode(error);
      cachedCapturedCallback = {
        kind: 'error',
        id,
        region: storedTx.region,
        errorKey: safeCode ? 'login.errSsoFailed' : 'login.errCallbackStateMismatch',
        ...(safeCode ? { errorCode: safeCode } : {}),
        returnTo,
        ...adding,
      };
      return cachedCapturedCallback;
    }
    replaceCallbackUrl(fallbackReturnTo);
    cachedCapturedCallback = {
      kind: 'error',
      id,
      errorKey: 'login.errCallbackStateMismatch',
      returnTo: fallbackReturnTo,
    };
    return cachedCapturedCallback;
  }

  if (code) {
    if (!matchesStoredState || !storedTx) {
      replaceCallbackUrl(fallbackReturnTo);
      cachedCapturedCallback = {
        kind: 'error',
        id,
        errorKey: 'login.errCallbackStateMismatch',
        returnTo: fallbackReturnTo,
      };
      return cachedCapturedCallback;
    }
    clearWebAuthTransaction();
    const returnTo = sanitizeWebAuthReturnTo(storedTx.returnTo, window.location.origin);
    replaceCallbackUrl(returnTo);
    if (isExpired) {
      cachedCapturedCallback = {
        kind: 'error',
        id,
        region: storedTx.region,
        errorKey: 'login.errAuthExpired',
        returnTo,
        ...adding,
      };
      return cachedCapturedCallback;
    }
    cachedCapturedCallback = {
      kind: 'exchange',
      id,
      code,
      codeVerifier: storedTx.codeVerifier,
      region: storedTx.region,
      expectedDeviceId: storedTx.deviceId,
      org: storedTx.org,
      orgName: storedTx.orgName,
      connectionId: storedTx.connectionId,
      connectionName: storedTx.connectionName,
      returnTo,
      ...adding,
    };
    return cachedCapturedCallback;
  }

  replaceCallbackUrl(fallbackReturnTo);
  if (state) {
    cachedCapturedCallback = {
      kind: 'error',
      id,
      errorKey: 'login.errCallbackStateMismatch',
      returnTo: fallbackReturnTo,
    };
    return cachedCapturedCallback;
  }
  return null;
}

export function runAuthCallbackExchangeOnce(
  id: string,
  runner: () => Promise<PendingSsoLogin>,
): Promise<PendingSsoLogin> {
  if (inFlightExchange && inFlightExchange.id === id) {
    return inFlightExchange.promise;
  }
  const promise = runner();
  inFlightExchange = { id, promise };
  return promise;
}

export function clearCapturedAuthCallback(id?: string): void {
  if (id && cachedCapturedCallback && cachedCapturedCallback.id !== id) return;
  cachedCapturedCallback = null;
  if (!id || inFlightExchange?.id === id) {
    inFlightExchange = null;
  }
}
