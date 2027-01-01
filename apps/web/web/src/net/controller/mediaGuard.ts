import {
  DEVICE_REMOTE_SETTINGS_CHANNEL,
  DL_MEDIA_FETCH_CHANNEL,
  DL_REMOTE_TERMINAL_CHANNEL,
  DeviceLinkClient,
  PROTOCOL_VERSION,
  RoutedDeviceLinkClient,
  parseTransportPayload,
  type Envelope,
  type LinkClosePayload,
  type WsWireGuard,
} from '@cindy/device-link';
import { outboundOnSession } from '@cindy/agent-net/portable';
import { randomUuid } from '../browserCrypto';
import { REMOTE_TERMINAL_ENCRYPTION_REQUIRED, openTerminalsOn } from '../remoteTerminal';
import type { ControllerContext, OutboundCarrierKind } from './types';

function getPlaintextMediaFrameHistory(
  ctx: ControllerContext,
  conn: DeviceLinkClient,
): { written: Set<string>; rejected: Set<string> } {
  let entry = ctx.plaintextMediaFrameHistory.get(conn);
  if (!entry) {
    entry = { written: new Set(), rejected: new Set() };
    ctx.plaintextMediaFrameHistory.set(conn, entry);
  }
  return entry;
}

/** Requests that may not go out in plain text, and what the caller is told instead. */
const PLAINTEXT_REFUSALS = new Map([
  [DL_MEDIA_FETCH_CHANNEL, 'AGENT_NET_ENCRYPTED_MEDIA_REQUIRED'],
  [DEVICE_REMOTE_SETTINGS_CHANNEL, 'DEVICE_SETTINGS_ENCRYPTED_ROUTE_REQUIRED'],
  [DL_REMOTE_TERMINAL_CHANNEL, REMOTE_TERMINAL_ENCRYPTION_REQUIRED],
]);

function guardedChannelOf(payload: unknown): string | null {
  const { channel, args } = (payload ?? {}) as { channel?: unknown; args?: unknown[] };
  if (typeof channel !== 'string' || !PLAINTEXT_REFUSALS.has(channel)) return null;
  // Ending a terminal reveals nothing, and a terminal that stays open could.
  const closesTerminal =
    channel === DL_REMOTE_TERMINAL_CHANNEL &&
    (args?.[0] as { op?: unknown } | undefined)?.op === 'close';
  return closesTerminal ? null : channel;
}

function extractGuardedInvoke(data: string): {
  dst: string;
  channel: string;
  reliable: boolean;
  frameKey: string | null;
  rejectKey: string | null;
} | null {
  if (
    typeof data !== 'string' ||
    ![...PLAINTEXT_REFUSALS.keys()].some((channel) => data.includes(channel))
  ) {
    return null;
  }
  let env: Envelope;
  try {
    env = JSON.parse(data) as Envelope;
  } catch {
    return null;
  }
  if (env.kind !== 'invoke' || typeof env.dst !== 'string') return null;
  const parsed = parseTransportPayload(env.payload);
  if (parsed) {
    const frameKey = `${env.dst}\0${parsed.meta.streamId}\0${parsed.meta.seq}`;
    const rejectKey = `${frameKey}\0${typeof env.id === 'string' ? env.id : ''}`;
    if (parsed.meta.segment) {
      if (parsed.meta.segment.index !== 0) return null;
      const channel = guardedChannelOf({
        channel: /^\{\s*"channel"\s*:\s*"([^"]+)"/.exec(parsed.data)?.[1],
      });
      return channel ? { dst: env.dst, channel, reliable: true, frameKey, rejectKey } : null;
    }
    try {
      const channel = guardedChannelOf(JSON.parse(parsed.data));
      return channel ? { dst: env.dst, channel, reliable: true, frameKey, rejectKey } : null;
    } catch {
      return null;
    }
  }
  const channel = guardedChannelOf(env.payload);
  return channel ? { dst: env.dst, channel, reliable: false, frameKey: null, rejectKey: null } : null;
}

function recordBounded(set: Set<string>, key: string): void {
  if (set.size >= 256) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
}

export function isOutboundOnAgentNetSession(ctx: ControllerContext, deviceId: string): boolean {
  if (ctx.agentNetRefused || ctx.isPeerAgentNetFallbackAuthenticated(deviceId)) {
    return false;
  }
  if (!ctx.routedClient || !ctx.sessionLinks) {
    return false;
  }
  return outboundOnSession(ctx.routedClient, ctx.sessionLinks, deviceId);
}

export function isCarrierEndToEndEncrypted(
  ctx: ControllerContext,
  deviceId: string,
  carrier: OutboundCarrierKind,
): boolean {
  if (carrier === 'session') return true;
  return (
    carrier === 'primary' &&
    Boolean(ctx.primaryEncrypted && !ctx.agentNetRefused && ctx.agentNetSocket?.supports(deviceId))
  );
}

export function classifyOutboundCarrier(
  ctx: ControllerContext,
  deviceId: string,
): OutboundCarrierKind {
  if (isOutboundOnAgentNetSession(ctx, deviceId)) return 'session';
  const routedConn =
    typeof ctx.routedClient?.connectionFor === 'function'
      ? ctx.routedClient.connectionFor(deviceId)
      : null;
  if (!routedConn) return 'other';
  const legacyConn =
    typeof ctx.routedClient?.legacyConnection === 'function'
      ? ctx.routedClient.legacyConnection()
      : null;
  if (legacyConn && routedConn === legacyConn) return 'legacy';
  if (ctx.routedClient instanceof RoutedDeviceLinkClient) {
    return routedConn === ctx.routedClient ? 'primary' : 'other';
  }
  return 'primary';
}

/**
 * A computer keeps sending terminal output over Agent-Net until this browser opens a plain-text
 * link to it, and from then on over that link. So the computer has to drop its terminals first:
 * `link-close` is the only thing it takes from a plain-text link before the link is open, and it
 * ignores that one when the reason is `user`.
 */
function endTerminalsBeforePlaintextLink(
  ctx: ControllerContext,
  data: string,
  send: (data: string) => void,
): void {
  if (typeof data !== 'string' || !data.includes('"link-open"')) return;
  let env: Envelope;
  try {
    env = JSON.parse(data) as Envelope;
  } catch {
    return;
  }
  if (env.kind !== 'link-open' || typeof env.dst !== 'string') return;
  const deviceId = env.dst;
  const sessionIds = openTerminalsOn(deviceId);
  if (sessionIds.length === 0) return;
  send(
    JSON.stringify({
      v: PROTOCOL_VERSION,
      kind: 'link-close',
      id: randomUuid(),
      dst: deviceId,
      payload: { reason: 'shutdown' } satisfies LinkClosePayload,
    } satisfies Envelope),
  );
  for (const sessionId of sessionIds) {
    ctx.emit({
      type: 'remote-terminal',
      data: { deviceId, sessionId, event: { type: 'encryption-lost' } },
    });
  }
}

export function guardPlaintextMediaSocket<
  T extends {
    send: (data: string) => void;
    sendGuarded?: (data: string, wireGuard: WsWireGuard) => void;
  },
>(
  ctx: ControllerContext,
  ws: T,
  resolveConn: () => DeviceLinkClient | null,
  isCurrent: () => boolean,
): T {
  const assertPlaintextMediaAllowed = (
    data: string,
  ): { conn: DeviceLinkClient | null; frameKey: string | null } | null => {
    const match = extractGuardedInvoke(data);
    if (!match) return null;
    const refusal = PLAINTEXT_REFUSALS.get(match.channel);
    if (!isCurrent()) {
      throw new Error(refusal);
    }
    const conn = match.reliable ? resolveConn() : null;
    if (
      match.channel === DL_MEDIA_FETCH_CHANNEL &&
      (!ctx.isKnownAgentNetPeer(match.dst) || ctx.isPeerAgentNetFallbackAuthenticated(match.dst))
    ) {
      return match.reliable && match.frameKey ? { conn, frameKey: match.frameKey } : null;
    }
    if (match.reliable && conn && match.frameKey && match.rejectKey) {
      const history = getPlaintextMediaFrameHistory(ctx, conn);
      const isReplay = history.written.has(match.frameKey) || history.rejected.has(match.rejectKey);
      if (!isReplay) {
        recordBounded(history.rejected, match.rejectKey);
      } else {
        history.written.delete(match.frameKey);
        history.rejected.delete(match.rejectKey);
        const dst = match.dst;
        queueMicrotask(() => {
          if (!isCurrent()) return;
          if (
            !isOutboundOnAgentNetSession(ctx, dst) &&
            ctx.routedClient?.connectionFor?.(dst) === conn
          ) {
            ctx.remoteDisabledClosedPeers.add(dst);
            ctx.invalidatePeerLink(dst, { preserveTopics: true });
          }
          if (conn === ctx.routedClient) {
            DeviceLinkClient.prototype.closeLink.call(conn, dst, 'transport-timeout');
          } else {
            conn.closeLink(dst, 'transport-timeout');
          }
        });
      }
    }
    throw new Error(refusal);
  };

  const recordWritten = (
    written: { conn: DeviceLinkClient | null; frameKey: string | null } | null,
  ) => {
    if (written?.conn && written.frameKey) {
      const history = getPlaintextMediaFrameHistory(ctx, written.conn);
      recordBounded(history.written, written.frameKey);
    }
  };

  const rawSend = ws.send.bind(ws);
  ws.send = (data: string) => {
    const written = assertPlaintextMediaAllowed(data);
    endTerminalsBeforePlaintextLink(ctx, data, rawSend);
    rawSend(data);
    recordWritten(written);
  };
  if (typeof ws.sendGuarded === 'function') {
    const rawSendGuarded = ws.sendGuarded.bind(ws);
    ws.sendGuarded = (data: string, wireGuard: WsWireGuard) => {
      const written = assertPlaintextMediaAllowed(data);
      endTerminalsBeforePlaintextLink(ctx, data, rawSend);
      rawSendGuarded(data, wireGuard);
      recordWritten(written);
    };
  }
  return ws;
}
