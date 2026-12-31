// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCheckoutReply, parseCheckoutStatus } from '../../folderCheckout';
import { I18nProvider } from '../../i18n';
import { HOST_ENDPOINTS } from '../../net/endpoints';
import { FolderCheckoutRow } from './FolderCheckoutRow';
import { useBranchSync } from './useBranchSync';
import { SwitchBranchDialog } from './SwitchBranchDialog';
import { useFolderCheckout, type FolderCheckout } from './useFolderCheckout';

const mocks = vi.hoisted(() => ({ read: vi.fn(), change: vi.fn(), pull: vi.fn(), sync: vi.fn() }));
vi.mock('../../api', () => ({
  api: {
    readFolderCheckout: mocks.read,
    changeFolderCheckout: mocks.change,
    pullBranch: mocks.pull,
    readBranchSync: mocks.sync,
  },
}));

const raw = (over: Record<string, unknown> = {}) => ({
  current: 'main',
  head: 'abc',
  files: [],
  fingerprint: 'f1',
  sessions: [],
  occupied: [],
  carryAllowed: true,
  stashes: [],
  ...over,
});
const status = (over: Record<string, unknown> = {}) => parseCheckoutStatus(raw(over));
const reply = (over: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  parseCheckoutReply({ status: raw(over), ...more });
const switched = (over: Record<string, unknown> = {}) =>
  reply(
    { current: 'dev' },
    {
      receipt: { id: 'r1', from: 'main', to: 'dev', strategy: 'carry', hadChanges: false, sessions: [], ...over },
    },
  );
const PENDING = { pending: true };
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () => Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT' });

type Place = Parameters<typeof useFolderCheckout>[0];
let checkout: FolderCheckout;

function Probe(place: Place) {
  checkout = useFolderCheckout(place);
  return (
    <>
      <FolderCheckoutRow checkout={checkout} />
      {checkout.dialog && (
        <SwitchBranchDialog checkout={checkout} {...checkout.dialog} onUseWorktree={vi.fn()} />
      )}
    </>
  );
}

describe('useFolderCheckout', () => {
  let container: HTMLElement;
  let root: Root;
  let place: Place;
  let repo = 0;
  const onDone = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.useFakeTimers();
    mocks.read.mockReset().mockResolvedValue(status());
    mocks.change.mockReset();
    onDone.mockReset();
    place = {
      accountScope: 'acct',
      deviceId: 'mac',
      baseRepo: `/repo-${(repo += 1)}`,
      online: true,
      onDone,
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
  const run = (step: () => void) => act(async () => step());
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const text = () => document.body.textContent ?? '';
  /** The operations sent to the computer, without the questions for a result. */
  const sent = () => mocks.change.mock.calls.filter((call) => call[3]).map((call) => call[3]);
  const ids = () => new Set(mocks.change.mock.calls.map((call) => call[2]));

  it('switches a clean folder once and follows it by id until it is over', async () => {
    mocks.change.mockResolvedValueOnce(PENDING).mockResolvedValueOnce(switched());
    await show();
    await run(() => checkout.pick('dev'));
    expect(sent()).toEqual([
      { action: 'switch', branch: 'dev', expected: 'main', fingerprint: 'f1', strategy: 'carry' },
    ]);
    expect(ids().size).toBe(1);
    expect([...ids()][0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(text()).toContain('Switched to dev');
    expect(checkout.busy).toBe(false);
    expect(onDone).toHaveBeenCalledWith('switch');
  });

  it('asks about uncommitted changes before it touches the folder', async () => {
    mocks.read.mockResolvedValue(status({ files: ['a.ts', 'b.ts'], carryAllowed: false }));
    await show();
    await run(() => checkout.pick('dev'));
    expect(mocks.change).not.toHaveBeenCalled();
    expect(text()).toContain('main has uncommitted changes in 2 files');
    const radio = (value: string) =>
      document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
    expect(radio('carry').disabled).toBe(true);
    expect(radio('stash').checked).toBe(true);

    mocks.change.mockResolvedValue(switched({ strategy: 'stash', hadChanges: true }));
    await run(() => document.querySelector<HTMLButtonElement>('.nara-btn-primary')!.click());
    expect(sent()).toMatchObject([{ action: 'switch', strategy: 'stash' }]);
    expect(text()).toContain('Switched to dev · Changes saved for later');
    expect(checkout.dialog).toBeNull();
  });

  it('never sends a switch again whose answer was lost', async () => {
    mocks.change.mockRejectedValue(lost());
    await show();
    await run(() => checkout.pick('dev'));
    await wait(20_000);
    expect(checkout.busy).toBe(true);
    expect(text()).toContain('No answer from the computer');
    await run(() => checkout.pick('other'));

    await show({ online: false });
    await wait(5_000);
    expect(checkout.busy).toBe(false);
    expect(checkout.unsettled).toBe(true);
    mocks.change.mockResolvedValue(switched());
    await show({ online: true });
    expect(text()).toContain('Switched to dev');
    expect(sent()).toHaveLength(1);
    expect(ids().size).toBe(1);
  });

  it('lets the dialog be closed while an answer is missing, and still follows the switch', async () => {
    mocks.read.mockResolvedValue(status({ files: ['a.ts'] }));
    mocks.change.mockRejectedValue(lost());
    await show();
    await run(() => checkout.pick('dev'));
    await run(() => checkout.confirm('stash'));
    await wait(20_000);
    await run(() => document.querySelector<HTMLButtonElement>('[data-modal-close]')!.click());
    expect(checkout.dialog).toBeNull();
    expect(checkout.busy).toBe(true);
    expect(text()).toContain('No answer from the computer');
    mocks.change.mockResolvedValue(switched());
    await wait(3_000);
    expect(text()).toContain('Switched to dev');
    expect(sent()).toHaveLength(1);
  });

  it('offers the worktree in the dialog when the answer stays away', async () => {
    mocks.read.mockResolvedValue(status({ files: ['a.ts'] }));
    mocks.change.mockRejectedValue(lost());
    await show();
    await run(() => checkout.pick('dev'));
    await run(() => checkout.confirm('stash'));
    const confirm = () => document.querySelector<HTMLButtonElement>('.nara-btn-primary')!;
    expect(document.querySelector('fieldset')!.disabled).toBe(true);
    await wait(20_000);
    expect(confirm().disabled).toBe(true);
    await run(() => document.querySelector<HTMLInputElement>('input[value="worktree"]')!.click());
    expect(confirm().disabled).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it('says to check the folder when the computer no longer knows the switch', async () => {
    mocks.change
      .mockRejectedValueOnce(lost())
      .mockRejectedValue(refusal('[NOT_FOUND] checkout:changed'));
    await show();
    await run(() => checkout.pick('dev'));
    await wait(3_000);
    expect(checkout.busy).toBe(false);
    expect(text()).toContain('Check the current branch and saved changes');
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(sent()).toHaveLength(1);
  });

  it('keeps a result with the folder and account it belongs to', async () => {
    let finish!: (value: unknown) => void;
    mocks.change.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await show();
    await run(() => checkout.pick('dev'));
    const first = place.baseRepo;
    await show({ baseRepo: `${first}-other` });
    expect(checkout.busy).toBe(false);
    await run(() => finish(switched()));
    expect(text()).toBe('');
    expect(onDone).not.toHaveBeenCalled();
    await show({ baseRepo: first, accountScope: 'other' });
    expect(text()).toBe('');
    await show({ accountScope: 'acct' });
    expect(text()).toContain('Switched to dev');
  });

  it('does not switch a folder the user left while it was compared', async () => {
    let compared!: (value: unknown) => void;
    mocks.read.mockReturnValueOnce(new Promise((resolve) => (compared = resolve)));
    await show();
    await run(() => checkout.pick('dev'));
    const { baseRepo } = place;
    await show({ baseRepo: '/elsewhere' });
    await show({ baseRepo });
    await run(() => compared(status()));
    expect(checkout.busy).toBe(false);
    expect(mocks.change).not.toHaveBeenCalled();
  });

  it.each([
    ['busy', {}, 'A session is running here'],
    ['occupied', {}, 'dev is already open in another worktree'],
    ['conflict', { ignoredCollision: { branch: 'dev', paths: ['.env'] } }, 'including .env'],
    ['something-new', {}, 'Could not finish the operation'],
  ])('says why the folder cannot be switched: %s', async (blocked, over, expected) => {
    mocks.read.mockResolvedValue(status({ blocked, files: ['a.ts'], ...over }));
    await show();
    await run(() => checkout.pick('dev'));
    expect(text()).toContain(expected);
    expect(checkout.dialog).toBeNull();
    expect(mocks.change).not.toHaveBeenCalled();
  });

  it('asks again when changes turned up in between or cannot be brought along', async () => {
    mocks.change.mockResolvedValueOnce(reply({ files: ['new.ts'] }, { blocked: 'changed' }));
    await show();
    await run(() => checkout.pick('dev'));
    expect(checkout.dialog?.status.files).toHaveLength(1);
    expect(checkout.problem).toBeNull();
    mocks.change.mockResolvedValueOnce(
      reply({ files: ['new.ts'], carryAllowed: false }, { blocked: 'conflict' }),
    );
    await run(() => checkout.confirm('carry'));
    expect(document.querySelector('[role=alert]')?.textContent).toContain('cannot be brought along');
    expect(ids().size).toBe(2);
  });

  it('keeps the way back from the last switch when the next one is refused', async () => {
    mocks.change.mockResolvedValueOnce(switched());
    await show();
    await run(() => checkout.pick('dev'));
    mocks.read.mockResolvedValue(status({ current: 'dev' }));
    mocks.change.mockResolvedValueOnce(reply({ current: 'dev' }, { blocked: 'git' }));
    await run(() => checkout.pick('main'));
    expect(checkout.receipt?.id).toBe('r1');
  });

  it('waits for a pull of any branch of the folder', async () => {
    mocks.sync.mockResolvedValue({ branch: 'dev', ahead: 0, behind: 1, dirtyFiles: 0 });
    let pull!: () => void;
    function Pull({ branch }: { branch: string }) {
      pull = useBranchSync({ ...place, branch }).pull;
      return null;
    }
    let answer!: (value: unknown) => void;
    mocks.pull.mockReset().mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => root.render(<Pull branch="dev" />));
    await run(() => pull());
    await show();
    // Nobody follows the pull any more once it is accepted.
    await run(() => answer({ pending: true, operationId: 'op-1' }));
    mocks.pull.mockResolvedValueOnce({ pending: true, operationId: 'op-1' });
    await run(() => checkout.pick('dev'));
    expect(checkout.problem?.key).toBe('branchSync.err.busy');
    expect(mocks.read).not.toHaveBeenCalled();

    mocks.pull.mockResolvedValueOnce({ pending: false, status: {}, updated: 1 });
    mocks.change.mockResolvedValue(switched());
    await run(() => checkout.pick('dev'));
    expect(text()).toContain('Switched to dev');
    expect(mocks.pull.mock.calls.map((call) => call[3])).toEqual([undefined, 'op-1', 'op-1']);
  });

  it('reports a switch that went through only in part, and still offers the way back', async () => {
    mocks.change.mockResolvedValue({ ...switched(), blocked: 'git' });
    await show();
    await run(() => checkout.pick('dev'));
    expect(text()).toContain('Switched to dev');
    expect(text()).toContain('Check the current branch and saved changes');
    expect(container.querySelector('button[aria-label="Undo"]')).not.toBeNull();
  });

  it('undoes a switch, or says that it can no longer be undone', async () => {
    mocks.change.mockResolvedValue(switched());
    await show();
    await run(() => checkout.pick('dev'));
    mocks.change.mockResolvedValue(reply({}, { undoApplied: true }));
    await run(checkout.undo);
    expect(sent()[1]).toEqual({ action: 'undo', receiptId: 'r1' });
    expect(text()).toBe('Branch switch undone');

    mocks.change.mockResolvedValue(switched());
    await run(() => checkout.pick('dev'));
    mocks.change.mockRejectedValue(refusal('[INVALID_PARAMS] checkout:changed'));
    mocks.read.mockResolvedValue(status({ current: 'dev' }));
    await run(checkout.undo);
    expect(text()).toBe('This branch switch can no longer be undone');
  });

  it('restores saved changes, but not over uncommitted ones', async () => {
    const stashes = [{ id: 's1', branch: 'main' }];
    mocks.read.mockResolvedValue(status({ stashes, files: ['a.ts'] }));
    await show();
    await run(checkout.refresh);
    const button = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Restore changes"]');
    expect(button()!.disabled).toBe(true);
    mocks.read.mockResolvedValue(status({ stashes }));
    await run(checkout.refresh);
    mocks.change.mockResolvedValueOnce(reply({}, { blocked: 'changed' }));
    await run(() => button()!.click());
    expect(sent()).toEqual([{ action: 'restore', stashId: 's1', expected: 'main' }]);
    expect(text()).toContain('These saved changes are no longer available');
    expect(button()).toBeNull();
  });

  it('starts nothing while the computer is offline', async () => {
    await show({ online: false });
    await run(() => checkout.pick('dev'));
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('sends an operation once and refuses a status that hides changes', () => {
    const { payload, retryOnFailover } = HOST_ENDPOINTS.changeFolderCheckout;
    expect(payload!('/repo', 'id', { action: 'undo', receiptId: 'r1' })).toEqual([
      { action: 'undo', receiptId: 'r1', baseRepo: '/repo', operationId: 'id' },
    ]);
    expect(payload!('/repo', 'id')).toEqual([
      { action: 'result', baseRepo: '/repo', operationId: 'id' },
    ]);
    expect(retryOnFailover).toBeUndefined();
    expect(() => parseCheckoutStatus({ ...raw(), files: undefined })).toThrow();
  });
});
