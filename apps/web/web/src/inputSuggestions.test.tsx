// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import {
  clearInputSuggestions,
  finishedReplyRevision,
  setInputSuggestionsEnabled,
  useInputSuggestion,
} from './inputSuggestions';
import { HOST_ENDPOINTS } from './net/endpoints';
import type { RawMessage } from './types';

const DONE = 1_800_000_000_000;
const answer = (text: string | null, retryable = false) => ({ text, retryable });

describe('useInputSuggestion', () => {
  let container: HTMLDivElement;
  let root: Root;
  let suggestion: ReturnType<typeof useInputSuggestion>;
  const suggestInput = vi.spyOn(api, 'suggestInput');

  function Probe(props: { id: string; revision: number | null; canAsk: boolean }) {
    suggestion = useInputSuggestion({
      scope: 'user-1',
      thread: { id: props.id, agentKind: 'cc' },
      revision: props.revision,
      canAsk: props.canAsk,
    });
    return null;
  }
  const show = (id = 'dev-1::a', revision: number | null = DONE, canAsk = true) =>
    act(async () => root.render(<Probe id={id} revision={revision} canAsk={canAsk} />));
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const setVisible = (visible: boolean) =>
    act(async () => {
      Object.defineProperty(document, 'hidden', { value: !visible, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    localStorage.clear();
    clearInputSuggestions();
    suggestInput.mockReset().mockResolvedValue(answer('Open a PR'));
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    delete (document as { hidden?: unknown }).hidden;
  });

  it('asks about a finished reply once it has settled, and by default', async () => {
    await show();
    await wait(499);
    expect(suggestInput).not.toHaveBeenCalled();
    await wait(1);
    expect(suggestInput.mock.calls).toEqual([['dev-1::a', 'claude-code', DONE, false]]);
    expect(suggestion.text).toBe('Open a PR');
  });

  it('asks nothing about tasks that are only passed through', async () => {
    for (const id of ['dev-1::a', 'dev-1::b', 'dev-1::c']) {
      await show(id);
      await wait(400);
    }
    await show('dev-1::c', null);
    await wait(5_000);
    expect(suggestInput).not.toHaveBeenCalled();
  });

  it('asks once per reply, also after going to another task and back', async () => {
    await show('dev-1::a');
    await wait(500);
    suggestInput.mockResolvedValue(answer(null));
    await show('dev-1::b');
    expect(suggestion.text).toBeNull();
    await wait(500);
    await show('dev-1::a');
    expect(suggestion.text).toBe('Open a PR');
    await show('dev-1::b');
    await wait(5_000);
    expect(suggestInput).toHaveBeenCalledTimes(2);
    await show('dev-1::b', DONE + 1);
    await wait(500);
    expect(suggestInput).toHaveBeenCalledTimes(3);
  });

  it('keeps an answer for the task it belongs to', async () => {
    let reply!: (value: { text: string | null; retryable: boolean }) => void;
    suggestInput.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
    await show('dev-1::a');
    await wait(500);
    await show('dev-1::b', null);
    await act(async () => reply(answer('For a')));
    expect(suggestion.text).toBeNull();
    await show('dev-1::a', DONE + 1, false);
    expect(suggestion.text).toBeNull();
    await show('dev-1::a');
    expect(suggestion.text).toBe('For a');
  });

  it('asks nothing while switched off, and takes a shown suggestion away at once', async () => {
    await act(async () => setInputSuggestionsEnabled(false));
    await show();
    await wait(5_000);
    expect(suggestInput).not.toHaveBeenCalled();
    await act(async () => setInputSuggestionsEnabled(true));
    await wait(500);
    expect(suggestion.text).toBe('Open a PR');
    await act(async () => setInputSuggestionsEnabled(false));
    expect(suggestion.text).toBeNull();
  });

  it('follows the switch of another tab', async () => {
    await show();
    await wait(500);
    localStorage.setItem('nara_input_suggestions', 'false');
    await act(async () =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'nara_input_suggestions' })),
    );
    expect(suggestion.text).toBeNull();
  });

  it('stops trying again when it is switched off', async () => {
    suggestInput.mockResolvedValue(answer(null, true));
    await show();
    await wait(500);
    await act(async () => setInputSuggestionsEnabled(false));
    await wait(20_000);
    expect(suggestInput).toHaveBeenCalledTimes(1);
  });

  it('waits for the page to be seen and for the draft to be empty', async () => {
    await setVisible(false);
    await show();
    await wait(5_000);
    await show('dev-1::a', DONE, false);
    await setVisible(true);
    await wait(5_000);
    expect(suggestInput).not.toHaveBeenCalled();
    await show();
    await wait(500);
    expect(suggestInput).toHaveBeenCalledTimes(1);
  });

  it('tries again when the computer is not ready, a few times only', async () => {
    suggestInput.mockResolvedValue(answer(null, true));
    await show();
    await wait(500 + 1_000 + 3_000 + 5_000);
    await wait(60_000);
    expect(suggestInput.mock.calls.map((call) => call[3])).toEqual([false, false, false, false]);
  });

  it.each([
    ['another task is open', () => show('dev-1::b', null)],
    ['something is written', () => show('dev-1::a', DONE, false)],
    ['the page is hidden', () => setVisible(false)],
  ])('stops trying again while %s, and goes on afterwards', async (_name, leave) => {
    suggestInput.mockResolvedValue(answer(null, true));
    await show();
    await wait(500);
    await leave();
    await wait(60_000);
    expect(suggestInput).toHaveBeenCalledTimes(1);
    await setVisible(true);
    await show();
    await wait(500 + 1_000);
    expect(suggestInput).toHaveBeenCalledTimes(2);
    await wait(60_000);
    expect(suggestInput).toHaveBeenCalledTimes(4);
  });

  it('after a lost answer only fetches what the computer already has', async () => {
    suggestInput.mockRejectedValueOnce(new Error('timeout'));
    await show();
    await wait(1_500);
    expect(suggestInput.mock.calls.map((call) => call[3])).toEqual([false, true]);
    expect(suggestion.text).toBe('Open a PR');
  });

  it('leaves a computer alone that does not know the request', async () => {
    suggestInput.mockRejectedValue(
      Object.assign(new Error('[CHANNEL_NOT_ALLOWED] maker:predict-prompt'), { code: 'IPC_ERROR' }),
    );
    await show();
    await wait(60_000);
    expect(suggestInput).toHaveBeenCalledTimes(1);
    expect(suggestion.text).toBeNull();
  });

  it('does not bring a dismissed suggestion back', async () => {
    await show();
    await wait(500);
    await act(async () => suggestion.dismiss());
    expect(suggestion.text).toBeNull();
    await show('dev-1::b', null);
    await show('dev-1::a');
    await wait(5_000);
    expect(suggestion.text).toBeNull();
    expect(suggestInput).toHaveBeenCalledTimes(1);
  });
});

describe('finishedReplyRevision', () => {
  const row = (role: string): RawMessage => ({ id: role, clientId: role, role, content: 'x', createdAt: 1 });
  const tail = (session: Record<string, unknown> | null) => ({ threadId: 'dev-1::a', session });
  const ended = { activeTurnStartedAt: DONE - 10, lastTurnEndedAt: DONE };
  const reply = [row('user'), row('assistant'), row('tool')];

  it('is the time the turn with the last reply ended', () => {
    expect(finishedReplyRevision(tail(ended), 'dev-1::a', reply)).toBe(DONE);
  });

  it.each([
    ['another task', tail(ended), 'dev-1::b', reply],
    ['an unread task', tail(null), 'dev-1::a', reply],
    ['a turn that runs', tail({ ...ended, activeTurnStartedAt: DONE + 1 }), 'dev-1::a', reply],
    ['a message without a reply', tail(ended), 'dev-1::a', [...reply, row('user')]],
    ['an error', tail(ended), 'dev-1::a', [...reply, row('error')]],
  ])('is missing for %s', (_name, turnTail, threadId, messages) => {
    expect(finishedReplyRevision(turnTail, threadId, messages)).toBeNull();
  });
});

describe('suggestInput', () => {
  const { payload, parse } = HOST_ENDPOINTS.suggestInput;

  it('sends the computer no text, only which reply is meant', () => {
    expect(payload!('a', 'claude-code', DONE, false)).toEqual([
      { sessionId: 'a', agentKind: 'claude-code', turnGen: 0, completionRevision: DONE, cacheOnly: false },
    ]);
  });

  it('reads an answer, a refusal and nonsense', () => {
    const read = (raw: unknown) => parse!(raw as never, undefined as never);
    expect(read({ prompt: ' Open a PR\n' })).toEqual(answer('Open a PR'));
    expect(read({ prompt: null, retryable: true })).toEqual(answer(null, true));
    expect(read({ prompt: 7 })).toEqual(answer(null));
    expect(read(null)).toEqual(answer(null));
  });
});
