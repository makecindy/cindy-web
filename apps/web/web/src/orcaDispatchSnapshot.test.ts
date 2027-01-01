import { describe, expect, it } from 'vitest';
import { resolveOrcaDispatchSnapshotBeforeMs } from './orcaDispatchSnapshot';

const T0 = 1_790_000_000_000;
const messagesAt = (...offsets: number[]) =>
  offsets.map((offset, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    createdAt: new Date(T0 + offset).toISOString(),
  }));

type Params = Parameters<typeof resolveOrcaDispatchSnapshotBeforeMs>[0];
/** The snapshot as an offset from T0, for many salts. */
const offsets = (params: Partial<Params>) =>
  Array.from({ length: 200 }, (_, salt) =>
    resolveOrcaDispatchSnapshotBeforeMs({
      messages: [],
      session: null,
      hasOlderMessages: false,
      usedSnapshotMs: new Set(),
      nowMs: T0 + 3_600_000,
      salt: salt * 7_919,
      ...params,
    }) - T0,
  );
const range = (values: number[]) => [Math.min(...values), Math.max(...values)] as const;

describe('resolveOrcaDispatchSnapshotBeforeMs', () => {
  it.each([
    [
      'after everything but the last 8 messages',
      { messages: messagesAt(...Array.from({ length: 12 }, (_, i) => i * 2_000)) },
      [6_001, 8_000],
    ],
    [
      'past a gap too short to hold many assignments',
      { messages: messagesAt(0, 1_000, 1_300, 1_600, 6_600, 6_900, 7_200, 7_500, 7_800, 8_100) },
      [1_601, 6_600],
    ],
    [
      'in the widest gap when all are short',
      { messages: messagesAt(...Array.from({ length: 9 }, (_, i) => i * 100 + (i > 4 ? 400 : 0))) },
      [401, 900],
    ],
    [
      'between loaded messages when older ones are not loaded',
      { messages: messagesAt(0, 5_000, 10_000), hasOlderMessages: true },
      [1, 5_000],
    ],
    ['before a conversation loaded from its start', { messages: messagesAt(0, 5_000) }, [-59_999, 0]],
    [
      'before messages that share one moment',
      { messages: messagesAt(...Array<number>(10).fill(0)) },
      [-59_999, 0],
    ],
    [
      'at the last thing the user sent when no message is loaded',
      {
        session: {
          userSendAt: new Date(T0 + 70_000).toISOString(),
          updatedAt: T0 + 90_000,
          createdAt: T0,
        },
      },
      [10_001, 70_000],
    ],
    [
      'before now when the computer’s clock is ahead',
      { messages: messagesAt(50_000), nowMs: T0 + 10_000 },
      [-50_000, 9_999],
    ],
  ] satisfies [string, Partial<Params>, [number, number]][])('falls %s', (_name, params, [lo, hi]) => {
    const values = offsets(params);
    const [min, max] = range(values);
    expect(min).toBeGreaterThanOrEqual(lo);
    expect(max).toBeLessThanOrEqual(hi);
    expect(new Set(values).size).toBeGreaterThan(100);
  });

  it('does not count tool rows as messages the Worker reads', () => {
    const tools = Array.from({ length: 20 }, (_, i) => ({ role: 'tool', createdAt: T0 + 20_000 + i }));
    const [min, max] = range(offsets({ messages: [...messagesAt(0, 5_000), ...tools] }));
    expect([min >= -59_999, max <= 0]).toEqual([true, true]);
  });

  it('never hands out one time twice, even with no room left in the gap', () => {
    const messages = messagesAt(...Array.from({ length: 9 }, (_, i) => i * 100));
    const usedSnapshotMs = new Set<number>();
    for (let i = 0; i < 300; i += 1) {
      const snapshot = resolveOrcaDispatchSnapshotBeforeMs({
        messages,
        session: null,
        hasOlderMessages: false,
        usedSnapshotMs,
        nowMs: T0 + 60_000,
        salt: 1,
      });
      expect(usedSnapshotMs.has(snapshot)).toBe(false);
      usedSnapshotMs.add(snapshot);
    }
  });
});
