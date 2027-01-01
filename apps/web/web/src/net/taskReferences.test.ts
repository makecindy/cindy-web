// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { normalizeInputProjection } from '../inputProjection';
import type { TaskReference } from '../taskLinks';
import { BrowserNaraRuntime } from './browserRuntime';
import { isUncertainDeliveryError } from './tabSyncHub';
import { estimateTokens, type TaskReferenceContext } from './taskReferences';

const THREAD = 'dev-1::s-1';
const CAPABILITY = 'maker:input:session-reference-capability';
const AROUND = 'local-db:messages:around-client-id';
const ref = (messageClientId: string, deviceId = 'dev-2'): TaskReference => ({
  sessionId: 's-2',
  messageClientId,
  deviceId,
});
const hostError = (code: string, message = 'refused') =>
  Object.assign(new Error(`[${code}] ${message}`), { code: 'IPC_ERROR' });
const offline = () => Object.assign(new Error('Device is offline'), { code: 'DEVICE_OFFLINE' });

type Queued = {
  text: string;
  sessionRefs?: TaskReference[];
  trustedSessionReferenceContexts?: TaskReferenceContext[];
};
type Reply = (deviceId: string, args: readonly unknown[]) => unknown;

describe('messages of other tasks sent along', () => {
  let runtime: BrowserNaraRuntime;
  let replies: Record<string, Reply>;
  let calls: { deviceId: string; channel: string; args: readonly unknown[] }[];
  const sent = (channel: string) => calls.filter((call) => call.channel === channel);
  const queued = (channel = 'maker:input:enqueue') => sent(channel).at(-1)!.args[1] as Queued;
  const send = (taskReferences: TaskReference[], text = 'Compare these') =>
    runtime.sendMessage(THREAD, text, 'send', [], { taskReferences });
  const row = (args: readonly unknown[], extra: Record<string, unknown> = {}) => [
    {
      sessionId: args[0],
      clientId: args[1],
      role: 'assistant',
      content: `text of ${String(args[1])}`,
      createdAt: '2026-01-02T00:00:00.000Z',
      ...extra,
    },
  ];

  beforeEach(() => {
    runtime = new BrowserNaraRuntime();
    calls = [];
    replies = {
      'local-db:sessions:get': (_device, [id]) => ({ id, title: `Task ${String(id)}`, workingDir: '/w' }),
      [AROUND]: (_device, args) => row(args),
      [CAPABILITY]: () => ({ supported: true, version: 1 }),
      'fs:stat-path': () => ({ resolvedPath: '/w' }),
      'maker:create-session': () => ({ sessionId: 's-new' }),
      'maker:session:create-and-enqueue': () => ({ status: 'created' }),
      'maker:input:enqueue': () => ({ pendingQueue: [], queuePaused: false }),
      'maker:input:steer': () => true,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(runtime.controller, 'subscribe').mockResolvedValue(undefined);
    vi.spyOn(runtime.controller, 'invoke').mockImplementation(async (deviceId, channel, args) => {
      calls.push({ deviceId, channel, args: args ?? [] });
      return (await replies[channel]?.(deviceId, args ?? [])) as never;
    });
  });
  afterEach(() => {
    runtime.dispose();
    vi.restoreAllMocks();
  });

  it('reads the message on its own computer and sends it with the reference', async () => {
    await send([ref('m-1')]);
    expect(sent(AROUND)).toEqual([
      expect.objectContaining({ deviceId: 'dev-2', args: ['s-2', 'm-1', { radius: 0, contentCharLimit: 8_000 }] }),
    ]);
    expect(queued()).toMatchObject({
      text: 'Compare these',
      sessionRefs: [ref('m-1')],
      trustedSessionReferenceContexts: [
        {
          ...ref('m-1'),
          title: 'Task s-2',
          source: 'device-link',
          range: 'around-anchor',
          messageCount: 1,
          truncated: false,
          messages: [{ role: 'assistant', content: 'text of m-1', createdAt: Date.parse('2026-01-02') }],
        },
      ],
    });
  });

  it('never reads a link that the composer did not name', async () => {
    await runtime.sendMessage(THREAD, 'cindy://session/s-2?message=m-1&device=dev-2');
    expect(sent(AROUND)).toHaveLength(0);
    expect(queued()).not.toHaveProperty('sessionRefs');
  });

  it('leaves out only the messages that cannot be read', async () => {
    replies[AROUND] = (deviceId, args) => {
      if (deviceId === 'dev-off') throw offline();
      if (args[1] === 'm-gone') return [];
      if (args[1] === 'm-auto') return row(args, { role: 'user', agentMeta: { autoResume: true } });
      if (args[1] === 'm-tool') return row(args, { role: 'tool' });
      return row(args);
    };
    await send([ref('m-off', 'dev-off'), ref('m-gone'), ref('m-auto'), ref('m-tool'), ref('m-1')]);
    expect(queued().sessionRefs).toEqual([ref('m-1')]);
    expect(queued().trustedSessionReferenceContexts).toHaveLength(1);
  });

  it('quotes only what the conversation shows of a message', async () => {
    const blocks = [
      { type: 'thinking', thinking: 'private thoughts' },
      { type: 'tool_result', content: 'secret output' },
      { type: 'text', text: 'The answer' },
    ];
    const contents: Record<string, unknown> = {
      'm-blocks': blocks,
      'm-json': JSON.stringify(blocks),
      'm-lead': JSON.stringify({ orcaSource: 'worker', content: 'From a worker' }),
      'm-tools': JSON.stringify(blocks.slice(0, 2)),
      'm-thinking': JSON.stringify(blocks[0]),
      'm-mixed': JSON.stringify([blocks[0], { text: 'Untyped answer' }]),
    };
    let role = 'assistant';
    replies[AROUND] = (_device, args) => row(args, { role, content: contents[String(args[1])] });
    await send(Object.keys(contents).map((id) => ref(id)));
    expect(JSON.stringify(queued().trustedSessionReferenceContexts)).not.toContain('private thoughts');
    expect(queued().trustedSessionReferenceContexts!.map(({ messages }) => messages[0]!.content)).toEqual([
      'The answer',
      'The answer',
      'From a worker',
      expect.stringContaining('Untyped answer'),
    ]);
    role = 'user';
    await send([ref('m-tools'), ref('m-blocks')]);
    expect(queued().trustedSessionReferenceContexts!.map(({ messages }) => messages[0]!.content)).toEqual([
      'The answer',
    ]);
  });

  it('does not quote stored blocks that were cut and can no longer be told apart', async () => {
    const blocks = JSON.stringify([{ type: 'thinking', thinking: 'private thoughts' }, { type: 'text', text: 'Hi' }]);
    const contents: Record<string, string> = {
      'm-tail': `…${blocks.slice(20)}`,
      'm-placeholder': '[remote content truncated: payload too large]',
      'm-text': '…the end of a long answer.',
    };
    replies[AROUND] = (_device, args) => ({
      messages: row(args, { content: contents[String(args[1])], agentMeta: { remoteContentTruncated: true } }),
    });
    await send(Object.keys(contents).map((id) => ref(id)));
    expect(queued().trustedSessionReferenceContexts).toMatchObject([
      { truncated: true, messages: [{ content: '…the end of a long answer.' }] },
    ]);
  });

  it('does not bring back a message its task has cleared', async () => {
    const clearedAt = '2026-01-03T00:00:00.000Z';
    for (const value of [clearedAt, Date.parse(clearedAt), Date.parse(clearedAt) / 1_000]) {
      replies['local-db:sessions:get'] = (_device, [id]) => ({ id, clearedAt: value });
      await send([ref('m-1')]);
      expect(queued()).not.toHaveProperty('trustedSessionReferenceContexts');
    }
  });

  it('sends the text alone to a computer that takes no references', async () => {
    replies[CAPABILITY] = () => {
      throw hostError('CHANNEL_NOT_ALLOWED', CAPABILITY);
    };
    await send([ref('m-1')]);
    expect(sent(AROUND)).toHaveLength(0);
    expect(queued()).toMatchObject({ text: 'Compare these' });
    expect(queued()).not.toHaveProperty('sessionRefs');
  });

  it('sends nothing, and creates no task, while the computer cannot be asked', async () => {
    replies[CAPABILITY] = () => {
      throw offline();
    };
    const error = await send([ref('m-1')]).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'DEVICE_OFFLINE' });
    expect(isUncertainDeliveryError(error)).toBe(false);
    await expect(
      runtime.createThread({ executorId: 'dev-1', workingDir: '/w', prompt: 'x', taskReferences: [ref('m-1')] }),
    ).rejects.toMatchObject({ code: 'DEVICE_OFFLINE' });
    expect(sent('maker:input:enqueue')).toHaveLength(0);
    expect(sent('maker:create-session')).toHaveLength(0);
  });

  it('keeps other tasks out of a shared task, whose computer would refuse the message', async () => {
    await runtime.sendMessage(`${sharedTaskHostPeer('share-1', 'dev-1')}::s-1`, 'x', 'send', [], {
      taskReferences: [ref('m-1')],
    });
    expect(sent(AROUND)).toHaveLength(0);
    expect(queued()).not.toHaveProperty('sessionRefs');
  });

  it.each(['长', 'a long line. '])('stays within what the computer accepts (%s)', async (text) => {
    replies[AROUND] = (_device, args) => row(args, { content: `${text.repeat(8_000)}end` });
    await send(Array.from({ length: 10 }, (_, index) => ref(`m-${index}`)));
    const contexts = queued().trustedSessionReferenceContexts!;
    expect(contexts).toHaveLength(8);
    expect(queued().sessionRefs).toHaveLength(8);
    expect(contexts.every(({ messages, truncated }) => truncated && messages[0]!.content.endsWith('end'))).toBe(true);
    const payload = JSON.stringify({ version: 1, kind: 'quoted_session_references', references: contexts });
    expect(estimateTokens(payload)).toBeLessThanOrEqual(8_000 - 128);
  });

  it('goes along with the first message of a new task, with and without a worktree', async () => {
    const payload = {
      executorId: 'dev-1',
      workingDir: '/w',
      model: 'opus',
      prompt: 'x',
      taskReferences: [ref('m-1')],
    };
    await runtime.createThread(payload);
    expect(queued().sessionRefs).toEqual([ref('m-1')]);
    await runtime.createThread({ ...payload, worktree: { baseRepo: '/w', sourceBranch: 'main' } } as never);
    const request = sent('maker:session:create-and-enqueue')[0]!.args[0] as { firstMessage: Queued };
    expect(request.firstMessage.trustedSessionReferenceContexts).toHaveLength(1);
  });

  it('gives a queued message its references again when it is steered', async () => {
    await send([ref('m-1')], 'cindy://session/s-2?message=m-1&device=dev-2');
    const { trustedSessionReferenceContexts: _contexts, ...stored } = queued();
    const [item] = normalizeInputProjection({ pendingQueue: [stored] })!.pendingQueue;
    await runtime.steerQueuedInput(THREAD, item!);
    expect(queued('maker:input:steer')).toMatchObject({
      sessionRefs: [ref('m-1')],
      trustedSessionReferenceContexts: [{ messageClientId: 'm-1' }],
    });
  });

  describe('what the composer is told', () => {
    const preview = (messageClientId: string | null = 'm-1') =>
      runtime.previewTaskLink('dev-1', { sessionId: 's-2', messageClientId, deviceId: 'dev-2' });

    it('names the task, also when only its message is gone', async () => {
      expect(await preview()).toEqual({ title: 'Task s-2', state: 'ready' });
      expect(await preview(null)).toEqual({ title: 'Task s-2', state: 'ready' });
      replies[AROUND] = () => [];
      expect(await preview()).toEqual({ title: 'Task s-2', state: 'missing' });
    });

    it.each([
      ['a task that is gone', () => null, 'missing'],
      ['a deleted task', () => ({ id: 's-2', status: 'deleted' }), 'missing'],
      ['a computer that is away', offline, 'offline'],
      ['a page that is still connecting', () => Object.assign(new Error('x'), { code: 'CONTROLLER_NOT_STARTED' }), 'offline'],
      ['a computer that says no', () => hostError('PERMISSION_DENIED'), 'unreadable'],
      ['a computer without the channel', () => hostError('CHANNEL_NOT_ALLOWED'), 'outdated'],
    ])('tells of %s', async (_name, answer, state) => {
      replies['local-db:sessions:get'] = () => {
        const reply = answer();
        if (reply instanceof Error) throw reply;
        return reply;
      };
      expect(await preview()).toEqual({ title: null, state });
    });

    it('tells when the computer the message goes to is too old, which a link to a task does not need', async () => {
      replies[CAPABILITY] = () => {
        throw hostError('CHANNEL_NOT_ALLOWED');
      };
      expect(await preview()).toEqual({ title: 'Task s-2', state: 'outdated' });
      expect(await preview(null)).toEqual({ title: 'Task s-2', state: 'ready' });
    });
  });
});
