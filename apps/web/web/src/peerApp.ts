import {
  appNotRunningTarget,
  formatRemoteError,
  PEER_APP_UNAVAILABLE_REMOTE_ERROR_MARKERS,
} from '@cindy/maker-shared/device-link-contract';
import { stripTransportPrefix } from './codedError';
import type { RunnerDevice, RunnerSyncError } from './types';

const UNAVAILABLE_MARKERS: ReadonlySet<string> = new Set(PEER_APP_UNAVAILABLE_REMOTE_ERROR_MARKERS);

export function isPeerAppUnavailableError(error: unknown): boolean {
  return (
    appNotRunningTarget(error) === 'peer' ||
    UNAVAILABLE_MARKERS.has(
      stripTransportPrefix(typeof error === 'string' ? error : formatRemoteError(error)),
    )
  );
}

export function isLostInClosedApp(error: unknown): boolean {
  return (
    isPeerAppUnavailableError(error) &&
    (error as { uncertainDelivery?: unknown } | null)?.uncertainDelivery !== false
  );
}

export function markClosedApps(
  runners: RunnerDevice[],
  errors: readonly RunnerSyncError[],
): RunnerDevice[] {
  const closed = new Set(
    errors
      .filter(
        (entry) =>
          appNotRunningTarget({ code: entry.errorCode, message: entry.error }) === 'peer',
      )
      .map((entry) => entry.executorId),
  );
  return runners.some((runner) => runner.online && closed.has(runner.deviceId))
    ? runners.map((runner) =>
        runner.online && closed.has(runner.deviceId) ? { ...runner, appNotRunning: true } : runner,
      )
    : runners;
}
