import type { MessageKey } from './i18n';
import { WORKDIR_ERROR_KEYS, isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { asRecord } from './record';

const PROBLEMS = {
  busy: 'checkout.err.busy',
  operation: 'checkout.err.operation',
  occupied: 'checkout.err.occupied',
  changed: 'checkout.err.changed',
  conflict: 'checkout.err.conflict',
  dirty: 'checkout.err.dirty',
  diverged: 'checkout.err.diverged',
  missing: 'checkout.err.missing',
  git: 'checkout.err.git',
  timeout: 'checkout.err.timeout',
} as const satisfies Record<string, MessageKey>;

type CheckoutProblem = keyof typeof PROBLEMS;
export type CheckoutBlock = Exclude<CheckoutProblem, 'timeout'>;
export type CheckoutStrategy = 'carry' | 'stash';

export interface CheckoutTask {
  name: string;
  running: boolean;
}

export interface CheckoutFile {
  path: string;
  kind: 'new' | 'deleted' | null;
  added: number;
  removed: number;
}

/** What the folder is on and what is uncommitted there, as the computer compares it with a branch. */
export interface CheckoutStatus {
  /** The commit when no branch is checked out. */
  current: string;
  detached: boolean;
  files: CheckoutFile[];
  fingerprint: string;
  tasks: CheckoutTask[];
  blocked: CheckoutBlock | null;
  carryAllowed: boolean;
  /** Ignored files that the branch would overwrite. */
  collision: { branch: string; paths: string[] } | null;
  /** Changes put aside by an earlier switch away from the current branch. */
  stashes: Array<{ id: string; branch: string }>;
}

export interface CheckoutReceipt {
  id: string;
  from: string;
  to: string;
  strategy: CheckoutStrategy;
  hadChanges: boolean;
  fetchedCommits: number;
  tasks: CheckoutTask[];
}

export type CheckoutOperation =
  | {
      action: 'switch';
      branch: string;
      expected: string;
      fingerprint: string;
      strategy: CheckoutStrategy;
    }
  | { action: 'undo'; receiptId: string }
  | { action: 'restore'; stashId: string; expected: string };

export interface CheckoutResult {
  pending: false;
  status: CheckoutStatus;
  receipt: CheckoutReceipt | null;
  undoApplied: boolean;
  blocked: CheckoutBlock | null;
}

export type CheckoutReply = { pending: true } | CheckoutResult;

export interface CheckoutMessage {
  key: MessageKey;
  params?: Record<string, string | number>;
}

/** The computer did answer, so asking again would not tell more. */
const unreadable = () =>
  Object.assign(new Error('Unreadable folder status'), { deviceAnswered: true });

const readText = (value: unknown) => (typeof value === 'string' && value ? value : null);
const readCount = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
const readTexts = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => readText(item) !== null) : [];
const readRows = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.map(asRecord).filter((row): row is Record<string, unknown> => Boolean(row))
    : [];

// A reason this version does not know still means that the computer refused.
function readBlock(value: unknown): CheckoutBlock | null {
  const block = readText(value);
  if (!block) return null;
  return block in PROBLEMS && block !== 'timeout' ? (block as CheckoutBlock) : 'git';
}

function readTasks(value: unknown): CheckoutTask[] {
  return readRows(value).flatMap((row) => {
    const name = readText(row.name);
    return name ? [{ name, running: row.running === true }] : [];
  });
}

export function parseCheckoutStatus(raw: unknown): CheckoutStatus {
  const row = asRecord(raw);
  const current = readText(row?.current);
  const fingerprint = readText(row?.fingerprint);
  // Without the list of files a switch could look harmless.
  if (!row || !current || !fingerprint || !Array.isArray(row.files)) {
    throw unreadable();
  }
  const details = asRecord(row.fileDetails);
  const collision = asRecord(row.ignoredCollision);
  const collisionPaths = readTexts(collision?.paths);
  return {
    current,
    detached: current === row.head,
    files: row.files.map((file) => {
      const path = String(file);
      const detail = asRecord(details?.[path]);
      return {
        path,
        kind: detail?.kind === 'new' || detail?.kind === 'deleted' ? detail.kind : null,
        added: readCount(detail?.added),
        removed: readCount(detail?.removed),
      };
    }),
    fingerprint,
    tasks: readTasks(row.sessions),
    blocked: readBlock(row.blocked),
    carryAllowed: row.carryAllowed === true,
    collision: collisionPaths.length
      ? { branch: readText(collision?.branch) ?? '', paths: collisionPaths }
      : null,
    stashes: readRows(row.stashes).flatMap((stash) => {
      const id = readText(stash.id);
      const branch = readText(stash.branch);
      return id && branch ? [{ id, branch }] : [];
    }),
  };
}

export function parseCheckoutReply(raw: unknown): CheckoutReply {
  const row = asRecord(raw);
  if (row?.pending === true) return { pending: true };
  const receipt = asRecord(row?.receipt);
  const id = readText(receipt?.id);
  const from = readText(receipt?.from);
  const to = readText(receipt?.to);
  return {
    pending: false,
    status: parseCheckoutStatus(row?.status),
    receipt:
      receipt && id && from && to
        ? {
            id,
            from,
            to,
            strategy: receipt.strategy === 'stash' ? 'stash' : 'carry',
            hadChanges: receipt.hadChanges === true,
            fetchedCommits: readCount(receipt.fetchedCommits),
            tasks: readTasks(receipt.sessions),
          }
        : null,
    undoApplied: row?.undoApplied === true,
    blocked: readBlock(row?.blocked),
  };
}

export function checkoutBlockMessage(
  block: CheckoutBlock,
  status: CheckoutStatus,
  branch = '',
): CheckoutMessage {
  const { collision } = status;
  if (block === 'conflict' && collision) {
    return {
      key: 'checkout.err.ignored',
      params: {
        branch: collision.branch || branch,
        file: collision.paths[0]!,
        count: collision.paths.length,
      },
    };
  }
  return { key: PROBLEMS[block], params: { branch } };
}

export type CheckoutFailure =
  /** The computer said why. */
  | { answered: true; message: CheckoutMessage; changed: boolean }
  | { answered: false };

export function readCheckoutFailure(error: unknown): CheckoutFailure {
  const reason = /\bcheckout:([a-z]+)\b/.exec(error instanceof Error ? error.message : '')?.[1];
  const answer = (key: MessageKey, changed = false): CheckoutFailure => ({
    answered: true,
    message: { key },
    changed,
  });
  if (reason) {
    return answer(PROBLEMS[reason as CheckoutProblem] ?? PROBLEMS.git, reason === 'changed');
  }
  if (isDeviceMissingChannelError(error)) return answer('remoteDesktop.error.upgrade');
  if ((error as { deviceAnswered?: unknown } | null)?.deviceAnswered !== true) {
    return { answered: false };
  }
  const code = readHostErrorCode(error) as keyof typeof WORKDIR_ERROR_KEYS;
  return answer(WORKDIR_ERROR_KEYS[code] ?? PROBLEMS.git);
}
