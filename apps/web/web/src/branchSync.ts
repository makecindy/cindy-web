import type { MessageKey } from './i18n';
import {
  WORKDIR_ERROR_KEYS,
  isDeviceMissingChannelError,
  readHostErrorCode,
} from './net/channelErrors';
import { isAnswerLost } from './net/uncertainDelivery';
import { asRecord } from './record';

const BLOCKS = {
  'no-remote': 'branchSync.noRemote',
  'missing-remote': 'branchSync.missingRemote',
  diverged: 'branchSync.diverged',
  conflict: 'branchSync.conflict',
  'not-local': null,
  'multiple-checkouts': 'branchSync.multipleCheckouts',
  changed: 'branchSync.changed',
  unknown: 'branchSync.err.git',
} as const satisfies Record<string, MessageKey | null>;

const HOST_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  git: 'branchSync.err.git',
  timeout: 'branchSync.err.timeout',
  auth: 'branchSync.err.auth',
  network: 'branchSync.err.network',
  missing: 'branchSync.err.missing',
  busy: 'branchSync.err.busy',
  changed: 'branchSync.err.changed',
};

export type BranchSyncBlock = keyof typeof BLOCKS;

/** Ahead and behind as of the computer's last fetch; only a pull asks the remote itself. */
export interface BranchSyncStatus {
  branch: string;
  remote: string | null;
  remoteBranch: string | null;
  ahead: number;
  behind: number;
  dirtyFiles: number;
  /** Whether the branch is checked out somewhere, so that a pull also changes files there. */
  checkedOut: boolean;
  blocked: BranchSyncBlock | null;
}

export type BranchSyncReply =
  | { pending: true; operationId: string }
  | { pending: false; status: BranchSyncStatus; updated: number };

/** The computer did answer, so asking again would not tell more. */
const unreadable = () =>
  Object.assign(new Error('Unreadable branch status'), { deviceAnswered: true });

const readText = (value: unknown) => (typeof value === 'string' && value ? value : null);
const readCount = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;

export function parseBranchSyncStatus(raw: unknown): BranchSyncStatus {
  const row = asRecord(raw);
  const branch = readText(row?.branch);
  if (!row || !branch || typeof row.ahead !== 'number' || typeof row.behind !== 'number') {
    throw unreadable();
  }
  const blocked = readText(row.blocked);
  return {
    branch,
    remote: readText(row.remote),
    remoteBranch: readText(row.remoteBranch),
    ahead: readCount(row.ahead),
    behind: readCount(row.behind),
    dirtyFiles: readCount(row.dirtyFiles),
    checkedOut: readText(row.checkoutPath) !== null,
    // A reason this version does not know still means that the computer will not pull.
    blocked: blocked === null ? null : blocked in BLOCKS ? (blocked as BranchSyncBlock) : 'unknown',
  };
}

export function parseBranchSyncReply(raw: unknown): BranchSyncReply {
  const row = asRecord(raw);
  if (row?.pending === true) {
    const operationId = readText(row.operationId);
    if (!operationId) throw unreadable();
    return { pending: true, operationId };
  }
  if (typeof row?.updated !== 'number') throw unreadable();
  return { pending: false, status: parseBranchSyncStatus(row?.status), updated: readCount(row.updated) };
}

export function branchSyncBlockText(blocked: BranchSyncBlock): MessageKey | null {
  return BLOCKS[blocked];
}

export type BranchSyncFailure =
  /** The request may have reached the computer, which never said how it went. */
  | { kind: 'lost' }
  | { kind: 'unsupported' }
  | { kind: 'refused'; text: MessageKey }
  | { kind: 'unreachable' };

export function readBranchSyncFailure(error: unknown): BranchSyncFailure {
  const reason = /\bbranch-sync:([a-z]+)\b/.exec(error instanceof Error ? error.message : '')?.[1];
  if (reason) return { kind: 'refused', text: HOST_PROBLEMS[reason] ?? HOST_PROBLEMS.git };
  if (isDeviceMissingChannelError(error)) return { kind: 'unsupported' };
  if (isAnswerLost(error)) return { kind: 'lost' };
  if ((error as { deviceAnswered?: unknown } | null)?.deviceAnswered !== true) {
    return { kind: 'unreachable' };
  }
  const code = readHostErrorCode(error) as keyof typeof WORKDIR_ERROR_KEYS;
  return { kind: 'refused', text: WORKDIR_ERROR_KEYS[code] ?? HOST_PROBLEMS.git };
}
