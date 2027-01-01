// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { askUserDraftStore, interactionSubmissionStore, unwrapInteractionRequest } from '../interactionQuestionModel';
import { INTERACTION_NOT_ACCEPTED_ERROR_CODE } from '../runtimeErrorCodes';
import type { PendingInteractionEntry } from '../types';
import * as voiceCall from '../voice/voiceCall';
import { ThreadInteractionDock } from './thread/ThreadComposerDock';

const THREAD = 'dev-1::s-1';
const question = (requestId: string, delivery?: 'async'): PendingInteractionEntry => ({
  request: {
    kind: 'ask_user_question',
    requestId,
    ...(delivery ? { delivery } : {}),
    questions: [{ id: requestId, question: `Question ${requestId}?` }],
  },
});
const idOf = (entry: PendingInteractionEntry) => unwrapInteractionRequest(entry)!.requestId;
const refusal = () => Object.assign(new Error('refused'), { code: INTERACTION_NOT_ACCEPTED_ERROR_CODE });

describe('closing the questions a task does not wait for', () => {
  let container: HTMLDivElement;
  let root: Root;
  let threadId: string;
  let entries: PendingInteractionEntry[];
  let activeId: string | null;
  let onShowQuestionSource: (() => void) | undefined;
  const onResolve = vi.fn<(requestId: string, decision: unknown, opts?: unknown) => Promise<void>>();

  const render = () =>
    act(async () => {
      const active = entries.find((entry) => idOf(entry) === activeId) ?? entries[0] ?? null;
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadInteractionDock
            threadId={threadId}
            executorId="dev-1"
            executorOnline
            chatSurfaceVisible
            fileTabContext={{}}
            onOpenSettingsLink={async () => undefined}
            interactionEntries={entries}
            activeInteractionEntry={active}
            activeInteractionReqId={active ? idOf(active) : null}
            resolvedInteractionIndex={active ? entries.indexOf(active) : -1}
            canCollapseInteractions
            activeInteractionCollapsed={false}
            hideComposerForInteraction
            hasComposerAuxStrip={false}
            composerHasHiddenDraft={false}
            setActiveInteractionId={(next) => {
              activeId = typeof next === 'function' ? next(activeId) : next;
            }}
            setInteractionsCollapsed={() => undefined}
            onResolveInteraction={onResolve}
            onShowQuestionSource={onShowQuestionSource}
          />
        </I18nProvider>,
      );
    });
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const closeButton = () => button('Close unanswered questions');
  const closeAll = () => act(async () => closeButton()!.click());
  const drop = (requestId: string) => {
    entries = entries.filter((entry) => idOf(entry) !== requestId);
  };
  const type = async (text: string) => {
    const field = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    threadId = THREAD;
    entries = [question('a', 'async'), question('b', 'async'), question('c', 'async')];
    activeId = null;
    onShowQuestionSource = undefined;
    onResolve.mockReset().mockImplementation(async (requestId) => drop(requestId));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    askUserDraftStore.clear();
    interactionSubmissionStore.clear();
  });

  it('closes each of them without an answer, the shown one last, and leaves other requests alone', async () => {
    entries.push(question('blocking'));
    // A device may also send the request without its envelope.
    entries[1] = entries[1]!.request as PendingInteractionEntry;
    await render();
    await closeAll();
    expect(onResolve.mock.calls.map(([requestId]) => requestId)).toEqual(['b', 'c', 'a']);
    expect(onResolve.mock.calls[0]!.slice(1)).toEqual([
      { kind: 'ask_user_question', answers: {} },
      { requireAccepted: true },
    ]);
  });

  it('takes what is said in a voice call as the answer', async () => {
    const answerByVoice = vi.spyOn(voiceCall, 'answerByVoice');
    await render();
    const [inTask, hear] = answerByVoice.mock.calls[0]!;
    expect(inTask).toBe(THREAD);
    await act(async () => hear('Blue'));
    expect(container.querySelector('textarea')!.value).toBe('Blue');
    await type('Blue, I think ');
    await act(async () => {
      hear('or green.');
      hear('Not red.');
    });
    expect(container.querySelector('textarea')!.value).toBe('Blue, I think or green. Not red.');
  });

  it('is offered only while several of them wait', async () => {
    entries = [question('a', 'async'), question('blocking')];
    await render();
    expect(closeButton()).toBeNull();
  });

  it('keeps a question with an answer that is not sent yet', async () => {
    await render();
    await type('Half an answ');
    await closeAll();
    expect(onResolve.mock.calls.map(([requestId]) => requestId)).toEqual(['b', 'c']);
    await render();
    expect(container.querySelector('textarea')!.value).toBe('Half an answ');
  });

  it('follows the answers being typed', async () => {
    for (const id of ['b', 'c']) {
      const draft = { currentIndex: 0, selectedOptions: {}, customTexts: { [id]: 'Mine' }, skippedKeys: [] };
      askUserDraftStore.set(THREAD, id, draft, question(id, 'async'));
    }
    await render();
    expect(closeButton()).not.toBeNull();
    await type('Mine too');
    expect(closeButton()).toBeNull();
    await type('');
    expect(closeButton()).not.toBeNull();
  });

  it('keeps a question that is begun while the others are closing', async () => {
    onResolve.mockImplementation(async (requestId) => {
      drop(requestId);
      if (requestId === 'b') {
        askUserDraftStore.set(
          THREAD,
          'c',
          { currentIndex: 0, selectedOptions: {}, customTexts: { c: 'Mine' }, skippedKeys: [] },
          question('c', 'async'),
        );
      }
    });
    await render();
    await closeAll();
    expect(onResolve.mock.calls.map(([requestId]) => requestId)).toEqual(['b', 'a']);
  });

  it('shows the question the computer refused to close, and closes the rest', async () => {
    onResolve.mockImplementation(async (requestId) => {
      if (requestId === 'b') throw refusal();
      drop(requestId);
    });
    await render();
    await closeAll();
    await render();
    expect(onResolve).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('Question b?');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not send response');
  });

  it('stops at a failed connection and can be tried again', async () => {
    onResolve.mockRejectedValueOnce(new Error('offline'));
    await render();
    await closeAll();
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(entries).toHaveLength(3);
    await render();
    expect(closeButton()!.disabled).toBe(false);
    await closeAll();
    expect(entries).toHaveLength(0);
  });

  it('stops when the user opens another task meanwhile, also after coming back', async () => {
    let settle!: () => void;
    onResolve.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    await render();
    await closeAll();
    expect(closeButton()!.disabled).toBe(true);
    const left = entries;
    threadId = 'dev-1::s-2';
    entries = [question('x', 'async'), question('y', 'async')];
    await render();
    expect(closeButton()!.disabled).toBe(false);
    threadId = THREAD;
    entries = left;
    await render();
    await act(async () => settle());
    expect(onResolve).toHaveBeenCalledTimes(1);
  });

  it('offers the way to where a question was asked only when there is one', async () => {
    await render();
    expect(button('Show where this was asked')).toBeNull();
    onShowQuestionSource = vi.fn();
    await render();
    await act(async () => button('Show where this was asked')!.click());
    expect(onShowQuestionSource).toHaveBeenCalledTimes(1);
  });
});
