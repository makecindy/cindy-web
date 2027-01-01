const FETCH_MS = 3_500;
const WAIT_MS = 1_500;

const DISTANCE: Readonly<Record<string, readonly [ahead: number, behind: number]>> = {
  main: [0, 1],
  nara: [0, 3],
  'feat/voice-dictation': [2, 0],
  'cindy/ws-reconnect': [2, 5],
};

const CHANGES = [
  'apps/web/src/components/Sidebar.tsx',
  'apps/web/src/components/SidebarGroup.tsx',
  'docs/old-sidebar.md',
];

interface DemoStash {
  id: string;
  branch: string;
  files: string[];
}

interface DemoFolder {
  current: string;
  files: string[];
  stashes: DemoStash[];
  last: { id: string; from: string; stash: DemoStash | null } | null;
}

function refuse(message: string): Error {
  return Object.assign(new Error(`[IPC_ERROR] ${message}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });
}

const sleep = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

export function createDemoBranches() {
  const pulled = new Set<string>();
  const operations = new Map<string, Promise<unknown>>();
  const folders = new Map<string, DemoFolder>();

  const folderOf = (baseRepo: unknown): DemoFolder => {
    const repo = String(baseRepo ?? '');
    let folder = folders.get(repo);
    if (!folder) {
      const busy = repo === '/workspace/cindy';
      folder = { current: busy ? 'nara' : 'main', files: busy ? CHANGES : [], stashes: [], last: null };
      folders.set(repo, folder);
    }
    return folder;
  };

  const followOperation = async (id: string, start?: () => Promise<unknown>) => {
    if (start && !operations.has(id)) operations.set(id, start());
    return (await Promise.race([operations.get(id), sleep(WAIT_MS)])) ?? { pending: true, operationId: id };
  };

  const syncStatus = ({ baseRepo, branch: raw }: Record<string, unknown>) => {
    const branch = String(raw ?? '');
    const status = { branch, remoteOnly: false, ahead: 0, behind: 0, dirtyFiles: 0 };
    if (branch.startsWith('origin/')) return { ...status, blocked: 'not-local' };
    if (branch === 'cindy/nara-ui-polish') return { ...status, blocked: 'no-remote' };
    const [ahead, behind] = DISTANCE[branch] ?? [0, 0];
    const folder = folderOf(baseRepo);
    const own = branch === folder.current;
    return {
      ...status,
      remote: 'origin',
      remoteBranch: branch,
      ahead,
      behind: pulled.has(`${baseRepo}\n${branch}`) ? 0 : behind,
      ...(own ? { checkoutPath: baseRepo, dirtyFiles: folder.files.length } : {}),
      ...(ahead && behind ? { blocked: 'diverged' } : {}),
    };
  };

  const pull = async (request: Record<string, unknown>) => {
    await sleep(FETCH_MS);
    if (request.branch === 'release/0.19') throw refuse('[INTERNAL] branch-sync:auth');
    const before = syncStatus(request);
    if (request.branch === 'fix/safari-composer-focus') {
      return { status: { ...before, blocked: 'missing-remote' }, updated: 0 };
    }
    pulled.add(`${request.baseRepo}\n${request.branch}`);
    return { status: syncStatus(request), updated: before.behind, syncedMode: 'ff-only' };
  };

  const checkoutStatus = (folder: DemoFolder, branch?: unknown) => ({
    current: folder.current,
    head: '4f2c1d9e',
    files: folder.files,
    fileDetails: {
      [CHANGES[0]!]: { added: 24, removed: 7 },
      [CHANGES[1]!]: { kind: 'new' },
      [CHANGES[2]!]: { kind: 'deleted' },
    },
    fingerprint: `${folder.current}:${folder.files.length}`,
    sessions:
      folder.files === CHANGES ? [{ id: 's1', name: 'Settings structure review', running: false }] : [],
    occupied: ['cindy/nara-ui-polish'],
    carryAllowed: branch !== 'cindy/ws-reconnect',
    stashes: folder.stashes.filter((stash) => stash.branch === folder.current),
    ...(branch === 'cindy/nara-ui-polish' ? { blocked: 'occupied' } : {}),
    ...(branch === 'fix/safari-composer-focus' ? { blocked: 'busy' } : {}),
  });

  const change = async (folder: DemoFolder, request: Record<string, unknown>) => {
    await sleep(FETCH_MS);
    if (request.action === 'switch') {
      if (request.branch === 'release/0.19') throw refuse('[INTERNAL] checkout:timeout');
      const { current: from, files } = folder;
      const stash =
        request.strategy === 'stash' && files.length
          ? { id: crypto.randomUUID(), branch: from, files }
          : null;
      if (stash) folder.stashes = [...folder.stashes, stash];
      folder.current = String(request.branch);
      if (stash) folder.files = [];
      folder.last = { id: crypto.randomUUID(), from, stash };
      const { sessions } = checkoutStatus({ ...folder, files });
      return {
        status: checkoutStatus(folder),
        receipt: {
          id: folder.last.id,
          from,
          to: folder.current,
          strategy: request.strategy,
          hadChanges: files.length > 0,
          sessions,
        },
      };
    }
    const stashId = request.action === 'undo' ? folder.last?.stash?.id : request.stashId;
    const stash = folder.stashes.find(({ id }) => id === stashId);
    if (request.action === 'undo') {
      if (folder.last?.id !== request.receiptId) throw refuse('[INVALID_PARAMS] checkout:changed');
      folder.current = folder.last!.from;
      folder.last = null;
    }
    if (stash) {
      folder.files = stash.files;
      folder.stashes = folder.stashes.filter((item) => item !== stash);
    }
    return { status: checkoutStatus(folder), undoApplied: request.action === 'undo' };
  };

  return {
    current: (baseRepo: unknown) => folderOf(baseRepo).current,
    async checkout(request: Record<string, unknown>): Promise<unknown> {
      const folder = folderOf(request.baseRepo);
      const id = String(request.operationId ?? '');
      if (request.action === 'status') {
        await sleep(400);
        return { status: checkoutStatus(folder, request.branch) };
      }
      if (request.action !== 'result') return followOperation(id, () => change(folder, request));
      if (!operations.has(id)) throw refuse('[NOT_FOUND] checkout:changed');
      return followOperation(id);
    },
    syncStatus,
    async sync(request: Record<string, unknown>): Promise<unknown> {
      const id = String(request.operationId ?? '');
      if (!id) return followOperation(crypto.randomUUID(), () => pull(request));
      if (!operations.has(id)) throw refuse('[INTERNAL] branch-sync:changed');
      return followOperation(id);
    },
  };
}
