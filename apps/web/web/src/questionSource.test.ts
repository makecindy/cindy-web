import { describe, expect, it } from 'vitest';
import { findQuestionSource } from './questionSource';
import { buildTranscriptItems } from './transcriptModel';
import type { PendingInteractionEntry, RawMessage } from './types';

const row = (clientId: string, role: string, content: unknown): RawMessage => ({ id: `row-${clientId}`, clientId, role, content });
const ask = (requestId: string) =>
  row(`ask-${requestId}`, 'ask_user', JSON.stringify({ requestId, status: 'pending', questions: [{ question: 'Which one?' }] }));
const entry = (requestId: string, question = 'Which one?', persistId?: string): PendingInteractionEntry => ({
  ...(persistId ? { persistId } : {}),
  request: { kind: 'ask_user_question', requestId, delivery: 'async', questions: [{ question }] },
});
const find = (waiting: PendingInteractionEntry, messages: RawMessage[]) =>
  findQuestionSource(
    waiting,
    messages,
    buildTranscriptItems(messages, null, false, { pendingInteractionIds: new Set([waiting.request!.requestId!]) }),
  );

describe('findQuestionSource', () => {
  it('leads to the text before the question once the conversation went on', () => {
    const before = [row('u', 'user', 'Go'), row('a1', 'assistant', 'Two options exist.'), ask('q')];
    expect(find(entry('q'), before)).toBeNull();
    const after = [...before, row('a2', 'assistant', 'Going on meanwhile.')];
    expect(find(entry('q'), after)).toBe('a1');
    expect(find(entry('other', 'Which one?', 'ask-q'), after)).toBe('a1');
  });

  it('skips messages the conversation does not show', () => {
    const messages = [
      row('u', 'user', 'Go'),
      row('a1', 'assistant', 'Two options exist.'),
      row('blank', 'assistant', ' '),
      row('t', 'tool_use', JSON.stringify({ toolName: 'Bash', input: { command: 'ls' } })),
      ask('q'),
      row('a2', 'assistant', 'Going on meanwhile.'),
    ];
    expect(find(entry('q'), messages)).toBe('a1');
  });

  it('goes back to the request when nothing was said before the question', () => {
    const messages = [row('u', 'user', 'Go'), ask('q'), row('a2', 'assistant', 'Going on meanwhile.')];
    expect(find(entry('q'), messages)).toBe('u');
  });

  it('goes back to a request that is only an attachment', () => {
    const messages = [
      row('u1', 'user', 'Go'),
      row('a1', 'assistant', 'Done.'),
      row('u2', 'user', JSON.stringify({ text: '', files: [{ path: '/tmp/plan.pdf', name: 'plan.pdf' }] })),
      ask('q'),
      row('a2', 'assistant', 'Going on meanwhile.'),
    ];
    expect(find(entry('q'), messages)).toBe('u2');
  });

  it('leads to the picture a question names', () => {
    const messages = [
      row('u', 'user', 'Go'),
      row('a1', 'assistant', '![draft](/tmp/draft-one.png)'),
      row('a2', 'assistant', 'What do you think?'),
      ask('q'),
    ];
    expect(find(entry('q', 'Is draft-one.png fine?'), messages)).toBe('a1');
  });

  it('has nowhere to go while the question is not in the loaded history', () => {
    expect(find(entry('q'), [row('u', 'user', 'Go'), row('a2', 'assistant', '![later](/tmp/later.png)')])).toBeNull();
  });
});
