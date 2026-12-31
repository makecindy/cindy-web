import {
  COMPANION_CLOUD_HAND_OVER_TIMEOUT_MS,
  COMPANION_CLOUD_REMOTE_HAND_OVER_VERSION,
  type CompanionCloudRemoteActionResult,
  type CompanionCloudRemoteTarget,
  type CompanionOversizedSkill,
} from '@cindy/device-link';
import { api } from '../api';
import { isDeviceMissingChannelError } from './channelErrors';
import { botRef, minimalClient } from './buddySettings';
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
  /** Computers can each have a Cindy with the same id, so seeing one there proves nothing. */
  alreadyOnTarget: boolean;
  /** The built-in Cindy, whose route may not say which bot it is. */
  builtin: boolean;
  phase: 'moving' | 'waiting' | 'unconfirmed' | 'arriving' | 'late';
}

/** How long the target computer gets to restore the buddy before we say it is late. */
export const BUDDY_ARRIVAL_TIMEOUT_MS = 2 * 60_000;
/** An unanswered request may still run for as long as the main computer allows it to. */
export const BUDDY_UNCONFIRMED_TIMEOUT_MS =
  COMPANION_CLOUD_HAND_OVER_TIMEOUT_MS + BUDDY_ARRIVAL_TIMEOUT_MS;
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

/** Asks the computer itself: the buddy list keeps old entries when a refresh fails. */
export async function confirmBuddyOn(
  deviceId: string,
  botId: string,
  transport: Pick<typeof api, 'remoteResourceGet'> = api,
): Promise<boolean> {
  try {
    const resource = await transport.remoteResourceGet(deviceId, {
      ref: botRef(botId),
      client: minimalClient(undefined),
    });
    return resource?.ref?.id === botId;
  } catch {
    return false;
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
const moveKey = (move: Pick<BuddyMove, 'homeDeviceId' | 'botId'>): string =>
  `${move.homeDeviceId}::${move.botId}`;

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

/**
 * The move that took this buddy off `homeDeviceId`. While it is on its way no computer lists
 * it, so without a bot id the only possible match is the built-in Cindy.
 */
export function findBuddyMove(homeDeviceId: string, botId: string | null): BuddyMove | null {
  if (botId) return moves.get(moveKey({ homeDeviceId, botId })) ?? null;
  for (const move of moves.values()) {
    if (move.builtin && move.homeDeviceId === homeDeviceId) return move;
  }
  return null;
}

let accountEpoch = 0;

/** Moves belong to the signed-in account: drop them, and ignore answers still to come. */
export function resetBuddyMoves(): void {
  accountEpoch += 1;
  for (const key of [...moves.keys()]) setMove(key, null);
}

const isSettling = (move: BuddyMove): boolean => move.phase !== 'moving' && move.phase !== 'waiting';

/** A buddy that has moved on from a computer must have finished moving there. */
function dropSuperseded(move: BuddyMove): void {
  for (const [key, other] of [...moves]) {
    if (
      other.botId === move.botId &&
      other.target.deviceId === move.homeDeviceId &&
      isSettling(other)
    ) {
      setMove(key, null);
    }
  }
}

/** Forget a move whose outcome the buddy list now shows. */
export function settleBuddyMove(move: BuddyMove, arrived: boolean): void {
  if (moves.get(moveKey(move)) !== move) return;
  setMove(moveKey(move), null);
  if (arrived) dropSuperseded(move);
}

export async function startBuddyMove(
  request: Omit<BuddyMove, 'phase'>,
  whenBusy?: BuddyBusyChoice,
  transport: Transport = api,
): Promise<BuddyHandOverOutcome | null> {
  const key = moveKey(request);
  if (moves.has(key)) return null;
  const epoch = accountEpoch;
  setMove(key, { ...request, phase: whenBusy === 'wait' ? 'waiting' : 'moving' });
  const outcome = await handOverBuddy(
    request.homeDeviceId,
    request.botId,
    request.target.deviceId,
    whenBusy,
    transport,
  );
  if (epoch !== accountEpoch) return null;
  if (outcome.kind === 'moved' || outcome.kind === 'unconfirmed') {
    const confirmed = outcome.kind === 'moved';
    const settling: BuddyMove = { ...request, phase: confirmed ? 'arriving' : 'unconfirmed' };
    setMove(key, settling);
    if (confirmed) dropSuperseded(settling);
    timers.set(
      key,
      setTimeout(
        () => setMove(key, confirmed ? { ...request, phase: 'late' } : null),
        confirmed ? BUDDY_ARRIVAL_TIMEOUT_MS : BUDDY_UNCONFIRMED_TIMEOUT_MS,
      ),
    );
  } else {
    setMove(key, null);
  }
  return outcome;
}
