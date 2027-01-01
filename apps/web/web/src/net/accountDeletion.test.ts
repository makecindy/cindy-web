// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountDeletionChallenge } from '@cindy/auth-client';
import { BrowserAuth } from './browserAuth';
import type { BrowserRuntimeContext } from './runtime/context';
import { confirmAccountDeletion, settleAccountDeletion } from './runtime/auth';

const SESSION_KEY = 'nara_auth_session_v1_global';
const ACCOUNT = { region: 'global', userId: 'user-a' } as const;
const CODE = '482913';
const CHALLENGE: AccountDeletionChallenge = {
  challengeId: 'challenge-1',
  receiptToken: 'receipt-1',
  channel: 'email',
  maskedTarget: 'a***@example.com',
  expiresAt: '2030-01-01T00:10:00.000Z',
};
const PENDING = {
  status: 'pending',
  requestedAt: '2030-01-01T00:00:00.000Z',
  deleteAfter: '2030-01-31T00:00:00.000Z',
};

const membership = (id: string) => ({
  id,
  displayName: id,
  kind: 'personal',
  role: 'owner',
  email: null,
  orgId: null,
  orgName: null,
});

type Reply = { status?: number; body: unknown } | Error;

describe('account deletion', () => {
  let requests: Array<{ path: string; body: string; token: string | null }>;
  let replies: Record<string, Reply[]>;

  const json = (body: unknown, status = 200): Reply => ({ status, body });
  const refused = (code: string, status = 400) => json({ error: { code, message: code } }, status);
  const sent = (suffix: string) => requests.filter((request) => request.path.endsWith(suffix));

  beforeEach(() => {
    localStorage.clear();
    requests = [];
    replies = {
      '/auth/refresh': [
        json({
          accessToken: 'access-1',
          refreshToken: 'refresh-2',
          membership: membership('user-a'),
        }),
      ],
      '/account/deletion/confirm': [json(PENDING)],
      '/account/deletion/status': [json(PENDING)],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit) => {
        const path = new URL(input).pathname;
        requests.push({
          path: input,
          body: String(init.body ?? ''),
          token: (init.headers as Record<string, string>).Authorization ?? null,
        });
        const key = Object.keys(replies).find((suffix) => path.endsWith(suffix));
        const queue = key ? replies[key]! : [];
        const reply = queue.length > 1 ? queue.shift()! : queue[0];
        if (!reply) throw new TypeError(`No reply for ${path}`);
        if (reply instanceof Error) throw reply;
        return new Response(JSON.stringify(reply.body), { status: reply.status });
      }),
    );
  });

  async function signInAs(auth: BrowserAuth, userId: string, restored = false): Promise<void> {
    replies['/email/verify-code'] = [
      json({
        status: 'ok',
        accessToken: 'access-3',
        refreshToken: 'refresh-4',
        membership: membership(userId),
        ...(restored ? { accountDeletionRestored: true } : {}),
      }),
    ];
    await auth.verifyLoginCode('email', 'b@example.com', '111111');
  }

  async function signedIn(userId = 'user-a'): Promise<BrowserAuth> {
    const auth = new BrowserAuth();
    localStorage.setItem('nara_region_v1', 'global');
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        version: 1,
        region: 'global',
        deviceId: auth.deviceId,
        refreshToken: 'refresh-1',
        membership: membership(userId),
      }),
    );
    auth.syncRegionFromStorage('global');
    await auth.restoreSession();
    return auth;
  }

  function runtimeOf(auth: BrowserAuth) {
    const logout = vi.fn(async () => {
      auth.clearLocalSession();
    });
    const runtime = {
      auth,
      activeScope: null,
      getCurrentScope: () => {
        const state = auth.getState();
        return state.authenticated ? `${state.region}:${state.user!.id}` : null;
      },
      facade: {
        logout,
        submitAccountDeletion: (...args: Parameters<BrowserAuth['confirmAccountDeletion']>) =>
          auth.confirmAccountDeletion(...args),
      },
    } as unknown as BrowserRuntimeContext;
    return { runtime, logout };
  }

  it('signs out only once the server has the request', async () => {
    const { runtime, logout } = runtimeOf(await signedIn());

    replies['/account/deletion/confirm'] = [refused('ACCOUNT_DELETION_CHALLENGE_INVALID')];
    await expect(confirmAccountDeletion(runtime, ACCOUNT, CHALLENGE, CODE)).rejects.toMatchObject({
      code: 'ACCOUNT_DELETION_CHALLENGE_INVALID',
    });
    expect(logout).not.toHaveBeenCalled();
    expect(sent('/status')).toHaveLength(0);

    replies['/account/deletion/confirm'] = [json(PENDING)];
    await confirmAccountDeletion(runtime, ACCOUNT, CHALLENGE, CODE);
    expect(logout).toHaveBeenCalledWith({ samePerson: true });
  });

  it('asks for the status instead of confirming again when the answer got lost', async () => {
    const { runtime, logout } = runtimeOf(await signedIn());
    for (const lost of [new TypeError('offline'), json('not a status'), json({}, 502)]) {
      requests.length = 0;
      logout.mockClear();
      replies['/account/deletion/confirm'] = [lost];
      replies['/account/deletion/status'] = [refused('ACCOUNT_DELETION_RECEIPT_INVALID')];
      await expect(confirmAccountDeletion(runtime, ACCOUNT, CHALLENGE, CODE)).rejects.toMatchObject(
        { code: 'ACCOUNT_DELETION_UNCLEAR' },
      );
      expect(sent('/confirm')).toHaveLength(1);
      expect(sent('/status')).toHaveLength(1);
      expect(logout).not.toHaveBeenCalled();
      expect(localStorage.getItem(SESSION_KEY)).not.toBeNull();
    }

    replies['/account/deletion/status'] = [json(PENDING)];
    requests.length = 0;
    await expect(settleAccountDeletion(runtime, ACCOUNT)).resolves.toBe(true);
    expect(sent('/confirm')).toHaveLength(0);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('treats a lost answer as done when the status says so', async () => {
    const { runtime, logout } = runtimeOf(await signedIn());
    replies['/account/deletion/confirm'] = [new TypeError('offline')];
    await confirmAccountDeletion(runtime, ACCOUNT, CHALLENGE, CODE);
    expect(sent('/confirm')).toHaveLength(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('accepts that the server signed the account out first', async () => {
    const auth = await signedIn();
    const { runtime, logout } = runtimeOf(auth);
    logout.mockImplementation(async () => {
      auth.clearLocalSession();
      throw Object.assign(new Error('changed'), { code: 'ACCOUNT_SCOPE_CHANGED' });
    });
    await confirmAccountDeletion(runtime, ACCOUNT, CHALLENGE, CODE);

    const second = runtimeOf(await signedIn());
    second.logout.mockRejectedValue(new Error('still signed in'));
    await expect(
      confirmAccountDeletion(second.runtime, ACCOUNT, CHALLENGE, CODE),
    ).rejects.toMatchObject({ message: 'still signed in', deletionTaken: true });
    second.logout.mockRejectedValue(new Error('again'));
    await expect(settleAccountDeletion(second.runtime, ACCOUNT)).rejects.toMatchObject({
      message: 'again',
      deletionTaken: true,
    });
  });

  it('never acts for another account than the one the page was opened for', async () => {
    const auth = await signedIn();
    const other = { region: 'global', userId: 'user-b' } as const;
    requests.length = 0;
    for (const call of [
      auth.getAccountDeletionAvailability(other),
      auth.requestAccountDeletionChallenge(other),
      auth.confirmAccountDeletion(other, CHALLENGE, CODE),
      auth.confirmAccountDeletion({ region: 'cn', userId: 'user-a' }, CHALLENGE, CODE),
    ]) {
      await expect(call).rejects.toMatchObject({ code: 'ACCOUNT_SCOPE_CHANGED' });
    }
    expect(requests).toHaveLength(0);

    // A deletion of one account says nothing about another one.
    await auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE);
    const { runtime, logout } = runtimeOf(auth);
    await expect(settleAccountDeletion(runtime, other)).resolves.toBe(false);
    expect(logout).not.toHaveBeenCalled();
  });

  it('drops the request when the account changes while the token is fetched', async () => {
    const auth = await signedIn();
    vi.spyOn(auth, 'getAccessToken').mockImplementation(async () => {
      auth.clearLocalSession();
      return 'access-1';
    });
    await expect(
      auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE),
    ).rejects.toMatchObject({ code: 'ACCOUNT_SCOPE_CHANGED' });
    expect(sent('/confirm')).toHaveLength(0);
  });

  it('renews an expired token once, but never spends a refused code twice', async () => {
    const auth = await signedIn();
    replies['/account/deletion/confirm'] = [refused('UNAUTHORIZED', 401), json(PENDING)];
    await auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE);
    expect(sent('/confirm')).toHaveLength(2);

    requests.length = 0;
    replies['/account/deletion/confirm'] = [refused('ACCOUNT_DELETION_CHALLENGE_INVALID', 401)];
    await expect(auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE)).rejects.toMatchObject({
      code: 'ACCOUNT_DELETION_CHALLENGE_INVALID',
    });
    expect(sent('/confirm')).toHaveLength(1);
  });

  it('sends the code in the request body only and keeps it nowhere', async () => {
    const auth = await signedIn();
    await auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE);
    expect(sent('/confirm')[0]!.body).toContain(CODE);
    expect(requests.every((request) => !request.path.includes(CODE))).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain(CODE);
  });

  it('tells after the next sign-in that the account was kept and forgets the receipt', async () => {
    const auth = await signedIn();
    await auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE);
    auth.clearLocalSession();
    await expect(auth.getAccountDeletionStatus()).resolves.toMatchObject({ status: 'pending' });

    replies['/email/verify-code'] = [
      json({
        status: 'select_account',
        loginTicket: 'ticket',
        accounts: [membership('user-a')],
        accountDeletionRestored: true,
      }),
    ];
    replies['/select-account'] = [
      json({
        status: 'ok',
        accessToken: 'access-2',
        refreshToken: 'refresh-3',
        membership: membership('user-a'),
      }),
    ];
    const pending = await auth.verifyLoginCode('email', 'a@example.com', '111111');
    expect(auth.getState().accountDeletionRestored).toBeUndefined();
    await auth.selectAccount(pending.loginId, 'user-a');
    expect(auth.getState().accountDeletionRestored).toBe(true);
    await expect(auth.getAccountDeletionStatus()).resolves.toBeNull();
  });

  it.each([
    ['another account', 'global', 'user-b', false],
    ['another account that was waiting for deletion too, in another region', 'cn', 'user-b', true],
  ] as const)('keeps the receipt when %s signs in', async (_who, region, userId, restored) => {
    const auth = await signedIn();
    await auth.confirmAccountDeletion(ACCOUNT, CHALLENGE, CODE);
    auth.clearLocalSession();
    await auth.setRegion(region);
    await signInAs(auth, userId, restored);
    expect(auth.getState().user?.id).toBe(userId);
    await expect(auth.getAccountDeletionStatus()).resolves.toMatchObject({ status: 'pending' });
  });

  it('says nothing about a restored account in the session of another one', async () => {
    const auth = await signedIn();
    await signInAs(auth, 'user-a', true);
    expect(auth.getState().accountDeletionRestored).toBe(true);
    localStorage.setItem(
      'nara_auth_session_v1_cn',
      JSON.stringify({
        version: 1,
        region: 'cn',
        deviceId: auth.deviceId,
        refreshToken: 'refresh-b',
        membership: membership('user-b'),
      }),
    );
    replies['/auth/refresh'] = [
      json({ accessToken: 'access-b', refreshToken: 'refresh-c', membership: membership('user-b') }),
    ];
    await auth.setRegion('cn');
    expect(auth.getState().user?.id).toBe('user-b');
    expect(auth.getState()).not.toHaveProperty('accountDeletionRestored');
  });
});
