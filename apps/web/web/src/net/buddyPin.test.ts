import { describe, expect, it, vi } from 'vitest';
import type { BuddyPinHost, BuddyProfile, RunnerDevice } from '../types';
import { mergeBuddiesAcrossRunners } from './buddies';
import { buddyPinTargets, toggleBuddyPin } from './buddyPin';

const cindyOn = (executorId: string, pinned: boolean | null, lastActivityAt = 1): BuddyProfile => ({
  id: `${executorId}::cindy-default`,
  botId: 'cindy-default',
  templateId: 'cindy',
  executorId,
  executorName: executorId,
  executorOnline: true,
  name: 'Cindy',
  description: null,
  avatar: null,
  avatarColor: null,
  status: 'active',
  canonicalSessionId: null,
  canonicalThreadId: null,
  sessionIds: [],
  ...(pinned ? { pinnedAt: 5 } : {}),
  ...(pinned === null ? {} : { pinHosts: [{ executorId, botId: 'cindy-default', pinned }] }),
  lastActivityAt,
  running: false,
  needsYou: false,
});

const merged = (...buddies: BuddyProfile[]) => mergeBuddiesAcrossRunners(buddies)[0]!;
const devices = (hosts: BuddyPinHost[]) => hosts.map((host) => host.executorId).sort();

function setup(invoke: (deviceId: string) => Promise<unknown>, linux: Partial<RunnerDevice> = {}) {
  let scope = 'account-a';
  const showToast = vi.fn();
  const refresh = vi.fn(async () => undefined);
  const remoteResourceInvoke = vi.fn(invoke);
  const run = (buddy: BuddyProfile) =>
    toggleBuddyPin(
      buddy,
      {
        runners: [
          { deviceId: 'mac', name: 'mac box', online: true, remoteControlEnabled: true },
          { deviceId: 'linux', name: 'linux box', online: true, remoteControlEnabled: true, ...linux },
        ],
        accountScope: () => scope,
        locale: 'en',
        t: (key, params) => `${key}${params?.device ? `:${params.device}` : ''}`,
        showToast,
        refresh,
      },
      { remoteResourceInvoke: remoteResourceInvoke as never },
    );
  return { run, showToast, refresh, remoteResourceInvoke, switchAccount: () => (scope = 'account-b') };
}

const refuse = (code: string) =>
  Promise.reject(Object.assign(new Error(`[IPC_ERROR] [${code}] No`), { code: 'IPC_ERROR' }));

describe('pinning a buddy', () => {
  it('pins Cindy on the computer the entry stands for, and unpins it on every computer that pins it', () => {
    expect(devices(buddyPinTargets(merged(cindyOn('mac', false, 9), cindyOn('linux', false))))).toEqual(['mac']);
    expect(devices(buddyPinTargets(merged(cindyOn('mac', true, 9), cindyOn('linux', true))))).toEqual(['linux', 'mac']);
    expect(devices(buddyPinTargets(merged(cindyOn('mac', false, 9), cindyOn('linux', true))))).toEqual(['linux']);
  });

  it('has nobody to ask when the computer is too old to pin', () => {
    expect(buddyPinTargets(cindyOn('mac', null))).toEqual([]);
    expect(buddyPinTargets({ ...cindyOn('mac', null), pinnedAt: 5 })).toEqual([]);
    const pinnedOnOldLinux = { ...cindyOn('linux', null), pinnedAt: 5 };
    expect(buddyPinTargets(merged(cindyOn('mac', true, 9), pinnedOnOldLinux))).toEqual([]);
  });

  it('asks the computer once, then refreshes its buddies', async () => {
    const h = setup(async () => ({ effects: [] }));
    await h.run(cindyOn('mac', false));
    expect(h.remoteResourceInvoke).toHaveBeenCalledExactlyOnceWith(
      'mac',
      expect.objectContaining({
        collectionId: 'teammates',
        actionId: 'pin',
        resourceRef: { collectionId: 'teammates', kind: 'bot', id: 'cindy-default' },
        input: { pinned: true },
      }),
    );
    expect(h.showToast).toHaveBeenCalledExactlyOnceWith('buddy.pinned');
    expect(h.refresh).toHaveBeenCalledWith(['mac']);
  });

  it.each([
    ['UNSUPPORTED_CAPABILITY', 'buddy.settings.err.unsupported:linux box'],
    ['NOT_FOUND', 'buddy.settings.err.notFound'],
    ['PRECONDITION_FAILED', 'buddy.pinFailed'],
  ])('says so when one of the computers refuses with %s', async (code, text) => {
    const h = setup((id) => (id === 'linux' ? refuse(code) : Promise.resolve({ effects: [] })));
    await h.run(merged(cindyOn('mac', true, 9), cindyOn('linux', true)));
    expect(h.remoteResourceInvoke).toHaveBeenCalledTimes(2);
    expect(h.showToast).toHaveBeenCalledExactlyOnceWith(text, 'error');
    expect(h.refresh).toHaveBeenCalledWith(['mac', 'linux']);
  });

  it('does not claim success without an answer', async () => {
    const h = setup(async () => null);
    await h.run(cindyOn('mac', false));
    expect(h.showToast).toHaveBeenCalledExactlyOnceWith('buddy.pinFailed', 'error');
  });

  it.each([{ online: false }, { remoteControlEnabled: false }])(
    'changes nothing while one of the computers cannot be reached (%o)', async (linux) => {
    const h = setup(async () => ({ effects: [] }), linux);
    await h.run(merged(cindyOn('mac', true, 9), cindyOn('linux', true)));
    expect(h.remoteResourceInvoke).not.toHaveBeenCalled();
    expect(h.showToast).toHaveBeenCalledExactlyOnceWith('automations.action.offlineHint:linux box', 'error');
  });

  it('stays silent when the account changed meanwhile', async () => {
    let release!: (value: unknown) => void;
    const h = setup(() => new Promise((resolve) => (release = resolve)));
    const done = h.run(cindyOn('mac', false));
    h.switchAccount();
    release({ effects: [] });
    await done;
    expect(h.showToast).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
});
