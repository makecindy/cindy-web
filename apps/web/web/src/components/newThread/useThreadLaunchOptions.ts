import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { MessageKey } from '../../i18n';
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
import {
  folderKeyOf,
  isFolderUnsettled,
  useFolderCheckout,
  type FolderCheckout,
} from './useFolderCheckout';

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
  /** Switches the folder itself; null where the computer cannot. */
  checkout: FolderCheckout | null;
  /** Why a task would start from the wrong files now, while the folder or branch changes. */
  busy: MessageKey | null;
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
  const folderNow = useRef<{ turn: number; current: string | null } | null>(null);
  // An answer about the folder that was open before says nothing about this one.
  useLayoutEffect(() => {
    listTurn.current += 1;
    folderNow.current = null;
    setFolderChecked(false);
  }, [place]);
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
      const known = folderNow.current;
      void api
        .detectWorktreeRepo(executorId, directory)
        .catch(() => null)
        .then((repo) => {
          if (!live) return;
          // A switch that ended in the meantime knows better.
          const now = folderNow.current;
          const current = now === known ? (repo?.currentBranch ?? null) : now!.current;
          setFound({ place, repo: repo && { ...repo, currentBranch: current } });
          // The list kept from an earlier visit does not know about a switch since then.
          setListed((prev) =>
            repo && prev?.place === place && prev.state.status === 'ready'
              ? {
                  ...prev,
                  state: {
                    status: 'ready',
                    value: { ...prev.state.value, current },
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
  const seenRepos = useRef(new Map<string, WorktreeRepo>()).current;
  const isUnsettled = (repo: WorktreeRepo | null | undefined) =>
    Boolean(repo && isFolderUnsettled(folderKeyOf(accountScope, executorId, repo.repoRoot)));
  const seen = (found?.place === place ? found.repo : null) ?? seenRepos.get(place) ?? null;
  // Until the folder is looked up again, a change that is still running there must hold tasks back.
  const folderRepo =
    directory && ((found?.place === place && found.repo) || isUnsettled(seen)) ? seen : null;
  if (folderRepo) seenRepos.set(place, folderRepo);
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
  const refreshSync = sync.refresh;

  const choseSinceSwitch = useRef(false);
  const checkout = useFolderCheckout({
    accountScope,
    deviceId: executorId,
    baseRepo: open && folderRepo?.canSwitch ? folderRepo.repoRoot : null,
    online,
    onDone: (action) => {
      if (action === 'switch' && !choseSinceSwitch.current) setChosen(null);
      choseSinceSwitch.current = false;
      refreshSync();
    },
  });
  const folderStatus = checkout.status;
  const switchUnsettled = checkout.unsettled;
  useEffect(() => {
    if (!switchUnsettled) choseSinceSwitch.current = false;
  }, [switchUnsettled]);
  useEffect(() => {
    if (!folderStatus) return;
    const current = folderStatus.detached ? null : folderStatus.current;
    // A list that is still on its way may describe the folder before a switch.
    folderNow.current = { turn: listTurn.current, current };
    setFound((prev) =>
      prev?.place === place && prev.repo
        ? { place, repo: { ...prev.repo, currentBranch: current } }
        : prev,
    );
    setListed((prev) =>
      prev?.place === place && prev.state.status === 'ready'
        ? { ...prev, state: { status: 'ready', value: { ...prev.state.value, current } } }
        : prev,
    );
  }, [folderStatus, place]);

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
        const now = folderNow.current;
        const current = now?.turn === turn ? now.current : value.current;
        folderNow.current = { turn, current };
        settle({ status: 'ready', value: { ...value, current } });
      },
      () => {
        if (turn === listTurn.current) settle({ status: 'error', value: null });
      },
    );
  }, [executorId, place, repoRoot]);

  const branchGone = checkout.problem?.key === 'checkout.err.missing';
  useEffect(() => {
    if (branchGone) loadBranches();
  }, [branchGone, loadBranches]);

  const selectBranch = useCallback(
    (branch: string | null) => {
      // A switch without a known result must not undo this choice when it turns out to be done.
      choseSinceSwitch.current = switchUnsettled;
      setChosen(
        branch && repoRoot
          ? { place, request: { baseRepo: repoRoot, sourceBranch: branch } }
          : null,
      );
    },
    [place, repoRoot, switchUnsettled],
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
    sync: { ...sync, canPull: canPull && !checkout.busy },
    checkout: repo?.canSwitch ? { ...checkout, ready: checkout.ready && !sync.pulling } : null,
    busy: sync.pulling
      ? 'branchSync.fetching'
      : checkout.holdsChoice || (checkout.busy && !worktree)
        ? 'checkout.working'
        : checkout.unsettled && !worktree
          ? 'checkout.unconfirmed'
          : sync.unsettled
            ? 'branchSync.unconfirmed'
            : null,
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
