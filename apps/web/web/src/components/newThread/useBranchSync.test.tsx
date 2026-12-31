// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBranchSyncReply, parseBranchSyncStatus } from '../../branchSync';
import { I18nProvider } from '../../i18n';
import { HOST_ENDPOINTS } from '../../net/endpoints';
import { BranchSyncRow } from './BranchSyncRow';
import { useBranchSync } from './useBranchSync';
import { useThreadLaunchOptions, type ThreadLaunchOptions } from './useThreadLaunchOptions';

const mocks = vi.hoisted(() => ({ read: vi.fn(), pull: vi.fn(), detect: vi.fn(), list: vi.fn(), folder: vi.fn(), change: vi.fn() }));
vi.mock('../../api', () => ({
  api: {
    readBranchSync: mocks.read,
    pullBranch: mocks.pull,
    detectWorktreeRepo: mocks.detect,
    listWorktreeBranches: mocks.list,
    readFolderCheckout: mocks.folder,
    changeFolderCheckout: mocks.change,
  },
}));

const status = (over: Record<string, unknown> = {}) =>
  parseBranchSyncStatus({
    branch: 'main',
    remote: 'origin',
    remoteBranch: 'main',
    remoteOnly: false,
    ahead: 0,
    behind: 3,
    dirtyFiles: 0,
    ...over,
  });
const done = (updated: number, over: Record<string, unknown> = {}) =>
  parseBranchSyncReply({ status: { ...status({ behind: 0 }), ...over }, updated });
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () => Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT' });

type Place = Parameters<typeof useBranchSync>[0];

function Probe(place: Place) {
  return <BranchSyncRow sync={useBranchSync(place)} />;
}

let launch: ThreadLaunchOptions;
function LaunchProbe(over: Partial<Parameters<typeof useThreadLaunchOptions>[0]>) {
  launch = useThreadLaunchOptions({
    open: true,
    accountScope: 'acct',
    executorId: 'mac',
    online: true,
    workingDir: '/work',
    resolvedModel: { item: { kind: 'model' }, harness: { id: 'cc', wireModelId: 'm' } } as never,
    runnerMeta: null,
    restoreDraft: null,
    refs: LAUNCH_REFS,
    ...over,
  });
  return null;
}
const LAUNCH_REFS = {} as Parameters<typeof useThreadLaunchOptions>[0]['refs'];

describe('useBranchSync', () => {
  let container: HTMLElement;
  let root: Root;
  let place: Place;
  let repo = 0;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.useFakeTimers();
    mocks.read.mockReset().mockResolvedValue(status());
    mocks.pull.mockReset();
    place = {
      accountScope: 'acct',
      deviceId: 'mac',
      baseRepo: `/repo-${(repo += 1)}`,
      branch: 'main',
      online: true,
    };
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const show = (over: Partial<Place> = {}) => {
    place = { ...place, ...over };
    return act(async () =>
      root.render(
        <I18nProvider>
          <Probe {...place} />
        </I18nProvider>,
      ),
    );
  };
  const button = () => container.querySelector('button');
  const press = () => act(async () => button()!.click());
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const text = () => container.textContent ?? '';

  it('starts one pull and asks for its result by id until it is over', async () => {
    let finish!: (reply: unknown) => void;
    mocks.pull
      .mockResolvedValueOnce({ pending: true, operationId: 'op-1' })
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await show();
    expect(text()).toContain('3 commits behind origin/main');
    await press();
    expect(text()).toContain('Pulling');
    expect(button()!.disabled).toBe(true);
    await act(async () => finish(done(3)));
    expect(text()).toContain('Pulled 3 new commits');
    expect(mocks.pull.mock.calls.map((call) => call[3])).toEqual([undefined, 'op-1']);
  });

  it('never repeats a pull whose first answer was lost', async () => {
    mocks.pull.mockRejectedValue(lost());
    await show();
    await press();
    await wait(60_000);
    expect(mocks.pull).toHaveBeenCalledTimes(1);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(text()).toContain('No answer from the computer');
  });

  it('asks for the same pull again after a lost result, also once the computer is back', async () => {
    mocks.pull.mockResolvedValueOnce({ pending: true, operationId: 'op-1' }).mockRejectedValue(lost());
    await show();
    await press();
    await wait(60_000);
    expect(text()).toContain('No answer from the computer');
    expect(button()!.disabled).toBe(true);
    await show({ online: false });
    await wait(5_000);
    expect(text()).not.toContain('Pulling');
    mocks.pull.mockResolvedValue(done(3));
    await show({ online: true });
    expect(text()).toContain('Pulled 3 new commits');
    expect(mocks.pull.mock.calls.filter((call) => !call[3])).toHaveLength(1);
    expect(new Set(mocks.pull.mock.calls.slice(1).map((call) => call[3]))).toEqual(new Set(['op-1']));
  });

  it('keeps a result with the branch it belongs to and picks the pull up again there', async () => {
    let accept!: (reply: unknown) => void;
    mocks.pull.mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
    await show();
    await press();
    mocks.read.mockResolvedValue(status({ branch: 'other', behind: 1 }));
    await show({ branch: 'other' });
    await act(async () => accept({ pending: true, operationId: 'op-1' }));
    expect(text()).toContain('1 commit behind');
    expect(button()!.disabled).toBe(false);
    expect(mocks.pull).toHaveBeenCalledTimes(1);
    mocks.pull.mockResolvedValue(done(3));
    await show({ branch: 'main' });
    expect(text()).toContain('Pulled 3 new commits');
    expect(mocks.pull.mock.calls.map((call) => call[3])).toEqual([undefined, 'op-1']);
  });

  it('is not left pulling when the pull ended while another branch was chosen', async () => {
    let finish!: (reply: unknown) => void;
    mocks.pull.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await show();
    await press();
    mocks.read.mockReturnValueOnce(new Promise(() => undefined));
    await show({ branch: 'other' });
    await act(async () => finish(done(3)));
    mocks.read.mockResolvedValue(status({ behind: 0 }));
    await show({ branch: 'main' });
    expect(text()).not.toContain('Pulling');
    expect(button()!.disabled).toBe(false);
  });

  it('does not follow the pull of another account', async () => {
    mocks.pull.mockReturnValueOnce(new Promise(() => undefined));
    await show();
    await press();
    await show({ accountScope: 'other' });
    expect(text()).toContain('3 commits behind');
    expect(mocks.pull).toHaveBeenCalledTimes(1);
  });

  it('says why the computer refused a pull and lets it be tried again', async () => {
    mocks.pull.mockRejectedValue(refusal('[INTERNAL] branch-sync:auth'));
    await show();
    await press();
    expect(text()).toContain('Git authentication failed');
    expect(button()!.disabled).toBe(false);
  });

  it('shows what keeps the computer from pulling', async () => {
    mocks.read.mockResolvedValue(status({ blocked: 'conflict', dirtyFiles: 2 }));
    await show();
    expect(text()).toContain('2 uncommitted files');
    expect(text()).toContain('Commit or stash first');
    expect(button()!.disabled).toBe(true);
  });

  it('keeps why a pull brought nothing, and drops a result that is no longer true', async () => {
    mocks.pull.mockResolvedValueOnce(done(0, { blocked: 'missing-remote' }));
    await show();
    await press();
    await show({ online: false });
    await show({ online: true });
    expect(text()).toContain('main does not exist on origin');
    mocks.read.mockResolvedValue(status({ behind: 0 }));
    mocks.pull.mockResolvedValueOnce(done(0));
    await press();
    expect(text()).toContain('up to date');
    mocks.read.mockResolvedValue(status({ behind: 4 }));
    await show({ online: false });
    await show({ online: true });
    expect(text()).toContain('4 commits behind');
  });

  it('offers no pull of a branch the computer could not compare', async () => {
    mocks.read.mockRejectedValue(refusal('[REMOTE_WORKDIR_NOT_FOUND] gone'));
    await show();
    expect(text()).not.toBe('');
    expect(button()).toBeNull();
  });

  it('stays away on a computer or branch it does not apply to', async () => {
    mocks.read.mockRejectedValueOnce(
      Object.assign(new Error('[CHANNEL_NOT_ALLOWED] worktree:branch-sync-status'), {
        code: 'CHANNEL_NOT_ALLOWED',
        deviceAnswered: true,
      }),
    );
    await show();
    expect(text()).toBe('');
    mocks.read.mockResolvedValue(status({ blocked: 'not-local' }));
    await show({ branch: 'feature' });
    expect(text()).toBe('');
  });

  it('cannot pull while the computer is offline', async () => {
    await show();
    await show({ online: false });
    expect(button()!.disabled).toBe(true);
    expect(text()).toContain('offline');
  });

  it('gives up on a result it cannot read, which would never change', async () => {
    mocks.pull.mockResolvedValueOnce({ pending: true, operationId: 'op-1' });
    mocks.pull.mockImplementation(async () => parseBranchSyncReply({ status: 'new' }));
    await show();
    await press();
    await wait(20_000);
    expect(mocks.pull).toHaveBeenCalledTimes(2);
    expect(button()!.disabled).toBe(false);
    expect(text()).not.toContain('Pulling');
  });

  it('pulls the folder only after its latest list of branches arrived', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/listed-${repo}`, currentBranch: 'main' });
    const answers: Array<(value: unknown) => void> = [];
    mocks.list.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const listed = { branches: ['main'], current: 'main', defaultBranch: 'main' };
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.loadBranches());
    await act(async () => launch.loadBranches());
    await act(async () => answers[0]!(listed));
    expect(launch.sync.canPull).toBe(false);
    await act(async () => answers[1]!(listed));
    expect(launch.sync.canPull).toBe(true);
  });

  it('holds the task back until an accepted pull is known to be over', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/held-${repo}`, currentBranch: 'main' });
    mocks.pull.mockResolvedValueOnce({ pending: true, operationId: 'op-1' }).mockRejectedValue(lost());
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.sync.pull());
    await act(async () => root.render(<LaunchProbe online={false} />));
    await wait(5_000);
    expect(launch.sync.pulling).toBe(false);
    expect(launch.busy).toBeTruthy();
    mocks.pull.mockResolvedValue(done(3));
    await act(async () => root.render(<LaunchProbe />));
    expect(launch.busy).toBeFalsy();
  });

  it('compares the branch the folder is on when the user comes back to it', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/back-${repo}`, currentBranch: 'main' });
    mocks.list.mockResolvedValue({ branches: ['main'], current: 'main', defaultBranch: 'main' });
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.loadBranches());
    await act(async () => root.render(<LaunchProbe workingDir="/elsewhere" />));
    mocks.detect.mockResolvedValue({ repoRoot: `/back-${repo}`, currentBranch: 'dev' });
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    expect(launch.folderBranch).toBe('dev');
    expect(mocks.read).toHaveBeenLastCalledWith('mac', `/back-${repo}`, 'dev');
  });

  it('trusts what the folder is on now over answers that were asked for earlier', async () => {
    const found = { repoRoot: `/late-${repo}`, currentBranch: 'main', canSwitch: true };
    mocks.detect.mockResolvedValue(found);
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => root.render(<LaunchProbe open={false} />));
    let detected!: (value: unknown) => void;
    let listed!: (value: unknown) => void;
    mocks.detect.mockReturnValue(new Promise((resolve) => (detected = resolve)));
    mocks.list.mockReturnValue(new Promise((resolve) => (listed = resolve)));
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    mocks.folder.mockResolvedValue({ current: 'dev', detached: false, files: [], stashes: [] });
    await act(async () => {
      launch.loadBranches();
      launch.checkout!.refresh();
    });
    expect(launch.folderBranch).toBe('dev');
    await act(async () => detected(found));
    await act(async () => listed({ branches: ['main'], current: 'main', defaultBranch: 'main' }));
    expect(launch.folderBranch).toBe('dev');
  });

  it('does not take a late answer about another folder for this one', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/first-${repo}`, currentBranch: 'main' });
    let listed!: (value: unknown) => void;
    mocks.list.mockReturnValue(new Promise((resolve) => (listed = resolve)));
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.loadBranches());
    let detected!: (value: unknown) => void;
    mocks.detect.mockReturnValue(new Promise((resolve) => (detected = resolve)));
    await act(async () => root.render(<LaunchProbe workingDir="/second" />));
    await wait(200);
    await act(async () => listed({ branches: ['main'], current: 'main', defaultBranch: 'main' }));
    await act(async () => detected({ repoRoot: `/second-${repo}`, currentBranch: 'dev' }));
    expect(launch.folderBranch).toBe('dev');
    expect(launch.sync.canPull).toBe(false);
  });

  it('holds the task back for a model without a choice of branch as well', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/folder-${repo}`, currentBranch: 'main' });
    mocks.pull.mockReturnValueOnce(new Promise(() => undefined));
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.sync.pull());
    expect(launch.busy).toBe('branchSync.fetching');
    const plugin = { item: { kind: 'plugin' }, harness: { id: 'cc', wireModelId: 'm' } } as never;
    await act(async () => root.render(<LaunchProbe resolvedModel={plugin} />));
    expect(launch.repo).toBeNull();
    expect(launch.busy).toBe('branchSync.fetching');
    await act(async () => root.render(<LaunchProbe workingDir="/elsewhere" />));
    mocks.detect.mockResolvedValue({ repoRoot: '/elsewhere', currentBranch: 'main' });
    await wait(200);
    expect(launch.busy).toBeNull();
    mocks.detect.mockReturnValue(new Promise(() => undefined));
    await act(async () => root.render(<LaunchProbe />));
    expect(launch.busy).toBe('branchSync.fetching');
    mocks.detect.mockRejectedValue(lost());
    await act(async () => root.render(<LaunchProbe workingDir="/elsewhere" />));
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    expect(launch.busy).toBe('branchSync.fetching');
  });

  it('lets a worktree be used when the answer to a switch stays away', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: `/silent-${repo}`, currentBranch: 'main', canSwitch: true });
    mocks.folder.mockResolvedValue({ current: 'main', detached: false, files: [], stashes: [] });
    mocks.change.mockRejectedValue(lost());
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.checkout!.pick('dev'));
    expect(launch.checkout!.holdsChoice).toBe(true);
    await wait(20_000);
    expect(launch.checkout!.holdsChoice).toBe(false);
    expect(launch.checkout!.ready).toBe(false);
    expect(launch.busy).toBe('checkout.working');
    await act(async () => launch.selectBranch('main'));
    expect(launch.busy).toBeNull();
    const done = { current: 'dev', detached: false, files: [], stashes: [] };
    mocks.change.mockResolvedValue({ pending: false, status: done, receipt: { id: 'r', to: 'dev' } });
    await wait(3_000);
    expect(launch.folderBranch).toBe('dev');
    expect(launch.worktree?.sourceBranch).toBe('main');
  });

  it('keeps a worktree chosen while it was unknown how a switch went', async () => {
    mocks.detect.mockResolvedValue({
      repoRoot: `/kept-${repo}`,
      currentBranch: 'main',
      canSwitch: true,
    });
    mocks.folder.mockResolvedValue({ current: 'main', detached: false, files: [], stashes: [] });
    mocks.change.mockRejectedValue(lost());
    await act(async () => root.render(<LaunchProbe />));
    await wait(200);
    await act(async () => launch.checkout!.pick('dev'));
    await act(async () => root.render(<LaunchProbe online={false} />));
    await wait(5_000);
    expect(launch.busy).toBe('checkout.unconfirmed');
    await act(async () => launch.selectBranch('main'));
    expect(launch.busy).toBeNull();
    const done = { current: 'dev', detached: false, files: [], stashes: [] };
    mocks.change.mockResolvedValue({ pending: false, status: done, receipt: { id: 'r', to: 'dev' } });
    await act(async () => root.render(<LaunchProbe />));
    expect(launch.folderBranch).toBe('dev');
    expect(launch.worktree?.sourceBranch).toBe('main');
    mocks.folder.mockResolvedValue(done);
    mocks.change.mockResolvedValue({
      pending: false,
      status: { ...done, current: 'next' },
      receipt: { id: 'r2', to: 'next' },
    });
    await act(async () => launch.checkout!.pick('next'));
    expect(launch.worktree).toBeNull();
  });

  it('pulls where the new worktree is really made from', async () => {
    mocks.detect.mockResolvedValue({ repoRoot: '/work/nested', currentBranch: 'main' });
    mocks.pull.mockReturnValueOnce(new Promise(() => undefined));
    const worktree = { baseRepo: `/outer-${repo}`, sourceBranch: 'dev' };
    const draft = { nonce: 1, executorId: 'mac', workingDir: '/work', worktree } as never;
    await act(async () => root.render(<LaunchProbe restoreDraft={draft} />));
    await wait(200);
    await act(async () => launch.sync.pull());
    expect(mocks.pull).toHaveBeenCalledWith('mac', `/outer-${repo}`, 'dev', undefined);
  });

  it('asks the computer to keep the result, and is never sent again by itself', () => {
    const { payload, retryOnFailover } = HOST_ENDPOINTS.pullBranch;
    expect(payload!('/repo', 'main')).toEqual([
      { baseRepo: '/repo', branch: 'main', waitForResult: true },
    ]);
    expect(payload!('/repo', 'main', 'op-1')).toEqual([
      { baseRepo: '/repo', branch: 'main', waitForResult: true, operationId: 'op-1' },
    ]);
    expect(retryOnFailover).toBeUndefined();
  });

  it('refuses an answer it cannot read instead of calling the branch up to date', () => {
    expect(() => parseBranchSyncReply({})).toThrow();
    expect(() => parseBranchSyncReply({ pending: true })).toThrow();
    expect(() => parseBranchSyncReply({ status: status() })).toThrow();
    expect(status({ blocked: 'something-new' }).blocked).toBe('unknown');
  });
});
