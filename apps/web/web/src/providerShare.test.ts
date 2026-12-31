import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCreatedShareLink, parseOwnedShares, parseShareReceiveReply, shareFailure } from './providerShare';

const refused = (message: string) =>
  Object.assign(new Error(message), { code: 'IPC_ERROR', deviceAnswered: true });

describe('parseShareReceiveReply', () => {
  it('cleans the names the other person chose', () => {
    expect(
      parseShareReceiveReply({
        status: 'preview',
        owner: ' Mia\u202e\n\u2066Chen\u0007 ',
        provider: 'x'.repeat(500),
      }),
    ).toEqual({ status: 'offer', offer: { owner: 'Mia Chen', provider: 'x'.repeat(128) } });
  });

  it('offers nothing when it cannot say who shares what', () => {
    for (const owner of ['\u200b ', '\u200d', '\u3164\ufe0f']) {
      expect(parseShareReceiveReply({ status: 'preview', owner, provider: 'Claude' })).toEqual({ status: 'unknown' });
    }
  });

  it('reads the wait for the owner from an accepted share and from its status', () => {
    const pending = { status: 'pending', pairingCode: '0042', requestId: 'r1', expiresAt: '2026-12-31T10:00:00Z' };
    expect(parseShareReceiveReply(pending)).toEqual({
      status: 'pending',
      code: '0042',
      requestId: 'r1',
      expiresAtMs: Date.parse('2026-12-31T10:00:00Z'),
    });
    expect(parseShareReceiveReply({ status: 'pending' })).toEqual({ status: 'waiting' });
    expect(parseShareReceiveReply({ ...pending, pairingCode: 'call 555' })).toEqual({ status: 'unknown' });
  });

  it('never takes an unreadable answer for a joined share', () => {
    for (const raw of [null, 'approved', {}, { status: 'ok' }]) {
      expect(parseShareReceiveReply(raw)).toEqual({ status: 'unknown' });
    }
  });
});

describe('what a computer shares', () => {
  const ID = 'a'.repeat(64);
  const HOUR = 60 * 60_000;
  // The computer's clock is an hour behind.
  const respondedAt = Date.parse('2026-12-31T09:00:00Z');
  const share = (fields: object) => ({
    result: {
      ready: true,
      shares: [{ shareId: 's1', providerId: 'anthropic', providerLabel: 'Claude', members: [], requests: [], ...fields }],
    },
    respondedAt,
  });

  beforeEach(() => void vi.useFakeTimers({ now: respondedAt + HOUR }));
  afterEach(() => void vi.useRealTimers());

  it('counts the time a link has left from the clock of the computer', () => {
    const links = [{ linkId: ID, createdAt: '2026-12-30T11:00:00Z', expiresAt: '2026-12-31T11:00:00Z' }];
    expect(parseOwnedShares(share({ links, members: [{}, {}] }))).toEqual([
      { shareId: 's1', provider: 'Claude', people: 2, links: [{ linkId: ID, createdAtMs: Date.now() - 22 * HOUR, expiresAtMs: Date.now() + 2 * HOUR }] },
    ]);
  });

  it('knows links that are not listed from none', () => {
    expect(parseOwnedShares(share({}))?.[0]?.links).toBeNull();
    expect(parseOwnedShares(share({ links: [] }))?.[0]?.links).toEqual([]);
  });

  it('reads nothing rather than hide a link it does not understand', () => {
    expect(parseOwnedShares(share({ links: [{ linkId: 'new-format', expiresAt: '2026-12-31T11:00:00Z' }] }))).toBeNull();
    expect(parseOwnedShares(share({ links: {} }))).toBeNull();
    expect(parseOwnedShares({ result: { ready: false, shares: [] }, respondedAt })).toBeNull();
  });

  it('takes a new link only with the id that can revoke it', () => {
    const made = { link: 'https://share.example/provider-share/join#' + 'a'.repeat(43), expiresAt: '2026-12-31T11:00:00Z' };
    expect(parseCreatedShareLink({ result: { ...made, linkId: ID }, respondedAt })).toEqual({
      link: made.link,
      linkId: ID,
      expiresAtMs: Date.now() + 2 * HOUR,
    });
    expect(parseCreatedShareLink({ result: made, respondedAt })).toBe('update');
    expect(parseCreatedShareLink({ result: { ...made, link: 'https://share.example/x', linkId: ID }, respondedAt })).toBeNull();
  });
});

describe('shareFailure', () => {
  it('tells a computer that cannot do this from one that failed and one that is away', () => {
    expect(shareFailure(refused('[IPC_ERROR] [PERMISSION_DENIED] Share links are not accepted'))).toBe('update');
    expect(shareFailure(refused('[IPC_ERROR] [INVALID_PARAMS] unknown provider group action'))).toBe('update');
    expect(shareFailure(refused('[IPC_ERROR] [SHARE_UNAVAILABLE] Could not receive provider share'))).toBe('failed');
    expect(shareFailure(Object.assign(new Error('peer offline'), { code: 'NOT_CONNECTED' }))).toBe('offline');
  });
});
