import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAccountCaches } from '../accountCacheReset';
import { releasePendingVoice, releaseVoice, voiceReleased } from './voiceRelease';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('voiceRelease', () => {
  afterEach(() => {
    clearAccountCaches();
  });

  it('serializes releases per device without blocking other devices', async () => {
    const slowA = deferred();
    const order: string[] = [];

    releaseVoice('dev-a', slowA.promise);

    const waitA = voiceReleased('dev-a').then(() => order.push('a'));
    const waitB = voiceReleased('dev-b').then(() => order.push('b'));

    await waitB;
    expect(order).toEqual(['b']);

    slowA.resolve();
    await waitA;
    expect(order).toEqual(['b', 'a']);
  });

  it('chains multiple releases on the same device and cleans up after settlement', async () => {
    const first = deferred();
    const second = deferred();
    let settled = false;

    releaseVoice('dev-a', first.promise);
    releaseVoice('dev-a', second.promise);
    const done = voiceReleased('dev-a').then(() => {
      settled = true;
    });

    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    second.resolve();
    await done;
    expect(settled).toBe(true);

    // After settlement, a subsequent check resolves immediately without retaining prior promises.
    await expect(voiceReleased('dev-a')).resolves.toBeUndefined();
  });

  it('settles cleanly when a release promise rejects and resets on clearAccountCaches', async () => {
    const failing = deferred();
    releaseVoice('dev-a', failing.promise);
    const waited = voiceReleased('dev-a');
    failing.reject(new Error('offline'));
    await expect(waited).resolves.toBeUndefined();

    const stuck = deferred();
    releaseVoice('dev-a', stuck.promise);
    clearAccountCaches();
    await expect(voiceReleased('dev-a')).resolves.toBeUndefined();
  });

  it('skips deferred end calls after an account cache reset', async () => {
    const opening = deferred();
    const end = vi.fn(async () => undefined);

    releasePendingVoice('dev-a', opening.promise, false, end);
    expect(end).toHaveBeenCalledTimes(1);

    clearAccountCaches();
    opening.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(end).toHaveBeenCalledTimes(1);
  });
});
