const FETCH_MS = 3_500;
const WAIT_MS = 1_500;

const DISTANCE: Readonly<Record<string, readonly [ahead: number, behind: number]>> = {
  main: [0, 1],
  nara: [0, 3],
  'feat/voice-dictation': [2, 0],
  'cindy/ws-reconnect': [2, 5],
};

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

  const syncStatus = ({ baseRepo, branch: raw }: Record<string, unknown>) => {
    const branch = String(raw ?? '');
    const status = { branch, remoteOnly: false, ahead: 0, behind: 0, dirtyFiles: 0 };
    if (branch.startsWith('origin/')) return { ...status, blocked: 'not-local' };
    if (branch === 'cindy/nara-ui-polish') return { ...status, blocked: 'no-remote' };
    const [ahead, behind] = DISTANCE[branch] ?? [0, 0];
    const own = branch === (baseRepo === '/workspace/cindy' ? 'nara' : 'main');
    return {
      ...status,
      remote: 'origin',
      remoteBranch: branch,
      ahead,
      behind: pulled.has(`${baseRepo}\n${branch}`) ? 0 : behind,
      ...(own ? { checkoutPath: baseRepo, dirtyFiles: 2 } : {}),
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

  return {
    syncStatus,
    async sync(request: Record<string, unknown>): Promise<unknown> {
      let operationId = String(request.operationId ?? '');
      if (!operationId) {
        operationId = crypto.randomUUID();
        operations.set(operationId, pull(request));
      }
      const operation = operations.get(operationId);
      if (!operation) throw refuse('[INTERNAL] branch-sync:changed');
      return (await Promise.race([operation, sleep(WAIT_MS)])) ?? { pending: true, operationId };
    },
  };
}
