import { describe, expect, it } from 'vitest';
import type { SilentTurnTopics } from '@cindy/maker-shared/silent-turn-fold';
import { findRelayFoldKeyForClientId, foldRelayRounds, type DisplayRow } from './relayFold';
import { projectSilentTurns, readSilentTurnFacts } from './silentTurns';
import { placeStartedTasks } from './startedTasks';
import { buildTranscriptItems } from './transcriptModel';
import { buildTranscriptRows } from './turnFold';
import type { RawMessage } from './types';

const SESSION = { kind: 'session', senderSessionId: 's-task', senderSessionTitle: 'Invoices' };
let clock = 0;
const row = (id: string, role: string, content: unknown, extra: Partial<RawMessage> = {}): RawMessage => ({
  id,
  clientId: id,
  role,
  content,
  createdAt: (clock += 1000),
  ...extra,
});
const letter = (id: string, meta: Record<string, unknown> = {}, content: unknown = `letter ${id}`) =>
  row(id, 'user', content, { agentMeta: { origin: SESSION, turnSilenced: true, ...meta } });
const ask = (id: string, meta: Record<string, unknown> = {}) => row(id, 'user', `ask ${id}`, { agentMeta: meta });
const reply = (id: string, text = `noted ${id}`, meta: Record<string, unknown> = {}) =>
  row(id, 'assistant', text, { agentMeta: { turnCompleted: true, ...meta } });
const call = (id: string, toolName: string, input: unknown, result?: unknown, isError = false): RawMessage[] => [
  row(`${id}-use`, 'tool_use', { toolName, toolUseId: id, input }, { toolUseId: id }),
  ...(result === undefined
    ? []
    : [
        row(`${id}-res`, 'tool_result', result, {
          toolUseId: id,
          ...(isError ? { agentMeta: { toolResultIsError: true } } : {}),
        }),
      ]),
];
const look = (id: string) => call(id, 'Read', { file_path: '/a' }, 'ok');
const send = (id: string, target: string, receipt: Record<string, unknown> | undefined = {}) =>
  call(
    id,
    'mcp__cindy_helper__call_tool',
    { name: 'send_to_session', args: {} },
    receipt && JSON.stringify({ ok: true, target_session_id: target, target_title: target, wake_kind: 'resumed', ...receipt }),
  );

function project(
  messages: RawMessage[],
  options: { topics?: SilentTurnTopics; keepOpen?: (id: string) => boolean; inTurn?: boolean; keepsOut?: (key: string) => boolean } = {},
) {
  const inTurn = options.inTurn ?? false;
  const rows = buildTranscriptRows(buildTranscriptItems(messages, null, inTurn), inTurn);
  return projectSilentTurns(rows, {
    facts: readSilentTurnFacts(messages),
    topics: options.topics ?? new Map(),
    startedTasks: placeStartedTasks(rows, 'dev-1'),
    keepsOut: options.keepsOut ?? (() => false),
    keepOpen: options.keepOpen ?? (() => false),
  });
}

const shape = (rows: readonly DisplayRow[]) =>
  rows.map((each) => {
    if (each.kind === 'relay') {
      return `${each.silent ? 'silent' : 'relay'}(${each.turnKeys.map((key) => key.replace(/^(silent-turns|relay)-/, '')).join(',')})`;
    }
    return each.kind === 'item' ? each.item.key : 'work';
  });

const folds = (messages: RawMessage[], options = {}) =>
  shape(project(messages, options).rows).some((each) => each.startsWith('silent'));

describe('projectSilentTurns', () => {
  it('folds adjacent silent turns into one row with the latest reply', () => {
    const { rows } = project([
      ask('u1'), reply('a1'),
      letter('l1'), ...look('t1'),
      letter('l2'), ...look('t2'), reply('a2', '**Noted**, 3 of 4 are in.'),
      ask('u2'), reply('a3'),
    ]);
    expect(shape(rows)).toEqual(['u1', 'a1', 'silent(l1,l2)', 'u2', 'a3']);
    const fold = rows[2];
    expect(fold?.kind === 'relay' && fold.silent?.preview).toBe('Noted, 3 of 4 are in.');
    expect(fold?.kind === 'relay' && fold.rounds).toHaveLength(2);
  });

  it('keeps everything that needs a look in view', () => {
    const turn = (...rows: RawMessage[]) => [ask('u'), reply('a'), ...rows];
    expect(folds(turn(letter('l'), reply('r')))).toBe(true);
    expect(folds(turn(letter('l', { turnSilenced: false }), reply('r')))).toBe(false);
    const failed = { ...SESSION, dispatchReceipt: { status: 'failed' } };
    expect(folds(turn(letter('l', { origin: failed }), reply('r')))).toBe(false);
    expect(folds(turn(letter('l'), reply('r', '![chart](/tmp/a.png)')))).toBe(false);
    expect(folds(turn(letter('l'), ...call('b', 'Bash', { command: 'x' }, 'boom', true), reply('r')))).toBe(false);
    expect(folds(turn(letter('l'), row('e', 'error', 'Connection lost')))).toBe(false);
    expect(folds(turn(letter('l'), row('q', 'ask_user', { requestId: 'q1', questions: [{ question: 'Pay?', options: [] }] }), reply('r')))).toBe(false);
    expect(folds(turn(letter('l'), reply('r', 'Saved', { explicitDelivery: true })))).toBe(false);
    expect(folds(turn(letter('l'), reply('r')), { keepsOut: (key: string) => key === 'r' })).toBe(false);
  });

  it('keeps a message meant for the reader in view when work follows it', () => {
    const turn = (meta: Record<string, unknown>) => [
      ask('u'), reply('a'), letter('l'), ...look('t1'),
      reply('m', 'Saved', { turnCompleted: false, ...meta }), ...look('t2'), reply('r'),
    ];
    expect(folds(turn({}))).toBe(true);
    expect(folds(turn({ explicitDelivery: true }))).toBe(false);
  });

  it('folds work read as history only when all its calls are known to have worked', () => {
    const line = (key: string, extra = {}) => ({
      kind: 'tool', key, toolName: 'Bash', descriptor: { kind: 'command', command: 'ls' }, status: 'done', ...extra,
    });
    const turn = (toolCount: number, lines?: object[]) => {
      const summary = {
        key: 'w', firstMessageId: 'x', lastMessageId: 'y', startedAtMs: clock, endedAtMs: clock + 1,
        isStreaming: false, messageCount: 2, toolCount, revision: '1', ...(lines ? { lines } : {}),
      };
      return [
        ask('u'), reply('a'), letter('l'),
        row('w', 'nara_history_work', { kind: 'history_work', key: 'w', summary }),
        reply('r'),
      ];
    };
    expect(folds(turn(2, [line('1'), line('2')]))).toBe(true);
    expect(folds(turn(2, [line('1', { repeatCount: 2 })]))).toBe(true);
    expect(folds(turn(2, [line('1'), line('2', { hasError: true })]))).toBe(false);
    expect(folds(turn(3, [line('1'), line('2')]))).toBe(false);
    expect(folds(turn(1))).toBe(false);
    expect(folds(turn(0))).toBe(true);
  });

  it('keeps a turn whose hidden question is still pending in view', () => {
    const question = row('q', 'ask_user', { requestId: 'q1', questions: [{ question: 'Pay?', options: [] }] });
    const messages = [ask('u'), reply('a'), letter('l'), question];
    const rows = buildTranscriptRows(
      buildTranscriptItems(messages, null, false, { pendingInteractionIds: new Set(['q1']) }),
      false,
    );
    const { rows: shown } = projectSilentTurns(rows, {
      facts: readSilentTurnFacts(messages),
      topics: new Map(),
      startedTasks: new Map(),
      keepsOut: () => false,
      keepOpen: () => false,
    });
    expect(shape(shown).some((each) => each.startsWith('silent'))).toBe(false);
  });

  it('keeps failed, unanswered and new tasks in view and folds a hand-over to a known task', () => {
    const turn = (...rows: RawMessage[]) => [letter('l'), ...rows, reply('r')];
    expect(folds(turn(...send('d', 's-known')))).toBe(true);
    expect(folds(turn(...send('d', 's-known', { ok: false })))).toBe(false);
    expect(folds(turn(...call('d', 'mcp__cindy_helper__send_to_session', {})))).toBe(false);
    expect(folds(turn(...send('d', 's-new', { wake_kind: 'created' })))).toBe(false);
  });

  it('keeps topics in view and folds the work of a question answered in its topic', () => {
    const topics = new Map([
      ['u1', { sessionId: 's-topic' }],
      ['r', { sessionId: 's-other' }],
    ]);
    expect(shape(project([ask('u1', { turnSilenced: true }), ...send('d', 's-topic')], { topics }).rows)).toEqual(['u1', 'silent(u1)']);
    expect(folds([ask('u1', { turnSilenced: true }), ...send('d', 's-elsewhere')], { topics })).toBe(false);
    expect(shape(project([letter('l'), ...look('t'), reply('r')], { topics }).rows)).toEqual(['silent(l)', 'r']);
  });

  it('holds a turn that is open on screen until it is let go', () => {
    const messages = [letter('l'), ...look('t'), reply('r')];
    const held = project(messages, { keepOpen: (id) => id === 'l' });
    expect(shape(held.rows)).not.toContain('silent(l)');
    expect(held.shown).toEqual(['l']);
    expect([...held.held.keys()]).toEqual(['l']);
    const folded = project(messages);
    expect(folded.shown).toEqual([]);
    expect(folded.held.size).toBe(0);
  });

  it('works next to the fold of ordinary reports and leads a link to the folded message', () => {
    const plain = { turnSilenced: false };
    const { rows } = project([
      letter('w1', plain), reply('b1'),
      letter('l1'), ...look('t1'), reply('b2'),
      letter('w2', plain), reply('b3'),
      ask('u'), reply('a'),
    ]);
    const display = foldRelayRounds(rows, false);
    expect(shape(display)).toEqual(['relay(w1)', 'silent(l1)', 'relay(w2)', 'u', 'a']);
    expect(findRelayFoldKeyForClientId(display, 'b2', new Set())).toBe('silent-turns-l1');
    expect(findRelayFoldKeyForClientId(display, 'b2', new Set(['silent-turns-l1']))).toBeNull();
  });
});
