import { describe, expect, it, vi } from 'vitest';
import type { RunnerDevice } from '../../types';
import { BrowserThreadAggregator, type ThreadControllerPort } from '../threads';

function makeRunner(deviceId: string): RunnerDevice {
  return {
    deviceId,
    name: deviceId,
    online: true,
    remoteControlEnabled: true,
    busy: false,
    platform: 'darwin',
    appVersion: '0.9.0',
    lastSeenAt: 1_000,
    transport: 'agent-net',
    path: 'relay',
    rttMs: 20,
    linked: false,
    isSelf: false,
  };
}

describe('BrowserThreadAggregator onActiveThreadsPruned', () => {
  it('notifies only for non-paginated active removals on the synced runner and never for paginated-out or unsynced runners', async () => {
    let now = 10_000;
    const pruned: string[][] = [];
    const sessionsByDevice: Record<
      string,
      Array<{ id: string; title: string; updatedAt: number; createdAt: number; pinnedAt?: string | null }>
    > = {
      'dev-1': [
        { id: 's-keep', title: 'Keep', updatedAt: now, createdAt: now },
        { id: 's-pinned', title: 'Pinned', updatedAt: now - 10, createdAt: now - 10, pinnedAt: new Date(now).toISOString() },
      ],
      'dev-2': [
        { id: 's-other', title: 'Other', updatedAt: now, createdAt: now },
      ],
    };

    const controller: ThreadControllerPort = {
      listDevices: vi.fn(async () => [makeRunner('dev-1'), makeRunner('dev-2')]),
      ensureLink: vi.fn(async () => undefined),
      subscribe: vi.fn(async () => undefined),
      invoke: vi.fn(async (deviceId, channel) => {
        if (channel === 'local-db:sessions:list') return sessionsByDevice[deviceId] ?? [];
        return [];
      }),
    };

    const agg = new BrowserThreadAggregator(controller, () => now, {
      onActiveThreadsPruned: (ids) => pruned.push(ids),
    });

    await agg.syncAll({ status: 'active', limitPerRunner: 2 });
    expect(pruned).toEqual([]);

    // 1. Full page eviction (rawSessionCount === effectiveLimit === 2), even for a previously pinned row
    // that could have been unpinned offline, must NOT fire onActiveThreadsPruned.
    now += 1_000;
    sessionsByDevice['dev-1'] = [
      { id: 's-new-1', title: 'New 1', updatedAt: now, createdAt: now },
      { id: 's-new-2', title: 'New 2', updatedAt: now - 1, createdAt: now - 1 },
    ];
    await agg.syncAll({ status: 'active', limitPerRunner: 2, onlyRunnerIds: ['dev-1'] });
    expect(pruned).toEqual([]);

    // 2. Non-paginated active removal on dev-1 (rawSessionCount 1 < limit 2): fires ONLY for dev-1's removed row,
    // never for dev-2 (which was not targeted by onlyRunnerIds).
    now += 1_000;
    sessionsByDevice['dev-1'] = [
      { id: 's-new-1', title: 'New 1', updatedAt: now, createdAt: now },
    ];
    sessionsByDevice['dev-2'] = [];
    await agg.syncAll({ status: 'active', limitPerRunner: 2, onlyRunnerIds: ['dev-1'] });
    expect(pruned).toEqual([['dev-1::s-new-2']]);

    // 3. Full sync now sees dev-2 returned 0 < limit 2 sessions: fires for dev-2::s-other.
    now += 1_000;
    await agg.syncAll({ status: 'active', limitPerRunner: 2 });
    expect(pruned).toEqual([['dev-1::s-new-2'], ['dev-2::s-other']]);
  });
});
