import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { extractWolErrorCode, type WolProbeReply, type WolWakeReply } from '@cindy/device-link';
import { registerAccountCacheReset } from './accountCacheReset';
import { api } from './api';
import { isDesktopPlatform } from './components/thread/types';
import { canReadVitals } from './deviceVitals';
import type { RunnerDevice } from './types';

export const WAKE_PROBE_COOLDOWN_MS = 60_000;
export const WAKE_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT_PROBES = 4;

export type WakeNotice = 'alreadyOnline' | 'rateLimited' | 'noLanProxy' | 'failed' | 'timeout';

export interface WakeProgress {
  phase: 'waking' | 'waiting' | null;
  notice: WakeNotice | null;
}

export interface WakeState {
  /** For each computer that is online, the sleeping ones it can wake. */
  wakeable: ReadonlyMap<string, readonly string[]>;
  progress: ReadonlyMap<string, WakeProgress>;
}

export interface WakePorts {
  probe: (deviceId: string) => Promise<WolProbeReply | null>;
  wake: (deviceId: string, targetDeviceId: string) => Promise<WolWakeReply>;
  now: () => number;
}

const EMPTY: WakeState = { wakeable: new Map(), progress: new Map() };

function noticeOf(error: unknown): WakeNotice {
  switch (extractWolErrorCode(error)) {
    case 'WOL_RATE_LIMITED':
      return 'rateLimited';
    case 'WOL_LAN_MISMATCH':
      return 'noLanProxy';
    default:
      return 'failed';
  }
}

export function createWakeStore(ports: WakePorts) {
  let state = EMPTY;
  let generation = 0;
  const listeners = new Set<() => void>();
  const probedAt = new Map<string, number>();
  const attempts = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const publish = (next: Partial<WakeState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  const setProgress = (targetId: string, next: WakeProgress | null) => {
    const progress = new Map(state.progress);
    if (next) progress.set(targetId, next);
    else progress.delete(targetId);
    publish({ progress });
  };
  const stopTimer = (targetId: string) => {
    clearTimeout(timers.get(targetId));
    timers.delete(targetId);
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
    clear() {
      generation += 1;
      for (const targetId of [...timers.keys()]) stopTimer(targetId);
      probedAt.clear();
      attempts.clear();
      publish(EMPTY);
    },
    /** Asks the computers that are online which ones they can wake. */
    async probe(deviceIds: readonly string[]) {
      const gen = generation;
      const queue = deviceIds.filter(
        (id) => ports.now() - (probedAt.get(id) ?? -Infinity) >= WAKE_PROBE_COOLDOWN_MS,
      );
      for (const id of queue) probedAt.set(id, ports.now());
      const workers = Array.from({ length: Math.min(MAX_CONCURRENT_PROBES, queue.length) }, async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          const reply = await ports.probe(id).catch(() => null);
          if (gen !== generation) return;
          if (!reply) continue;
          const targets = reply.wakeableTargets.map((target) => target.deviceId);
          publish({ wakeable: new Map(state.wakeable).set(id, targets) });
        }
      });
      await Promise.all(workers);
    },
    /** Ends the progress of computers that are online again. */
    settle(onlineIds: readonly string[]) {
      for (const id of onlineIds) {
        if (!state.progress.has(id)) continue;
        attempts.set(id, (attempts.get(id) ?? 0) + 1);
        stopTimer(id);
        setProgress(id, null);
      }
    },
    dismissNotices() {
      const progress = new Map([...state.progress].filter(([, { phase }]) => phase !== null));
      if (progress.size !== state.progress.size) publish({ progress });
    },
    /** Tries each helper until one has sent the wake packet, then waits for the computer. */
    async wake(targetId: string, helperIds: readonly string[]) {
      if (state.progress.get(targetId)?.phase || helperIds.length === 0) return;
      const attempt = (attempts.get(targetId) ?? 0) + 1;
      attempts.set(targetId, attempt);
      const gen = generation;
      const isCurrent = () => gen === generation && attempts.get(targetId) === attempt;
      setProgress(targetId, { phase: 'waking', notice: null });
      let notice: WakeNotice = 'failed';
      for (const helperId of helperIds) {
        try {
          const reply = await ports.wake(helperId, targetId);
          if (!isCurrent()) return;
          if (reply.alreadyOnline) {
            setProgress(targetId, { phase: null, notice: 'alreadyOnline' });
            return;
          }
          if (reply.packetsSent === 0) continue;
          setProgress(targetId, { phase: 'waiting', notice: null });
          timers.set(
            targetId,
            setTimeout(() => {
              timers.delete(targetId);
              if (isCurrent()) setProgress(targetId, { phase: null, notice: 'timeout' });
            }, WAKE_TIMEOUT_MS),
          );
          return;
        } catch (error) {
          if (!isCurrent()) return;
          notice = noticeOf(error);
          if (notice === 'rateLimited') break;
        }
      }
      setProgress(targetId, { phase: null, notice });
    },
  };
}

const wakeStore = createWakeStore({
  probe: (deviceId) => api.readDevicePower(deviceId),
  wake: (deviceId, targetDeviceId) => api.wakeDevice(deviceId, targetDeviceId),
  now: () => Date.now(),
});

registerAccountCacheReset(wakeStore.clear);

export interface DeviceWake extends WakeProgress {
  canWake: boolean;
  wake: () => void;
}

/** Notices computers that came online, also while the page that woke them is closed. */
export function useSettledDeviceWakes(devices: readonly RunnerDevice[]): void {
  const { progress } = useSyncExternalStore(wakeStore.subscribe, wakeStore.snapshot);
  useEffect(() => {
    if (progress.size === 0) return;
    wakeStore.settle(devices.filter((device) => device.online).map((device) => device.deviceId));
  }, [devices, progress]);
}

/** The offline computers that another one of the user's computers can wake now. */
export function useDeviceWake(
  devices: readonly RunnerDevice[],
  active: boolean,
): ReadonlyMap<string, DeviceWake> {
  const { wakeable, progress } = useSyncExternalStore(wakeStore.subscribe, wakeStore.snapshot);
  const helperKey = devices.filter(canReadVitals).map((device) => device.deviceId).join('\n');
  const targetKey = devices
    .filter((device) => !device.online && isDesktopPlatform(device.platform))
    .map((device) => device.deviceId)
    .join('\n');

  const probe = useCallback(() => {
    if (!active || !helperKey || !targetKey || document.visibilityState !== 'visible') return;
    void wakeStore.probe(helperKey.split('\n'));
  }, [active, helperKey, targetKey]);

  useEffect(() => {
    probe();
    // Helpers change networks, and a probe can fail; both show again after a while.
    const timer = active ? setInterval(probe, WAKE_PROBE_COOLDOWN_MS + 1_000) : undefined;
    document.addEventListener('visibilitychange', probe);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', probe);
    };
  }, [active, probe]);

  // An attempt that ended was read here; opening the page again starts without its message.
  useEffect(() => (active ? () => wakeStore.dismissNotices() : undefined), [active]);

  return useMemo(() => {
    const result = new Map<string, DeviceWake>();
    const helpers = helperKey ? helperKey.split('\n') : [];
    for (const targetId of targetKey ? targetKey.split('\n') : []) {
      const able = helpers.filter((id) => wakeable.get(id)?.includes(targetId));
      const current = progress.get(targetId);
      if (able.length === 0 && !current) continue;
      result.set(targetId, {
        canWake: able.length > 0 || Boolean(current?.phase),
        phase: current?.phase ?? null,
        notice: current?.notice ?? null,
        wake: () => void wakeStore.wake(targetId, able),
      });
    }
    return result;
  }, [helperKey, targetKey, wakeable, progress]);
}
