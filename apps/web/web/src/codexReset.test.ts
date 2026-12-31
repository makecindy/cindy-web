import { describe, expect, it } from 'vitest';
import { parseCodexResetResult, parseCodexResets } from './codexReset';

const answer = {
  providerId: 'openai',
  account: { email: 'de***@acme.dev', accountId: '…abc123', planType: 'pro' },
  rateLimitResetCredits: { availableCount: 2, credits: null },
  resetOffer: { idempotencyKey: 'key-1', expiresAt: 1_800_000_000, validUntil: 1 },
};

describe('Codex resets', () => {
  it('reads the account, the count and the offer', () => {
    expect(parseCodexResets(answer, 'openai')).toEqual({
      account: 'de***@acme.dev · …abc123',
      available: 2,
      offer: { key: 'key-1', expiresAtMs: 1_800_000_000_000, continues: false },
    });
    const continued = { ...answer, resetOffer: { ...answer.resetOffer, retryOnly: true } };
    expect(parseCodexResets(continued, 'openai')?.offer?.continues).toBe(true);
    expect(parseCodexResets({ account: {} }, 'openai')).toEqual({ account: null, available: 0, offer: null });
  });

  it('never takes the built-in account for the one that was asked about', () => {
    expect(parseCodexResets(answer, 'openai-work')).toBeNull();
    expect(() => parseCodexResetResult({ outcome: 'reset', providerId: 'openai' }, 'openai-work')).toThrow();
  });

  it('refuses an outcome it does not know', () => {
    expect(() => parseCodexResetResult({ outcome: 'maybe' }, 'openai')).toThrow();
    expect(parseCodexResetResult({ outcome: 'reset', rateLimits: answer }, 'openai').resets?.available).toBe(2);
  });
});
