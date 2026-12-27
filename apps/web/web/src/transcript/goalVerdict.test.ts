import { expect, it } from 'vitest';
import { buildTranscriptItems, type LiveStreamingInput } from '../transcriptModel';
import type { RawMessage } from '../types';

const VERDICT = '```json\n{"goal_status":"complete","reason":"All tests pass"}\n```';
const texts = (messages: RawMessage[], live?: LiveStreamingInput) =>
  buildTranscriptItems(messages, live ?? null, Boolean(live)).flatMap((item) =>
    item.kind === 'assistant' ? [item.text] : [],
  );
const reply = (id: string, content: unknown): RawMessage => ({ id, clientId: id, role: 'assistant', content });
const live = (text: string, tools: LiveStreamingInput['tools'] = []): LiveStreamingInput => ({
  text,
  thinking: '',
  tools,
  persistId: 'live-1',
});

it('leaves the goal verdict out of saved and streaming replies', () => {
  expect(texts([reply('a', `All done.\n\n${VERDICT}`)])).toEqual(['All done.']);
  expect(texts([reply('a', [{ type: 'text', text: `All done.\n\n${VERDICT}` }])])).toEqual(['All done.']);
  expect(texts([reply('a', 'All done.'), reply('b', VERDICT)])).toEqual(['All done.']);
  expect(texts([], live(`All done.\n\n${VERDICT}`))).toEqual(['All done.']);
  expect(texts([], live(`All done.\n\n${VERDICT}`, [{ name: 'Bash', input: { command: 'ls' } }]))).toEqual(['All done.']);
  const quoted = '```json\n{"status":"complete"}\n```';
  expect(texts([reply('a', quoted)])).toEqual([quoted]);
  const mention = '```json\n{"column":"goal_status"}\n```';
  expect(texts([reply('a', mention)])).toEqual([mention]);
});

it('replaces a half-saved verdict and moves the turn details to the visible reply', () => {
  expect(texts([reply('live-1', '```json\n{"goal_status":')], live(VERDICT))).toEqual([]);
  const items = buildTranscriptItems([
    {
      ...reply('a', [{ type: 'text', text: 'All done.' }, { type: 'text', text: VERDICT }]),
      agentMeta: { turnCompleted: true },
    },
  ]);
  expect(items).toMatchObject([{ kind: 'assistant', text: 'All done.', turnCompleted: true }]);
});
