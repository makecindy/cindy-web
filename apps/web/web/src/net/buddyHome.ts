import {
  COMPANION_CLOUD_REMOTE_HAND_OVER_VERSION,
  type CompanionCloudRemoteActionResult,
  type CompanionCloudRemoteTarget,
  type CompanionOversizedSkill,
} from '@cindy/device-link';
import { api } from '../api';
import { isDeviceMissingChannelError } from './channelErrors';
import { isUncertainDeliveryError } from './uncertainDelivery';

export type BuddyHomeTarget = CompanionCloudRemoteTarget;
export type BuddyBusyChoice = 'wait' | 'stop';

export type BuddyHomeTargets =
  | { kind: 'ready'; targets: BuddyHomeTarget[] }
  | { kind: 'home-outdated' | 'home-unreachable' | 'devices-failed' };

export type BuddyHandOverOutcome =
  | { kind: 'moved' }
  | { kind: 'busy' }
  /** The request left this browser but no answer came back: it may still take effect. */
  | { kind: 'unconfirmed' }
  | { kind: 'failed'; code: string; oversizedSkill?: CompanionOversizedSkill };

export interface BuddyMove {
  homeDeviceId: string;
  botId: string;
  name: string;
  target: { deviceId: string; name: string };
  phase: 'moving' | 'waiting' | 'unconfirmed' | 'arriving' | 'late';
}

/** How long the target computer gets to restore the buddy before we say it is late. */
export const BUDDY_ARRIVAL_TIMEOUT_MS = 2 * 60_000;
export const BUDDY_ARRIVAL_POLL_MS = 4_000;

type Transport = Pick<
  typeof api,
  'readBuddyHomeVersion' | 'listBuddyHomeTargets' | 'handOverBuddy'
>;

export async function loadBuddyHomeTargets(
  homeDeviceId: string,
  botId: string,
  transport: Transport = api,
): Promise<BuddyHomeTargets> {
  try {
    const version = await transport.readBuddyHomeVersion(homeDeviceId);
    if (version < COMPANION_CLOUD_REMOTE_HAND_OVER_VERSION) return { kind: 'home-outdated' };
  } catch (error) {
    return { kind: isDeviceMissingChannelError(error) ? 'home-outdated' : 'home-unreachable' };
  }
  try {
    const targets = await transport.listBuddyHomeTargets(homeDeviceId, botId);
    return {
      kind: 'ready',
      targets: targets.filter((target) => target.online && target.deviceId !== homeDeviceId),
    };
  } catch {
    return { kind: 'devices-failed' };
  }
}

function readOutcome(
  result: CompanionCloudRemoteActionResult,
  homeDeviceId: string,
  targetDeviceId: string,
  whenBusy: BuddyBusyChoice | undefined,
): BuddyHandOverOutcome {
  if (result.ok || result.homeDeviceId === targetDeviceId) return { kind: 'moved' };
  if (result.code === 'BUSY' && !whenBusy) return { kind: 'busy' };
  if (result.code === 'REMOTE_RESULT_UNKNOWN') return { kind: 'unconfirmed' };
  const movedElsewhere =
    typeof result.homeDeviceId === 'string' && result.homeDeviceId !== homeDeviceId;
  return {
    kind: 'failed',
    code: movedElsewhere ? 'HOME_CONFLICT' : result.code,
    ...(result.oversizedSkill ? { oversizedSkill: result.oversizedSkill } : {}),
  };
}

function readThrown(error: unknown): BuddyHandOverOutcome {
  const flags = (error ?? {}) as { inFlight?: unknown; deviceAnswered?: unknown };
  if (flags.deviceAnswered === true) return { kind: 'failed', code: 'FAILED' };
  if (flags.inFlight === true) return { kind: 'unconfirmed' };
  if (flags.inFlight !== false && isUncertainDeliveryError(error)) return { kind: 'unconfirmed' };
  return { kind: 'failed', code: 'OFFLINE' };
}

export async function handOverBuddy(
  homeDeviceId: string,
  botId: string,
  targetDeviceId: string,
  whenBusy?: BuddyBusyChoice,
  transport: Transport = api,
): Promise<BuddyHandOverOutcome> {
  try {
    const result = await transport.handOverBuddy(homeDeviceId, botId, targetDeviceId, whenBusy);
    return readOutcome(result, homeDeviceId, targetDeviceId, whenBusy);
  } catch (error) {
    return readThrown(error);
  }
}

// A move can outlive the settings dialog (waiting for a reply takes minutes), so its
// progress lives here: reopening the dialog shows it and cannot start a second one.
// Keyed by the route the dialog was opened with, because the buddy itself leaves the
// list between leaving one computer and showing up on the other.
export const buddyMoveKey = (homeDeviceId: string, buddyId: string): string =>
  `${homeDeviceId}@@${buddyId}`;

const moves = new Map<string, BuddyMove>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function setMove(key: string, move: BuddyMove | null): void {
  const timer = timers.get(key);
  if (timer) clearTimeout(timer);
  timers.delete(key);
  if (move) moves.set(key, move);
  else moves.delete(key);
  for (const listener of listeners) listener();
}

export function subscribeBuddyMoves(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getBuddyMove = (key: string): BuddyMove | null => moves.get(key) ?? null;

export const clearBuddyMove = (key: string): void => {
  if (moves.has(key)) setMove(key, null);
};

export async function startBuddyMove(
  key: string,
  request: Omit<BuddyMove, 'phase'>,
  whenBusy?: BuddyBusyChoice,
  transport: Transport = api,
): Promise<BuddyHandOverOutcome | null> {
  if (moves.has(key)) return null;
  setMove(key, { ...request, phase: whenBusy === 'wait' ? 'waiting' : 'moving' });
  const outcome = await handOverBuddy(
    request.homeDeviceId,
    request.botId,
    request.target.deviceId,
    whenBusy,
    transport,
  );
  if (outcome.kind === 'moved' || outcome.kind === 'unconfirmed') {
    const confirmed = outcome.kind === 'moved';
    setMove(key, { ...request, phase: confirmed ? 'arriving' : 'unconfirmed' });
    timers.set(
      key,
      setTimeout(
        () => setMove(key, confirmed ? { ...request, phase: 'late' } : null),
        BUDDY_ARRIVAL_TIMEOUT_MS,
      ),
    );
  } else {
    setMove(key, null);
  }
  return outcome;
}
