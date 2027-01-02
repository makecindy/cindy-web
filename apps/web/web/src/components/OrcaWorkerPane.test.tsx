// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  workerThread: null as unknown,
  inTurn: false,
  inputProjection: null as unknown,
}));

vi.mock('../useWorkerThreadSession', async () => {
  const { EMPTY_STREAMING } = await import('../streamingReconcile');
  return {
    useWorkerThreadSession: () => ({
      workerThread: session.workerThread,
      messages: [],
      streaming: EMPTY_STREAMING,
      pendingInteractions: [],
      inTurn: session.inTurn,
      inputProjection: session.inputProjection,
      loadingMessages: false,
    }),
  };
});

import type { OrcaTeamWorker } from '@cindy/maker-shared/orca-team';
import { I18nProvider } from '../i18n';
import { buildRosterWorkerThreads, parseNaraOrcaTeamWorkers } from '../orca';
import type { OrcaWorkerIdleFailure } from '../orcaWorkerIdle';
import type { UnifiedThread } from '../types';
import { OrcaWorkerPane } from './OrcaWorkerPane';

const LEAD: UnifiedThread = {
  id: 'dev-1::lead',
  sessionId: 'lead',
  executorId: 'dev-1',
  executorName: 'Studio',
  executorOnline: true,
  title: 'Ship it',
  preview: null,
  workingDir: null,
  projectDir: null,
  projectName: null,
  agentKind: 'claude-code',
  model: 'opus',
  orcaRole: 'lead',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  createdAt: 1_000,
  updatedAt: 2_000,
};

const WORKERS = parseNaraOrcaTeamWorkers(
  ['frontend', 'backend'].map((label) => ({
    id: `w-${label}`,
    sessionId: `s-${label}`,
    role: 'reviewer',
    label,
    session: { title: 'Worker · reviewer' },
  })),
);
const TEAM = buildRosterWorkerThreads(LEAD, WORKERS, () => undefined, []);

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('OrcaWorkerPane', () => {
  it.each([false, true])('names the same reviewer in the header and the archive confirmation (mobile: %s)', async (isMobile) => {
    const onArchiveWorker = vi.fn(async () => undefined);
    const { orcaWorkerIdentity: _roster, ...sessionThread } = TEAM[1]!;
    session.workerThread = sessionThread;
    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <OrcaWorkerPane
            accountScope="acct"
            leadThread={LEAD}
            worker={WORKERS[1]!}
            workerThread={TEAM[1]!}
            teamThreads={TEAM}
            pending="loading"
            threadById={new Map()}
            runners={[]}
            controllerOnline
            isMobile={isMobile}
            covered={false}
            sendMode="enter"
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onBackToLead={vi.fn()}
            onOpenEditWorker={vi.fn()}
            onArchiveWorker={onArchiveWorker}
            onIdleWorker={vi.fn()}
            onAssignTask={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    const header = container.querySelector(isMobile ? '.nara-mobile-topbar-title' : '.nara-tab-title');
    expect(header?.textContent).toBe('Review #backend');

    if (!isMobile) {
      act(() => container.querySelector<HTMLButtonElement>('.nara-header-more')!.click());
    }
    const archive = isMobile
      ? container.querySelector<HTMLButtonElement>('button[aria-label="Archive task"]')!
      : Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
          (item) => item.textContent === 'Archive task',
        )!;
    await act(async () => archive.click());
    const dialog = document.body.querySelector('.nara-orca-confirm-modal')!;
    expect(dialog.textContent).toContain('Review #backend');
    await act(async () => dialog.querySelector<HTMLButtonElement>('.nara-btn-danger')!.click());
    expect(onArchiveWorker).toHaveBeenCalledWith(LEAD.id, WORKERS[1]);
  });

  describe('setting the Worker to idle', () => {
    const onIdleWorker = vi.fn<
      (leadThreadId: string, worker: OrcaTeamWorker) => Promise<OrcaWorkerIdleFailure | null>
    >();
    const onToast = vi.fn();
    const menuItem = (label: string) =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (item) => item.textContent === label,
      );
    const dialog = () => document.body.querySelector('.nara-orca-confirm-modal');

    const show = (worker: OrcaTeamWorker, controllerOnline = true, workerThread = TEAM[1]!) => {
      session.workerThread = workerThread;
      act(() => {
        root.render(
          <I18nProvider initialLocale="en">
            <OrcaWorkerPane
              accountScope="acct"
              leadThread={LEAD}
              worker={worker}
              workerThread={workerThread}
              teamThreads={TEAM}
              pending="loading"
              threadById={new Map()}
              runners={[]}
              controllerOnline={controllerOnline}
              isMobile={false}
              covered={false}
              sendMode="enter"
              shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
              onBackToLead={vi.fn()}
              onOpenEditWorker={vi.fn()}
              onArchiveWorker={vi.fn()}
              onIdleWorker={onIdleWorker}
              onToast={onToast}
            />
          </I18nProvider>,
        );
      });
    };
    const openMenu = () =>
      act(() => container.querySelector<HTMLButtonElement>('.nara-header-more')!.click());

    beforeEach(() => {
      onIdleWorker.mockReset().mockResolvedValue(null);
      onToast.mockReset();
      session.inTurn = false;
      session.inputProjection = { pendingQueue: [], queuePaused: false };
    });

    it('says what a running Worker with queued messages loses before stopping it', async () => {
      session.inputProjection = { pendingQueue: [{ clientId: 'q-1', text: 'next' }], queuePaused: false };
      const running = { ...WORKERS[1]!, status: 'running' as const };
      show(running);
      openMenu();
      await act(async () => menuItem('Set to idle')!.click());
      expect(onIdleWorker).not.toHaveBeenCalled();
      expect(dialog()!.textContent).toContain('Set Review #backend to idle?');
      expect(dialog()!.textContent).toContain('the Lead gets no report on it');
      expect(dialog()!.textContent).toContain('Messages waiting in its queue stay there');

      let answer!: (failure: null) => void;
      onIdleWorker.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const confirm = dialog()!.querySelector<HTMLButtonElement>('.nara-btn-danger')!;
      act(() => confirm.click());
      expect(confirm.disabled).toBe(true);
      act(() => confirm.click());
      await act(async () => answer(null));
      expect(onIdleWorker).toHaveBeenCalledExactlyOnceWith(LEAD.id, running);
      expect(dialog()).toBeNull();
      expect(onToast).not.toHaveBeenCalled();
    });

    it('names what went wrong', async () => {
      show({ ...WORKERS[1]!, status: 'error' });
      const attempt = async (failure: OrcaWorkerIdleFailure) => {
        onIdleWorker.mockResolvedValueOnce(failure);
        openMenu();
        await act(async () => menuItem('Set to idle')!.click());
        expect(dialog()!.textContent).not.toContain('Messages waiting');
        await act(async () => dialog()!.querySelector<HTMLButtonElement>('.nara-btn-danger')!.click());
      };
      await attempt({ kind: 'unconfirmed' });
      expect(onToast).toHaveBeenLastCalledWith(
        "Couldn't confirm that Review #backend was set to idle. Check its state before trying again.",
        'error',
      );
      await attempt({ kind: 'failed', reason: '[IPC_ERROR] [INTERNAL] the disk is full' });
      expect(onToast).toHaveBeenLastCalledWith(
        "Couldn't set Review #backend to idle. the disk is full",
        'error',
      );
      await attempt({ kind: 'failed', reason: null });
      expect(onToast).toHaveBeenLastCalledWith("Couldn't set Review #backend to idle.", 'error');
    });

    it('is offered only for a Worker that can be stopped from here', () => {
      const idle = { ...WORKERS[1]!, status: 'idle' as const };
      show(idle);
      openMenu();
      expect(menuItem('Archive task')).toBeDefined();
      expect(menuItem('Set to idle')).toBeUndefined();

      const running = { ...idle, status: 'running' as const };
      show(running, false);
      expect(menuItem('Set to idle')).toBeUndefined();

      show({
        ...running,
        executionDevice: { deviceId: 'dev-2', remoteSessionId: 'r', deviceName: 'Mini', reachable: false },
      });
      expect(menuItem('Set to idle')!.disabled).toBe(true);
      show(running, true, { ...TEAM[1]!, executorOnline: false });
      expect(menuItem('Set to idle')!.disabled).toBe(true);
      show(running);
      expect(menuItem('Set to idle')!.disabled).toBe(false);
    });

    it.each(['idle', 'done'] as const)(
      'does not carry a confirmation past %s into a later turn',
      async (status) => {
        const running = { ...WORKERS[1]!, status: 'running' as const };
        show(running);
        openMenu();
        await act(async () => menuItem('Set to idle')!.click());
        expect(dialog()).not.toBeNull();
        show({ ...running, status });
        show(running);
        expect(dialog()).toBeNull();
      },
    );

    it('does not carry a confirmation into a turn the roster has not caught up with', async () => {
      const running = { ...WORKERS[1]!, status: 'running' as const };
      session.inTurn = true;
      show(running);
      openMenu();
      await act(async () => menuItem('Set to idle')!.click());
      expect(dialog()).not.toBeNull();
      session.inTurn = false;
      show(running);
      session.inTurn = true;
      show(running);
      expect(dialog()).toBeNull();
    });

    it('warns about the queue while it is not known', async () => {
      session.inputProjection = null;
      show({ ...WORKERS[1]!, status: 'error' });
      openMenu();
      await act(async () => menuItem('Set to idle')!.click());
      expect(onIdleWorker).not.toHaveBeenCalled();
      expect(dialog()!.textContent).toContain('Messages waiting in its queue stay there');
    });
  });

  it('gives the Worker a task from its menu, and keeps the text while the Lead is away', async () => {
    const onAssignTask = vi.fn().mockResolvedValue(null);
    session.workerThread = TEAM[1]!;
    const show = (props: { leadOnline?: boolean; workerOnline?: boolean } = {}) =>
      act(() => {
        root.render(
          <I18nProvider initialLocale="en">
            <OrcaWorkerPane
              accountScope="acct"
              leadThread={{ ...LEAD, executorOnline: props.leadOnline ?? true }}
              worker={WORKERS[1]!}
              workerThread={{ ...TEAM[1]!, executorOnline: props.workerOnline ?? true }}
              teamThreads={TEAM}
              pending="loading"
              threadById={new Map()}
              runners={[]}
              controllerOnline
              isMobile={false}
              covered={false}
              sendMode="enter"
              shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
              onBackToLead={vi.fn()}
              onOpenEditWorker={vi.fn()}
              onArchiveWorker={vi.fn()}
              onAssignTask={onAssignTask}
            />
          </I18nProvider>,
        );
      });
    const menuItem = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (item) => item.textContent === 'Assign task',
      );
    const toggleMenu = () =>
      act(() => container.querySelector<HTMLButtonElement>('.nara-header-more')!.click());
    const input = () => container.querySelector<HTMLTextAreaElement>('.nara-orca-modal textarea');
    const send = () => container.querySelector<HTMLButtonElement>('.nara-orca-modal [type="submit"]')!;

    show({ workerOnline: false });
    toggleMenu();
    expect(menuItem()!.disabled).toBe(true);
    show();
    act(() => menuItem()!.click());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'Test it');
      input()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    show({ leadOnline: false });
    expect(input()!.value).toBe('Test it');
    expect(send().disabled).toBe(true);
    show();
    await act(async () => send().click());
    expect(onAssignTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ accountScope: 'acct', worker: WORKERS[1], workerThreadId: TEAM[1]!.id }),
      'Test it',
    );
    expect(input()).toBeNull();
  });

  it('surfaces the closed-app status when the Worker device has appNotRunning set', async () => {
    session.workerThread = TEAM[1]!;
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <OrcaWorkerPane
            accountScope="acct"
            leadThread={LEAD}
            worker={WORKERS[1]!}
            workerThread={TEAM[1]!}
            teamThreads={TEAM}
            pending="loading"
            threadById={new Map()}
            runners={[
              {
                deviceId: 'dev-1',
                name: 'Studio',
                platform: 'darwin',
                online: true,
                remoteControlEnabled: true,
                linked: true,
                rttMs: 1,
                appNotRunning: true,
              },
            ]}
            controllerOnline
            isMobile={false}
            covered={false}
            sendMode="enter"
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onBackToLead={vi.fn()}
            onOpenEditWorker={vi.fn()}
            onArchiveWorker={vi.fn()}
            onIdleWorker={vi.fn()}
            onAssignTask={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    expect(container.querySelector('.nara-device-trigger .nara-dot.warn')).not.toBeNull();
    expect(container.querySelector('[data-placeholder]')?.getAttribute('data-placeholder')).toContain(
      'Cindy isn’t running on Studio',
    );
    await act(async () => container.querySelector<HTMLButtonElement>('.nara-device-trigger')!.click());
    expect(document.body.querySelector('.nara-device-pop')?.textContent).toContain('Cindy not running');
  });
});
