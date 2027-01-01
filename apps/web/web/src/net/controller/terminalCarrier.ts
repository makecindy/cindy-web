import {
  DL_REMOTE_TERMINAL_CHANNEL,
  DL_REMOTE_TERMINAL_EVENT_CHANNEL,
  parseRemoteTerminalPushPayload,
  type Envelope,
  type PushPayload,
} from '@cindy/device-link';
import { noteTerminalClosed, openTerminalsOn } from '../remoteTerminal';
import { classifyOutboundCarrier, isCarrierEndToEndEncrypted } from './mediaGuard';
import type { ControllerContext } from './types';

/** Forgets the terminals ended that way, once the computer has confirmed it. */
export function confirmTerminalsEnded(ctx: ControllerContext, deviceId: string): void {
  if (isCarrierEndToEndEncrypted(ctx, deviceId, classifyOutboundCarrier(ctx, deviceId))) return;
  for (const sessionId of openTerminalsOn(deviceId)) closeTerminal(ctx, deviceId, sessionId);
}

function closeTerminal(ctx: ControllerContext, deviceId: string, sessionId: string): void {
  void ctx
    .invoke(deviceId, DL_REMOTE_TERMINAL_CHANNEL, [{ op: 'close', sessionId }])
    .then(() => noteTerminalClosed(deviceId, sessionId))
    .catch(() => undefined);
}

export function handleTerminalPush(
  ctx: ControllerContext,
  deviceId: string,
  payload: PushPayload,
  encrypted: boolean,
): void {
  const push = parseRemoteTerminalPushPayload(payload.payload);
  if (!push) return;
  if (!encrypted) {
    closeTerminal(ctx, deviceId, push.sessionId);
    return;
  }
  if (push.event.type === 'closed') noteTerminalClosed(deviceId, push.sessionId);
  ctx.emit({ type: 'remote-terminal', data: { deviceId, ...push } });
}

export function isTerminalPush(env: Envelope): boolean {
  return (
    env.kind === 'push' &&
    (env.payload as PushPayload | undefined)?.channel === DL_REMOTE_TERMINAL_EVENT_CHANNEL
  );
}
