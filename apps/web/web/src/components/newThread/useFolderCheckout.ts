import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../../api';
import {
  checkoutBlockMessage,
  readCheckoutFailure,
  type CheckoutBlock,
  type CheckoutMessage,
  type CheckoutOperation,
  type CheckoutReceipt,
  type CheckoutResult,
  type CheckoutStatus,
  type CheckoutStrategy,
} from '../../folderCheckout';
import { randomUuid } from '../../net/browserCrypto';
import { isAnswerLost } from '../../net/uncertainDelivery';
import { useDocumentVisible } from '../../useDocumentVisible';
import { OFFLINE, checkPulls, isPullRunning } from './useBranchSync';

const RESULT_RETRY_MS = 3_000;
const QUIET_RETRIES = 3;
const PULLING: CheckoutMessage = { key: 'branchSync.err.busy' };
const UNCONFIRMED: CheckoutMessage = { key: 'checkout.unconfirmed' };

interface FolderState {
  status: CheckoutStatus | null;
  /** The computer is comparing or changing the folder. */
  busy: boolean;
  /** Asks what to do with uncommitted changes. */
  dialog: { branch: string; status: CheckoutStatus } | null;
  /** The last switch, for as long as the folder stays on its branch. */
  receipt: CheckoutReceipt | null;
  note: 'checkout.undone' | 'checkout.restored' | null;
  problem: CheckoutMessage | null;
}

interface Folder {
  key: string;
  deviceId: string;
  baseRepo: string;
}

interface Watcher {
  online: boolean;
  onDone: (action: CheckoutOperation['action']) => void;
}

const EMPTY: FolderState = {
  status: null,
  busy: false,
  dialog: null,
  receipt: null,
  note: null,
  problem: null,
};

// Kept by folder and outside React, so that a result only ever reaches the folder it belongs to.
const states = new Map<string, FolderState>();
const watchers = new Map<string, Set<Watcher>>();
const listeners = new Set<() => void>();
/** Operations without a known result. They are asked about by id and never sent again. */
const running = new Map<string, { id: string; operation: CheckoutOperation; following: boolean }>();
const reads = new Map<string, number>();

const stateOf = (key: string) => states.get(key) ?? EMPTY;
const isWatched = (key: string) => (watchers.get(key)?.size ?? 0) > 0;
const isOnline = (key: string) => [...(watchers.get(key) ?? [])].some((watcher) => watcher.online);

function patch(key: string, next: Partial<FolderState>) {
  states.set(key, { ...stateOf(key), ...next });
  for (const listener of listeners) listener();
}

async function readStatus(folder: Folder, branch?: string): Promise<CheckoutStatus | null> {
  const { key, deviceId, baseRepo } = folder;
  const turn = (reads.get(key) ?? 0) + 1;
  reads.set(key, turn);
  try {
    const status = await api.readFolderCheckout(deviceId, baseRepo, branch);
    if (reads.get(key) !== turn) return null;
    const { receipt } = stateOf(key);
    patch(key, { status, receipt: receipt?.to === status.current ? receipt : null });
    return status;
  } catch (error) {
    if (reads.get(key) !== turn) return null;
    const failure = readCheckoutFailure(error);
    patch(key, {
      status: null,
      ...(branch ? { problem: failure.answered ? failure.message : { key: OFFLINE } } : {}),
    });
    return null;
  }
}

/** Blocks that no choice in the dialog gets around. */
function isFinal(block: CheckoutBlock, status: CheckoutStatus): boolean {
  if (block === 'conflict') return status.collision !== null;
  return block !== 'changed' && block !== 'dirty';
}

function settle(key: string, operation: CheckoutOperation, reply: CheckoutResult) {
  const { status, blocked } = reply;
  const before = stateOf(key);
  const next: Partial<FolderState> = {
    // Whoever comes back later finds out anew what the folder is on.
    status: isWatched(key) ? status : null,
    busy: false,
    dialog: null,
    problem: null,
  };
  if (operation.action === 'switch') {
    next.receipt = reply.receipt ?? (before.receipt?.to === status.current ? before.receipt : null);
    if (blocked) next.problem = checkoutBlockMessage(blocked, status, operation.branch);
    if (
      blocked &&
      !reply.receipt &&
      status.files.length > 0 &&
      !isFinal(blocked, status) &&
      !(status.blocked && isFinal(status.blocked, status))
    ) {
      next.dialog = { branch: operation.branch, status };
      // Changes that only now turned up are what the dialog asks about.
      if (!before.dialog && blocked === 'changed') next.problem = null;
    }
  } else if (operation.action === 'undo') {
    if (!blocked || reply.undoApplied || blocked === 'changed') next.receipt = null;
    if (!blocked) next.note = 'checkout.undone';
    else if (blocked === 'changed') next.problem = { key: 'checkout.err.undoChanged' };
    else next.problem = checkoutBlockMessage(blocked, status, before.receipt?.from);
  } else if (!blocked) {
    next.note = 'checkout.restored';
  } else if (blocked === 'changed') {
    next.problem = {
      key:
        status.current === operation.expected
          ? 'checkout.err.savedMissing'
          : 'checkout.err.restoreChanged',
    };
  } else {
    next.problem = checkoutBlockMessage(blocked, status);
  }
  patch(key, next);
  if (!blocked || reply.receipt || reply.undoApplied) {
    for (const watcher of watchers.get(key) ?? []) watcher.onDone(operation.action);
  }
}

/** Waits for the operation of a folder; only `start` sends the operation itself. */
async function follow(folder: Folder, start = false): Promise<void> {
  const { key, deviceId, baseRepo } = folder;
  const entry = running.get(key);
  if (!entry || entry.following) return;
  entry.following = true;
  // A comparison that is still under way describes the folder as it was.
  reads.set(key, (reads.get(key) ?? 0) + 1);
  patch(key, { busy: true, note: null, problem: null });
  const end = (problem: CheckoutMessage | null) => {
    running.delete(key);
    patch(key, { busy: false, dialog: null, problem });
  };
  let retries = 0;
  for (let first = start; isWatched(key); first = false) {
    try {
      const reply = await api.changeFolderCheckout(
        deviceId,
        baseRepo,
        entry.id,
        first ? entry.operation : undefined,
      );
      if (retries > QUIET_RETRIES) patch(key, { problem: null });
      retries = 0;
      if (reply.pending) continue;
      running.delete(key);
      settle(key, entry.operation, reply);
      return;
    } catch (error) {
      const failure = readCheckoutFailure(error);
      if (failure.answered) {
        const { action } = entry.operation;
        if (!failure.changed) end(failure.message);
        // The computer no longer knows the operation, or never got it.
        else if (!first) end({ key: 'checkout.err.git' });
        else if (action === 'undo') {
          patch(key, { receipt: null });
          end({ key: 'checkout.err.undoUnavailable' });
        } else end(failure.message);
        void readStatus(folder);
        return;
      }
      if (first && !isAnswerLost(error)) {
        end({ key: OFFLINE });
        return;
      }
      if (!isOnline(key)) break;
      retries += 1;
      if (retries > QUIET_RETRIES) patch(key, { problem: UNCONFIRMED });
      await new Promise((resolve) => setTimeout(resolve, RESULT_RETRY_MS));
    }
  }
  entry.following = false;
  patch(key, { busy: false, dialog: null, problem: UNCONFIRMED });
}

/** A pull may still be writing to the folder. */
async function waitsForPull(key: string): Promise<boolean> {
  if (!isPullRunning(key)) return false;
  patch(key, { busy: true, note: null, problem: null });
  await checkPulls(key);
  const waits = isPullRunning(key);
  if (waits || !isWatched(key)) patch(key, { busy: false, problem: waits ? PULLING : null });
  return waits || !isWatched(key);
}

async function begin(folder: Folder, operation: CheckoutOperation): Promise<void> {
  if (running.has(folder.key)) return follow(folder);
  if (await waitsForPull(folder.key)) return;
  running.set(folder.key, { id: randomUuid().toLowerCase(), operation, following: false });
  return follow(folder, true);
}

function switchTo(
  folder: Folder,
  branch: string,
  { current, fingerprint }: CheckoutStatus,
  strategy: CheckoutStrategy,
) {
  return begin(folder, { action: 'switch', branch, expected: current, fingerprint, strategy });
}

async function pick(folder: Folder, branch: string): Promise<void> {
  const { key } = folder;
  if (stateOf(key).busy) return;
  if (running.has(key)) return follow(folder);
  if (await waitsForPull(key)) return;
  patch(key, { busy: true, note: null, problem: null });
  const status = await readStatus(folder, branch);
  if (!status || status.blocked || !isWatched(key)) {
    patch(key, {
      busy: false,
      ...(status?.blocked ? { problem: checkoutBlockMessage(status.blocked, status, branch) } : {}),
    });
  } else if (status.files.length > 0) {
    patch(key, { busy: false, dialog: { branch, status } });
  } else {
    await switchTo(folder, branch, status, 'carry');
  }
}

/** Whether the computer may still be changing a folder. */
export function isFolderUnsettled(key: string): boolean {
  return running.has(key) || isPullRunning(key);
}

export const folderKeyOf = (accountScope: string, deviceId: string, baseRepo: string) =>
  [accountScope, deviceId, baseRepo].join('\n');

export interface FolderCheckout extends FolderState {
  /** How a change ended is unknown, so what the folder is on is too. */
  unsettled: boolean;
  /** Nothing else can be chosen yet. It ends when the answer stays away, though that is still awaited. */
  holdsChoice: boolean;
  /** A change of the folder can be started now. */
  ready: boolean;
  refresh: () => void;
  pick: (branch: string) => void;
  confirm: (strategy: CheckoutStrategy) => void;
  closeDialog: () => void;
  undo: () => void;
  restore: (stashId: string) => void;
  /** Forgets what was already seen; the last switch can still be undone. */
  clearOutcome: () => void;
}

/** Switches the branch of the project folder itself, where the user's own changes are. */
export function useFolderCheckout({
  accountScope,
  deviceId,
  baseRepo,
  online,
  onDone,
}: {
  accountScope: string;
  deviceId: string;
  baseRepo: string | null;
  online: boolean;
  onDone: Watcher['onDone'];
}): FolderCheckout {
  const key = deviceId && baseRepo ? folderKeyOf(accountScope, deviceId, baseRepo) : '';
  const folder: Folder = { key, deviceId, baseRepo: baseRepo ?? '' };
  const visible = useDocumentVisible();
  const watcher = useRef<Watcher>({ online, onDone }).current;
  watcher.online = online;
  watcher.onDone = onDone;
  const state = useSyncExternalStore(
    subscribe,
    useCallback(() => stateOf(key), [key]),
  );

  useEffect(() => {
    if (!key) return;
    const group = watchers.get(key) ?? new Set();
    watchers.set(key, group.add(watcher));
    return () => {
      group.delete(watcher);
      if (group.size > 0) return;
      // A switch that was only being compared is given up with the folder.
      reads.set(key, (reads.get(key) ?? 0) + 1);
      patch(key, { dialog: null, status: null });
    };
  }, [key, watcher]);

  const latest = useRef(folder);
  latest.current = folder;
  const refresh = useCallback(() => {
    if (!latest.current.key || !watcher.online) return;
    if (running.has(latest.current.key)) void follow(latest.current);
    else if (!stateOf(latest.current.key).busy) void readStatus(latest.current);
  }, [watcher]);

  // An operation without a known result is asked about once its folder or computer is back.
  useEffect(() => {
    if (online && visible && running.has(key)) refresh();
  }, [key, online, visible, refresh]);

  const clearOutcome = useCallback(() => {
    const current = stateOf(key);
    if (current.dialog || current.busy || running.has(key)) return;
    if (current.problem || current.note) patch(key, { problem: null, note: null });
  }, [key]);

  const ready = Boolean(key) && online && !state.busy;
  return {
    ...state,
    unsettled: running.has(key),
    holdsChoice: state.busy && state.problem !== UNCONFIRMED,
    ready,
    refresh,
    clearOutcome,
    pick: (branch) => {
      if (ready) void pick(folder, branch);
    },
    confirm: (strategy) => {
      const { dialog } = state;
      if (ready && dialog) void switchTo(folder, dialog.branch, dialog.status, strategy);
    },
    // What the computer already started goes on, and the picker shows how it ends.
    closeDialog: () => patch(key, { dialog: null, ...(state.busy ? {} : { problem: null }) }),
    undo: () => {
      if (ready && state.receipt) void begin(folder, { action: 'undo', receiptId: state.receipt.id });
    },
    restore: (stashId) => {
      if (!ready || !state.status) return;
      void begin(folder, { action: 'restore', stashId, expected: state.status.current });
    },
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
