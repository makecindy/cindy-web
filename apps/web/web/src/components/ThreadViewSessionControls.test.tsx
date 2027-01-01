// @vitest-environment jsdom
import React, { act } from 'react';
import type { Editor } from '@tiptap/core';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { NaraSlashCommand } from '../slashCommands';
import type { StreamingState, ThreadInputProjection, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

const IDLE: StreamingState = { text: '', thinking: '', tools: [], segments: [], active: false };

const PROJECTION: ThreadInputProjection = {
  pendingQueue: [
    { clientId: 'q-1', text: 'first' },
    { clientId: 'q-2', text: 'second', held: true },
  ],
  queueHoldPerMessage: true,
  queuePaused: false,
  turnInProgress: true,
  error: null,
  errorRetryText: null,
};

let caseIndex = 0;

describe('ThreadView session controls', () => {
  let container: HTMLDivElement;
  let root: Root;
  let thread: UnifiedThread;
  const onSend = vi.fn<React.ComponentProps<typeof ThreadView>['onSend']>();
  const onToast = vi.fn();
  const onAbort = vi.fn(async () => undefined);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const emptyRects = () =>
      ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
    Element.prototype.getClientRects = emptyRects;
    Range.prototype.getClientRects = emptyRects;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    HTMLElement.prototype.scrollIntoView = () => {};
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    localStorage.clear();
    onSend.mockReset().mockResolvedValue(undefined);
    onToast.mockReset();
    onAbort.mockClear();
    caseIndex += 1;
    thread = {
      id: `dev-1::s-${caseIndex}`,
      sessionId: `s-${caseIndex}`,
      executorId: 'dev-1',
      executorName: 'Mac Studio',
      executorOnline: true,
      title: 'Session controls',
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
    };
    vi.spyOn(api, 'retainDeviceConfig').mockReturnValue(() => undefined);
    vi.spyOn(api, 'getDeviceConfigSnapshot').mockReturnValue({
      primaryLoaded: true,
      coreReady: true,
      hasStalePrimary: false,
      remoteCatalogsFresh: true,
      hasStaleWorkdirs: false,
      meta: {
        agents: [{ id: 'codex', name: 'Codex' }],
        providers: [],
        workdirs: ['/work/cindy'],
        agentCapabilities: { codex: { planMode: true } },
      },
    } as unknown as ReturnType<typeof api.getDeviceConfigSnapshot>);
    vi.spyOn(api, 'subscribeEvents').mockReturnValue(() => undefined);
    vi.spyOn(api, 'getThreadGoal').mockResolvedValue({ supported: true, goal: null });
    vi.spyOn(api, 'setThreadPlanMode').mockResolvedValue(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  async function render(
    opts: {
      inTurn?: boolean;
      projection?: ThreadInputProjection | null;
      roster?: NaraSlashCommand[];
      listSlashCommands?: () => Promise<{ commands: NaraSlashCommand[] }>;
      threadOverride?: Partial<UnifiedThread>;
    } = {},
  ) {
    if (opts.listSlashCommands) {
      vi.spyOn(api, 'listSlashCommands').mockImplementation(opts.listSlashCommands);
    } else {
      vi.spyOn(api, 'listSlashCommands').mockResolvedValue({ commands: opts.roster ?? [] });
    }
    const activeThread = opts.threadOverride ? { ...thread, ...opts.threadOverride } : thread;
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            accountScope="user-1"
            featureTabs={[]}
            activeTabId="chat"
            activeThread={activeThread}
            messages={[]}
            streaming={IDLE}
            pendingInteractions={[]}
            inputProjection={opts.projection ?? null}
            inTurn={opts.inTurn ?? false}
            loadingMessages={false}
            shortcuts={{ sendMessage: '⌘↩', closeTab: '⌘W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={onSend}
            onAbort={onAbort}
            onRemoveQueuedInput={async () => undefined}
            onSteerQueuedInput={async () => true}
            onArchiveToggle={async () => undefined}
            onResolveInteraction={async () => undefined}
            modelSwitchIntent={null}
            onToast={onToast}
          />
        </I18nProvider>,
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }

  const editorElement = () =>
    container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor };
  const type = (text: string) =>
    act(async () => void editorElement().editor.commands.insertContent(text));
  const press = (init: KeyboardEventInit) =>
    act(async () => {
      editorElement().dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      );
    });
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  const dockButtons = () =>
    [...container.querySelectorAll<HTMLButtonElement>('.nara-dock-action button')].map((el) =>
      el.getAttribute('aria-label'),
    );

  it('offers a call while there is nothing to send', async () => {
    vi.spyOn(api, 'voiceRequest').mockResolvedValue({ available: true });
    await render();
    expect(dockButtons()).toEqual(['Start voice call']);
    await type('hi');
    expect(dockButtons()).toEqual(['Send']);
  });

  it('shows only Stop while running with an empty composer and only Send once there is text', async () => {
    await render({ inTurn: true });
    expect(dockButtons()).toEqual(['Stop']);
    await type('then this');
    expect(dockButtons()).toEqual(['Queue message']);
    await press({ key: 'Enter', altKey: true });
    expect(onSend.mock.calls.some((call) => (call[1] as string) === 'steer')).toBe(false);
    await act(async () => void editorElement().editor.commands.setContent('then this'));
    await press({ key: 'Enter', metaKey: true });
    expect(onSend.mock.calls.at(-1)?.slice(0, 2)).toEqual(['then this', 'enqueue']);
    expect(dockButtons()).toEqual(['Stop']);
  });

  it('shows only Send for an attachment alone, while it uploads and after the upload fails', async () => {
    let fail: (err: Error) => void = () => undefined;
    vi.spyOn(api, 'uploadAttachment').mockImplementation(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    await render({ inTurn: true });
    const input = container.querySelector<HTMLInputElement>('.nara-dock-body input[type="file"]')!;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'notes.txt', { type: 'text/plain' })],
      configurable: true,
    });
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(dockButtons()).toEqual(['Queue message']);
    await act(async () => fail(new Error('offline')));
    expect(dockButtons()).toEqual(['Queue message']);
    await act(async () => button('Remove notes.txt')!.click());
    expect(dockButtons()).toEqual(['Stop']);
  });

  it('does not let the second tap of a double tap on Send stop the run', async () => {
    const now = vi.spyOn(Date, 'now');
    const start = Date.now();
    await render({ inTurn: true });
    await type('then this');
    now.mockReturnValue(start);
    await act(async () => button('Queue message')!.click());
    now.mockReturnValue(start + 200);
    await act(async () => button('Stop')!.click());
    expect(onAbort).not.toHaveBeenCalled();
    now.mockReturnValue(start + 600);
    await act(async () => button('Stop')!.click());
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it('runs a session action instead of sending it', async () => {
    const clear = vi.spyOn(api, 'clearThreadContext').mockResolvedValue(null);
    await render();
    await type('/clear ');
    await press({ key: 'Enter', metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    const confirm = document.querySelector<HTMLButtonElement>('.nara-confirm-pill-primary');
    await act(async () => confirm!.click());
    expect(clear).toHaveBeenCalledWith(thread.id);
    expect(editorElement().textContent).toBe('');
  });

  it('refuses to clear during a turn and keeps the text', async () => {
    await render({ inTurn: true });
    await type('/clear ');
    await press({ key: 'Enter', metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalled();
    expect(editorElement().textContent).toBe('/clear ');
  });

  it('sends the command when the agent has one with the same name', async () => {
    await render({ roster: [{ kind: 'agent-builtin', name: 'clear', description: '' }] });
    await type('/clear ');
    await press({ key: 'Enter', metaKey: true });
    expect(onSend.mock.calls[0]?.[0]).toBe('/clear');
  });

  it('aborts fallback submission if the draft changes while awaiting slash command ownership', async () => {
    let resolveCommands: ((res: { commands: NaraSlashCommand[] }) => void) | null = null;
    await render({
      threadOverride: {
        workingDir: '/work/cindy-slash-race',
        projectDir: '/work/cindy-slash-race',
      },
      listSlashCommands: () =>
        new Promise((resolve) => {
          resolveCommands = resolve;
        }),
    });

    await type('/plan');
    // Click send while listSlashCommands is still pending (so ownsCommand awaits).
    act(() => {
      container.querySelector<HTMLButtonElement>('.nara-send-circle')!.click();
    });
    expect(resolveCommands).not.toBeNull();
    // User edits the draft before slash command ownership resolves as runtime-owned (false).
    await act(async () => {
      editorElement().editor.commands.clearContent();
      editorElement().editor.commands.insertContent('edited while waiting');
    });
    await act(async () => {
      resolveCommands!({
        commands: [{ kind: 'agent-builtin', name: 'plan', description: 'Runtime plan' }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT send the newly typed draft on the stale submission!
    expect(onSend).not.toHaveBeenCalled();
  });

  it('marks a planned message for the host', async () => {
    await render();
    await act(async () => button('Plan mode')!.click());
    expect(button('Plan mode')?.getAttribute('aria-pressed')).toBe('true');
    await type('outline it');
    await press({ key: 'Enter', metaKey: true });
    expect(onSend.mock.calls[0]?.[3]).toMatchObject({ planMode: true });
    expect(button('Plan mode')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('holds and releases queued messages one by one', async () => {
    const hold = vi.spyOn(api, 'setQueuedInputHold').mockResolvedValue(null);
    await render({ inTurn: true, projection: PROJECTION });
    await act(async () => button('Pause sending')!.click());
    expect(hold).toHaveBeenLastCalledWith(thread.id, 'q-1', true, true);
    await act(async () => button('Resume sending')!.click());
    expect(hold).toHaveBeenLastCalledWith(thread.id, 'q-2', false, true);
  });
});
