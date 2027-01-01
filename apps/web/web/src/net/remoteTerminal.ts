import type { RemoteTerminalPushEvent, RemoteTerminalRequest } from '@cindy/device-link';
import { isRecord } from '../record';
import { createScopedStore } from '../scopedStorage';

export const REMOTE_TERMINAL_ENCRYPTION_REQUIRED = 'REMOTE_TERMINAL_ENCRYPTION_REQUIRED';
export const REMOTE_TERMINAL_STORAGE_REQUIRED = 'REMOTE_TERMINAL_STORAGE_REQUIRED';

/** `open` names its session up front, so that it is on record before the computer answers. */
export type WebTerminalRequest = RemoteTerminalRequest & ({ sessionId: string } | { op: 'status' });

export type RemoteTerminalEvent = {
  deviceId: string;
  sessionId: string;
  generation?: string;
  /** `encryption-lost`: the connection fell back to plain text, so the terminal was ended. */
  event: RemoteTerminalPushEvent | { type: 'encryption-lost' };
};

export function remoteTerminalRefusal(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

/**
 * Terminals this browser may have running, by computer: session ids only. Stored, because a
 * terminal outlives a reload and a change of the leading tab, and it has to be ended before the
 * next plain-text link to that computer.
 */
const openTerminals = createScopedStore<Record<string, string[]>>({
  key: 'nara_open_terminals_v1',
  defaultValue: () => ({}),
  decode: (raw) => {
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).flatMap(([deviceId, ids]) => {
        const known = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
        return known.length > 0 ? [[deviceId, known]] : [];
      }),
    );
  },
  encode: (value) => (Object.keys(value).length > 0 ? JSON.stringify(value) : null),
});

export function openTerminalsOn(deviceId: string): string[] {
  const all = openTerminals.get({ fresh: true });
  return Object.prototype.hasOwnProperty.call(all, deviceId) ? all[deviceId]! : [];
}

function setOpenTerminals(deviceId: string, sessionIds: string[]): void {
  const { [deviceId]: _previous, ...rest } = openTerminals.get({ fresh: true });
  openTerminals.set(sessionIds.length > 0 ? { ...rest, [deviceId]: sessionIds } : rest);
}

/** False when the browser did not store it, so that another page could not end the terminal. */
export function noteTerminalOpening(deviceId: string, sessionId: string): boolean {
  const known = openTerminalsOn(deviceId);
  if (!known.includes(sessionId)) setOpenTerminals(deviceId, [...known, sessionId]);
  return openTerminalsOn(deviceId).includes(sessionId);
}

export function noteTerminalClosed(deviceId: string, sessionId: string): void {
  const known = openTerminalsOn(deviceId);
  if (known.includes(sessionId)) {
    setOpenTerminals(
      deviceId,
      known.filter((id) => id !== sessionId),
    );
  }
}
