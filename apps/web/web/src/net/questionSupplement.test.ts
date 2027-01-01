// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cardForm from '@cindy/maker-shared/ghost-card-form';
import { HISTORY_VIEW_CHANGED_CHANNEL } from '../historyView';
import {
  INTERACTION_NOT_ACCEPTED_ERROR_CODE,
  QUESTION_ALREADY_ANSWERED_ERROR_CODE,
} from '../runtimeErrorCodes';
import { resetThrottledWarningsForTest } from '../throttledWarning';
import { BrowserNaraRuntime } from './browserRuntime';

const THREAD = 'dev-1::s-1';
const supplement = {
  requestId: 'q-1',
  persistId: 'row-1',
  questions: [{ id: 'q-1', question: 'Which format?' }],
  answers: { 'q-1': 'CSV' },
};

vi.mock('@cindy/maker-shared/ghost-card-form', { spy: true });

describe('question answers the computer no longer waits for', () => {
  let runtime: BrowserNaraRuntime;
  let replies: Record<string, unknown>;
  let calls: { channel: string; args: readonly unknown[] }[];

  const sent = (channel: string) => calls.filter((call) => call.channel === channel);
  const emptyQueue = { sessionId: 's-1', pendingQueue: [], queuePaused: false };

  beforeEach(() => {
    runtime = new BrowserNaraRuntime();
    calls = [];
    replies = {
      'local-db:sessions:get': { id: 's-1', agentKind: 'claude-code', workingDir: '/w' },
      'maker:resolve-interaction': { accepted: false },
      'local-db:messages:around-client-id': [
        { clientId: 'row-1', role: 'ask_user', content: JSON.stringify({ requestId: 'q-1', status: 'cancelled' }) },
      ],
      'maker:input:enqueue': emptyQueue,
      'maker:input:steer': true,
    };
    vi.spyOn(runtime.controller, 'invoke').mockImplementation(async (_device, channel, args) => {
      calls.push({ channel, args: args ?? [] });
      const reply = replies[channel];
      if (reply instanceof Error) throw reply;
      return reply as never;
    });
  });
  afterEach(() => runtime.dispose());

  function setLive(state: { inTurn: boolean; queuePaused?: boolean }) {
    vi.spyOn(runtime.liveThreads, 'getSnapshot').mockReturnValue({
      inTurn: state.inTurn,
      inputProjection: { pendingQueue: [], queuePaused: state.queuePaused === true },
      pendingInteractions: [],
    } as never);
  }

  it('offers the answer first, then queues it as a late reply with a stable id', async () => {
    await runtime.sendQuestionSupplement(THREAD, supplement);
    await runtime.sendQuestionSupplement(THREAD, supplement);

    expect(sent('maker:resolve-interaction')[0]?.args).toEqual([
      'q-1',
      { kind: 'ask_user_question', answers: { 'q-1': 'CSV' } },
    ]);
    const queued = sent('maker:input:enqueue').map((call) => call.args[1] as Record<string, unknown>);
    expect(queued).toHaveLength(2);
    expect(queued[0]!.clientId).toMatch(/^question-reply:q-1:[0-9a-f]{64}$/);
    expect(queued[1]!.clientId).toBe(queued[0]!.clientId);
    expect(queued[0]!.text).toContain('> Which format?\n\nCSV');
    expect(queued[0]!.text).toContain('<cindy_question_context>');
    expect(queued[0]!.chatMessage).toMatchObject({ content: '> Which format?\n\nCSV' });
    expect(queued[0]!.persistedContent).not.toContain('cindy_question_context');
    expect(queued[0]!.createOpts).toMatchObject({ planMode: false });
  });

  it('steers a running task and falls back to the queue when steering is refused', async () => {
    setLive({ inTurn: true });
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(sent('maker:input:enqueue')).toHaveLength(0);
    expect((sent('maker:input:steer')[0]?.args[1] as { text: string }).text).toBe('> Which format?\n\nCSV');

    replies['maker:input:steer'] = false;
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(sent('maker:input:enqueue')).toHaveLength(1);
  });

  it('queues and resumes when the user had stopped the task', async () => {
    setLive({ inTurn: true, queuePaused: true });
    replies['maker:input:enqueue'] = { ...emptyQueue, queuePaused: true };
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(sent('maker:input:steer')).toHaveLength(0);
    expect(sent('maker:input:resume')[0]?.args).toEqual(['s-1', { resumeExecution: false }]);
  });

  it('sends nothing more when the computer took the answer after all', async () => {
    replies['maker:resolve-interaction'] = { accepted: true };
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(calls.map((call) => call.channel)).toEqual(['maker:resolve-interaction']);
  });

  it('works with an older computer that returns no receipt', async () => {
    replies['maker:resolve-interaction'] = undefined;
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(sent('maker:input:enqueue')).toHaveLength(1);
  });

  it('fails without sending when the withdrawal cannot be confirmed', async () => {
    replies['local-db:messages:around-client-id'] = new Error('offline');
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toThrow();
    replies['local-db:messages:around-client-id'] = [
      { clientId: 'row-1', role: 'ask_user', content: { requestId: 'q-1', status: 'pending' } },
    ];
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toThrow();
    await expect(
      runtime.sendQuestionSupplement(THREAD, { ...supplement, persistId: undefined }),
    ).rejects.toThrow();
    expect(sent('maker:input:enqueue')).toHaveLength(0);
  });

  it('does not send into another account', async () => {
    vi.mocked(runtime.controller.invoke).mockImplementation(async (_device, channel, args) => {
      calls.push({ channel, args: args ?? [] });
      if (channel === 'local-db:messages:around-client-id') runtime.state.scopeGeneration += 1;
      return replies[channel] as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(sent('maker:input:enqueue')).toHaveLength(0);
  });

  it('does not dispatch when the account changes while the task details load', async () => {
    vi.mocked(runtime.controller.invoke).mockImplementation(async (_device, channel, args, opts) => {
      (opts as { beforeDispatch?: () => void } | undefined)?.beforeDispatch?.();
      calls.push({ channel, args: args ?? [] });
      if (channel === 'local-db:sessions:get') runtime.state.scopeGeneration += 1;
      return replies[channel] as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(sent('maker:input:enqueue')).toHaveLength(0);
  });

  it('does not send when the account changes while a plugin form is saved', async () => {
    let saved: (ok: boolean) => void = () => {};
    const delivery = vi
      .spyOn(cardForm, 'pendingGhostCardFormDelivery')
      .mockReturnValue(new Promise((resolve) => (saved = resolve)));
    const sending = runtime.sendQuestionSupplement(THREAD, supplement);
    runtime.state.scopeGeneration += 1;
    saved(true);
    await expect(sending).rejects.toMatchObject({ code: 'ACCOUNT_SCOPE_CHANGED' });
    delivery.mockRestore();
    expect(calls).toEqual([]);
  });

  it('records which stage failed without the answer text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    resetThrottledWarningsForTest();
    replies['local-db:messages:around-client-id'] = new Error('timeout checking CSV');
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toThrow();
    replies['local-db:messages:around-client-id'] = [
      { clientId: 'row-1', role: 'ask_user', content: JSON.stringify({ requestId: 'q-1', status: 'cancelled' }) },
    ];
    replies['maker:input:enqueue'] = new Error('timeout sending CSV');
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toThrow();
    replies['maker:input:enqueue'] = { ...emptyQueue, queuePaused: true };
    replies['maker:input:resume'] = new Error('offline');
    setLive({ inTurn: false, queuePaused: true });
    await runtime.sendQuestionSupplement(THREAD, supplement);
    const logged = warn.mock.calls.filter(([label]) => label === '[nara-question] request failed');
    expect(logged.map(([, detail]) => (detail as { stage: string }).stage)).toEqual([
      'history',
      'send',
      'resume',
    ]);
    expect(JSON.stringify(logged)).not.toContain('CSV');
    warn.mockRestore();
  });

  it.each([
    { kind: 'ask_user_question', answers: { 'q-1': 'CSV' } },
    { kind: 'plan_review', behavior: 'allow', editedPlan: 'Mine' },
  ])('reports a refused $kind answer even when the request is no longer tracked here', async (decision) => {
    await expect(runtime.resolveInteraction('dev-1', 'q-1', decision)).rejects.toMatchObject({
      code: INTERACTION_NOT_ACCEPTED_ERROR_CODE,
    });
  });

  it('reports other refused decisions only to callers that ask, also through another tab', async () => {
    const cancel = { kind: 'plugin_setup', action: 'cancel', expectedRevision: 1 };
    await runtime.resolveInteraction('dev-1', 'setup-1', cancel);
    await expect(
      runtime.resolveInteraction('dev-1', 'setup-1', cancel, { requireAccepted: true }),
    ).rejects.toMatchObject({ code: INTERACTION_NOT_ACCEPTED_ERROR_CODE });

    vi.spyOn(
      runtime.state as unknown as { isFollowerProxy: () => boolean },
      'isFollowerProxy',
    ).mockReturnValue(true);
    const callRpc = vi.spyOn(runtime.state.tabHub, 'callRpc').mockResolvedValue(undefined as never);
    await runtime.resolveInteraction('dev-1', 'setup-1', cancel, { requireAccepted: true });
    expect(callRpc.mock.lastCall?.slice(0, 2)).toEqual([
      'resolveInteraction',
      ['dev-1', 'setup-1', cancel, { requireAccepted: true }],
    ]);
  });

  it('leaves the queue paused when Stop is pressed while sending', async () => {
    setLive({ inTurn: false, queuePaused: true });
    vi.mocked(runtime.controller.invoke).mockImplementation(async (_device, channel, args) => {
      calls.push({ channel, args: args ?? [] });
      if (channel === 'maker:input:enqueue') {
        runtime.state.threadStopGeneration.set(THREAD, 1);
        return { ...emptyQueue, queuePaused: true } as never;
      }
      return replies[channel] as never;
    });
    await runtime.sendQuestionSupplement(THREAD, supplement);
    expect(sent('maker:input:enqueue')).toHaveLength(1);
    expect(sent('maker:input:resume')).toHaveLength(0);
  });

  it('keeps the draft unsent when a plugin form cannot be saved', async () => {
    const delivery = vi.spyOn(cardForm, 'pendingGhostCardFormDelivery').mockReturnValue(Promise.resolve(false));
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).rejects.toThrow();
    delivery.mockRestore();
    expect(calls).toEqual([]);
  });

  it('counts text the computer holds as unsent as handed over', async () => {
    let retainedClientId = '';
    vi.mocked(runtime.controller.invoke).mockImplementation(async (_device, channel, args) => {
      calls.push({ channel, args: args ?? [] });
      if (channel === 'maker:input:enqueue') {
        const queued = args?.[1] as { clientId: string; text: string };
        retainedClientId = queued.clientId;
        return {
          ...emptyQueue,
          unsentInputs: [{ generation: 'gen-1', item: { clientId: queued.clientId, text: queued.text } }],
        } as never;
      }
      if (channel === 'local-db:messages:around-client-id' && args?.[1] !== 'row-1') {
        return [] as never;
      }
      return replies[channel] as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, supplement)).resolves.toBeUndefined();
    expect(retainedClientId).toMatch(/^question-reply:q-1:[0-9a-f]{64}$/);
    expect(
      runtime.liveThreads.getSnapshot(THREAD)?.inputProjection?.unsentInputs,
    ).toMatchObject([{ generation: 'gen-1', item: { clientId: retainedClientId } }]);
  });

  it('keeps a pending async question when the computer refuses the answer', async () => {
    runtime.liveThreads.applyRemotePush('dev-1', 'maker:interaction-request', {
      sessionId: 's-1',
      persistId: 'row-1',
      request: { requestId: 'q-1', kind: 'ask_user_question', delivery: 'async', questions: supplement.questions },
    });
    await expect(
      runtime.resolveInteraction('dev-1', 'q-1', { kind: 'ask_user_question', answers: { 'q-1': 'CSV' } }),
    ).rejects.toMatchObject({ code: INTERACTION_NOT_ACCEPTED_ERROR_CODE });
    expect(runtime.liveThreads.getSnapshot(THREAD)?.pendingInteractions).toMatchObject([{ persistId: 'row-1' }]);

    await runtime.resolveInteraction('dev-1', 'q-1', { kind: 'ask_user_question', answers: {} });
    expect(runtime.liveThreads.getSnapshot(THREAD)?.pendingInteractions).toEqual([]);
  });
});

describe('answers to questions from the history', () => {
  const past = { ...supplement, followUp: true };
  const other = { ...past, answers: { 'q-1': 'PDF' } };
  let runtime: BrowserNaraRuntime;
  let host: {
    pending: unknown[];
    accepted: boolean | undefined;
    row: Record<string, unknown>;
    rows: { clientId: string; role: string; content: string }[];
    queue: { clientId: string; text: string }[];
    steering: string[];
    recovery: { kind: string; clientId: string } | null;
    paused: boolean;
    dispatched: { clientId: string } | null;
    fail: string | null;
    restored?: string[];
  };
  let calls: string[];
  let sentOpts: unknown;

  function connect(): BrowserNaraRuntime {
    const next = new BrowserNaraRuntime();
    vi.spyOn(next.controller, 'invoke').mockImplementation(async (_device, channel, args, opts) => {
      (opts as { beforeDispatch?: () => void } | undefined)?.beforeDispatch?.();
      calls.push(channel);
      if (host.fail === channel) throw new Error('timeout');
      const projection = () => ({
        sessionId: 's-1',
        pendingQueue: [...host.queue],
        queuePaused: host.paused,
        recovery: host.recovery,
        dispatchedInput: host.dispatched,
        queueSnapshot: { host: 'h', sequence: 1, pendingSteerClientIds: host.steering },
      });
      switch (channel) {
        case 'local-db:sessions:get':
          return { id: 's-1', agentKind: 'claude-code', workingDir: '/w' } as never;
        case 'maker:get-pending-interactions':
          return host.pending as never;
        case 'maker:resolve-interaction':
          return (host.accepted === undefined ? undefined : { accepted: host.accepted }) as never;
        case 'local-db:messages:list': {
          const { limit, before } = args?.[1] as { limit: number; before?: string };
          const all = [
            { clientId: 'row-1', role: 'ask_user', content: JSON.stringify(host.row) },
            ...host.rows,
          ].map((row, index) => ({ ...row, id: `m-${index}`, rowid: index, createdAt: 1_000 + index }));
          const end = before ? all.findIndex((row) => row.id === before) : all.length;
          return all.slice(Math.max(0, end - limit), end).reverse() as never;
        }
        case 'maker:input:enqueue':
          host.queue.push(args?.[1] as { clientId: string; text: string });
          sentOpts = args?.[2];
          return projection() as never;
        case 'maker:input:resume':
          host.paused = false;
          return projection() as never;
        case 'maker:input:get-projection':
          return {
            ...projection(),
            ...(host.restored ? { restoredQuestionClientIds: host.restored, restoredQuestionBatch: 'b' } : {}),
          } as never;
        default:
          throw Object.assign(new Error('[UNSUPPORTED_CAPABILITY] unknown'), {
            code: 'UNSUPPORTED_CAPABILITY',
          });
      }
    });
    return next;
  }

  beforeEach(() => {
    calls = [];
    host = {
      pending: [],
      accepted: true,
      row: { requestId: 'q-1', status: 'expired', questions: past.questions },
      rows: [],
      queue: [],
      steering: [],
      recovery: null,
      paused: false,
      dispatched: null,
      fail: null,
    };
    runtime = connect();
  });
  afterEach(() => runtime.dispose());

  it('sends the answer once as a late reply, also after a reload', async () => {
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(host.queue).toHaveLength(1);
    const [reply] = host.queue;
    expect(reply!.clientId).toMatch(/^question-reply:followup:q-1:[0-9a-f]{64}$/);
    expect(reply!.text).toContain('> Which format?\n\nCSV');
    expect(reply!.text).toContain('<cindy_question_context>');
    expect(calls).not.toContain('maker:resolve-interaction');

    host.rows = [{ clientId: reply!.clientId, role: 'user', content: 'CSV' }];
    host.queue = [];
    runtime.dispose();
    runtime = connect();
    const events: unknown[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(events).toContainEqual({
      type: 'remote-push',
      data: expect.objectContaining({
        channel: HISTORY_VIEW_CHANGED_CHANNEL,
        payload: { sessionId: 's-1' },
      }),
    });
    await expect(runtime.sendQuestionSupplement(THREAD, other)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(0);
  });

  it.each([
    ['waiting in the queue', 'question-reply:followup:q-1:abc', 'queue'],
    ['still being steered', 'question-reply:followup:q-1:abc', 'steering'],
    ['held for recovery', 'question-reply:followup:q-1:abc', 'recovery'],
    ['being dispatched', 'question-reply:followup:q-1:abc', 'dispatched'],
    ['in the history', 'question-reply:followup:q-1:abc', 'rows'],
    ['sent as a supplement', 'question-reply:q-1:abc', 'rows'],
  ] as const)('refuses when another client has a reply %s', async (_name, clientId, place) => {
    if (place === 'dispatched') host.dispatched = { clientId };
    else if (place === 'recovery') host.recovery = { kind: 'queue-head', clientId };
    else if (place === 'steering') host.steering.push(clientId);
    else if (place === 'queue') host.queue.push({ clientId, text: 'PDF' });
    else host.rows.push({ clientId, role: 'user', content: 'PDF' });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(calls).not.toContain('maker:input:enqueue');
  });

  it('does not report a steered answer as delivered before the computer has it', async () => {
    vi.spyOn(runtime.liveThreads, 'getSnapshot').mockReturnValue({
      inTurn: true,
      inputProjection: { pendingQueue: [], queuePaused: false },
      pendingInteractions: [],
    } as never);
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    const steered: string[] = [];
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      if (args[1] === 'maker:input:steer') {
        steered.push((args[2]![1] as { clientId: string }).clientId);
        host.steering = [steered[0]!];
        throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' });
      }
      return (await invoke(...args)) as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow();
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow();
    expect(steered).toHaveLength(1);

    host.steering = [];
    host.rows = [{ clientId: steered[0]!, role: 'user', content: 'CSV' }];
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(steered).toHaveLength(1);
  });

  it('finds a reply anywhere in a long history', async () => {
    const chatter = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        clientId: `chatter-${count}-${index}`,
        role: 'assistant',
        content: 'working',
      }));
    host.rows = [
      ...chatter(150),
      { clientId: 'question-reply:followup:q-1:abc', role: 'user', content: 'PDF' },
      ...chatter(250),
    ];
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    host.rows = [...chatter(150), ...chatter(250)];
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(host.queue).toHaveLength(1);
  });

  it('does not repeat a queued answer once the question was settled another way', async () => {
    await runtime.sendQuestionSupplement(THREAD, past);
    host.row = { ...host.row, status: 'answered', answers: { 'q-1': 'PDF' } };
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(1);
  });

  it('gives up on a history that does not move back', async () => {
    const rows = ['a', 'b'].map((id) => ({
      id,
      clientId: id,
      role: 'assistant',
      content: 'x',
      agentMeta: { remoteRowsTrimmed: true },
    }));
    let reads = 0;
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      if (args[1] !== 'local-db:messages:list') return (await invoke(...args)) as never;
      reads += 1;
      if (reads > 20) throw new Error('endless');
      return rows as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow('not found');
    expect(host.queue).toHaveLength(0);
  });

  it('sees a reply queued while the history was read, and keeps a turn that began meanwhile', async () => {
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      const reply = await invoke(...args);
      if (args[1] === 'local-db:messages:list') {
        host.queue = [{ clientId: 'question-reply:followup:q-1:abc', text: 'PDF' }];
      }
      return reply as never;
    });
    vi.spyOn(runtime.liveThreads, 'getTurnVersion').mockReturnValueOnce(1).mockReturnValue(2);
    const apply = vi.spyOn(runtime.liveThreads, 'applyInputProjection');
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(calls).not.toContain('maker:input:enqueue');
    expect(apply.mock.calls.map((call) => call[2]?.preserveTurnState)).toEqual([true]);
  });

  it('sees a reply that went through the queue while the history was read', async () => {
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      const reply = await invoke(...args);
      if (args[1] === 'local-db:messages:list') {
        host.rows = [{ clientId: 'question-reply:followup:q-1:abc', role: 'user', content: 'PDF' }];
      }
      return reply as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(0);
  });

  it('resumes a paused queue this page had not heard of', async () => {
    host.paused = true;
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(calls.slice(-2)).toEqual(['maker:input:enqueue', 'maker:input:resume']);
  });

  it('sends only the first of two different answers given at the same time', async () => {
    const results = await Promise.allSettled([
      runtime.sendQuestionSupplement(THREAD, past),
      runtime.sendQuestionSupplement(THREAD, other),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(host.queue).toHaveLength(1);
    expect(host.queue[0]!.text).toContain('CSV');
  });

  it('answers the question itself while the computer still waits for it', async () => {
    host.pending = [{ request: { requestId: 'q-1', kind: 'ask_user_question' } }];
    await runtime.sendQuestionSupplement(THREAD, { ...past, skippedKeys: ['q-2'] });
    expect(calls).toEqual(['maker:get-pending-interactions', 'maker:resolve-interaction']);
    expect(vi.mocked(runtime.controller.invoke).mock.lastCall?.[2]).toEqual([
      'q-1',
      { kind: 'ask_user_question', answers: { 'q-1': 'CSV' }, skippedKeys: ['q-2'] },
    ]);

    host.accepted = false;
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: INTERACTION_NOT_ACCEPTED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(0);
  });

  it('does not answer after Stop was pressed', async () => {
    host.pending = [{ request: { requestId: 'q-1', kind: 'ask_user_question' } }];
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      runtime.state.threadStopGeneration.set(THREAD, 1);
      return (await invoke(...args)) as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: 'CANCELLED_BY_STOP',
    });
    expect(calls).not.toContain('maker:resolve-interaction');
  });

  it('reads the recorded question when an older computer confirms nothing', async () => {
    host.pending = [{ request: { requestId: 'q-1', kind: 'ask_user_question' } }];
    host.accepted = undefined;
    host.row.status = 'pending';
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow();
    host.row = { ...host.row, status: 'answered', answers: { 'q-1': 'CSV' } };
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(host.queue).toHaveLength(0);
    await expect(runtime.sendQuestionSupplement(THREAD, other)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(0);
    host.row = { ...host.row, status: 'expired', answers: undefined };
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(host.queue).toHaveLength(1);
  });

  it('answers only what is still open in the recorded question', async () => {
    const questions = [...past.questions, { id: 'q-2', question: 'Who gets it?' }];
    host.row = { requestId: 'q-1', status: 'answered', questions, answers: { 'q-1': 'CSV' } };
    const events: unknown[] = [];
    runtime.onEvent((event) => events.push(event));
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
    expect(host.queue).toHaveLength(0);
    expect(events).toContainEqual({
      type: 'remote-push',
      data: expect.objectContaining({
        channel: HISTORY_VIEW_CHANGED_CHANNEL,
        payload: { sessionId: 's-1' },
      }),
    });
    await runtime.sendQuestionSupplement(THREAD, {
      ...past,
      questions: [questions[1]!],
      answers: { 'q-2': 'Finance' },
    });
    expect(host.queue[0]!.text).toContain('Finance');
  });

  it.each([
    'maker:get-pending-interactions',
    'maker:input:get-projection',
    'local-db:messages:list',
  ])('sends nothing when %s cannot be read', async (channel) => {
    host.fail = channel;
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow();
    expect(host.queue).toHaveLength(0);
    host.fail = null;
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(host.queue).toHaveLength(1);
  });

  it.each([null, {}])('sends nothing when the computer shows no queue: %j', async (projection) => {
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) =>
      args[1] === 'maker:input:get-projection' ? (projection as never) : ((await invoke(...args)) as never),
    );
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toThrow();
    expect(host.queue).toHaveLength(0);
  });

  it('does not send into another account', async () => {
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      const reply = await invoke(...args);
      if (args[1] === 'local-db:messages:list') runtime.state.scopeGeneration += 1;
      return reply as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(host.queue).toHaveLength(0);
  });

  it('marks an answer to a question the computer brought back after a restart', async () => {
    const sentAt = { sendAtMs: expect.any(Number) };
    await connect().sendQuestionSupplement(THREAD, past);
    expect(sentOpts).toEqual(sentAt);
    host.queue = [];
    host.restored = ['row-2'];
    await connect().sendQuestionSupplement(THREAD, past);
    expect(sentOpts).toEqual(sentAt);
    host.queue = [];
    host.restored = ['row-2', 'row-1'];
    const runtime = connect();
    await runtime.sendQuestionSupplement(THREAD, past);
    expect(sentOpts).toEqual({ ...sentAt, restoredQuestion: true });
    // The answer to the send does not name them, which does not make them go away.
    expect(runtime.liveThreads.getSnapshot(THREAD)?.inputProjection?.restoredQuestions).toEqual({
      clientIds: ['row-2', 'row-1'],
      batch: 'b',
    });
  });

  it('passes on the refusal of a computer that already took an answer', async () => {
    const invoke = vi.mocked(runtime.controller.invoke).getMockImplementation()!;
    vi.mocked(runtime.controller.invoke).mockImplementation(async (...args) => {
      if (args[1] === 'maker:input:enqueue') {
        throw new Error('[PRECONDITION_FAILED] RESTORED_QUESTION_ALREADY_ANSWERED');
      }
      return (await invoke(...args)) as never;
    });
    await expect(runtime.sendQuestionSupplement(THREAD, past)).rejects.toMatchObject({
      code: QUESTION_ALREADY_ANSWERED_ERROR_CODE,
    });
  });
});
