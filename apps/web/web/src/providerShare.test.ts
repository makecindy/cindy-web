import { describe, expect, it } from 'vitest';
import { parseShareReceiveReply, shareFailure } from './providerShare';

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

describe('shareFailure', () => {
  it('tells a computer that cannot do this from one that failed and one that is away', () => {
    expect(shareFailure(refused('[IPC_ERROR] [PERMISSION_DENIED] Share links are not accepted'))).toBe('update');
    expect(shareFailure(refused('[IPC_ERROR] [INVALID_PARAMS] unknown provider group action'))).toBe('update');
    expect(shareFailure(refused('[IPC_ERROR] [SHARE_UNAVAILABLE] Could not receive provider share'))).toBe('failed');
    expect(shareFailure(Object.assign(new Error('peer offline'), { code: 'NOT_CONNECTED' }))).toBe('offline');
  });
});
