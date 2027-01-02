import {
  APP_EXIT_INTERRUPTED_REASON,
  CONTINUE_AFTER_APP_EXIT_PROMPT,
  CONTINUE_AFTER_ERROR_PROMPT,
} from '@cindy/maker-shared/synthetic-trigger';
import {
  TURN_OUTCOME_UNKNOWN_MESSAGE,
  TURN_OUTCOME_UNKNOWN_REASON,
} from '@cindy/maker-shared/error-redaction';
import { describe, expect, it } from 'vitest';

import {
  findRetryableIgnoredError,
  isInputQuiet,
  resolveTailNotice,
  type TurnTail,
} from './tailNotice';
import type { RawMessage } from './types';

const THREAD = 'dev-1::s-1';
const STARTED = 1_800_000_000_000;
const user: RawMessage = { id: 'u1', clientId: 'u1', role: 'user', content: 'go', createdAt: STARTED };
const reply: RawMessage = { id: 'a1', clientId: 'a1', role: 'assistant', content: 'Working', createdAt: STARTED + 1 };

function interrupted(overrides: Record<string, unknown> = {}): TurnTail {
  return {
    threadId: THREAD,
    session: {
      status: 'active',
      activeTurnStartedAt: STARTED,
      interruptedTurnStartedAt: STARTED,
      lastTurnEndedAt: STARTED - 1000,
      clearedAt: null,
      ...overrides,
    },
  };
}

const ended: TurnTail = {
  threadId: THREAD,
  session: { status: 'active', activeTurnStartedAt: null, interruptedTurnStartedAt: null },
};

function errorRow(content: unknown, extra: Partial<RawMessage> = {}): RawMessage {
  return { id: 'e1', clientId: 'e1', role: 'error', content, createdAt: STARTED + 2, ...extra };
}

function question(content: Record<string, unknown>, createdAt = STARTED + 2): RawMessage {
  return { id: 'q1', clientId: 'q1', role: 'ask_user', content: JSON.stringify(content), createdAt };
}

describe('a turn cut off by the app exiting', () => {
  it('can be continued', () => {
    const notice = resolveTailNotice(interrupted(), [user, reply]);
    expect(notice).toMatchObject({
      target: { kind: 'interrupted', threadId: THREAD, startedAt: STARTED },
      error: null,
      prompt: CONTINUE_AFTER_APP_EXIT_PROMPT,
    });
  });

  it.each([
    ['the turn ended', { lastTurnEndedAt: STARTED + 5 }],
    ['a newer turn started', { activeTurnStartedAt: STARTED + 5 }],
    ['the task was cleared since', { clearedAt: new Date(STARTED + 5).toISOString() }],
    ['the task is archived', { status: 'archived' }],
    ['the computer is about to continue it', { autoContinuePending: true }],
    ['it stopped at a question', { interruptedAwaitingAnswerAt: STARTED }],
  ])('is not offered when %s', (_name, overrides) => {
    expect(resolveTailNotice(interrupted(overrides), [user, reply])).toBeNull();
  });

  it('is not offered when only the messages could be read', () => {
    expect(resolveTailNotice({ threadId: THREAD, session: null }, [user, reply])).toBeNull();
  });

  it.each([
    ['still open', { status: 'pending' }, false],
    ['closed by the exit', { status: 'cancelled' }, false],
    ['withdrawn by the agent', { status: 'cancelled', withdrawalReason: 'done' }, true],
    ['answered', { status: 'answered' }, true],
    ['not blocking', { status: 'pending', delivery: 'async' }, true],
  ])('reads a question that is %s from the messages of an older computer', (_name, content, offered) => {
    expect(resolveTailNotice(interrupted(), [user, question(content)]) !== null).toBe(offered);
  });

  it('ignores a question from an earlier turn', () => {
    const old = question({ status: 'cancelled' }, STARTED - 5000);
    expect(resolveTailNotice(interrupted(), [old, user, reply])).not.toBeNull();
  });
});

describe('a turn that ended with a saved error', () => {
  it('offers to continue after a failure that can pass', () => {
    const notice = resolveTailNotice(ended, [user, errorRow({ message: 'API Error: 503', reason: 'upstream-server-error' })]);
    expect(notice).toMatchObject({
      target: { kind: 'error', clientId: 'e1' },
      error: { text: 'API Error: 503', reason: 'upstream-server-error' },
      prompt: CONTINUE_AFTER_ERROR_PROMPT,
    });
  });

  it('shows one notice when the app exit left both an error and an open turn', () => {
    const row = errorRow({ message: 'interrupted', reason: APP_EXIT_INTERRUPTED_REASON });
    expect(resolveTailNotice(interrupted(), [user, row])).toMatchObject({
      target: { kind: 'error' },
      error: null,
      prompt: CONTINUE_AFTER_APP_EXIT_PROMPT,
    });
    const ignored = errorRow({ message: 'interrupted', reason: APP_EXIT_INTERRUPTED_REASON, dismissed: true });
    expect(resolveTailNotice(interrupted(), [user, ignored])).toBeNull();
  });

  it.each([
    ['the computer says so', interrupted({ interruptedAwaitingAnswerAt: STARTED }), []],
    ['the messages say so', interrupted(), [question({ status: 'cancelled' })]],
    [
      'a message was added to the turn after the question',
      interrupted(),
      [
        question({ status: 'cancelled' }),
        { role: 'user', clientId: 'st', content: 'also this', agentMeta: { delivery: 'steer' }, createdAt: STARTED + 2 },
      ],
    ],
    ['only the messages are known', { threadId: THREAD, session: null }, [question({ status: 'cancelled' })]],
  ])('waits for the answer instead when the app exited at a question: %s', (_name, tail, asked) => {
    const row = errorRow({ message: 'interrupted', reason: APP_EXIT_INTERRUPTED_REASON });
    expect(resolveTailNotice(tail, [user, ...asked, row])).toBeNull();
  });

  it.each([
    ['the model must change', '[IPC_ERROR] [PRECONDITION_FAILED] 请先选择已开启的伙伴模型', null],
    ['the context is full', 'prompt too large', 'context-overflow'],
    ['sign-in is needed', 'codex not authenticated: no_oauth', null],
    ['the request was refused', 'refused', 'provider-safety-refusal'],
    ['the ACP policy refused the request', 'policy refusal', 'acp-policy-refusal'],
    [
      'the refusal carries a transport prefix',
      '[IPC_ERROR] The model provider blocked this response under its safety policy.',
      null,
    ],
    ['the message may already have run', TURN_OUTCOME_UNKNOWN_MESSAGE, TURN_OUTCOME_UNKNOWN_REASON],
    ['the share is paused', '[REMOTE_AGENT_MEMBER_BUDGET_PAUSED] paused', null],
  ])('offers only Ignore when %s', (_name, message, reason) => {
    const notice = resolveTailNotice(ended, [user, errorRow({ message, ...(reason ? { reason } : {}) })]);
    expect(notice).not.toBeNull();
    expect(notice?.prompt).toBeNull();
  });

  it('says whether the message that may have run carried attachments, and never offers it again', () => {
    const row = { message: TURN_OUTCOME_UNKNOWN_MESSAGE, reason: TURN_OUTCOME_UNKNOWN_REASON };
    const withFile = { ...user, content: JSON.stringify({ text: 'go', files: [{ name: 'a.txt' }] }) };
    expect(resolveTailNotice(ended, [withFile, errorRow(row)])?.error?.hasAttachments).toBe(true);
    const withImage = { ...user, content: [{ type: 'text', text: 'go' }, { type: 'image', url: 'a.png' }] };
    expect(resolveTailNotice(ended, [withImage, errorRow(row)])?.error?.hasAttachments).toBe(true);
    expect(resolveTailNotice(ended, [withFile, user, errorRow(row)])?.error?.hasAttachments).toBeUndefined();
    expect(findRetryableIgnoredError(ended, [user, errorRow({ ...row, dismissed: true })])).toBeNull();
  });

  it('still sees the error behind a model switch, but not behind a reply', () => {
    const row = errorRow({ message: 'API Error: 503' });
    const modelSwitch: RawMessage = {
      id: 'sw',
      clientId: 'sw',
      role: 'agent_switch',
      content: { fromAgentKind: 'codex', toAgentKind: 'pi' },
      createdAt: STARTED + 3,
    };
    expect(resolveTailNotice(ended, [user, row, modelSwitch])).not.toBeNull();
    expect(resolveTailNotice(ended, [user, row, reply])).toBeNull();
    expect(resolveTailNotice(ended, [user, row, { role: 'user', clientId: 'u2', content: 'again' }])).toBeNull();
  });

  it('leaves diagnostics and engine policy errors to the transcript', () => {
    expect(resolveTailNotice(ended, [errorRow({ message: 'x', diagnosticOnly: true })])).toBeNull();
    expect(
      resolveTailNotice(ended, [
        errorRow({ message: 'x', reason: 'TURN_PERMISSION_POLICY_UNSUPPORTED:agent:pi' }),
      ]),
    ).toBeNull();
  });

  it('leaves the error alone while the computer is about to continue by itself', () => {
    const tail: TurnTail = { ...ended, session: { ...ended.session, autoContinuePending: true } };
    const content = { message: 'API Error: 503' };
    expect(resolveTailNotice(tail, [errorRow(content)])).toBeNull();
    expect(findRetryableIgnoredError(tail, [errorRow({ ...content, dismissed: true })])).toBeNull();
  });

  it.each([
    ['API Error: 503 Service Unavailable', null, true],
    ['The request failed during streaming.', 'upstream-stream-interrupted', true],
    ['Tool input was invalid', null, false],
    ['interrupted', APP_EXIT_INTERRUPTED_REASON, false],
  ])('after Ignore, "%s" (%s) can be retried: %s', (message, reason, retryable) => {
    const row = errorRow({ message, dismissed: true, ...(reason ? { reason } : {}) });
    expect(resolveTailNotice(ended, [row])).toBeNull();
    expect(findRetryableIgnoredError(ended, [row]) !== null).toBe(retryable);
  });
});

describe('isInputQuiet', () => {
  const idle = { pendingQueue: [], queuePaused: false, error: null, errorRetryText: null };

  it('needs a known, idle input state', () => {
    expect(isInputQuiet(idle, [])).toBe(true);
    expect(isInputQuiet(null, [])).toBe(false);
  });

  it('ignores an unsent message that is in the history after all', () => {
    const projection = { ...idle, unsentInputs: [{ item: { clientId: 'u1', text: 'go' } }] } as Parameters<
      typeof isInputQuiet
    >[0];
    expect(isInputQuiet(projection, [])).toBe(false);
    expect(isInputQuiet(projection, [{ id: 'u1', clientId: 'u1', role: 'user', content: 'go' }])).toBe(true);
  });

  it.each([
    { turnInProgress: true },
    { hasHiddenQueuedInput: true },
    { queuePaused: true },
    { deliveringClientIds: ['c'] },
    { queueInteractionLocks: ['execution-pause'] },
    { queueSnapshot: { host: 'h', sequence: 1, dispatchClientId: 'c' } },
    { error: 'live error' },
    { usageLimitWait: { resumeAt: 1 } },
    { networkRecoveryWait: { expiresAt: 1 } },
    { pendingQueue: [{ clientId: 'q', text: 'next' }] },
  ])('is not quiet with %j', (state) => {
    expect(isInputQuiet({ ...idle, ...state } as Parameters<typeof isInputQuiet>[0], [])).toBe(false);
  });
});
