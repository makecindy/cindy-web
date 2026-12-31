// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { sharedTaskHostPeer } from '@cindy/device-link';
import {
  CONTINUE_AFTER_APP_EXIT_PROMPT,
  CONTINUE_AFTER_ERROR_PROMPT,
} from '@cindy/maker-shared/synthetic-trigger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import type { TurnTail } from '../tailNotice';
import type { RawMessage, ThreadInputProjection, UnifiedThread } from '../types';
import { EMPTY_STREAMING } from '../streamingReconcile';
import { ThreadView } from './ThreadView';
import type { ThreadViewProps } from './thread/types';

const STARTED = 1_800_000_000_000;

function makeThread(overrides: Partial<UnifiedThread> = {}): UnifiedThread {
  return {
    id: 'dev-1::s-1',
    sessionId: 's-1',
    executorId: 'dev-1',
    executorName: 'Mac Studio',
    executorOnline: true,
    title: 'Tail notice',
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
  };
}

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
  createdAt: STARTED,
};
const errorRow = (extra: Record<string, unknown> = {}): RawMessage => ({
  id: 'e1',
  clientId: 'e1',
  role: 'error',
  content: { message: 'API Error: 503 Service Unavailable', ...extra },
  createdAt: STARTED + 2,
});

function tailOf(threadId: string, interrupted: boolean): TurnTail {
  return {
    threadId,
    session: {
      status: 'active',
      activeTurnStartedAt: STARTED,
      interruptedTurnStartedAt: interrupted ? STARTED : null,
      lastTurnEndedAt: interrupted ? STARTED - 1 : STARTED + 2,
    },
  };
}

describe('ThreadView notice for a turn that did not finish', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onSend: ReturnType<typeof vi.fn>;
  let onDismissTailNotice: ReturnType<typeof vi.fn>;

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
    onSend = vi.fn(async () => undefined);
    onDismissTailNotice = vi.fn(async () => undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function render(props: Partial<ThreadViewProps> = {}, interrupted = true) {
    const activeThread = props.activeThread ?? makeThread();
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            accountScope="user-1"
            featureTabs={[]}
            activeTabId="chat"
            messages={interrupted ? [user] : [user, errorRow()]}
            turnTail={tailOf(activeThread.id, interrupted)}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inputProjection={idle}
            inTurn={false}
            loadingMessages={false}
            shortcuts={{ sendMessage: '⌘↩', closeTab: '⌘W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={onSend as unknown as ThreadViewProps['onSend']}
            onDismissTailNotice={
              onDismissTailNotice as unknown as ThreadViewProps['onDismissTailNotice']
            }
            onAbort={async () => undefined}
            onArchiveToggle={async () => undefined}
            onResolveInteraction={async () => undefined}
            modelSwitchIntent={null}
            {...props}
            activeThread={activeThread}
          />
        </I18nProvider>,
      );
    });
  }

  const bars = () => [...container.querySelectorAll<HTMLElement>('.nara-input-error-bar')];
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const press = async (label: string) => {
    const target = button(label);
    if (!target) throw new Error(`missing button: ${label}`);
    await act(async () => target.click());
  };
  const continueLabel = en['thread.tail.continue'];
  const ignoreLabel = en['thread.tail.ignore'];

  it('continues an interrupted task once and then gets out of the way', async () => {
    await render();
    expect(bars()).toHaveLength(1);
    expect(bars()[0]!.textContent).toBe(en['thread.tail.interrupted']);
    let accept!: () => void;
    onSend.mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));
    await press(continueLabel);
    expect(button(continueLabel)!.disabled).toBe(true);
    await press(continueLabel);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(CONTINUE_AFTER_APP_EXIT_PROMPT, 'send', undefined, {
      clientId: expect.any(String),
      planMode: false,
    });
    await act(async () => accept());
    expect(bars()).toHaveLength(0);
  });

  it('shows why Continue failed and repeats the same message on the next press', async () => {
    await render();
    onSend.mockRejectedValueOnce(new Error('The computer refused this message'));
    await press(continueLabel);
    expect(container.textContent).toContain('The computer refused this message');
    expect(button(continueLabel)!.disabled).toBe(false);
    await press(continueLabel);
    const [first, second] = onSend.mock.calls.map((call) => (call[3] as { clientId: string }).clientId);
    expect(second).toBe(first);
    expect(container.textContent).not.toContain('The computer refused this message');
  });

  it('returns when an accepted Continue starts nothing, but not after a turn ran', async () => {
    vi.useFakeTimers();
    await render();
    await press(continueLabel);
    expect(bars()).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(bars()).toHaveLength(1);

    await press(continueLabel);
    await render({ inTurn: true });
    await render();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(bars()).toHaveLength(0);
  });

  it('does not return when the turn ended before the reply to Continue arrived', async () => {
    vi.useFakeTimers();
    let accept = () => {};
    onSend.mockReturnValueOnce(new Promise<void>((resolve) => (accept = resolve)));
    await render();
    await press(continueLabel);
    await render({ inTurn: true });
    await render();
    await act(async () => accept());
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(bars()).toHaveLength(0);
  });

  it('keeps Diagnose with the error, in the notice and in its row after Ignore', async () => {
    const onDiagnoseError = vi.fn();
    const label = en['thread.diagnoseError'];
    await render({ onDiagnoseError });
    expect(button(label)).toBeNull();

    await render({ onDiagnoseError }, false);
    expect(bars()[0]!.querySelector(`button[aria-label="${label}"]`)).not.toBeNull();
    await press(label);
    await render({ onDiagnoseError, messages: [user, errorRow({ dismissed: true })] }, false);
    expect(bars()).toHaveLength(0);
    expect(button(en['thread.inputRetry'])).not.toBeNull();
    await press(label);

    expect(onDiagnoseError).toHaveBeenCalledTimes(2);
    for (const [, , source] of onDiagnoseError.mock.calls) {
      expect(source).toMatchObject({ details: 'API Error: 503 Service Unavailable' });
    }
  });

  it('keeps a pending Continue when the user acts on the notice of another task', async () => {
    let accept = () => {};
    onSend.mockReturnValueOnce(new Promise<void>((resolve) => (accept = resolve)));
    await render();
    await press(continueLabel);
    await render({ activeThread: makeThread({ id: 'dev-1::s-2' }) });
    await press(ignoreLabel);
    expect(bars()).toHaveLength(0);
    await render();
    expect(button(continueLabel)!.disabled).toBe(true);
    await act(async () => accept());
    expect(bars()).toHaveLength(0);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('holds Continue until a permission change is applied', async () => {
    vi.spyOn(api, 'saveExecutorComposerPrefs').mockResolvedValue(undefined);
    let applied = () => {};
    const onSetPermissionMode = () => new Promise<void>((resolve) => (applied = resolve));
    const activeThread = makeThread({ agentKind: 'claude-code', permissionMode: 'auto' });
    await render({ activeThread, onSetPermissionMode });
    const click = (selector: string) =>
      act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());
    await click('[data-testid="nara-permission-trigger"]');
    await click('[data-permission-mode="ask"]');
    expect(button(continueLabel)!.disabled).toBe(true);
    await act(async () => applied());
    expect(button(continueLabel)!.disabled).toBe(false);
  });

  it('is still offered when Continue failed while another, running task was open', async () => {
    let refuse = (_err: Error) => {};
    onSend.mockReturnValueOnce(new Promise<void>((_resolve, reject) => (refuse = reject)));
    await render();
    await press(continueLabel);
    await render({ activeThread: makeThread({ id: 'dev-1::s-2' }), inTurn: true });
    await act(async () => refuse(new Error('computer is offline')));
    await render();
    expect(button(continueLabel)).not.toBeNull();
  });

  it('shows a saved error once, above the composer, and puts it back when ignored', async () => {
    await render({}, false);
    const shown = () => container.textContent!.split('503 Service Unavailable').length - 1;
    expect(bars()).toHaveLength(1);
    expect(shown()).toBe(1);

    onDismissTailNotice.mockRejectedValueOnce(new Error('error message not found'));
    await press(ignoreLabel);
    expect(bars().length).toBeGreaterThan(0);
    expect(container.textContent).toContain('error message not found');

    await press(ignoreLabel);
    expect(onDismissTailNotice).toHaveBeenLastCalledWith({
      kind: 'error',
      threadId: 'dev-1::s-1',
      clientId: 'e1',
    });
    expect(bars()).toHaveLength(0);
    expect(shown()).toBe(1);
  });

  it('retries an ignored passing failure from its row', async () => {
    await render({}, false);
    await press(ignoreLabel);
    const modelSwitch: RawMessage = {
      id: 'sw',
      clientId: 'sw',
      role: 'agent_switch',
      content: { fromAgentKind: 'codex', toAgentKind: 'pi', fromModel: 'a', toModel: 'b' },
      createdAt: STARTED + 3,
    };
    await render({ messages: [user, errorRow({ dismissed: true }), modelSwitch] }, false);
    expect(bars()).toHaveLength(0);
    await press(en['thread.inputRetry']);
    expect(onSend.mock.calls[0]![0]).toBe(CONTINUE_AFTER_ERROR_PROMPT);
    expect(button(en['thread.inputRetry'])).toBeNull();
  });

  it('does not show the prompt behind Continue as something the user wrote', async () => {
    const reply: RawMessage = { id: 'a2', clientId: 'a2', role: 'assistant', content: 'Picking up', createdAt: STARTED + 9 };
    for (const content of [CONTINUE_AFTER_ERROR_PROMPT, JSON.stringify({ text: CONTINUE_AFTER_ERROR_PROMPT })]) {
      const prompt: RawMessage = { id: 'c1', clientId: 'c1', role: 'user', content, createdAt: STARTED + 8 };
      await render({ messages: [user, errorRow(), prompt, reply] }, false);
      expect(container.textContent).toContain('Picking up');
      expect(container.textContent).not.toContain('UI_ACTION_TRIGGER');
    }
    const withFile = {
      id: 'c2',
      clientId: 'c2',
      role: 'user',
      content: JSON.stringify({ text: '[UI_ACTION_TRIGGER] look', files: [{ name: 'notes.txt', path: '/w/notes.txt' }] }),
      createdAt: STARTED + 10,
    } as RawMessage;
    await render({ messages: [user, withFile, { ...reply, createdAt: STARTED + 11 }] }, false);
    expect(container.textContent).toContain('notes.txt');
  });

  it('offers only Ignore when continuing cannot help', async () => {
    await render({ messages: [user, errorRow({ reason: 'context-overflow' })] }, false);
    expect(button(continueLabel)).toBeNull();
    expect(button(ignoreLabel)).not.toBeNull();
  });

  const question = {
    id: 'p1',
    request: { requestId: 'p1', kind: 'ask_user', questions: [{ question: 'Which one?' }] },
  } as unknown as NonNullable<ThreadViewProps['pendingInteractions']>[number];

  it.each<[string, Partial<ThreadViewProps>]>([
    ['the task runs', { inTurn: true }],
    ['a turn is about to start', { awaitingTurnStart: true }],
    ['the list says it runs', { activeThread: makeThread({ running: true }) }],
    ['the list says it continues by itself', { activeThread: makeThread({ autoContinuePending: true }) }],
    ['messages are queued', { inputProjection: { ...idle, pendingQueue: [{ clientId: 'q', text: 'next' }] } }],
    ['the input state is unknown', { inputProjection: null }],
    ['it waits for the user', { pendingInteractions: [question] }],
    ['it may wait for the user', { pendingInteractionsKnown: false }],
    ['the computer is offline', { activeThread: makeThread({ executorOnline: false }) }],
    ['the state is from an earlier connection', { turnTail: null }],
    ['the state is of another task', { turnTail: tailOf('dev-1::s-2', true) }],
    ['the history is loading', { loadingMessages: true }],
  ])('says nothing when %s', async (_name, props) => {
    await render(props);
    expect(button(continueLabel)).toBeNull();
    expect(button(ignoreLabel)).toBeNull();
  });

  it('closes the saved copy whose id arrives while the live error is being closed', async () => {
    let clear = (_cleared: boolean) => {};
    const onClearInputError = () => new Promise<boolean>((resolve) => (clear = resolve));
    const live = { ...idle, error: 'API Error: 503 Service Unavailable' } as ThreadInputProjection;
    await render({ inputProjection: live, onClearInputError }, false);
    await press(en['thread.inputDismiss']);
    await render({ inputProjection: { ...live, errorPersistId: 'e1' }, onClearInputError }, false);
    const newer = { ...live, errorPersistId: 'e2' };
    await render({ inputProjection: newer, onClearInputError }, false);
    await render({ onClearInputError }, false);
    await act(async () => clear(true));
    expect(onDismissTailNotice).toHaveBeenCalledTimes(1);
    expect(onDismissTailNotice).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'e1' }));
    expect(bars()).toHaveLength(0);
  });

  it('says nothing to a guest in a shared task', async () => {
    const executorId = sharedTaskHostPeer('task-1', 'dev-1');
    await render({ activeThread: makeThread({ id: `${executorId}::s-1`, executorId }) });
    expect(button(continueLabel)).toBeNull();
  });

  it('shows only the live error, and closing it closes the saved copy too', async () => {
    const onClearInputError = vi.fn(async () => false);
    const live = {
      ...idle,
      error: 'API Error: 503 Service Unavailable',
      errorPersistId: 'e1',
    } as ThreadInputProjection;
    const messages = [user, { ...errorRow(), id: 'row-1' }];
    await render({ inputProjection: live, onClearInputError, messages }, false);
    expect(bars()).toHaveLength(1);
    expect(button(continueLabel)).toBeNull();
    // The computer had already moved on to another error.
    await press(en['thread.inputDismiss']);
    expect(onDismissTailNotice).not.toHaveBeenCalled();
    onClearInputError.mockResolvedValue(true);
    onDismissTailNotice.mockRejectedValueOnce(new Error('error message not found'));
    await press(en['thread.inputDismiss']);
    expect(container.textContent).toContain('error message not found');
    await press(en['thread.inputDismiss']);
    await render({ onClearInputError, messages }, false);
    expect(bars()).toHaveLength(0);
    expect(onDismissTailNotice).toHaveBeenCalledWith({
      kind: 'error',
      threadId: 'dev-1::s-1',
      clientId: 'e1',
    });
  });
});
