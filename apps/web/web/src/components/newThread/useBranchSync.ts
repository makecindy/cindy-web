import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import {
  readBranchSyncFailure,
  type BranchSyncBlock,
  type BranchSyncFailure,
  type BranchSyncReply,
  type BranchSyncStatus,
} from '../../branchSync';
import type { MessageKey } from '../../i18n';
import { useDocumentVisible } from '../../useDocumentVisible';

const RESULT_RETRY_MS = 3_000;
const QUIET_RETRIES = 3;
export const OFFLINE: MessageKey = 'thread.interaction.handoff.error.offline';

/** Pulls without a known result, by place. They outlive the picker, so that none is started twice. */
const running = new Map<
  string,
  { target: PullTarget; operationId: string | null; request: Promise<BranchSyncReply> | null }
>();

interface PullTarget {
  deviceId: string;
  baseRepo: string;
  branch: string;
}

const pullsOf = (folderKey: string) =>
  [...running].filter(([key]) => key.startsWith(`${folderKey}\n`));

/** Whether any branch of a folder is being pulled; nobody follows a pull once its branch is left. */
export function isPullRunning(folderKey: string): boolean {
  return pullsOf(folderKey).length > 0;
}

/** Asks once how the pulls of a folder are doing. */
export async function checkPulls(folderKey: string): Promise<void> {
  await Promise.allSettled(pullsOf(folderKey).map(([key, { target }]) => askForPull(key, target)));
}

interface View {
  key: string;
  status: BranchSyncStatus | null;
  pulling: boolean;
  /** Commits brought by the pull that just finished. */
  updated: number | null;
  /** Why the pull that just finished brought nothing, which a comparison may not know. */
  pullBlock: BranchSyncBlock | null;
  problem: MessageKey | null;
  /** Why the comparison itself failed, until one works again. */
  readProblem: MessageKey | null;
  unsupported: boolean;
}

export interface BranchSync {
  status: BranchSyncStatus | null;
  pulling: boolean;
  /** The computer took on a pull and has not said how it ended. */
  unsettled: boolean;
  updated: number | null;
  pullBlock: BranchSyncBlock | null;
  problem: MessageKey | null;
  online: boolean;
  canPull: boolean;
  pull: () => void;
  refresh: () => void;
  /** Forgets how the last pull went, once it has been seen. */
  clearOutcome: () => void;
}

function askForPull(key: string, target: PullTarget): Promise<BranchSyncReply> {
  const known = running.get(key);
  if (known?.request) return known.request;
  const operationId = known?.operationId ?? null;
  const request = api
    .pullBranch(target.deviceId, target.baseRepo, target.branch, operationId ?? undefined)
    .then(
      (reply) => {
        if (reply.pending) running.set(key, { target, operationId: reply.operationId, request: null });
        else running.delete(key);
        return reply;
      },
      (error: unknown) => {
        const { kind } = readBranchSyncFailure(error);
        // Only the computer can say that a pull it accepted is over.
        if (operationId && (kind === 'lost' || kind === 'unreachable')) {
          running.set(key, { target, operationId, request: null });
        } else {
          running.delete(key);
        }
        throw error;
      },
    );
  running.set(key, { target, operationId, request });
  return request;
}

/** How a branch compares with its remote, and pulling it. */
export function useBranchSync({
  accountScope,
  deviceId,
  baseRepo,
  branch,
  online,
}: {
  accountScope: string;
  deviceId: string;
  baseRepo: string | null;
  branch: string;
  online: boolean;
}): BranchSync {
  const key =
    deviceId && baseRepo && branch && branch !== 'HEAD'
      ? [accountScope, deviceId, baseRepo, branch].join('\n')
      : '';
  const visible = useDocumentVisible();
  const [view, setView] = useState<View | null>(null);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  /** Any later request makes the answers of earlier ones stale. */
  const seqRef = useRef(0);
  const followingRef = useRef(false);
  const retryRef = useRef(0);

  const update = useCallback(
    (patch: Partial<View>) =>
      setView((prev) => ({
        ...(prev?.key === key
          ? prev
          : {
              key,
              status: null,
              pulling: false,
              updated: null,
              pullBlock: null,
              problem: null,
              readProblem: null,
              unsupported: false,
            }),
        ...patch,
      })),
    [key],
  );

  const read = useCallback(async () => {
    if (!key || !baseRepo || followingRef.current) return;
    const seq = ++seqRef.current;
    try {
      const status = await api.readBranchSync(deviceId, baseRepo, branch);
      if (seq !== seqRef.current) return;
      update({
        status,
        readProblem: null,
        unsupported: false,
        ...(status.behind ? { updated: null } : {}),
      });
    } catch (error) {
      if (seq !== seqRef.current) return;
      const failure = readBranchSyncFailure(error);
      if (failure.kind === 'unsupported') update({ status: null, unsupported: true });
      else if (failure.kind === 'refused') update({ status: null, readProblem: failure.text });
    }
  }, [baseRepo, branch, deviceId, key, update]);

  const follow = useCallback(async () => {
    if (!key || !baseRepo || followingRef.current) return;
    const seq = ++seqRef.current;
    const isCurrent = () => seq === seqRef.current;
    followingRef.current = true;
    update({ pulling: true, updated: null, pullBlock: null, problem: null, readProblem: null });
    let failure: BranchSyncFailure | null = null;
    for (let retries = 0; ; ) {
      try {
        const reply = await askForPull(key, { deviceId, baseRepo, branch });
        if (!isCurrent()) return;
        if (retries) update({ problem: null });
        retries = 0;
        if (reply.pending) continue;
        followingRef.current = false;
        const { status } = reply;
        update({
          pulling: false,
          status,
          updated: status.blocked ? null : reply.updated,
          pullBlock: status.blocked,
        });
        return;
      } catch (error) {
        if (!isCurrent()) return;
        failure = readBranchSyncFailure(error);
        if (!running.has(key) || !onlineRef.current) break;
        retries += 1;
        if (retries > QUIET_RETRIES) update({ problem: 'branchSync.unconfirmed' });
        await new Promise<void>((resolve) => {
          retryRef.current = window.setTimeout(resolve, RESULT_RETRY_MS);
        });
        if (!isCurrent()) return;
      }
    }
    followingRef.current = false;
    const lost = failure.kind === 'lost' || running.has(key);
    update({
      pulling: false,
      problem: lost
        ? 'branchSync.unconfirmed'
        : failure.kind === 'refused'
          ? failure.text
          : failure.kind === 'unsupported'
            ? 'remoteDesktop.error.upgrade'
            : OFFLINE,
    });
    void read();
  }, [baseRepo, branch, deviceId, key, read, update]);

  // A pull that is still running is followed again after coming back to its branch or to the computer.
  const refresh = useCallback(() => {
    if (!key || !online) return;
    if (running.has(key)) void follow();
    else void read();
  }, [key, online, follow, read]);

  useEffect(() => {
    if (visible) refresh();
  }, [visible, refresh]);

  useEffect(
    () => () => {
      seqRef.current += 1;
      followingRef.current = false;
      window.clearTimeout(retryRef.current);
      setView(null);
    },
    [key],
  );

  const clearOutcome = useCallback(
    () => setView((prev) => prev && { ...prev, updated: null, pullBlock: null, problem: null }),
    [],
  );

  const current =
    view?.key === key && !view.unsupported && view.status?.blocked !== 'not-local' ? view : null;
  const status = current?.status ?? null;
  const pulling = current?.pulling ?? false;
  const problem = current?.problem ?? current?.readProblem ?? null;
  return {
    status,
    pulling,
    unsettled: running.has(key),
    updated: current?.updated ?? null,
    pullBlock: current?.pullBlock ?? null,
    problem,
    online,
    canPull:
      online &&
      !pulling &&
      status !== null &&
      (!status.blocked || status.blocked === 'changed'),
    pull: () => void follow(),
    refresh,
    clearOutcome,
  };
}
