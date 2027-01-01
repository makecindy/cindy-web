// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { setDraftQuote } from '../draftQuote';
import { threadDraftSync } from '../draftSync';
import { I18nProvider } from '../i18n';
import { clearInputSuggestions } from '../inputSuggestions';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { RawMessage, ThreadInputProjection, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';
import type { ThreadViewProps } from './thread/types';

const ENDED = 1_800_000_000_000;
const THREAD: UnifiedThread = {
  id: 'dev-1::s-1',
  sessionId: 's-1',
  executorId: 'dev-1',
  executorName: 'Mac Studio',
  executorOnline: true,
  title: 'Suggestion',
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
const quiet: ThreadInputProjection = {
  pendingQueue: [],
  queuePaused: false,
  turnInProgress: false,
  error: null,
  errorRetryText: null,
};
const row = (id: string, role: string): RawMessage => ({
  id,
  clientId: id,
  role,
  content: role === 'error' ? { message: 'failed' } : 'text',
  createdAt: ENDED - 10,
});
const reply = [row('u1', 'user'), row('a1', 'assistant')];

describe('ThreadView input suggestion', () => {
  let container: HTMLDivElement;
  let root: Root;
  const suggestInput = vi.spyOn(api, 'suggestInput');

  const render = async (thread: Partial<UnifiedThread> = {}, props: Partial<ThreadViewProps> = {}) => {
    const activeThread = { ...THREAD, ...thread };
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            accountScope="user-1"
            featureTabs={[]}
            activeTabId="chat"
            messages={reply}
            turnTail={{
              threadId: activeThread.id,
              session: { activeTurnStartedAt: ENDED - 20, lastTurnEndedAt: ENDED },
            }}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inputProjection={quiet}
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
            {...props}
            activeThread={activeThread}
          />
        </I18nProvider>,
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(600));
  };
  const shown = () => container.querySelector('.nara-composer-suggestion-text')?.textContent ?? null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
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
    clearInputSuggestions();
    suggestInput.mockReset().mockResolvedValue({ text: 'Open a PR', retryable: false });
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
    setDraftQuote('user-1', THREAD.id, null);
    threadDraftSync.updateDraft('user-1', THREAD.id, { text: '' });
    vi.useRealTimers();
  });

  it('offers what to say after a finished reply, until the next turn runs', async () => {
    await render();
    expect(suggestInput.mock.calls).toEqual([[THREAD.id, 'codex', ENDED, false]]);
    expect(shown()).toBe('Open a PR');
    await render({}, { inTurn: true });
    expect(shown()).toBeNull();
  });

  it.each<[string, Partial<UnifiedThread>, Partial<ThreadViewProps>]>([
    ['a turn runs', {}, { inTurn: true }],
    ['the turn ended with an error', {}, { messages: [...reply, row('e1', 'error')] }],
    ['a question waits', {}, { pendingInteractions: [{ request: { kind: 'ask_user_question', requestId: 'q' } }] }],
    ['the questions are not known', {}, { pendingInteractionsKnown: false }],
    ['the input has an error', {}, { inputProjection: { ...quiet, error: 'failed' } }],
    ['the computer is offline', { executorOnline: false }, {}],
    ['the task is shared by someone else', { executorId: sharedTaskHostPeer('share-1', 'dev-1') }, {}],
    ['the task is a review', { source: 'review' }, {}],
    ['the task runs over SSH', { remoteHostId: 'ssh-1' }, {}],
    ['another view covers the chat', {}, { panelCovered: true }],
    ['a worker is shown instead', {}, { chatHidden: true }],
  ])('asks nothing while %s', async (_name, thread, props) => {
    await render(thread, props);
    expect(suggestInput).not.toHaveBeenCalled();
    expect(shown()).toBeNull();
  });

  it('asks nothing while the draft has text or answers a message', async () => {
    threadDraftSync.updateDraft('user-1', THREAD.id, { text: 'Mine' });
    await render();
    expect(suggestInput).not.toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(container);
    threadDraftSync.updateDraft('user-1', THREAD.id, { text: '' });
    setDraftQuote('user-1', THREAD.id, { clientId: 'a1', role: 'assistant', text: 'text' } as never);
    await render();
    expect(suggestInput).not.toHaveBeenCalled();
  });
});
