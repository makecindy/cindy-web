import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type {
  MachineStatus,
  PeerAppUpdateInstallAccepted,
  PeerAppUpdateStatus,
} from '@cindy/device-link';
import { registerAccountCacheReset } from './accountCacheReset';
import { api } from './api';
import { isDesktopPlatform } from './components/thread/types';
import { isDeviceMissingChannelError } from './net/channelErrors';
import type { DesktopUpdatePolicyPatch, RunnerDevice } from './types';

export const VITALS_POLL_MS = 20_000;
export const VITALS_COOLDOWN_MS = 15_000;
export const UPDATE_COOLDOWN_MS = 10 * 60_000;
export const VITALS_STALE_MS = 90_000;
export const INSTALL_POLL_MS = 5_000;
/** How long an install stays on screen after the computer last confirmed it. */
export const INSTALL_SILENCE_MS = 5 * 60_000;
const MAX_CONCURRENT_READS = 4;

export interface DeviceVitals {
  status: MachineStatus | null;
  readAt: number;
  update: PeerAppUpdateStatus | null;
  /** When the computer last said it was installing; cleared once it settles. */
  installSeenAt: number | null;
  /** The version still running after an install ended without replacing it. */
  failedOnVersion: string | null;
}

/** Whether this computer lets its owner choose when the app updates itself. */
export function canSetUpdatePolicy(update: PeerAppUpdateStatus | null | undefined): boolean {
  return (
    update?.canManageAutoUpdate === true &&
    update.unattendedInstallSupported === true &&
    update.autoRelaunchOnIdle !== undefined &&
    update.autoUpdateWindow !== undefined
  );
}

/** Downloading or restarting, whether an install was asked for or the app fetches it by itself. */
export function isUpdateInProgress(update: PeerAppUpdateStatus | null | undefined): boolean {
  return (
    update?.state === 'downloading' || update?.state === 'relaunching' || update?.installing === true
  );
}

const followsInstall = (entry: DeviceVitals | undefined) =>
  entry !== undefined && (entry.installSeenAt !== null || isUpdateInProgress(entry.update));

type VitalsDevice = Pick<
  RunnerDevice,
  'deviceId' | 'online' | 'remoteControlEnabled' | 'platform' | 'appVersion'
>;

export interface VitalsReader {
  readStatus: (deviceId: string) => Promise<MachineStatus | null>;
  readUpdate: (deviceId: string) => Promise<PeerAppUpdateStatus | null>;
  installUpdate: (
    deviceId: string,
    expectedVersion: string,
  ) => Promise<PeerAppUpdateInstallAccepted | null>;
  setUpdatePolicy: (
    deviceId: string,
    policy: DesktopUpdatePolicyPatch,
  ) => Promise<PeerAppUpdateStatus | null>;
  now: () => number;
}

export function canReadVitals(device: VitalsDevice): boolean {
  return device.online && device.remoteControlEnabled && isDesktopPlatform(device.platform);
}

export function createVitalsStore(reader: VitalsReader) {
  let entries: ReadonlyMap<string, DeviceVitals> = new Map();
  let generation = 0;
  const listeners = new Set<() => void>();
  const attemptedAt = new Map<string, number>();
  const updateAttemptedAt = new Map<string, number>();
  const unsupported = new Set<string>();
  const inflight = new Set<string>();
  const installEpoch = new Map<string, number>();
  const answeredOrder = new Map<string, number>();
  const answeredAt = new Map<string, number>();
  let readOrder = 0;

  const patch = (deviceId: string, next: Partial<DeviceVitals>) => {
    const prior = entries.get(deviceId) ?? {
      status: null,
      readAt: 0,
      update: null,
      installSeenAt: null,
      failedOnVersion: null,
    };
    entries = new Map(entries).set(deviceId, { ...prior, ...next });
    for (const listener of [...listeners]) listener();
  };

  const versionKeyOf = (device: VitalsDevice) => `${device.deviceId}\u0000${device.appVersion ?? ''}`;

  /** Gives up on an install the computer has said nothing about for too long. */
  const expireInstall = (device: VitalsDevice): boolean => {
    const entry = entries.get(device.deviceId);
    if (!entry || entry.installSeenAt === null) return false;
    if (reader.now() - entry.installSeenAt < INSTALL_SILENCE_MS) return false;
    // Ask again as soon as it can answer.
    updateAttemptedAt.delete(versionKeyOf(device));
    patch(device.deviceId, {
      update: null,
      installSeenAt: null,
      failedOnVersion: entry.update?.currentVersion ?? null,
    });
    return true;
  };

  /** Resolves to whether the store now holds an answer at least as new as this question. */
  const readUpdateOnce = async (
    device: VitalsDevice,
    gen: number,
    keepOnSilence = false,
    ask: (deviceId: string) => Promise<PeerAppUpdateStatus | null> = reader.readUpdate,
  ) => {
    const { deviceId } = device;
    updateAttemptedAt.set(versionKeyOf(device), reader.now());
    const epoch = installEpoch.get(deviceId) ?? 0;
    const order = ++readOrder;
    const update = await ask(deviceId).catch(() => null);
    // An install that started after this read was sent must not be undone by its answer.
    if (gen !== generation || epoch !== (installEpoch.get(deviceId) ?? 0)) return false;
    // Two reads can overlap; the one asked last describes the computer now, and has answered.
    if (order < (answeredOrder.get(deviceId) ?? 0)) return true;
    if (update) {
      answeredOrder.set(deviceId, order);
      answeredAt.set(deviceId, reader.now());
    }
    const prior = entries.get(deviceId);
    const seenAt = prior?.installSeenAt ?? null;
    if (!update) {
      const target = prior?.update?.targetVersion;
      const updated = seenAt !== null && target !== undefined && device.appVersion === target;
      const movedOn = prior?.failedOnVersion && device.appVersion && device.appVersion !== prior.failedOnVersion;
      if (updated || movedOn) {
        // The computer already reports a newer version by itself, whatever this read did.
        patch(deviceId, { update: null, installSeenAt: null, failedOnVersion: null });
        return false;
      }
      // While the app restarts it cannot answer; keep showing the install for a while.
      if (expireInstall(device) || seenAt !== null || keepOnSilence) return false;
      // One missed answer must not end the close polling of a download the app started by itself.
      const silentFor = reader.now() - (answeredAt.get(deviceId) ?? 0);
      if (!isUpdateInProgress(prior?.update) || silentFor >= INSTALL_SILENCE_MS) {
        patch(deviceId, { update: null });
      }
      return false;
    }
    // A download alone may be the app fetching an update by itself; that is not an install.
    if (isUpdateInProgress(update) && (seenAt !== null || update.state !== 'downloading' || update.installing)) {
      // A progress answer may leave the version out; keep the one that was accepted.
      const targetVersion = update.targetVersion ?? (seenAt !== null ? prior?.update?.targetVersion : undefined);
      patch(deviceId, {
        update: targetVersion ? { ...update, targetVersion } : update,
        installSeenAt: reader.now(),
        failedOnVersion: null,
      });
      return true;
    }
    const failedOn = seenAt !== null ? prior?.update?.currentVersion : prior?.failedOnVersion;
    patch(deviceId, {
      update,
      installSeenAt: null,
      failedOnVersion: failedOn === update.currentVersion ? failedOn : null,
    });
    return true;
  };

  const readOne = async (device: VitalsDevice, withUpdate: boolean, gen: number) => {
    const { deviceId } = device;
    const versionKey = versionKeyOf(device);
    if (gen !== generation || inflight.has(deviceId)) return;
    inflight.add(deviceId);
    try {
      const now = reader.now();
      const due = now - (attemptedAt.get(deviceId) ?? -Infinity) >= VITALS_COOLDOWN_MS;
      if (due && !unsupported.has(versionKey)) {
        attemptedAt.set(deviceId, now);
        try {
          const status = await reader.readStatus(deviceId);
          if (gen !== generation) return;
          if (status) patch(deviceId, { status, readAt: reader.now() });
        } catch (error) {
          if (gen !== generation) return;
          if (isDeviceMissingChannelError(error)) unsupported.add(versionKey);
          const prior = entries.get(deviceId);
          if (prior?.status && reader.now() - prior.readAt >= VITALS_STALE_MS) {
            patch(deviceId, { status: null });
          }
        }
      }
      if (gen !== generation) return;
      const cooldown = followsInstall(entries.get(deviceId)) ? INSTALL_POLL_MS : UPDATE_COOLDOWN_MS;
      const updateDue = now - (updateAttemptedAt.get(versionKey) ?? -Infinity) >= cooldown;
      if (withUpdate && updateDue) await readUpdateOnce(device, gen);
    } finally {
      if (gen === generation) inflight.delete(deviceId);
    }
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => entries,
    resetEpoch: () => generation,
    clear() {
      generation += 1;
      entries = new Map();
      attemptedAt.clear();
      updateAttemptedAt.clear();
      unsupported.clear();
      inflight.clear();
      installEpoch.clear();
      answeredOrder.clear();
      answeredAt.clear();
      for (const listener of [...listeners]) listener();
    },
    /** Re-reads the update state now, for a confirmation that must show the current version. */
    async refreshUpdate(device: VitalsDevice): Promise<boolean> {
      return canReadVitals(device) && readUpdateOnce(device, generation, true);
    },
    /** Saves when the app may update itself. Resolves to whether the computer now reports these settings. */
    async setUpdatePolicy(device: VitalsDevice, policy: DesktopUpdatePolicyPatch): Promise<boolean> {
      const gen = generation;
      const save = (deviceId: string) => reader.setUpdatePolicy(deviceId, policy);
      const isKept = () => {
        const update = entries.get(device.deviceId)?.update;
        const { autoRelaunchOnIdle, autoUpdateWindow: wanted } = policy;
        if (autoRelaunchOnIdle !== undefined && update?.autoRelaunchOnIdle !== autoRelaunchOnIdle) return false;
        if (wanted === undefined) return true;
        const kept = update?.autoUpdateWindow;
        // A window that the computer does not report is not the same as one that was cleared.
        if (!wanted || !kept) return kept === wanted;
        return kept.startHour === wanted.startHour && kept.durationHours === wanted.durationHours;
      };
      if ((await readUpdateOnce(device, gen, true, save)) && isKept()) return true;
      if (gen !== generation) return false;
      // The answer was lost or overtaken by another reading, so ask what the computer has now.
      return (await readUpdateOnce(device, gen, true)) && isKept();
    },
    async install(device: VitalsDevice, expectedVersion: string) {
      const { deviceId } = device;
      const gen = generation;
      const accepted = await reader.installUpdate(deviceId, expectedVersion);
      if (gen !== generation) return;
      if (!accepted) throw new Error('[PEER_APP_UPDATE_UNAVAILABLE]');
      installEpoch.set(deviceId, (installEpoch.get(deviceId) ?? 0) + 1);
      updateAttemptedAt.set(versionKeyOf(device), reader.now());
      const update = entries.get(deviceId)?.update;
      patch(deviceId, {
        update: {
          version: accepted.version,
          currentVersion: update?.currentVersion ?? device.appVersion ?? '',
          state: accepted.state,
          targetVersion: accepted.targetVersion ?? expectedVersion,
        },
        installSeenAt: reader.now(),
        failedOnVersion: null,
      });
    },
    async refresh(devices: readonly VitalsDevice[], options: { withUpdate?: boolean } = {}) {
      const gen = generation;
      const queue = devices.filter(canReadVitals);
      for (const device of devices) if (!canReadVitals(device)) expireInstall(device);
      const workers = Array.from({ length: Math.min(MAX_CONCURRENT_READS, queue.length) }, async () => {
        for (let device = queue.shift(); device; device = queue.shift()) {
          if (gen !== generation) return;
          await readOne(device, options.withUpdate === true, gen);
        }
      });
      await Promise.all(workers);
    },
  };
}

const vitalsStore = createVitalsStore({
  readStatus: (deviceId) => api.readMachineStatus(deviceId),
  readUpdate: (deviceId) => api.readDesktopUpdateStatus(deviceId),
  installUpdate: (deviceId, expectedVersion) => api.installDesktopUpdate(deviceId, expectedVersion),
  setUpdatePolicy: (deviceId, policy) => api.setDesktopUpdatePolicy(deviceId, policy),
  now: () => Date.now(),
});

export const refreshDeviceUpdate = vitalsStore.refreshUpdate;
export const installDeviceUpdate = vitalsStore.install;
export const setDeviceUpdatePolicy = vitalsStore.setUpdatePolicy;
export const currentDeviceVitals = (deviceId: string) => vitalsStore.snapshot().get(deviceId);

export function clearDeviceVitalsCache(): void {
  vitalsStore.clear();
}

registerAccountCacheReset(clearDeviceVitalsCache);

export function useDeviceVitals(
  devices: readonly RunnerDevice[],
  options: { active: boolean; withUpdate?: boolean },
): ReadonlyMap<string, DeviceVitals> {
  const { active, withUpdate = false } = options;
  const entries = useSyncExternalStore(vitalsStore.subscribe, vitalsStore.snapshot);
  const resetEpoch = useSyncExternalStore(vitalsStore.subscribe, vitalsStore.resetEpoch);
  // A computer goes offline while it restarts into an update; its install stays in view until then.
  const followed = devices.filter(
    (device) =>
      canReadVitals(device) || (withUpdate && entries.get(device.deviceId)?.installSeenAt != null),
  );
  const key = followed
    .map((device) => `${device.deviceId}@${device.appVersion ?? ''}@${canReadVitals(device)}`)
    .join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const targets = useMemo(() => followed, [key]);

  const installing = withUpdate && targets.some((device) => followsInstall(entries.get(device.deviceId)));

  useEffect(() => {
    if (!active || targets.length === 0) return;
    const read = () => {
      if (document.visibilityState === 'visible') void vitalsStore.refresh(targets, { withUpdate });
    };
    read();
    const timer = window.setInterval(read, installing ? INSTALL_POLL_MS : VITALS_POLL_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [active, targets, withUpdate, installing, resetEpoch]);

  return useMemo(() => {
    const ids = new Set(targets.map((device) => device.deviceId));
    return new Map([...entries].filter(([deviceId]) => ids.has(deviceId)));
  }, [entries, targets]);
}

export interface VitalMeter {
  kind: 'cpu' | 'memory' | 'disk';
  percent: number;
  high: boolean;
  free: number | null;
}

const percentOf = (used: number, total: number) =>
  Math.max(0, Math.min(100, Math.round((used / total) * 100)));

export function vitalMeters(status: MachineStatus): VitalMeter[] {
  const meters: VitalMeter[] = [];
  const { cpu, memory, disk } = status;
  if (cpu.busyPercent !== null) {
    const percent = percentOf(cpu.busyPercent, 100);
    meters.push({ kind: 'cpu', percent, high: percent >= 85, free: null });
  }
  if (memory.availableBytes !== null && memory.totalBytes > 0) {
    const percent = percentOf(memory.totalBytes - memory.availableBytes, memory.totalBytes);
    meters.push({ kind: 'memory', percent, high: percent >= 85, free: memory.availableBytes });
  }
  if (disk && disk.totalBytes > 0) {
    const percent = percentOf(disk.totalBytes - disk.freeBytes, disk.totalBytes);
    meters.push({ kind: 'disk', percent, high: percent >= 90, free: disk.freeBytes });
  }
  return meters;
}

export function formatVitalBytes(bytes: number): string {
  const units = ['MB', 'GB', 'TB'];
  let value = Math.max(0, bytes) / 1024 ** 2;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
