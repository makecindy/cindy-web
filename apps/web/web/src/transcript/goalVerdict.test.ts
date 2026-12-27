import { expect, it } from 'vitest';
import { computeTranscriptActionMeta } from '../components/thread/useThreadTranscriptHelpers';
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
  const numeric = 'Row: {"id":123,"goal_status":42}';
  expect(texts([reply('a', numeric)])).toEqual([numeric]);
  expect(texts([], live(numeric))).toEqual([numeric]);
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

it('never shows the verdict once its field name has streamed in', () => {
  const full = `All done.\n\n${VERDICT}`;
  for (let end = full.indexOf(':') + 1; end <= full.length; end += 1) {
    expect(texts([], live(full.slice(0, end)))).toEqual(['All done.']);
  }
});

it('keeps the final totals and the action bar on the visible reply', () => {
  const usage = (totalTokens: number) => ({ turnUsageDetails: { totalTokens } });
  const items = buildTranscriptItems([
    { id: 'u', role: 'user', content: 'Go' },
    { ...reply('a', 'All done.'), agentMeta: usage(20) },
    { id: 't', role: 'thinking', content: 'Checking the goal.' },
    { ...reply('b', VERDICT), agentMeta: { ...usage(40), turnCompleted: true } },
  ]);
  const index = items.findIndex((item) => item.kind === 'assistant');
  const totals = items[index]?.kind === 'assistant' ? items[index].usage : undefined;
  expect(totals?.totalTokens).toBe(60);
  expect(
    computeTranscriptActionMeta(items, { hasMoreOlder: false, inTurn: false, threadCanFork: true }).showBar[index],
  ).toBe(true);
});
