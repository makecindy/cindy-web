import type { NaraRuntimeEvent } from '../net/runtimeContract';

/** Whether the connection to this computer, or all of them, is gone. */
export function losesDevice(event: NaraRuntimeEvent, deviceId: string): boolean {
  if (event.type === 'status') return (event.data as { status?: unknown }).status !== 'online';
  if (event.type !== 'link-closed' && event.type !== 'presence') return false;
  const { deviceId: id, online } = event.data as { deviceId?: unknown; online?: unknown };
  return id === deviceId && (event.type === 'link-closed' || online === false);
}
