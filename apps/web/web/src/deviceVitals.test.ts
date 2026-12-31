import type { MachineStatus, PeerAppUpdateInstallAccepted, PeerAppUpdateStatus } from '@cindy/device-link';
import { describe, expect, it, vi } from 'vitest';
import {
  createVitalsStore,
  INSTALL_POLL_MS,
  INSTALL_SILENCE_MS,
  UPDATE_COOLDOWN_MS,
  formatVitalBytes,
  vitalMeters,
  VITALS_COOLDOWN_MS,
  VITALS_STALE_MS,
} from './deviceVitals';
import type { DesktopUpdatePolicyPatch } from './types';

const GB = 1024 ** 3;
const status: MachineStatus = {
  capturedAt: '2026-12-22T00:00:00.000Z',
  cpu: { logicalCores: 8, busyPercent: 92, loadAverage1m: null },
  memory: { totalBytes: 16 * GB, availableBytes: 12 * GB },
  disk: { freeBytes: 50 * GB, totalBytes: 100 * GB },
  idleSeconds: 0,
  onBattery: null,
  runningTasks: 1,
};
const device = (deviceId: string, patch = {}) => ({
  deviceId,
  online: true,
  remoteControlEnabled: true,
  platform: 'darwin',
  appVersion: '1.0.0',
  ...patch,
});

function setup() {
  let now = 1_000_000;
  const readStatus = vi.fn<(deviceId: string) => Promise<MachineStatus | null>>(async () => status);
  const readUpdate = vi.fn<(deviceId: string) => Promise<PeerAppUpdateStatus | null>>(async () => null);
  const installUpdate = vi.fn<
    (deviceId: string, expectedVersion: string) => Promise<PeerAppUpdateInstallAccepted | null>
  >(async (_deviceId, targetVersion) => ({
    version: 1,
    accepted: true,
    state: 'downloading',
    targetVersion,
  }));
  const setUpdatePolicy = vi.fn<(deviceId: string, policy: DesktopUpdatePolicyPatch) => Promise<PeerAppUpdateStatus | null>>();
  const store = createVitalsStore({ readStatus, readUpdate, installUpdate, setUpdatePolicy, now: () => now });
  return { store, readStatus, readUpdate, installUpdate, setUpdatePolicy, advance: (ms: number) => (now += ms) };
}

describe('device vitals store', () => {
  it('asks only devices that are online, controllable and computers', async () => {
    const { store, readStatus } = setup();
    await store.refresh([
      device('a'),
      device('b', { online: false }),
      device('c', { remoteControlEnabled: false }),
      device('d', { platform: 'ios' }),
    ]);
    expect(readStatus.mock.calls).toEqual([['a']]);
  });

  it('does not ask again within the cooldown', async () => {
    const { store, readStatus, advance } = setup();
    await store.refresh([device('a')]);
    await store.refresh([device('a')]);
    expect(readStatus).toHaveBeenCalledTimes(1);
    advance(VITALS_COOLDOWN_MS);
    await store.refresh([device('a')]);
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps the last reading through a failure, but not once it is old', async () => {
    const { store, readStatus, advance } = setup();
    await store.refresh([device('a')]);
    readStatus.mockRejectedValueOnce(new Error('timeout'));
    advance(VITALS_COOLDOWN_MS);
    await store.refresh([device('a')]);
    expect(store.snapshot().get('a')?.status).toBe(status);
    readStatus.mockRejectedValueOnce(new Error('timeout'));
    advance(VITALS_STALE_MS);
    await store.refresh([device('a')]);
    expect(store.snapshot().get('a')?.status).toBeNull();
  });

  it('stops asking a device without the channel until its app version changes', async () => {
    const { store, readStatus, advance } = setup();
    readStatus.mockRejectedValueOnce(
      Object.assign(new Error('[CHANNEL_NOT_ALLOWED]'), { code: 'CHANNEL_NOT_ALLOWED' }),
    );
    await store.refresh([device('a')]);
    advance(VITALS_COOLDOWN_MS);
    await store.refresh([device('a')]);
    expect(readStatus).toHaveBeenCalledTimes(1);
    await store.refresh([device('a', { appVersion: '1.1.0' })]);
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  it('reads the update state only where it is shown', async () => {
    const { store, readUpdate } = setup();
    await store.refresh([device('a')]);
    expect(readUpdate).not.toHaveBeenCalled();
    await store.refresh([device('a')], { withUpdate: true });
    await store.refresh([device('a')], { withUpdate: true });
    expect(readUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('update settings', () => {
  const answer = (policy: Partial<PeerAppUpdateStatus>): PeerAppUpdateStatus => ({
    version: 1,
    currentVersion: '1.0.0',
    state: 'up-to-date',
    autoRelaunchOnIdle: false,
    autoUpdateWindow: null,
    ...policy,
  });

  it('shows what the computer answers, and tells a setting it did not keep', async () => {
    const { store, setUpdatePolicy } = setup();
    setUpdatePolicy.mockResolvedValueOnce(answer({ autoRelaunchOnIdle: true }));
    expect(await store.setUpdatePolicy(device('a'), { autoRelaunchOnIdle: true })).toBe(true);
    expect(setUpdatePolicy).toHaveBeenCalledWith('a', { autoRelaunchOnIdle: true });
    expect(store.snapshot().get('a')?.update?.autoRelaunchOnIdle).toBe(true);

    setUpdatePolicy.mockResolvedValueOnce(answer({ autoUpdateWindow: { startHour: 1, durationHours: 2 } }));
    expect(
      await store.setUpdatePolicy(device('a'), { autoUpdateWindow: { startHour: 3, durationHours: 2 } }),
    ).toBe(false);

    setUpdatePolicy.mockResolvedValueOnce(answer({ autoUpdateWindow: undefined }));
    expect(await store.setUpdatePolicy(device('a'), { autoUpdateWindow: null })).toBe(false);
  });

  it('reads the settings again when the answer is lost, without saving twice', async () => {
    const { store, readUpdate, setUpdatePolicy } = setup();
    setUpdatePolicy.mockRejectedValue(new Error('timeout'));
    readUpdate.mockResolvedValueOnce(answer({ autoRelaunchOnIdle: true }));
    expect(await store.setUpdatePolicy(device('a'), { autoRelaunchOnIdle: true })).toBe(true);
    readUpdate.mockResolvedValueOnce(answer({ autoRelaunchOnIdle: true }));
    expect(await store.setUpdatePolicy(device('a'), { autoRelaunchOnIdle: false })).toBe(false);
    readUpdate.mockRejectedValueOnce(new Error('timeout'));
    expect(await store.setUpdatePolicy(device('a'), { autoRelaunchOnIdle: false })).toBe(false);
    expect(setUpdatePolicy).toHaveBeenCalledTimes(3);
  });
});

describe('vital meters', () => {
  it('shows what is used and drops what the device did not report', () => {
    expect(vitalMeters(status).map(({ kind, percent, high }) => [kind, percent, high])).toEqual([
      ['cpu', 92, true],
      ['memory', 25, false],
      ['disk', 50, false],
    ]);
    expect(
      vitalMeters({ ...status, cpu: { ...status.cpu, busyPercent: null }, disk: null }),
    ).toHaveLength(1);
  });

  it('writes sizes the way people read them', () => {
    expect(formatVitalBytes(1.5 * 1024 * GB)).toBe('1.5 TB');
    expect(formatVitalBytes(15.2 * GB)).toBe('15 GB');
  });
});

describe('installing an update', () => {
  const offered: PeerAppUpdateStatus = {
    version: 1,
    currentVersion: '1.0.0',
    state: 'available',
    targetVersion: '1.1.0',
  };
  const withUpdate = { withUpdate: true };

  async function started() {
    const harness = setup();
    harness.readUpdate.mockResolvedValue(offered);
    await harness.store.refresh([device('a')], withUpdate);
    await harness.store.install(device('a'), '1.1.0');
    return harness;
  }

  it('shows the install at once and follows it closely', async () => {
    const { store, readUpdate, installUpdate, advance } = await started();
    expect(installUpdate).toHaveBeenCalledWith('a', '1.1.0');
    expect(store.snapshot().get('a')?.update).toMatchObject({ state: 'downloading', targetVersion: '1.1.0' });
    readUpdate.mockResolvedValue({ ...offered, state: 'relaunching' });
    advance(INSTALL_POLL_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.update?.state).toBe('relaunching');
  });

  it('ends when the computer comes back on the new version', async () => {
    const { store, readUpdate } = await started();
    readUpdate.mockResolvedValue({ version: 1, currentVersion: '1.1.0', state: 'up-to-date' });
    await store.refresh([device('a', { appVersion: '1.1.0' })], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject({ installSeenAt: null, failedOnVersion: null });
  });

  it('trusts the version the computer reports when it does not answer', async () => {
    const { store, readUpdate, advance } = await started();
    readUpdate.mockRejectedValue(new Error('timeout'));
    await store.refresh([device('a', { appVersion: '1.1.0' })], withUpdate);
    const settled = { update: null, installSeenAt: null, failedOnVersion: null };
    expect(store.snapshot().get('a')).toMatchObject(settled);
    // The same holds when the install was already given up on.
    readUpdate.mockResolvedValue(offered);
    advance(UPDATE_COOLDOWN_MS);
    await store.refresh([device('a')], withUpdate);
    await store.install(device('a'), '1.1.0');
    readUpdate.mockRejectedValue(new Error('timeout'));
    advance(INSTALL_SILENCE_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.failedOnVersion).toBe('1.0.0');
    advance(UPDATE_COOLDOWN_MS);
    await store.refresh([device('a', { appVersion: '1.1.0' })], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject(settled);
  });

  it('follows an install while the computer is offline, and asks again once it is back', async () => {
    const { store, readUpdate, advance } = await started();
    const offline = device('a', { online: false });
    advance(INSTALL_POLL_MS);
    readUpdate.mockResolvedValue({ version: 1, currentVersion: '1.0.0', state: 'relaunching' });
    await store.refresh([device('a')], withUpdate);
    // The answer left the version out; the accepted one still stands.
    expect(store.snapshot().get('a')?.update?.targetVersion).toBe('1.1.0');
    readUpdate.mockClear();
    await store.refresh([offline], withUpdate);
    expect(store.snapshot().get('a')?.installSeenAt).not.toBeNull();
    advance(INSTALL_SILENCE_MS);
    await store.refresh([offline], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject({ installSeenAt: null, failedOnVersion: '1.0.0' });
    expect(readUpdate).not.toHaveBeenCalled();
    readUpdate.mockResolvedValue({ version: 1, currentVersion: '1.1.0', state: 'up-to-date' });
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.failedOnVersion).toBeNull();
  });

  it('reports a failure when the computer settles on the old version', async () => {
    const { store, readUpdate, advance } = await started();
    readUpdate.mockResolvedValue({ ...offered, lastErrorCode: 'download_failed' });
    advance(INSTALL_POLL_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject({ installSeenAt: null, failedOnVersion: '1.0.0' });
    // Trying again clears it.
    await store.install(device('a'), '1.1.0');
    expect(store.snapshot().get('a')?.failedOnVersion).toBeNull();
  });

  it('keeps showing the install while the computer restarts, but not forever', async () => {
    const { store, readUpdate, advance } = await started();
    readUpdate.mockRejectedValue(new Error('offline'));
    advance(INSTALL_POLL_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.update?.state).toBe('downloading');
    advance(INSTALL_SILENCE_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject({
      update: null,
      installSeenAt: null,
      failedOnVersion: '1.0.0',
    });
    // It was only slow: coming back on the new version is not a failure.
    readUpdate.mockResolvedValue({ version: 1, currentVersion: '1.1.0', state: 'up-to-date' });
    await store.refresh([device('a', { appVersion: '1.1.0' })], withUpdate);
    expect(store.snapshot().get('a')?.failedOnVersion).toBeNull();
  });

  it('does not call a finished background download a failed install', async () => {
    const { store, readUpdate, advance } = setup();
    readUpdate.mockResolvedValue({ ...offered, state: 'downloading' });
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.installSeenAt).toBeNull();
    // One missed answer keeps it in view, and keeps asking soon.
    readUpdate.mockRejectedValueOnce(new Error('timeout'));
    advance(INSTALL_POLL_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')?.update?.state).toBe('downloading');
    readUpdate.mockResolvedValue({ ...offered, state: 'ready' });
    advance(INSTALL_POLL_MS);
    await store.refresh([device('a')], withUpdate);
    expect(store.snapshot().get('a')).toMatchObject({ failedOnVersion: null, update: { state: 'ready' } });
  });

  it('keeps the offer when a check before confirming gets no answer', async () => {
    const { store, readUpdate } = setup();
    readUpdate.mockResolvedValueOnce(offered);
    await store.refresh([device('a')], withUpdate);
    await expect(store.refreshUpdate(device('a'))).resolves.toBe(false);
    expect(store.snapshot().get('a')?.update).toEqual(offered);
  });

  it('lets the reading asked last win when two overlap', async () => {
    const { store, readUpdate } = setup();
    let slow!: (value: PeerAppUpdateStatus) => void;
    readUpdate.mockReturnValueOnce(new Promise((resolve) => (slow = resolve)));
    const poll = store.refreshUpdate(device('a'));
    readUpdate.mockResolvedValueOnce({ ...offered, hasNonResumableBackgroundWork: true });
    await expect(store.refreshUpdate(device('a'))).resolves.toBe(true);
    slow(offered);
    await expect(poll).resolves.toBe(true);
    expect(store.snapshot().get('a')?.update?.hasNonResumableBackgroundWork).toBe(true);
  });

  it('ignores a reading requested before the install was accepted', async () => {
    const { store, readUpdate } = setup();
    let answer!: (value: PeerAppUpdateStatus) => void;
    readUpdate.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const reading = store.refreshUpdate(device('a'));
    await store.install(device('a'), '1.1.0');
    answer(offered);
    await reading;
    expect(store.snapshot().get('a')?.update?.state).toBe('downloading');
  });

  it('drops an install accepted for an account that is gone', async () => {
    const { store, installUpdate } = setup();
    let accept!: (value: PeerAppUpdateInstallAccepted) => void;
    installUpdate.mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
    const installing = store.install(device('a'), '1.1.0');
    store.clear();
    accept({ version: 1, accepted: true, state: 'downloading', targetVersion: '1.1.0' });
    await installing;
    expect(store.snapshot().size).toBe(0);
  });

  it('leaves the offer alone when the computer refuses', async () => {
    const { store, readUpdate, installUpdate } = setup();
    readUpdate.mockResolvedValue(offered);
    await store.refresh([device('a')], withUpdate);
    installUpdate.mockRejectedValueOnce(new Error('[PEER_APP_UPDATE_BUSY] peer app update failed'));
    await expect(store.install(device('a'), '1.1.0')).rejects.toThrow('PEER_APP_UPDATE_BUSY');
    expect(store.snapshot().get('a')?.update).toEqual(offered);
  });
});
