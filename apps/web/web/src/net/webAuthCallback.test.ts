import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_CALLBACK_PATH,
  WEB_AUTH_TX_STORAGE_KEY,
  WEB_AUTH_TX_TTL_MS,
  buildWebAuthCallbackUrl,
  captureAuthCallbackFromLocation,
  clearCapturedAuthCallback,
  clearWebAuthTransaction,
  isMatchedWebAuthCallback,
  readWebAuthTransaction,
  runAuthCallbackExchangeOnce,
  sanitizeWebAuthReturnTo,
  saveWebAuthTransaction,
  type StoredWebAuthTransaction,
} from './webAuthCallback';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeStoredTx(overrides: Partial<StoredWebAuthTransaction> = {}): StoredWebAuthTransaction {
  return {
    version: 1,
    state: 'state-token-123456',
    codeVerifier: 'verifier-secret-abcdef',
    region: 'global',
    deviceId: 'dev-browser-1',
    kind: 'social',
    org: 'google',
    orgName: 'Google',
    connectionId: 'google',
    connectionName: 'Google',
    returnTo: '/threads/exec-1/sess-2#msg=m-9',
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('webAuthCallback', () => {
  const origSessionStorage = globalThis.sessionStorage;
  const origWindow = globalThis.window;

  let replaceStateSpy: ReturnType<typeof vi.fn>;
  let currentPath: string;
  let currentSearch: string;

  const setMockLocation = (pathname: string, search = '', origin = 'https://web.example.com') => {
    currentPath = pathname;
    currentSearch = search;
    replaceStateSpy = vi.fn((_state: unknown, _title: string, nextUrl?: string | URL | null) => {
      if (typeof nextUrl === 'string') {
        const parsed = new URL(nextUrl, origin);
        currentPath = parsed.pathname;
        currentSearch = parsed.search;
      }
    });
    vi.stubGlobal('window', {
      location: {
        get origin() {
          return origin;
        },
        get pathname() {
          return currentPath;
        },
        get search() {
          return currentSearch;
        },
        hash: '',
      },
      history: {
        replaceState: replaceStateSpy,
      },
    });
  };

  beforeEach(() => {
    clearCapturedAuthCallback();
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    setMockLocation('/');
  });

  afterEach(() => {
    clearCapturedAuthCallback();
    vi.unstubAllGlobals();
    if (origSessionStorage) globalThis.sessionStorage = origSessionStorage;
    if (origWindow) globalThis.window = origWindow;
  });

  it('builds same-origin /auth/callback URLs without hardcoding a specific host', () => {
    expect(buildWebAuthCallbackUrl('https://web.example.com')).toBe(
      `https://web.example.com${AUTH_CALLBACK_PATH}`,
    );
    expect(buildWebAuthCallbackUrl('http://localhost:5179')).toBe(
      `http://localhost:5179${AUTH_CALLBACK_PATH}`,
    );
    expect(() => buildWebAuthCallbackUrl('javascript:alert(1)')).toThrow();
  });

  it('sanitizes returnTo paths and prevents cross-origin or callback redirect loops', () => {
    expect(sanitizeWebAuthReturnTo('/threads/dev-1/sess-1?tab=files#msg=42', 'https://web.example.com')).toBe(
      '/threads/dev-1/sess-1?tab=files#msg=42',
    );
    expect(sanitizeWebAuthReturnTo('https://evil.example/steal', 'https://web.example.com')).toBe('/');
    expect(sanitizeWebAuthReturnTo('//evil.example/steal', 'https://web.example.com')).toBe('/');
    expect(sanitizeWebAuthReturnTo('/auth/callback?code=x', 'https://web.example.com')).toBe('/');
    expect(sanitizeWebAuthReturnTo('/auth/callback?demo=login', 'https://web.example.com')).toBe('/?demo=login');
    expect(sanitizeWebAuthReturnTo('/proxy/global/auth/api/me', 'https://web.example.com')).toBe('/');
  });

  it('captures a valid PKCE callback, consumes sessionStorage, strips query params immediately, and stays idempotent across StrictMode double-renders', async () => {
    const tx = makeStoredTx();
    saveWebAuthTransaction(tx);
    setMockLocation('/auth/callback', `?code=auth-code-99&state=${tx.state}`);

    const first = captureAuthCallbackFromLocation(tx.createdAt + 30_000);
    expect(first).toMatchObject({
      kind: 'exchange',
      code: 'auth-code-99',
      codeVerifier: tx.codeVerifier,
      region: 'global',
      expectedDeviceId: tx.deviceId,
      org: 'google',
      orgName: 'Google',
      returnTo: tx.returnTo,
    });
    // One-time transaction must already be removed from sessionStorage and URL bar cleaned.
    expect(readWebAuthTransaction()).toBeNull();
    expect(sessionStorage.getItem(WEB_AUTH_TX_STORAGE_KEY)).toBeNull();
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', tx.returnTo);

    // Second render (StrictMode) returns the exact same captured object without replacing again.
    const second = captureAuthCallbackFromLocation(tx.createdAt + 30_000);
    expect(second).toBe(first);
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);

    // Single-flight exchange deduplicates StrictMode double-effects.
    const runner = vi.fn(async () => ({
      loginId: 'l1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      authorizeUrl: '',
      status: 'ok' as const,
    }));
    const p1 = runAuthCallbackExchangeOnce(first!.id, runner);
    const p2 = runAuthCallbackExchangeOnce(first!.id, runner);
    expect(p1).toBe(p2);
    expect(runner).toHaveBeenCalledTimes(1);
    await expect(p1).resolves.toMatchObject({ status: 'ok' });

    clearCapturedAuthCallback(first!.id);
    expect(captureAuthCallbackFromLocation(tx.createdAt + 31_000)).toBeNull();
  });

  it('rejects missing or mismatched state without consuming an unrelated stored transaction', () => {
    const tx = makeStoredTx({ state: 'expected-state' });
    saveWebAuthTransaction(tx);
    setMockLocation('/auth/callback', '?code=forged-code&state=wrong-state');

    const captured = captureAuthCallbackFromLocation(tx.createdAt + 1_000);
    expect(captured).toMatchObject({
      kind: 'error',
      errorKey: 'login.errCallbackStateMismatch',
      returnTo: '/',
    });
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '/');
    expect(readWebAuthTransaction()?.state).toBe('expected-state');

    clearCapturedAuthCallback();
    clearWebAuthTransaction();
    setMockLocation('/auth/callback', '?code=orphan-code&state=expected-state');
    const missingTx = captureAuthCallbackFromLocation(tx.createdAt + 1_000);
    expect(missingTx).toMatchObject({
      kind: 'error',
      errorKey: 'login.errCallbackStateMismatch',
    });
  });

  it('rejects expired transactions and consumes them cleanly', () => {
    const tx = makeStoredTx();
    saveWebAuthTransaction(tx);
    setMockLocation('/auth/callback', `?code=late-code&state=${tx.state}`);

    const captured = captureAuthCallbackFromLocation(tx.createdAt + WEB_AUTH_TX_TTL_MS + 1);
    expect(captured).toMatchObject({
      kind: 'error',
      region: 'global',
      errorKey: 'login.errAuthExpired',
      returnTo: tx.returnTo,
    });
    expect(readWebAuthTransaction()).toBeNull();
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', tx.returnTo);
  });

  it('handles provider error callbacks only when state matches and never reflects untrusted prose', () => {
    const tx = makeStoredTx({ state: 'err-state' });
    saveWebAuthTransaction(tx);
    setMockLocation('/auth/callback', '?error=access_denied&state=err-state');

    const matched = captureAuthCallbackFromLocation(tx.createdAt + 5_000);
    expect(matched).toMatchObject({
      kind: 'error',
      region: 'global',
      errorKey: 'login.errSsoFailed',
      errorCode: 'access_denied',
      returnTo: tx.returnTo,
    });
    expect(readWebAuthTransaction()).toBeNull();
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', tx.returnTo);

    clearCapturedAuthCallback();
    saveWebAuthTransaction(tx);
    setMockLocation('/auth/callback', '?error=Click+here+for+phishing&state=err-state');
    const unsafeCode = captureAuthCallbackFromLocation(tx.createdAt + 5_000);
    expect(unsafeCode).toMatchObject({
      kind: 'error',
      errorKey: 'login.errCallbackStateMismatch',
    });
    expect('errorCode' in unsafeCode! ? unsafeCode.errorCode : undefined).toBeUndefined();

    clearCapturedAuthCallback();
    setMockLocation('/auth/callback', '?error=access_denied&state=unmatched');
    const unmatched = captureAuthCallbackFromLocation(tx.createdAt + 5_000);
    expect(unmatched).toMatchObject({
      kind: 'error',
      errorKey: 'login.errCallbackStateMismatch',
      returnTo: '/',
    });
    expect(isMatchedWebAuthCallback(unsafeCode)).toBe(true);
    expect(isMatchedWebAuthCallback(unmatched)).toBe(false);
    expect(isMatchedWebAuthCallback(null)).toBe(false);
  });

  it('cleans bare /auth/callback navigations silently without reporting an error', () => {
    setMockLocation('/auth/callback', '');
    expect(captureAuthCallbackFromLocation()).toBeNull();
    expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '/');
  });

  it('throws STORAGE_UNAVAILABLE when sessionStorage is missing or throws on write', () => {
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => saveWebAuthTransaction(makeStoredTx())).toThrowError(
      expect.objectContaining({ code: 'STORAGE_UNAVAILABLE' }),
    );

    vi.stubGlobal('sessionStorage', {
      ...createMemoryStorage(),
      setItem() {
        throw new Error('QuotaExceededError');
      },
    });
    expect(() => saveWebAuthTransaction(makeStoredTx())).toThrowError(
      expect.objectContaining({ code: 'STORAGE_UNAVAILABLE' }),
    );
  });
});
