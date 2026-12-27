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
});
