import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { NewThreadDraftRestore } from '../../pendingThreadCreation';
import type { CreateThreadPayload, RunnerMetaResponse } from '../../types';
import {
  supportsWorktreeLaunch,
  type WorktreeBranches,
  type WorktreeLaunchRequest,
  type WorktreeRepo,
} from '../../worktreeLaunch';
import { normalizeWorkingDirPrefKey } from '../../net/localCache';
import type { NewThreadSharedRefs } from './sharedRefs';
import type { ResolvedModelSelection, ThreadLaunchChoice } from './types';
import { useBranchSync, type BranchSync } from './useBranchSync';

export type BranchListState =
  | { status: 'idle' | 'loading' | 'error'; value: null }
  | { status: 'ready'; value: WorktreeBranches };

export type ThreadLaunchFields = Pick<CreateThreadPayload, 'worktree' | 'planMode'>;

export interface ThreadLaunchOptions {
  repo: WorktreeRepo | null;
  worktree: WorktreeLaunchRequest | null;
  /** The branch the folder itself is on. */
  folderBranch: string;
  /** How the branch the task starts from compares with its remote. */
  sync: BranchSync;
  /** The branch is changing right now, so a task would start from the wrong files. */
  busy: boolean;
  branches: BranchListState;
  loadBranches: () => void;
  selectBranch: (branch: string | null) => void;
  planSupported: boolean;
  planMode: boolean;
  setPlanMode: (next: boolean) => void;
  fields: ThreadLaunchFields;
  reset: () => void;
}

const IDLE_BRANCHES: BranchListState = { status: 'idle', value: null };

export function runnerSupportsPlanMode(
  meta: RunnerMetaResponse | null,
  resolved: ResolvedModelSelection | null,
): boolean {
  if (!meta || !resolved || resolved.item.kind === 'plugin' || resolved.item.agentDeviceId) {
    return false;
  }
  const harness = resolved.harness.id;
  return harness !== 'acp' && meta.agentCapabilities?.[harness]?.planMode === true;
}

export function useThreadLaunchOptions({
  open,
  accountScope,
  executorId,
  online,
  workingDir,
  resolvedModel,
  runnerMeta,
  restoreDraft,
  refs,
}: {
  open: boolean;
  accountScope: string;
  executorId: string;
  online: boolean;
  workingDir: string;
  resolvedModel: ResolvedModelSelection | null;
  runnerMeta: RunnerMetaResponse | null;
  restoreDraft: NewThreadDraftRestore | null | undefined;
  refs: Pick<
    NewThreadSharedRefs,
    'launchChoice' | 'launchBeforeRestore' | 'applyLaunchChoice'
  >;
}): ThreadLaunchOptions {
  const directory = workingDir.trim();
  const place = `${executorId}\n${normalizeWorkingDirPrefKey(directory)}`;
  const [found, setFound] = useState<{ place: string; repo: WorktreeRepo | null } | null>(null);
  const [chosen, setChosen] = useState<ThreadLaunchChoice['branch']>(null);
  const [listed, setListed] = useState<{ repoRoot: string; place: string; state: BranchListState } | null>(
    null,
  );
  const [folderChecked, setFolderChecked] = useState(false);
  const listTurn = useRef(0);
  const [planMode, setPlanMode] = useState(false);
  const restoredNonce = useRef<number | null>(null);

  if (restoreDraft && open && restoredNonce.current !== restoreDraft.nonce) {
    restoredNonce.current = restoreDraft.nonce;
    refs.launchBeforeRestore = { branch: chosen, planMode };
    setPlanMode(restoreDraft.planMode === true);
    setChosen(
      restoreDraft.worktree
        ? {
            place: `${restoreDraft.executorId}\n${normalizeWorkingDirPrefKey(restoreDraft.workingDir ?? '')}`,
            request: restoreDraft.worktree,
          }
        : null,
    );
  }

  useLayoutEffect(() => {
    refs.launchChoice = { branch: chosen, planMode };
    refs.applyLaunchChoice = (choice) => {
      refs.launchChoice = choice;
      setChosen(choice.branch);
      setPlanMode(choice.planMode);
    };
  }, [chosen, planMode, refs]);

  useEffect(() => {
    if (!open || !executorId || !directory) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void api
        .detectWorktreeRepo(executorId, directory)
        .catch(() => null)
        .then((repo) => {
          if (!live) return;
          setFound({ place, repo });
          // The list kept from an earlier visit does not know about a switch since then.
          setListed((prev) =>
            repo && prev?.place === place && prev.state.status === 'ready'
              ? {
                  ...prev,
                  state: {
                    status: 'ready',
                    value: { ...prev.state.value, current: repo.currentBranch },
                  },
                }
              : prev,
          );
        });
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, executorId, directory, place]);

  const supported = supportsWorktreeLaunch(
    resolvedModel?.item,
    resolvedModel?.harness.wireModelId,
  );
  const folderRepo = directory && found?.place === place ? found.repo : null;
  const repo = supported ? folderRepo : null;
  const worktree =
    supported && directory && chosen?.place === place ? chosen.request : null;
  const repoRoot = folderRepo?.repoRoot ?? worktree?.baseRepo ?? null;
  const branches =
    listed && listed.place === place && listed.repoRoot === repoRoot ? listed.state : IDLE_BRANCHES;

  const folderBranch = (branches.value ? branches.value.current : folderRepo?.currentBranch) ?? '';
  const sync = useBranchSync({
    accountScope,
    deviceId: executorId,
    // Also for a model without this choice: its task starts in the same folder.
    baseRepo: open ? (worktree?.baseRepo ?? repoRoot) : null,
    branch: worktree?.sourceBranch ?? folderBranch,
    online,
  });
  // The folder may have moved on to another branch since it was last looked at.
  const canPull = sync.canPull && (worktree !== null || folderChecked);

  const loadBranches = useCallback(() => {
    if (!repoRoot) return;
    const turn = ++listTurn.current;
    setFolderChecked(false);
    setListed((prev) =>
      prev?.place === place && prev.repoRoot === repoRoot && prev.state.status === 'ready'
        ? prev
        : { place, repoRoot, state: { status: 'loading', value: null } },
    );
    const settle = (state: BranchListState) =>
      setListed((prev) => {
        if (prev?.place !== place || prev.repoRoot !== repoRoot) return prev;
        if (state.status === 'error' && prev.state.status === 'ready') return prev;
        return { place, repoRoot, state };
      });
    api.listWorktreeBranches(executorId, repoRoot).then(
      (value) => {
        if (turn !== listTurn.current) return;
        setFolderChecked(true);
        settle({ status: 'ready', value });
      },
      () => {
        if (turn === listTurn.current) settle({ status: 'error', value: null });
      },
    );
  }, [executorId, place, repoRoot]);

  const selectBranch = useCallback(
    (branch: string | null) => {
      setChosen(
        branch && repoRoot
          ? { place, request: { baseRepo: repoRoot, sourceBranch: branch } }
          : null,
      );
    },
    [place, repoRoot],
  );

  const reset = useCallback(() => {
    setChosen(null);
    setPlanMode(false);
  }, []);

  const planSupported = runnerSupportsPlanMode(runnerMeta, resolvedModel);
  const fields: ThreadLaunchFields = {
    ...(worktree ? { worktree } : {}),
    ...(planSupported && planMode ? { planMode: true } : {}),
  };

  return {
    repo,
    worktree,
    folderBranch,
    sync: { ...sync, canPull },
    busy: sync.pulling || sync.unsettled,
    branches,
    loadBranches,
    selectBranch,
    planSupported,
    planMode: planSupported && planMode,
    setPlanMode,
    fields,
    reset,
  };
}
