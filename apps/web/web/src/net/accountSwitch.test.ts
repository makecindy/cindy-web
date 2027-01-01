// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSavedAccounts } from './accountVault';
import { BrowserAuth } from './browserAuth';
import { BrowserNaraRuntime } from './browserRuntime';
import { NaraLocalCache } from './localCache';
import { TabConnectionLeader } from './tabLeader';
import { captureAuthCallbackFromLocation, clearCapturedAuthCallback } from './webAuthCallback';
import type { TabSyncHub } from './tabSyncHub';
import type { RunnerDevice } from '../types';

type Region = 'cn' | 'global';
const SESSION = (region: Region) => `nara_auth_session_v1_${region}`;
const RECEIPT = 'nara_account_deletion_receipt_v1';
const account = (region: Region, userId: string) => ({ region, userId });
const B = account('cn', 'user-b');
const C = account('global', 'user-c');

const membership = (id: string, passportId = `person-${id}`) => ({
  id,
  passportId,
  displayName: id,
  kind: 'personal' as const,
  role: 'owner' as const,
  email: null,
  orgId: null,
  orgName: null,
});

/** An auth server that, like the real one, accepts every refresh token only once. */
class AuthServer {
  valid = new Map<string, string>();
  serial = 0;
  seen: string[] = [];
  /** Runs before the refresh with this token is answered. */
  before = new Map<string, () => Promise<void> | void>();
  beforeLogin: () => Promise<void> | void = () => undefined;

  issue(userId: string): string {
    const token = `${userId}#${++this.serial}`;
    this.valid.set(token, userId);
    return token;
  }

  fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const path = new URL(input).pathname;
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
    const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (path.endsWith('/logout')) {
      this.seen.push(`logout ${(init.headers as Record<string, string>).Authorization}`);
      return reply(200, { ok: true });
    }
    if (path.endsWith('/verify-code')) {
      await this.beforeLogin();
      const userId = body.code!;
      return reply(200, {
        status: 'ok',
        accessToken: `access-${userId}`,
        refreshToken: this.issue(userId),
        membership: membership(userId),
      });
    }
    if (path.endsWith('/auth/token')) {
      const userId = body.code!;
      return reply(200, {
        status: 'ok',
        accessToken: `access-${userId}`,
        refreshToken: this.issue(userId),
        membership: membership(userId),
      });
    }
    if (!path.endsWith('/auth/refresh')) throw new TypeError('offline');
    const token = body.refreshToken!;
    this.seen.push(`refresh ${token}`);
    await this.before.get(token)?.();
    const userId = this.valid.get(token);
    if (!userId) return reply(401, { error: { code: 'INVALID_REFRESH_TOKEN', message: 'no' } });
    this.valid.delete(token);
    return reply(200, {
      accessToken: `access-${userId}`,
      refreshToken: this.issue(userId),
      membership: membership(userId),
    });
  };
}

function createLocks(): Pick<LockManager, 'request'> {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request: ((name: string, work: () => Promise<unknown>) => {
      const run = (tails.get(name) ?? Promise.resolve()).then(work);
      tails.set(name, run.catch(() => undefined));
      return run;
    }) as LockManager['request'],
  };
}

class Channel {
  static peers = new Map<string, Set<Channel>>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(private readonly name: string) {
    Channel.peers.set(name, (Channel.peers.get(name) ?? new Set()).add(this));
  }
  postMessage(data: unknown): void {
    for (const peer of Channel.peers.get(this.name) ?? []) {
      if (peer !== this) queueMicrotask(() => peer.onmessage?.({ data: structuredClone(data) } as MessageEvent));
    }
  }
  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.onmessage = listener;
  }
  removeEventListener(): void {}
  close(): void {
    Channel.peers.get(this.name)?.delete(this);
  }
}

let server: AuthServer;
let deviceId: string;
const runtimes: BrowserNaraRuntime[] = [];

const stored = (region: Region) =>
  JSON.parse(localStorage.getItem(SESSION(region)) ?? 'null') as {
    refreshToken: string;
    membership: { id: string };
  } | null;
const savedIds = () => readSavedAccounts(deviceId).map((item) => item.membership.id);
const savedToken = (userId: string) =>
  readSavedAccounts(deviceId).find((item) => item.membership.id === userId)?.refreshToken;

function save(target: { region: Region; userId: string }, refreshToken: string | null): void {
  const accounts = readSavedAccounts(deviceId);
  localStorage.setItem(
    'nara_saved_accounts_v1',
    JSON.stringify({
      version: 1,
      accounts: [
        ...accounts,
        { region: target.region, deviceId, refreshToken, membership: membership(target.userId) },
      ],
    }),
  );
}

/** A tab that is signed in as user-a in the global region. */
async function openTab(): Promise<BrowserAuth> {
  const auth = new BrowserAuth();
  await auth.restoreSession();
  return auth;
}

beforeEach(() => {
  localStorage.clear();
  Channel.peers.clear();
  server = new AuthServer();
  vi.stubGlobal('fetch', vi.fn(server.fetch));
  vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('indexedDB', undefined);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: createLocks() });
  deviceId = new BrowserAuth().deviceId;
  localStorage.setItem('nara_region_v1', 'global');
  localStorage.setItem(
    SESSION('global'),
    JSON.stringify({
      version: 1,
      region: 'global',
      deviceId,
      refreshToken: server.issue('user-a'),
      membership: membership('user-a'),
    }),
  );
  save(B, server.issue('user-b'));
  save(C, server.issue('user-c'));
});

/** Writing these keys fails, as it does when the storage is full. */
function fillStorage(...keys: string[]): void {
  const setItem = localStorage.setItem.bind(localStorage);
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (keys.includes(key)) throw new DOMException('full', 'QuotaExceededError');
    setItem(key, value);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const runtime of runtimes.splice(0)) {
    runtime.dispose();
    runtime.tabLeader.dispose();
  }
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'locks');
});

describe('switching between saved accounts', () => {
  it('changes the account in use and keeps the last one with its current token', async () => {
    const auth = await openTab();
    const beforeChange = vi.fn(async () => {
      expect(auth.getState().user?.id).toBe('user-a');
    });
    await auth.switchAccount(B, beforeChange);

    expect(beforeChange).toHaveBeenCalledTimes(1);
    expect(auth.getState()).toMatchObject({ authenticated: true, region: 'cn', user: { id: 'user-b' } });
    expect(await auth.getAccessToken()).toBe('access-user-b');
    expect(stored('cn')?.membership.id).toBe('user-b');
    expect(stored('global')).toBeNull();
    expect(savedIds().sort()).toEqual(['user-a', 'user-c']);
    expect(server.valid.get(savedToken('user-a')!)).toBe('user-a');

    await auth.switchAccount(account('global', 'user-a'), async () => undefined);
    expect(auth.getState().user?.id).toBe('user-a');
    expect(savedIds().sort()).toEqual(['user-b', 'user-c']);
  });

  it('changes nothing when the server cannot be reached', async () => {
    const auth = await openTab();
    const token = savedToken('user-b')!;
    server.before.set(token, () => {
      throw new TypeError('offline');
    });
    const beforeChange = vi.fn(async () => undefined);
    await expect(auth.switchAccount(B, beforeChange)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(beforeChange).not.toHaveBeenCalled();
    expect(auth.getState().user?.id).toBe('user-a');
    expect(savedToken('user-b')).toBe(token);
  });

  it('keeps a refused account in the list as one that has to sign in again', async () => {
    const auth = await openTab();
    server.valid.delete(savedToken('user-b')!);
    await expect(auth.switchAccount(B, async () => undefined)).rejects.toMatchObject({
      code: 'SAVED_ACCOUNT_EXPIRED',
    });
    expect(savedIds()).toContain('user-b');
    expect(savedToken('user-b')).toBeNull();
    expect(auth.getState().user?.id).toBe('user-a');

    server.seen.length = 0;
    await expect(auth.switchAccount(B, async () => undefined)).rejects.toMatchObject({
      code: 'SAVED_ACCOUNT_EXPIRED',
    });
    expect(server.seen).toEqual([]);
  });

  it('never goes on as somebody else than asked for', async () => {
    const auth = await openTab();
    server.valid.set(savedToken('user-b')!, 'user-x');
    await expect(auth.switchAccount(B, async () => undefined)).rejects.toMatchObject({
      code: 'SAVED_ACCOUNT_EXPIRED',
    });
    expect(auth.getState().user?.id).toBe('user-a');
    expect(stored('global')?.membership.id).toBe('user-a');
    expect(savedIds()).not.toContain('user-x');
    expect(savedToken('user-b')).toBeNull();
  });

  it('lets one of two tabs win when both switch at once', async () => {
    const first = await openTab();
    const second = await openTab();
    const results = await Promise.allSettled([
      first.switchAccount(B, async () => undefined),
      second.switchAccount(C, async () => undefined),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(stored('cn')?.membership.id).toBe('user-b');
    expect(stored('global')).toBeNull();
    expect(savedIds().sort()).toEqual(['user-a', 'user-c']);
    for (const userId of ['user-a', 'user-c']) {
      expect(server.valid.get(savedToken(userId)!)).toBe(userId);
    }
  });

  it('waits for a renewal of the current account instead of losing its new token', async () => {
    const auth = await openTab();
    let release!: () => void;
    server.before.set(
      stored('global')!.refreshToken,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const renewal = auth.refreshAccessToken();
    const switching = auth.switchAccount(B, async () => undefined);
    await vi.waitFor(() => expect(server.seen.some((item) => item.includes('user-b'))).toBe(true));
    expect(auth.getState().user?.id).toBe('user-a');
    release();
    await Promise.all([renewal, switching]);
    expect(auth.getState().user?.id).toBe('user-b');
    expect(stored('cn')?.membership.id).toBe('user-b');
    expect(server.valid.get(savedToken('user-a')!)).toBe('user-a');
  });

  it('takes the token that another tab got in the meantime', async () => {
    // No lock on an insecure origin: another tab renews the same token while this one uses it.
    Reflect.deleteProperty(navigator, 'locks');
    const auth = await openTab();
    const token = savedToken('user-b')!;
    server.before.set(token, () => {
      server.valid.delete(token);
      const accounts = readSavedAccounts(deviceId);
      accounts.find((item) => item.refreshToken === token)!.refreshToken = server.issue('user-b');
      localStorage.setItem('nara_saved_accounts_v1', JSON.stringify({ version: 1, accounts }));
    });
    await auth.switchAccount(B, async () => undefined);
    expect(auth.getState().user?.id).toBe('user-b');
  });

  it('does not bring an account back that was signed out during the switch', async () => {
    const auth = await openTab();
    server.before.set(savedToken('user-b')!, async () => {
      auth.signOutSavedAccounts();
      await auth.logout();
    });
    await expect(auth.switchAccount(B, async () => undefined)).rejects.toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(auth.getState().authenticated).toBe(false);
    expect(localStorage.getItem('nara_saved_accounts_v1')).toBeNull();
    expect(stored('cn')).toBeNull();
  });

  it.each([
    ['nara_saved_accounts_v1', B],
    [SESSION('cn'), B],
    [SESSION('global'), C],
    ['nara_region_v1', B],
  ])('keeps the account in use when writing %s fails', async (key, target) => {
    const auth = await openTab();
    fillStorage(key);
    await expect(auth.switchAccount(target, async () => undefined)).rejects.toThrow('full');
    vi.restoreAllMocks();

    expect(auth.getState()).toMatchObject({ region: 'global', user: { id: 'user-a' } });
    expect(await auth.refreshAccessToken()).toBe('access-user-a');
    const reloaded = await openTab();
    expect(reloaded.getState()).toMatchObject({ region: 'global', user: { id: 'user-a' } });
    expect(auth.listSavedAccounts().map((item) => item.membership.id)).toEqual(['user-b', 'user-c']);

    await auth.switchAccount(target, async () => undefined);
    expect(auth.getState().user?.id).toBe(target.userId);
    expect(server.valid.get(savedToken('user-a')!)).toBe('user-a');
  });

  it('keeps the account in use when its own new token cannot be stored', async () => {
    const auth = await openTab();
    fillStorage(SESSION('global'));
    await auth.refreshAccessToken();
    await auth.refreshAccessToken();
    expect(auth.getState().user?.id).toBe('user-a');

    await auth.switchAccount(B, async () => undefined);
    expect(server.valid.get(savedToken('user-a')!)).toBe('user-a');
  });

  describe('with a session at the other region from before the saved accounts', () => {
    const D = account('cn', 'user-d');
    const keep = (session: object) =>
      localStorage.setItem(
        SESSION('cn'),
        JSON.stringify({
          version: 1,
          region: 'cn',
          deviceId,
          refreshToken: server.issue('user-d'),
          ...session,
        }),
      );

    it('signs that one out with the others, but not with one person', async () => {
      keep({ membership: membership('user-d') });
      const auth = await openTab();
      expect(auth.signOutSavedAccounts({ samePerson: true })).toEqual([]);
      expect(stored('cn')?.membership.id).toBe('user-d');

      expect(auth.signOutSavedAccounts()).toEqual([B, C, D]);
      expect(stored('cn')).toBeNull();
      await vi.waitFor(() => expect(server.seen).toContain('logout Bearer access-user-d'));
    });

    it('signs it out even when it does not say whose it is', async () => {
      keep({});
      const auth = await openTab();
      expect(auth.signOutSavedAccounts()).toEqual([B, C]);
      expect(stored('cn')).toBeNull();
      await vi.waitFor(() => expect(server.seen).toContain('logout Bearer access-user-d'));
    });

    it('lists it and can go on as it', async () => {
      keep({ membership: membership('user-d') });
      const auth = await openTab();
      expect(auth.listSavedAccounts().map((item) => item.membership.id)).toEqual([
        'user-b',
        'user-c',
        'user-d',
      ]);
      await auth.switchAccount(D, async () => undefined);
      expect(stored('cn')?.membership.id).toBe('user-d');
      expect(savedIds().sort()).toEqual(['user-a', 'user-b', 'user-c']);
    });
  });

  it('signs out everybody, or only the memberships of one person', async () => {
    const auth = await openTab();
    localStorage.setItem(
      'nara_saved_accounts_v1',
      JSON.stringify({
        version: 1,
        accounts: [
          ...readSavedAccounts(deviceId),
          {
            region: 'global',
            deviceId,
            refreshToken: server.issue('user-a-org'),
            membership: membership('user-a-org', 'person-user-a'),
          },
        ],
      }),
    );
    expect(auth.signOutSavedAccounts({ samePerson: true })).toEqual([account('global', 'user-a-org')]);
    expect(savedIds()).toEqual(['user-b', 'user-c']);
    expect(auth.signOutSavedAccounts()).toEqual([B, C]);
    await vi.waitFor(() =>
      expect(server.seen.filter((item) => item.startsWith('logout'))).toEqual([
        'logout Bearer access-user-a-org',
        'logout Bearer access-user-b',
        'logout Bearer access-user-c',
      ]),
    );
  });
});

describe('signing in another account', () => {
  const signIn = (auth: BrowserAuth, userId: string) => {
    const login = auth.openAccountLogin();
    return { login, done: login.verifyLoginCode('email', 'x@example.com', userId) };
  };

  it('only saves it, and then goes on as it like any other', async () => {
    const auth = await openTab();
    const changed = vi.fn();
    auth.onChange(changed);
    const { login, done } = signIn(auth, 'user-d');
    expect((await done).status).toBe('ok');
    expect(login.getAddedAccount()).toEqual(account('global', 'user-d'));
    expect(changed).not.toHaveBeenCalled();
    expect(stored('global')?.membership.id).toBe('user-a');

    await auth.switchAccount(login.getAddedAccount()!, async () => undefined);
    expect(auth.getState().user?.id).toBe('user-d');
  });

  it('forgets a deletion only for the account it was about', async () => {
    const auth = await openTab();
    const receipt = (authIdentity: string) =>
      JSON.stringify({ version: 2, realm: 'global', receiptToken: 'receipt', authIdentity });
    localStorage.setItem(RECEIPT, receipt('user-e'));
    await signIn(auth, 'user-d').done;
    expect(localStorage.getItem(RECEIPT)).not.toBeNull();
    await signIn(auth, 'user-e').done;
    expect(localStorage.getItem(RECEIPT)).toBeNull();
  });

  it('keeps the region of the account in use, also for a reload', async () => {
    const auth = await openTab();
    await auth.openAccountLogin().setRegion('cn', { skipSessionRestore: true });
    expect(localStorage.getItem('nara_region_v1')).toBe('global');
    expect(auth.getState().region).toBe('global');
  });

  it('gives the account in use its new session when that one signs in again', async () => {
    const auth = await openTab();
    await signIn(auth, 'user-a').done;
    expect(auth.listSavedAccounts().map((item) => item.membership.id)).toEqual(['user-b', 'user-c']);
    await auth.switchAccount(account('global', 'user-a'), async () => undefined);
    expect(auth.getState().user?.id).toBe('user-a');
    expect(server.valid.get(stored('global')!.refreshToken)).toBe('user-a');
    expect(savedIds()).toEqual(['user-b', 'user-c']);
  });

  it('finishes on the page that the provider comes back to', async () => {
    const leaving = (await openTab()).openAccountLogin();
    await leaving.setRegion('cn', { skipSessionRestore: true });
    const { authorizeUrl } = await leaving.startSocialLogin('wechat');
    const state = new URL(authorizeUrl).searchParams.get('client_state');
    window.history.replaceState(null, '', `/auth/callback?code=user-d&state=${state}`);
    const callback = captureAuthCallbackFromLocation();
    clearCapturedAuthCallback();
    if (callback?.kind !== 'exchange') throw new Error('not captured');
    expect(callback).toMatchObject({ adding: true, region: 'cn' });

    const auth = await openTab();
    const login = auth.openAccountLogin();
    expect((await login.completeAuthCallback(callback)).status).toBe('ok');
    expect(login.getAddedAccount()).toEqual(account('cn', 'user-d'));
    expect(auth.getState().user?.id).toBe('user-a');
    expect(stored('global')?.membership.id).toBe('user-a');
    expect(localStorage.getItem('nara_region_v1')).toBe('global');

    // An ordinary sign-in still takes the place of the account in use.
    await auth.startSocialLogin('google');
    expect(sessionStorage.getItem('nara_web_auth_tx_v1')).not.toContain('adding');
  });

  it('saves nothing when it was closed before the answer came', async () => {
    const auth = await openTab();
    let release!: () => void;
    server.beforeLogin = () => new Promise<void>((resolve) => (release = resolve));
    const { login, done } = signIn(auth, 'user-d');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    login.cancelAccountLogin();
    release();
    await done;
    expect(login.getAddedAccount()).toBeNull();
    expect(savedIds()).toEqual(['user-b', 'user-c']);
    await vi.waitFor(() => expect(server.seen).toContain('logout Bearer access-user-d'));
  });
});

describe('switching with several tabs', () => {
  function openRuntime(name: string): BrowserNaraRuntime {
    const runtime = new BrowserNaraRuntime({
      localCache: new NaraLocalCache({ writeDebounceMs: 1 }),
      tabLeader: new TabConnectionLeader({ tabId: name, useWebLocks: false }),
    });
    vi.spyOn(runtime.controller, 'start').mockResolvedValue(undefined);
    vi.spyOn(runtime.controller, 'stop').mockResolvedValue(undefined);
    runtimes.push(runtime);
    return runtime;
  }
  const userOf = (runtime: BrowserNaraRuntime) => runtime.getStateSnapshot().auth.user?.id;

  async function openTwo() {
    const leader = openRuntime('leader');
    await leader.bootstrap();
    await vi.waitFor(() => expect(leader.auth.isSessionCachedOnly()).toBe(false));
    const follower = openRuntime('follower');
    await follower.bootstrap();
    expect(follower.getTabLeadership()).toBe('standby');
    return { leader, follower };
  }

  it('switches every tab from a tab that is not in charge, and deletes nothing', async () => {
    const { leader, follower } = await openTwo();
    localStorage.setItem('nara_provider_usage_v1:global:user-a', 'kept');
    expect(follower.listSavedAccounts().map((item) => item.user.id)).toEqual(['user-b', 'user-c']);
    expect(JSON.stringify(follower.listSavedAccounts())).not.toContain(savedToken('user-b')!);
    const clearScope = vi.spyOn(leader.localCache, 'clearScope');
    const stoppedAs: unknown[] = [];
    vi.spyOn(leader.controller, 'stop').mockImplementation(async () => {
      stoppedAs.push(leader.auth.getState().user?.id);
    });

    await follower.switchAccount(B);
    expect(userOf(leader)).toBe('user-b');
    await vi.waitFor(() => expect(userOf(follower)).toBe('user-b'));
    expect(stoppedAs[0]).toBe('user-a');
    expect(clearScope).not.toHaveBeenCalled();
    expect(localStorage.getItem('nara_provider_usage_v1:global:user-a')).toBe('kept');
  });

  it('refuses what a tab asked for as the last account', async () => {
    const { leader, follower } = await openTwo();
    let release!: () => void;
    server.before.set(savedToken('user-b')!, () => new Promise<void>((done) => (release = done)));
    const first = leader.switchAccount(B);
    const second = follower.switchAccount(C);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    await first;
    await expect(second).rejects.toMatchObject({ code: 'ACCOUNT_SCOPE_CHANGED' });
    expect(userOf(leader)).toBe('user-b');
    expect(server.seen.some((item) => item.includes('user-c'))).toBe(false);
  });

  it('drops what a request of the last account still brings', async () => {
    const { leader, follower } = await openTwo();
    let answer!: (devices: RunnerDevice[]) => void;
    vi.spyOn(leader.controller, 'listDevices').mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const invoke = vi.spyOn(leader.controller, 'invoke').mockResolvedValue([]);
    const requests = Promise.allSettled([
      leader.listThreads('active', undefined, null, true),
      follower.listThreads('active', undefined, null, true),
    ]);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    await leader.switchAccount(B);
    answer([{ deviceId: 'device-of-a', name: 'A', online: true, isSelf: false } as RunnerDevice]);
    await requests;
    expect(invoke.mock.calls.filter(([device]) => device === 'device-of-a')).toEqual([]);
    for (const tab of [leader, follower]) {
      expect(userOf(tab)).toBe('user-b');
      expect(tab.getCachedThreads('active')?.runners ?? []).toEqual([]);
    }
  });

  it('signs out all accounts with their local data, or keeps those of other people', async () => {
    const { leader, follower } = await openTwo();
    const key = (userId: string) => `nara_provider_usage_v1:cn:${userId}`;
    localStorage.setItem(key('user-b'), 'data');
    await follower.logout({ samePerson: true });
    expect(leader.getStateSnapshot().auth.authenticated).toBe(false);
    expect(savedIds()).toEqual(['user-b', 'user-c']);
    expect(localStorage.getItem(key('user-b'))).toBe('data');

    await leader.logout();
    expect(savedIds()).toEqual([]);
    expect(localStorage.getItem(key('user-b'))).toBeNull();
  });

  it('removes the local data of a session at the other region too', async () => {
    localStorage.setItem(
      SESSION('cn'),
      JSON.stringify({
        version: 1,
        region: 'cn',
        deviceId,
        refreshToken: server.issue('user-d'),
        membership: membership('user-d'),
      }),
    );
    localStorage.setItem('nara_provider_usage_v1:cn:user-d', 'data');
    const { leader } = await openTwo();
    const clearScope = vi.spyOn(leader.localCache, 'clearScope');
    await leader.logout();
    expect(stored('cn')).toBeNull();
    expect(localStorage.getItem('nara_provider_usage_v1:cn:user-d')).toBeNull();
    expect(clearScope).toHaveBeenCalledWith('cn:user-d');
  });

  it.each([
    [undefined, []],
    [{ samePerson: true }, ['user-b', 'user-c']],
  ])('signs out with %o only once an older tab in charge has handed over', async (opts, left) => {
    localStorage.setItem(
      'nara_saved_accounts_v1',
      JSON.stringify({
        version: 1,
        accounts: [
          ...readSavedAccounts(deviceId),
          {
            region: 'global',
            deviceId,
            refreshToken: server.issue('user-a-org'),
            membership: membership('user-a-org', 'person-user-a'),
          },
        ],
      }),
    );
    const { leader, follower } = await openTwo();
    // The older code knows one account and nothing of the saved ones.
    Object.assign((leader as unknown as { state: { dispatchHubRpc: unknown } }).state, {
      dispatchHubRpc: async (method: string) => {
        if (method === 'logoutScoped') return leader.auth.logout();
        throw Object.assign(new Error(method), { code: 'UNKNOWN_RPC' });
      },
    });
    const handOver = vi.spyOn(follower.tabLeader, 'requestUpgradeHandoff').mockReturnValue(false);
    await expect(follower.logout(opts)).rejects.toMatchObject({ code: 'LOGOUT_HANDOFF_UNAVAILABLE' });
    expect(userOf(leader)).toBe('user-a');

    handOver.mockImplementation(() => {
      leader.tabLeader.dispose();
      follower.tabLeader.claim();
      return true;
    });
    await follower.logout(opts);
    expect(userOf(follower)).toBeUndefined();
    expect(stored('global')).toBeNull();
    expect(savedIds()).toEqual(left);
  });

  it('signs out all accounts when an older tab asks for it', async () => {
    const { leader, follower } = await openTwo();
    const hub = (follower as unknown as { state: { tabHub: TabSyncHub } }).state.tabHub;
    await hub.callRpc('logoutScoped', [
      'global:user-a',
      leader.localCache.getPersistedInvalidationSignature('global:user-a'),
    ]);
    expect(userOf(leader)).toBeUndefined();
    expect(savedIds()).toEqual([]);
  });

  it('asks an older tab in charge to hand over, and says so when it does not', async () => {
    const { leader, follower } = await openTwo();
    Object.assign((leader as unknown as { state: { dispatchHubRpc: unknown } }).state, {
      dispatchHubRpc: async (method: string) => {
        throw Object.assign(new Error(method), { code: 'UNKNOWN_RPC' });
      },
    });
    const handOver = vi.spyOn(follower.tabLeader, 'requestUpgradeHandoff').mockReturnValue(false);
    await expect(follower.switchAccount(B)).rejects.toMatchObject({
      code: 'ACCOUNT_SWITCH_HANDOFF_UNAVAILABLE',
    });
    expect(handOver).toHaveBeenCalledTimes(1);
    expect(stored('global')?.membership.id).toBe('user-a');

    handOver.mockImplementation(() => {
      leader.tabLeader.dispose();
      follower.tabLeader.claim();
      return true;
    });
    await follower.switchAccount(B);
    expect(userOf(follower)).toBe('user-b');
  });

  it('leaves storage that a tab without this code goes on with as the new account', async () => {
    const auth = await openTab();
    await auth.switchAccount(B, async () => undefined);
    // What such a tab reads when it is opened or put in charge.
    expect(localStorage.getItem('nara_region_v1')).toBe('cn');
    expect(stored('cn')).toMatchObject({
      version: 1,
      region: 'cn',
      deviceId,
      membership: { id: 'user-b' },
    });
  });
});
