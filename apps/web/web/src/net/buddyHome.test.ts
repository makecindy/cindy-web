import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUDDY_ARRIVAL_TIMEOUT_MS,
  BUDDY_UNCONFIRMED_TIMEOUT_MS,
  buddyMoveKey,
  clearBuddyMove,
  getBuddyMove,
  handOverBuddy,
  loadBuddyHomeTargets,
  startBuddyMove,
  subscribeBuddyMoves,
} from './buddyHome';

const target = (deviceId: string, online = true) => ({ deviceId, name: deviceId, online });

function transport(overrides: Record<string, unknown> = {}) {
  return {
    readBuddyHomeVersion: vi.fn(async () => 5),
    listBuddyHomeTargets: vi.fn(async () => [target('b')]),
    handOverBuddy: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  } as unknown as NonNullable<Parameters<typeof loadBuddyHomeTargets>[2]>;
}

const rejecting = (props: Record<string, unknown>) =>
  transport({
    handOverBuddy: vi.fn(async () => {
      throw Object.assign(new Error('lost'), props);
    }),
  });

const answering = (result: unknown) => transport({ handOverBuddy: vi.fn(async () => result) });

describe('loadBuddyHomeTargets', () => {
  it('offers only other computers that are online', async () => {
    const port = transport({
      listBuddyHomeTargets: vi.fn(async () => [target('a'), target('b'), target('c', false)]),
    });
    expect(await loadBuddyHomeTargets('a', 'bot', port)).toEqual({
      kind: 'ready',
      targets: [target('b')],
    });
  });

  it('does not ask a main computer that cannot hand over remotely for targets', async () => {
    const port = transport({ readBuddyHomeVersion: vi.fn(async () => 1) });
    expect(await loadBuddyHomeTargets('a', 'bot', port)).toEqual({ kind: 'home-outdated' });
    expect(port.listBuddyHomeTargets).not.toHaveBeenCalled();
  });

  it('tells an old, an unreachable and a failing main computer apart', async () => {
    const fail = (error: Error) => vi.fn(async () => Promise.reject(error));
    const missing = Object.assign(new Error('[CHANNEL_NOT_ALLOWED] x'), {
      code: 'CHANNEL_NOT_ALLOWED',
    });
    expect(
      await loadBuddyHomeTargets('a', 'bot', transport({ readBuddyHomeVersion: fail(missing) })),
    ).toEqual({ kind: 'home-outdated' });
    expect(
      await loadBuddyHomeTargets(
        'a',
        'bot',
        transport({ readBuddyHomeVersion: fail(new Error('timeout')) }),
      ),
    ).toEqual({ kind: 'home-unreachable' });
    expect(
      await loadBuddyHomeTargets(
        'a',
        'bot',
        transport({ listBuddyHomeTargets: fail(new Error('boom')) }),
      ),
    ).toEqual({ kind: 'devices-failed' });
  });
});

describe('handOverBuddy', () => {
  it.each([
    [{ ok: true }, undefined, { kind: 'moved' }],
    [{ ok: false, code: 'FAILED', homeDeviceId: 'b' }, undefined, { kind: 'moved' }],
    [{ ok: false, code: 'BUSY' }, undefined, { kind: 'busy' }],
    [{ ok: false, code: 'BUSY' }, 'wait', { kind: 'failed', code: 'BUSY' }],
    [{ ok: false, code: 'REMOTE_RESULT_UNKNOWN' }, undefined, { kind: 'unconfirmed' }],
    [{ ok: false, code: 'FAILED', homeDeviceId: 'c' }, undefined, { kind: 'failed', code: 'HOME_CONFLICT' }],
    [{ ok: false, code: 'FAILED', homeDeviceId: 'a' }, undefined, { kind: 'failed', code: 'FAILED' }],
  ] as const)('reads %j (whenBusy %s)', async (result, whenBusy, expected) => {
    expect(await handOverBuddy('a', 'bot', 'b', whenBusy, answering(result))).toEqual(expected);
  });

  it('only claims nothing changed when the request never left', async () => {
    expect(await handOverBuddy('a', 'bot', 'b', undefined, rejecting({ inFlight: true }))).toEqual({
      kind: 'unconfirmed',
    });
    expect(await handOverBuddy('a', 'bot', 'b', undefined, rejecting({ inFlight: false }))).toEqual({
      kind: 'failed',
      code: 'OFFLINE',
    });
    expect(
      await handOverBuddy(
        'a',
        'bot',
        'b',
        undefined,
        rejecting({ inFlight: true, deviceAnswered: true }),
      ),
    ).toEqual({ kind: 'failed', code: 'FAILED' });
  });
});

describe('startBuddyMove', () => {
  const key = buddyMoveKey('a', 'a::bot');
  const request = {
    homeDeviceId: 'a',
    botId: 'bot',
    name: 'Clara',
    target: { deviceId: 'b', name: 'B' },
    alreadyOnTarget: false,
  };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    clearBuddyMove(key);
    vi.useRealTimers();
  });

  it('reports each phase, refuses a second move, and turns late when nothing arrives', async () => {
    const seen: Array<string | undefined> = [];
    const unsubscribe = subscribeBuddyMoves(() => seen.push(getBuddyMove(key)?.phase));
    const port = transport();
    const first = startBuddyMove(key, request, 'wait', port);
    expect(await startBuddyMove(key, request, undefined, port)).toBeNull();
    expect(await first).toEqual({ kind: 'moved' });
    expect(port.handOverBuddy).toHaveBeenCalledTimes(1);
    expect(port.handOverBuddy).toHaveBeenCalledWith('a', 'bot', 'b', 'wait');
    vi.advanceTimersByTime(BUDDY_ARRIVAL_TIMEOUT_MS);
    unsubscribe();
    expect(seen).toEqual(['waiting', 'arriving', 'late']);
  });

  it('forgets a failed move at once and an unconfirmed one once it can no longer run', async () => {
    await startBuddyMove(key, request, undefined, answering({ ok: false, code: 'FAILED' }));
    expect(getBuddyMove(key)).toBeNull();

    await startBuddyMove(key, request, undefined, rejecting({ inFlight: true }));
    vi.advanceTimersByTime(BUDDY_UNCONFIRMED_TIMEOUT_MS - 1);
    expect(getBuddyMove(key)?.phase).toBe('unconfirmed');
    vi.advanceTimersByTime(1);
    expect(getBuddyMove(key)).toBeNull();
  });

  it('drops the way there when the buddy is moved back', async () => {
    const backKey = buddyMoveKey('b', 'b::bot');
    await startBuddyMove(key, request, undefined, transport());
    await startBuddyMove(
      backKey,
      { ...request, homeDeviceId: 'b', target: { deviceId: 'a', name: 'A' } },
      undefined,
      transport(),
    );
    expect(getBuddyMove(key)).toBeNull();
    expect(getBuddyMove(backKey)?.phase).toBe('arriving');
    clearBuddyMove(backKey);
  });

  it('does not let an old arrival timer touch the next move', async () => {
    await startBuddyMove(key, request, undefined, transport());
    clearBuddyMove(key);
    vi.advanceTimersByTime(BUDDY_ARRIVAL_TIMEOUT_MS - 1000);
    await startBuddyMove(key, request, undefined, transport());
    vi.advanceTimersByTime(1000);
    expect(getBuddyMove(key)?.phase).toBe('arriving');
  });
});
