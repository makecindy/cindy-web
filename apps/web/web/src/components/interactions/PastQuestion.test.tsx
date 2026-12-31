// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { askUserDraftStore, interactionSubmissionStore } from '../../interactionQuestionModel';
import type { QuestionReply } from '../../questionReplies';
import { buildTranscriptItems } from '../../transcriptModel';
import { QUESTION_ALREADY_ANSWERED_ERROR_CODE } from '../../runtimeErrorCodes';
import { TranscriptAskUserCard } from '../InteractionCard';
import { PastQuestionContext } from './PastQuestion';

const THREAD = 'dev-1::s-1';
const ANSWER = 'Answer as follow-up';
const questions = [
  { id: 'q1', question: 'Which format?', options: [{ label: 'CSV' }, { label: 'PDF' }] },
  { id: 'q2', question: 'Who gets it?' },
];

describe('answering a question from the history', () => {
  let container: HTMLDivElement;
  let root: Root;
  const showMessage = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara-locale', 'en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    askUserDraftStore.clear();
    interactionSubmissionStore.clear();
    showMessage.mockReset();
    vi.restoreAllMocks();
  });

  function render(
    row: Record<string, unknown> = {},
    host: { canAnswer?: boolean; reply?: QuestionReply } = {},
  ) {
    const [item] = buildTranscriptItems([
      {
        id: 'row-1',
        clientId: 'row-1',
        role: 'ask_user',
        content: { requestId: 'ask-1', status: 'expired', questions, ...row },
      },
    ]);
    if (item?.kind !== 'ask_user') throw new Error('No question card');
    act(() =>
      root.render(
        <I18nProvider>
          <PastQuestionContext.Provider
            value={{
              threadId: THREAD,
              canAnswer: host.canAnswer ?? true,
              replies: new Map(host.reply ? [['ask-1', host.reply]] : []),
              onShowMessage: showMessage,
            }}
          >
            <div className="nara-tcard-anchor">
              <TranscriptAskUserCard
                requestId={item.requestId}
                persistId={item.persistId}
                openQuestions={item.openQuestions}
                classification={item.classification}
              />
            </div>
          </PastQuestionContext.Provider>
        </I18nProvider>,
      ),
    );
  }
  const answerButton = () => container.querySelector<HTMLButtonElement>(`button[aria-label="${ANSWER}"]`);
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)!;
  const click = async (el: HTMLElement) => {
    await act(async () => el.click());
  };
  const type = (text: string) => {
    const input = container.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    act(() => void input.dispatchEvent(new Event('input', { bubbles: true })));
  };
  const partial = { status: 'answered', answers: { q1: 'CSV' } };

  it('asks only the open questions, sends the answer and links to it', async () => {
    const send = vi.spyOn(api, 'sendQuestionSupplement').mockResolvedValue(undefined);
    render(partial);
    await click(answerButton()!);
    expect(container.textContent).not.toContain('Which format?');
    type('Finance');
    await click(button('Submit answer'));
    expect(send).toHaveBeenCalledExactlyOnceWith(THREAD, {
      requestId: 'ask-1',
      persistId: 'row-1',
      questions: [expect.objectContaining({ id: 'q2' })],
      answers: { q2: 'Finance' },
      followUp: true,
    });
    expect(container.textContent).toContain('Sending follow-up');
    expect(answerButton()).toBeNull();

    render(partial, { reply: { clientId: 'reply-1', status: 'sent' } });
    await click(button('Followed up below'));
    expect(showMessage).toHaveBeenCalledWith('#msg=reply-1');
  });

  it('can answer again once the queued answer was taken back', async () => {
    vi.spyOn(api, 'sendQuestionSupplement').mockResolvedValue(undefined);
    render(partial);
    await click(answerButton()!);
    type('Finance');
    await click(button('Submit answer'));
    render(partial, { reply: { clientId: 'reply-1', status: 'sending' } });
    expect(answerButton()).toBeNull();
    render(partial);
    expect(answerButton()).not.toBeNull();
  });

  it('goes back to the open questions when the answer settled only part of them', async () => {
    vi.spyOn(api, 'sendQuestionSupplement').mockResolvedValue(undefined);
    render({ questions: [questions[1], { id: 'q3', question: 'Where to?' }] });
    await click(answerButton()!);
    type('Finance');
    await click(button('Next'));
    await click(button('Skip'));
    expect(container.textContent).toContain('Sending follow-up');
    render({
      status: 'answered',
      questions: [questions[1], { id: 'q3', question: 'Where to?' }],
      answers: { q2: 'Finance' },
    });
    expect(container.textContent).not.toContain('Sending follow-up');
    expect(answerButton()).not.toBeNull();
  });

  it('keeps the draft and says why when the answer was not sent', async () => {
    vi.spyOn(api, 'sendQuestionSupplement').mockRejectedValueOnce(new Error('offline'));
    render(partial);
    await click(answerButton()!);
    type('Finance');
    await click(button('Submit answer'));
    expect(container.textContent).toContain('Could not send response');
    expect(container.querySelector('textarea')!.value).toBe('Finance');

    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Collapse"]')!);
    await click(answerButton()!);
    expect(container.querySelector('textarea')!.value).toBe('Finance');
  });

  it.each([true, false])('says why when another answer came first, known here: %s', async (known) => {
    vi.spyOn(api, 'sendQuestionSupplement').mockImplementation(async () => {
      if (known) render(partial, { reply: { clientId: 'reply-1', status: 'sent' } });
      throw Object.assign(new Error('answered'), { code: QUESTION_ALREADY_ANSWERED_ERROR_CODE });
    });
    render(partial);
    await click(answerButton()!);
    type('Finance');
    await click(button('Submit answer'));
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('already answered');
    expect(Boolean(button('Followed up below'))).toBe(known);
    expect(answerButton()).toBeNull();

    render(partial, { reply: { clientId: 'reply-1', status: 'sending' } });
    render(partial);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(answerButton()).not.toBeNull();
  });

  it('sends nothing when the question is skipped', async () => {
    const send = vi.spyOn(api, 'sendQuestionSupplement');
    render(partial);
    await click(answerButton()!);
    await click(button('Skip'));
    expect(send).not.toHaveBeenCalled();
    expect(answerButton()).not.toBeNull();
  });

  it('closes the editor when a reply from elsewhere arrives', async () => {
    render();
    await click(answerButton()!);
    render({}, { reply: { clientId: 'reply-1', status: 'sent' } });
    expect(container.querySelector('.nara-icard')).toBeNull();
    expect(container.textContent).toContain('Followed up below');
    render();
    expect(container.querySelector('.nara-icard')).toBeNull();
    expect(answerButton()).not.toBeNull();
  });

  it('takes shortcut keys only while it has the focus', async () => {
    const send = vi.spyOn(api, 'sendQuestionSupplement').mockResolvedValue(undefined);
    const press = (key: string) =>
      act(async () => {
        const target = document.activeElement ?? document.body;
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    render({ questions: questions.slice(0, 1) });
    await click(answerButton()!);
    (document.activeElement as HTMLElement).blur();
    await press('1');
    await press('Enter');
    expect(send).not.toHaveBeenCalled();

    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Collapse"]')!);
    await click(answerButton()!);
    await press('1');
    await press('Enter');
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps the editor open but sends nothing while the task takes no input', async () => {
    render(partial);
    await click(answerButton()!);
    type('Finance');
    const send = vi.spyOn(api, 'sendQuestionSupplement');
    render(partial, { canAnswer: false });
    await click(button('Submit answer'));
    expect(send).not.toHaveBeenCalled();
    expect(container.querySelector('textarea')!.value).toBe('Finance');
  });

  it('offers no answer where none can be given', () => {
    render({}, { canAnswer: false });
    expect(answerButton()).toBeNull();
    render({ status: 'cancelled', withdrawalReason: 'Found it' });
    expect(answerButton()).toBeNull();
    render({ status: 'answered', answers: { q1: 'CSV', q2: 'Finance' } });
    expect(answerButton()).toBeNull();
    render({ status: 'answered', answers: {}, skippedKeys: ['q1', 'q2'] });
    expect(answerButton()).toBeNull();
    render({ status: 'answered', answers: { 'Older wording?': 'CSV' } });
    expect(answerButton()).toBeNull();
  });
});
