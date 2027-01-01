// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import {
  type FailedTaskRun,
  latestFailedRunForThread,
  parseRemoteSchedule,
  parseScheduleSidebarIndex,
  resolveScheduleActiveFailure,
} from '../schedules';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { TurnTail } from '../tailNotice';
import type { RawMessage, ThreadInputProjection, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';
import type { ThreadViewProps } from './thread/types';

const FIRED = 1_800_000_000_000;
const ERROR = 'git fetch origin failed';

/** What the computer's two answers make of these runs, newest first. */
function failureOf(
  runs: Array<Record<string, unknown>>,
  schedule: Record<string, unknown> = {},
  threadId = 'dev-1::s-1',
  previous?: FailedTaskRun | null,
) {
  const { byScheduleId } = parseScheduleSidebarIndex(
    {
      runs: runs.map((run, index) => ({
        runId: `run-${runs.length - index}`,
        scheduleId: 'sch-1',
        sessionId: 's-1',
        firedAt: FIRED - index * 60_000,
        finishedAt: FIRED - index * 60_000 + 1_000,
        ...run,
      })),
    },
    'dev-1',
  );
  const parsed = parseRemoteSchedule(
    { id: 'sch-1', name: 'Nightly digest', status: 'active', ...schedule },
    { id: 'dev-1', name: 'Mac Studio', online: true },
    byScheduleId.get('sch-1'),
    { summaryOnly: true, previous: previous?.schedule },
  )!;
  return latestFailedRunForThread([parsed], threadId);
}
const failed = { status: 'failed', failureKind: 'execution', errorMsg: ERROR };

const makeThread = (overrides: Partial<UnifiedThread> = {}): UnifiedThread => ({
  id: 'dev-1::s-1',
  sessionId: 's-1',
  executorId: 'dev-1',
  executorName: 'Mac Studio',
  executorOnline: true,
  title: 'Digest',
  preview: null,
  workingDir: '/work/cindy',
  projectDir: '/work/cindy',
  projectName: 'cindy',
  agentKind: 'codex',
  model: 'gpt-5',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  createdAt: 1_000,
  updatedAt: 2_000,
  ...overrides,
});

const idle: ThreadInputProjection = {
  pendingQueue: [],
  queuePaused: false,
  turnInProgress: false,
  error: null,
  errorRetryText: null,
};
const user: RawMessage = {
  id: 'u1',
  clientId: 'u1',
  role: 'user',
  content: 'go',
  createdAt: FIRED - 9_000,
};
const errorRow = (createdAt: number, dismissed = false): RawMessage => ({
  id: 'e1',
  clientId: 'e1',
  role: 'error',
  content: { message: ERROR, dismissed },
  createdAt,
});
const tail = (session: Record<string, unknown> = {}): TurnTail => ({
  threadId: 'dev-1::s-1',
  session: {
    status: 'active',
    activeTurnStartedAt: FIRED + 10,
    lastTurnEndedAt: FIRED + 900,
    ...session,
  },
});

describe('a failed automation run in its task', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect();
    HTMLElement.prototype.scrollIntoView = () => {};
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    localStorage.clear();
    sessionStorage.clear();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(api, 'retainDeviceConfig').mockReturnValue(() => undefined);
    vi.spyOn(api, 'getDeviceConfigSnapshot').mockReturnValue(null as never);
    vi.spyOn(api, 'subscribeEvents').mockReturnValue(() => undefined);
    vi.spyOn(api, 'listSlashCommands').mockResolvedValue({ commands: [] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(props: Partial<ThreadViewProps> = {}) {
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            accountScope="user-1"
            featureTabs={[]}
            activeTabId="chat"
            messages={[user]}
            turnTail={tail()}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inputProjection={idle}
            inTurn={false}
            loadingMessages={false}
            shortcuts={{ sendMessage: '⌘↩', closeTab: '⌘W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onDismissTailNotice={async () => undefined}
            onAbort={async () => undefined}
            onArchiveToggle={async () => undefined}
            onResolveInteraction={async () => undefined}
            modelSwitchIntent={null}
            failedTaskRun={failureOf([failed])}
            activeThread={makeThread()}
            {...props}
          />
        </I18nProvider>,
      );
    });
  }

  const bars = () => [...container.querySelectorAll<HTMLElement>('.nara-input-error-bar')];
  const press = (key: keyof typeof en) =>
    act(async () => bars()[0]!.querySelector<HTMLButtonElement>(`[aria-label="${en[key]}"]`)!.click());

  it('says what failed and leads to the automation and to a diagnosis', async () => {
    const onOpenAutomation = vi.fn();
    const onDiagnoseError = vi.fn();
    await render({ onOpenAutomation, onDiagnoseError });
    expect(bars()).toHaveLength(1);
    expect(bars()[0]!.textContent).toContain('Nightly digest');
    expect(bars()[0]!.textContent).toContain(ERROR);

    await press('thread.scheduleFailure.open');
    expect(onOpenAutomation.mock.calls[0]![0]).toMatchObject({ id: 'dev-1::sch-1' });
    await press('thread.diagnoseError');
    const [executorId, sessionId, source] = onDiagnoseError.mock.calls[0]!;
    expect([executorId, sessionId]).toEqual(['dev-1', 's-1']);
    expect(source.details).toContain('runId: run-1');
    expect(source.details).toContain(ERROR);
  });

  it('explains a failed check before the run and names the script', async () => {
    await render({
      failedTaskRun: failureOf([
        {
          status: 'failed',
          failureKind: 'precheck',
          preRunBlocked: true,
          precheckContext: { script: 'watch.mjs', failures: 3, code: 'HTTP 401' },
        },
      ]),
      onDiagnoseError: vi.fn(),
    });
    expect(bars()[0]!.textContent).toContain(en['automations.failure.precheck']);
    expect(bars()[0]!.textContent).toContain('watch.mjs');
    // Nothing to diagnose without the error's text.
    expect(bars()[0]!.querySelector(`[aria-label="${en['thread.diagnoseError']}"]`)).toBeNull();
  });

  it('shows the raw error of a failed check when its script is not known', async () => {
    const errorMsg = 'pre-run hook failed with exit code 1: HTTP 504';
    const run = { status: 'failed', failureKind: 'precheck', preRunBlocked: true, errorMsg };
    await render({ failedTaskRun: failureOf([run]) });
    expect(bars()[0]!.textContent).toContain(errorMsg);
  });

  it('stays dismissed for this account until a newer run fails', async () => {
    await render();
    await press('thread.inputDismiss');
    expect(bars()).toHaveLength(0);
    await render({ activeThread: makeThread({ id: 'dev-1::s-2', sessionId: 's-2' }), failedTaskRun: null });
    await render();
    expect(bars()).toHaveLength(0);

    await render({ accountScope: 'user-2' });
    expect(bars()).toHaveLength(1);
    await render({ failedTaskRun: failureOf([failed, failed]) });
    expect(bars()).toHaveLength(1);
  });

  it.each<[string, Partial<ThreadViewProps>]>([
    ['the task runs', { inTurn: true }],
    ['the task is about to go on by itself', { activeThread: makeThread({ autoContinuePending: true }) }],
    ['its saved record says so', { turnTail: tail({ autoContinuePending: true }) }],
    ['the task moved to another computer', {
      activeThread: makeThread({ taskMove: { state: 'moved', deviceId: 'dev-2', deviceName: null, sessionId: 's-9' } }),
    }],
    ['the task has not been read again after a reconnect', { turnTail: null }],
    ['the record of the task could not be read', { turnTail: { threadId: 'dev-1::s-1', session: null } }],
    ['the user has ignored the same error in the transcript', { messages: [user, errorRow(FIRED + 900, true)] }],
    ['a later turn finished', {
      turnTail: tail({ activeTurnStartedAt: FIRED + 5_000, lastTurnEndedAt: FIRED + 6_000 }),
    }],
  ])('says nothing when %s', async (_name, props) => {
    await render(props);
    expect(bars()).toHaveLength(0);
  });

  it.each<[string, Partial<ThreadViewProps>]>([
    ['a live error', { inputProjection: { ...idle, error: 'boom' } }],
    ['a saved error', { messages: [user, errorRow(FIRED + 900)] }],
    ['an interrupted turn', {
      turnTail: tail({ interruptedTurnStartedAt: FIRED + 10, lastTurnEndedAt: FIRED - 1 }),
    }],
  ])('leaves the word to %s', async (_name, props) => {
    await render(props);
    expect(bars()).toHaveLength(1);
    expect(bars()[0]!.textContent).not.toContain('Nightly digest');
  });

  it('leaves the word to an error of what the user just did', async () => {
    const onAbort = async () => Promise.reject(new Error('could not stop'));
    await render({ inTurn: true, onAbort });
    await act(async () => container.querySelector<HTMLButtonElement>('.nara-stop-circle')!.click());
    await render({ onAbort });
    expect(container.textContent).toContain('could not stop');
    expect(container.textContent).not.toContain('Nightly digest');
  });

  it('is not hidden by an error that the user ignored before the run', async () => {
    await render({ messages: [user, errorRow(FIRED - 5_000, true)] });
    expect(bars()).toHaveLength(1);
  });

  it('is not shown to a guest in a shared task', async () => {
    const executorId = sharedTaskHostPeer('task-1', 'dev-1');
    const id = `${executorId}::s-1`;
    await render({
      activeThread: makeThread({ id, executorId }),
      turnTail: { ...tail(), threadId: id },
    });
    expect(bars()).toHaveLength(0);
  });

  it('is over once a later run succeeds, also in another task', () => {
    expect(failureOf([{ status: 'success', sessionId: 's-2' }, failed])).toBeNull();
    expect(failureOf([{ status: 'skipped' }, failed])?.run.id).toBe('run-1');
  });

  it('stays while the automation counts as failed, though an older index leaves it out', () => {
    const before = failureOf([failed]);
    const quiet = { runId: 'run-9', status: 'failed', failureKind: 'precheck', preRunTransientQuiet: true };
    const later = { ...quiet, firedAt: FIRED + 60_000 };
    expect(failureOf([later], {}, undefined, before)?.run.id).toBe('run-1');
    expect(
      failureOf([{ ...later, status: 'success', failureKind: undefined }], {}, undefined, before),
    ).toBeNull();
  });

  it('follows the full run history when that shows a recovery', () => {
    const before = failureOf([failed])!;
    const history = [
      { ...before.run, id: 'run-3', threadId: 'dev-1::s-2', firedAt: FIRED + 2_000 },
      { ...before.run, id: 'run-2', threadId: 'dev-1::s-2', firedAt: FIRED + 1_000, status: 'success' as const, errorMsg: null },
    ];
    const afterwards = (runs: typeof history) => {
      const resolved = resolveScheduleActiveFailure(runs, 30, before.schedule);
      return latestFailedRunForThread([{ ...before.schedule, ...resolved }], 'dev-1::s-1');
    };
    expect(afterwards(history.slice(0, 1))?.run.id).toBe('run-1');
    expect(afterwards(history)).toBeNull();
    const newer = { ...before.run, id: 'run-4', firedAt: FIRED + 3_000 };
    expect(afterwards([newer, ...history])?.run.id).toBe('run-4');
  });

  it('is the latest failure of the task itself', () => {
    const runs = [{ ...failed, sessionId: 's-2' }, failed, { ...failed, errorMsg: 'older' }];
    expect(failureOf(runs)?.run).toMatchObject({ id: 'run-2', errorMsg: ERROR });
    // The automation now writes to another task.
    expect(failureOf(runs, { targetSessionId: 's-2' })).toBeNull();
    expect(failureOf(runs, { targetSessionId: 's-2' }, 'dev-1::s-2')?.run.id).toBe('run-3');
  });
});
