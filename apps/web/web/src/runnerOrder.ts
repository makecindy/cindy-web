import { runnerRelayKind, runnerRouteKind } from './components/deviceVisuals';
import type { RunnerDevice } from './types';

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Same routes as the device card shows: Direct, Relay · TURN, Relay · WS, other relay, path unknown, device link. */
function routeRank(runner: RunnerDevice): number {
  switch (runnerRouteKind(runner)) {
    case 'direct':
      return 0;
    case 'relay': {
      const relay = runnerRelayKind(runner);
      return relay === 'turn' ? 1 : relay === 'ws' ? 2 : 3;
    }
    case 'e2ee':
      return 4;
    case 'link':
      return 5;
  }
}

/**
 * The one order of every device list. Online devices never sort by latency, load or `lastSeenAt`:
 * those change with each heartbeat and would move cards from under the pointer.
 */
export function compareRunners(a: RunnerDevice, b: RunnerDevice): number {
  return (
    Number(b.online) - Number(a.online) ||
    (a.online
      ? routeRank(a) - routeRank(b)
      : Number(b.remoteControlEnabled) - Number(a.remoteControlEnabled) || b.lastSeenAt - a.lastSeenAt) ||
    nameCollator.compare(a.name, b.name) ||
    (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0)
  );
}

export function sortRunners(runners: readonly RunnerDevice[]): RunnerDevice[] {
  return [...runners].sort(compareRunners);
}
