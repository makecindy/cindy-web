import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WolProbeReply, WolWakeReply } from '@cindy/device-link';
import { createWakeStore, WAKE_PROBE_COOLDOWN_MS, WAKE_TIMEOUT_MS } from './deviceWake';

const probeReply = (...targets: string[]) =>
  ({ wakeableTargets: targets.map((deviceId) => ({ deviceId })) }) as unknown as WolProbeReply;
const wakeReply = (packetsSent = 3) => ({ alreadyOnline: false, packetsSent }) as WolWakeReply;

function setup() {
  let now = 1_000_000;
  const probe = vi.fn<(id: string) => Promise<WolProbeReply | null>>(async () => probeReply('mini'));
  const wake = vi.fn<(id: string, target: string) => Promise<WolWakeReply>>(async () => wakeReply());
  const store = createWakeStore({ probe, wake, now: () => now });
  const progress = () => store.snapshot().progress.get('mini');
  return { store, probe, wake, progress, advance: (ms: number) => (now += ms) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('waking an offline computer', () => {
  it('asks each online computer once per cooldown and keeps the last answer through a failure', async () => {
    const { store, probe, advance } = setup();
    await store.probe(['a', 'b']);
    await store.probe(['a', 'b']);
    expect(probe).toHaveBeenCalledTimes(2);
    advance(WAKE_PROBE_COOLDOWN_MS);
    probe.mockRejectedValue(new Error('timeout'));
    await store.probe(['a', 'b']);
    expect(probe).toHaveBeenCalledTimes(4);
    expect(store.snapshot().wakeable.get('a')).toEqual(['mini']);
  });

  it('tries the next helper after a failure, waits, and says when the computer stays away', async () => {
    const { store, wake, progress } = setup();
    wake.mockRejectedValueOnce(new Error('[WOL_SEND_FAILED] no')).mockResolvedValueOnce(wakeReply(0));
    await store.wake('mini', ['a', 'b', 'c']);
    expect(wake.mock.calls.map(([helper]) => helper)).toEqual(['a', 'b', 'c']);
    expect(progress()).toEqual({ phase: 'waiting', notice: null });
    await store.wake('mini', ['a']);
    expect(wake).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(WAKE_TIMEOUT_MS);
    expect(progress()).toEqual({ phase: null, notice: 'timeout' });
    store.dismissNotices();
    expect(progress()).toBeUndefined();
  });

  it('stops at a rate limit instead of asking another helper', async () => {
    const { store, wake, progress } = setup();
    wake.mockRejectedValueOnce(new Error('[WOL_RATE_LIMITED] wait'));
    await store.wake('mini', ['a', 'b']);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(progress()?.notice).toBe('rateLimited');
  });

  it('ends once the computer is online, also when the answer comes later', async () => {
    const { store, wake, progress } = setup();
    await store.wake('mini', ['a']);
    store.dismissNotices();
    expect(progress()?.phase).toBe('waiting');
    store.settle(['a', 'mini']);
    expect(progress()).toBeUndefined();
    vi.advanceTimersByTime(WAKE_TIMEOUT_MS);
    expect(progress()).toBeUndefined();

    let answer!: (reply: WolWakeReply) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const waking = store.wake('mini', ['a']);
    store.settle(['mini']);
    answer(wakeReply());
    await waking;
    expect(progress()).toBeUndefined();
  });

  it('forgets everything when the account changes', async () => {
    const { store, wake } = setup();
    await store.probe(['a']);
    let answer!: (reply: WolWakeReply) => void;
    wake.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const waking = store.wake('mini', ['a']);
    store.clear();
    answer(wakeReply());
    await waking;
    expect(store.snapshot().wakeable.size).toBe(0);
    expect(store.snapshot().progress.size).toBe(0);
  });
});
