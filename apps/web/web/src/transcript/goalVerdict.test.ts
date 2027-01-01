import { expect, it } from 'vitest';
import { buildUsageDisplay } from '../components/MessageActionBar';
import { computeTranscriptActionMeta } from '../components/thread/useThreadTranscriptHelpers';
import { buildTranscriptItems, type LiveStreamingInput } from '../transcriptModel';
import type { RawMessage } from '../types';
import { withoutGoalVerdict } from './goalVerdict';

const VERDICT = '```json\n{"goal_status":"complete","reason":"All tests pass"}\n```';
const SETUP_VERDICT = '```json\n{"goal_setup":true,"objective":"Ship fix"}\n```';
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
  for (const block of [VERDICT, SETUP_VERDICT]) {
    const full = `All done.\n\n${block}`;
    for (let end = full.indexOf(':') + 1; end <= full.length; end += 1) {
      expect(texts([], live(full.slice(0, end)))).toEqual(['All done.']);
    }
  }
});

it('keeps non-verdict goal_status and goal_setup JSON visible while streaming and aligns casing', () => {
  const nonVerdicts = [
    'Row: {"goal_status":"in_progress"}',
    'Row: {"goal_status":"in',
    'Row: {"goal_status":"pending"}',
    'Row: {"goal_status":"com"}',
    'Row: {"goal_status":"complete_v2"}',
    'Row: {"goal_setup":false}',
    'Row: {"goal_setup":todo}',
    'Row: {"goal_setup":true_flag}',
    'Check goal_state:\n\n{"GOAL_STATUS":"complete"}',
  ];
  for (const sample of nonVerdicts) {
    expect(withoutGoalVerdict(sample, true)).toBe(sample);
    expect(withoutGoalVerdict(sample, false)).toBe(sample);
  }
  const upperEnum = 'All done.\n\n```JSON\n{"goal_status":"COMPLETE"}\n```';
  expect(withoutGoalVerdict(upperEnum, true)).toBe('All done.');
  expect(withoutGoalVerdict(upperEnum, false)).toBe('All done.');
  const jsoncSetup = 'All done.\n\n```jsonc\n{"goal_setup":true /* started */, "goal":"Ship"}\n```';
  for (let end = jsoncSetup.indexOf(':') + 1; end <= jsoncSetup.length; end += 1) {
    expect(withoutGoalVerdict(jsoncSetup.slice(0, end), true)).toBe('All done.');
  }
  expect(withoutGoalVerdict(jsoncSetup, false)).toBe('All done.');
});

it('hides a verdict whose reason contains braces, saved or streaming', () => {
  for (const reason of ['Use {value}', 'Use {"a":1} and {b', 'Close } first', 'Say \\"{done}\\"']) {
    const full = `All done.\n\n\`\`\`json\n{"goal_status":"complete","reason":"${reason.replaceAll('"a"', '\\"a\\"')}"}\n\`\`\``;
    expect(withoutGoalVerdict(full)).toBe('All done.');
    for (let end = full.indexOf(':') + 1; end <= full.length; end += 1) {
      expect(withoutGoalVerdict(full.slice(0, end), true)).toBe('All done.');
    }
  }
});

it('keeps business JSON that has a goal status among its own fields', () => {
  for (const sample of [
    '```json\n{"goal_status":"complete","id":7}\n```',
    'Row: {"id":7,"goal_status":"complete"}',
    '{"goal_setup":true,"theme":"dark"}',
  ]) {
    expect(withoutGoalVerdict(sample)).toBe(sample);
    expect(withoutGoalVerdict(sample, true)).toBe(sample);
  }
});

it('handles live verdict tails and whitespace-heavy non-verdicts in linear time', () => {
  // Edge cases for the linear live-tail scanner: nested/preceding braces, closing backtick counts,
  // case-insensitive fences, and leading closing braces.
  expect(withoutGoalVerdict('All done.\n\n```JsonC\n{"goal_status":"complete"}\n``', true)).toBe('All done.');
  expect(withoutGoalVerdict('All done.\n\n{"goal_status":"complete"}   ````', true)).toBe(
    'All done.\n\n{"goal_status":"complete"}   ````',
  );
  expect(withoutGoalVerdict('{"goal_status":"in_progress"}\n\n{"goal_status":"complete"}', true)).toBe(
    '{"goal_status":"in_progress"}',
  );
  expect(withoutGoalVerdict('} {"goal_status":"complete"}', true)).toBe('}');
  expect(withoutGoalVerdict('All done.\n\n{"goal_status":   }', true)).toBe('All done.\n\n{"goal_status":   }');
  expect(withoutGoalVerdict('All done.\n\n{"goal_status":   ', true)).toBe('All done.');
  expect(withoutGoalVerdict('All done. json\n{"goal_status":"complete"}', true)).toBe('All done. json');
  expect(withoutGoalVerdict('Note { "a": 1, {"goal_status":"complete"}', true)).toBe('Note { "a": 1,');
  expect(withoutGoalVerdict('All done.\n\n{"goal_status":"complete"}\u00a0```\u00a0', true)).toBe('All done.');

  // Adversarial inputs that previously caused O(N^2) / O(N^3) regex backtracking in LIVE_VERDICT_TAIL_RE.
  const trailingSpaces = `{"goal_status":"complete"}${' '.repeat(40_000)}x`;
  const midSpaces = `{"goal_status":${' '.repeat(40_000)}}x`;
  const unclosedMidSpaces = `{"goal_status":${' '.repeat(40_000)}x`;
  const combined = `{"goal_status":${' '.repeat(20_000)}"complete"}${' '.repeat(20_000)}\`\`\`${' '.repeat(20_000)}x`;
  const repeatedOpens = '{"goal_status":'.repeat(10_000) + 'x';
  const validSpaced = `All done.\n\n{"goal_status":${' '.repeat(20_000)}"complete"${' '.repeat(20_000)}}`;

  const start = performance.now();
  expect(withoutGoalVerdict(trailingSpaces, true)).toBe(trailingSpaces);
  expect(withoutGoalVerdict(midSpaces, true)).toBe(midSpaces);
  expect(withoutGoalVerdict(unclosedMidSpaces, true)).toBe(unclosedMidSpaces);
  expect(withoutGoalVerdict(combined, true)).toBe(combined);
  expect(withoutGoalVerdict(repeatedOpens, true)).toBe(repeatedOpens);
  expect(withoutGoalVerdict(validSpaced, true)).toBe('All done.');
  expect(performance.now() - start).toBeLessThan(200);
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

it('clears stale estimate flags, preserves visible rawDetails on video settlement fallback, and skips failed attempts when crediting hidden verdicts', () => {
  // 1. Actual cost on hidden verdict clears earlier isEstimate: true from the visible reply.
  const actualAfterEstimate = buildTranscriptItems([
    { id: 'u1', role: 'user', content: 'Go' },
    {
      ...reply('a1', 'All done.'),
      agentMeta: {
        turnCostUsd: 0.02,
        turnCostIsEstimate: true,
        turnUsageDetails: { totalTokens: 20 },
      },
    },
    {
      ...reply('b1', VERDICT),
      agentMeta: {
        userTurnCostUsd: 0.05,
        userTurnCostIsEstimate: false,
        turnUsageDetails: { totalTokens: 40 },
        turnCompleted: true,
      },
    },
  ]);
  const creditedActual = actualAfterEstimate.find((item) => item.kind === 'assistant');
  expect(creditedActual?.kind === 'assistant' && creditedActual.usage?.isEstimate).toBeUndefined();
  expect(creditedActual?.kind === 'assistant' && creditedActual.usage?.money?.amount).toBe(0.05);
  const display = buildUsageDisplay(
    creditedActual?.kind === 'assistant' ? creditedActual.usage : undefined,
    (key, params) => (params?.cost ? `${key}:${params.cost}` : key),
  );
  expect(display?.label).toBe('$0.05');
  expect(display?.tooltip).toContain('messageActionBar.turnCost\n');

  // 2. Fallback video settlements on a hidden verdict merge rawDetails instead of wiping visible reply details.
  const fallbackSettlement = buildTranscriptItems([
    { id: 'u2', role: 'user', content: 'Render clip' },
    {
      ...reply('a2', 'Clip ready.'),
      agentMeta: {
        turnCostUsd: 0.12,
        turnUsageDetails: {
          totalTokens: 100,
          outputTokens: 40,
          durationMs: 2_000,
          additionalCosts: [{ amount: 0.03, currency: 'USD', kind: 'actual-cost', approximate: false }],
          videoSettlements: [{ model: 'veo', currency: 'USD', state: 'complete', chargedAmount: '0.30' }],
        },
      },
    },
    {
      ...reply('b2', VERDICT),
      agentMeta: { turnCompleted: true },
    },
  ]);
  const creditedVideo = fallbackSettlement.find((item) => item.kind === 'assistant');
  expect(creditedVideo?.kind === 'assistant' && creditedVideo.usage?.rawDetails).toMatchObject({
    outputTokens: 40,
    durationMs: 2_000,
    additionalCosts: [{ amount: 0.03, currency: 'USD', kind: 'actual-cost', approximate: false }],
    videoSettlements: [{ model: 'veo', currency: 'USD', state: 'complete', chargedAmount: '0.30' }],
  });
  const videoDisplay = buildUsageDisplay(
    creditedVideo?.kind === 'assistant' ? creditedVideo.usage : undefined,
    (key, params) => (params?.rate ? `${key}:${params.rate}` : key),
  );
  expect(videoDisplay?.label).toBe('$0.09 + $0.03');
  expect(videoDisplay?.tooltip).toContain('thread.liveRate.rate:20');

  // 2b. Mid-turn history (no user boundary) does not mix earlier durationMs with a verdict's outputTokens.
  const midTurnNoDuration = buildTranscriptItems([
    {
      ...reply('a2b', 'Done.'),
      agentMeta: {
        turnUsageDetails: {
          totalTokens: 100,
          outputTokens: 50,
          durationMs: 1_000,
        },
      },
    },
    {
      ...reply('b2b', VERDICT),
      agentMeta: {
        turnUsageDetails: {
          totalTokens: 10,
          outputTokens: 5,
        },
        turnCompleted: true,
      },
    },
  ]);
  const creditedMidTurn = midTurnNoDuration.find((item) => item.kind === 'assistant');
  expect(creditedMidTurn?.kind === 'assistant' && creditedMidTurn.usage?.rawDetails).toEqual({
    totalTokens: 10,
    outputTokens: 5,
  });
  const midTurnDisplay = buildUsageDisplay(
    creditedMidTurn?.kind === 'assistant' ? creditedMidTurn.usage : undefined,
    (key, params) => (params?.rate ? `${key}:${params.rate}` : key),
  );
  expect(midTurnDisplay?.tooltip).not.toContain('messageActionBar.usage.speed');

  // 2c. Settlement-only verdict with durationMs does not overwrite visible reply's durationMs.
  const settlementWithDuration = buildTranscriptItems([
    {
      ...reply('a2c', 'Done.'),
      agentMeta: {
        turnUsageDetails: {
          totalTokens: 100,
          outputTokens: 50,
          durationMs: 1_000,
        },
      },
    },
    {
      ...reply('b2c', VERDICT),
      agentMeta: {
        turnUsageDetails: {
          durationMs: 5_000,
          videoSettlements: [{ model: 'veo', currency: 'USD', state: 'complete', chargedAmount: '0.30' }],
        },
        turnCompleted: true,
      },
    },
  ]);
  const creditedSettlement = settlementWithDuration.find((item) => item.kind === 'assistant');
  const settlementDisplay = buildUsageDisplay(
    creditedSettlement?.kind === 'assistant' ? creditedSettlement.usage : undefined,
    (key, params) => (params?.rate ? `${key}:${params.rate}` : key),
  );
  expect(settlementDisplay?.tooltip).toContain('thread.liveRate.rate:50');

  // 2d. Mid-turn money-only verdict retains visible reply timing while dropping obsolete cost parts.
  const midTurnMoneyOnly = buildTranscriptItems([
    {
      ...reply('a2d', 'Done.'),
      agentMeta: {
        turnCostUsd: 0.02,
        turnCostIsEstimate: true,
        turnUsageDetails: {
          totalTokens: 100,
          outputTokens: 50,
          durationMs: 1_000,
          additionalCosts: [{ amount: 0.01, currency: 'USD', kind: 'actual-cost', approximate: false }],
        },
      },
    },
    {
      ...reply('b2d', VERDICT),
      agentMeta: {
        userTurnCostUsd: 0.05,
        userTurnCostIsEstimate: false,
        turnCompleted: true,
      },
    },
  ]);
  const creditedMoneyOnly = midTurnMoneyOnly.find((item) => item.kind === 'assistant');
  const moneyOnlyDisplay = buildUsageDisplay(
    creditedMoneyOnly?.kind === 'assistant' ? creditedMoneyOnly.usage : undefined,
    (key, params) => (params?.rate ? `${key}:${params.rate}` : key),
  );
  expect(moneyOnlyDisplay?.label).toBe('$0.05');
  expect(moneyOnlyDisplay?.tooltip).toContain('thread.liveRate.rate:50');

  // 3. A failed sampling attempt between visible reply and hidden verdict is skipped.
  const withFailedAttempt = buildTranscriptItems([
    { id: 'u3', role: 'user', content: 'Finish' },
    { ...reply('a3', 'All done.'), agentMeta: { turnUsageDetails: { totalTokens: 20 } } },
    {
      ...reply('f3', 'Interrupted partial retry'),
      agentMeta: { failedSamplingAttempt: true, turnUsageDetails: { totalTokens: 10 } },
    },
    {
      ...reply('b3', VERDICT),
      agentMeta: { turnUsageDetails: { totalTokens: 30 }, turnCompleted: true },
    },
  ]);
  const assistants = withFailedAttempt.filter(
    (item): item is Extract<(typeof withFailedAttempt)[number], { kind: 'assistant' }> =>
      item.kind === 'assistant',
  );
  expect(assistants).toHaveLength(2);
  expect(assistants[0]).toMatchObject({
    text: 'All done.',
    turnCompleted: true,
    usage: { totalTokens: 60 },
  });
  expect(assistants[1]).toMatchObject({
    text: 'Interrupted partial retry',
    failedAttempt: true,
  });
  expect(assistants[1]?.turnCompleted).toBeUndefined();
  expect(assistants[1]?.usage?.totalTokens).toBe(30);

  // 4. A failed sampling attempt whose only text is a verdict does not credit turnCompleted.
  const failedVerdict = buildTranscriptItems([
    { id: 'u4', role: 'user', content: 'Try' },
    { ...reply('a4', 'Working on it.'), agentMeta: { turnUsageDetails: { totalTokens: 20 } } },
    {
      ...reply('f4', VERDICT),
      agentMeta: { failedSamplingAttempt: true, turnCompleted: true, turnUsageDetails: { totalTokens: 5 } },
    },
  ]);
  const visibleAfterFailedVerdict = failedVerdict.find((item) => item.kind === 'assistant');
  expect(visibleAfterFailedVerdict?.kind === 'assistant' && visibleAfterFailedVerdict.turnCompleted).toBeUndefined();
  expect(visibleAfterFailedVerdict?.kind === 'assistant' && visibleAfterFailedVerdict.usage?.totalTokens).toBe(20);
});

it('credits what a verdict-only reply saved to the visible reply before it', () => {
  const memory = (title: string) => ({ kind: 'memory', key: title, title, action: 'created' });
  const items = buildTranscriptItems([
    { id: 'u1', role: 'user', content: 'Finish' },
    { ...reply('a1', 'All done.'), agentMeta: { botLearning: [memory('One')] } },
    { ...reply('b1', VERDICT), agentMeta: { botLearning: [memory('Two')] } },
  ]);
  const visible = items.find((item) => item.kind === 'assistant');
  expect(visible?.kind === 'assistant' && visible.learned?.map((item) => item.title)).toEqual(['One', 'Two']);
});
