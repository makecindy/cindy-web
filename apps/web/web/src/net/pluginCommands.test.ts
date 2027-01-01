// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { splitGhostDirective } from '@cindy/maker-shared/ghost-command';
import { normalizeInputProjection } from '../inputProjection';
import { BrowserNaraRuntime } from './browserRuntime';
import { isUncertainDeliveryError } from './tabSyncHub';

const THREAD = 'dev-1::s-1';
const CATALOG = 'ghosts:composer-list';
const DRAW = {
  manifest: { id: 'art', name: 'Art', command: 'draw', tools: [{ name: 'paint', description: 'Paints' }] },
  enabled: true,
  namespace: null,
};

type Queued = { text: string; persistedContent: string; chatMessage: { content: string } };

describe('plugin commands on the way to the computer', () => {
  let runtime: BrowserNaraRuntime;
  let replies: Record<string, unknown>;
  let calls: { channel: string; args: readonly unknown[] }[];

  const sent = (channel: string) => calls.filter((call) => call.channel === channel);
  const queued = (channel = 'maker:input:enqueue') => sent(channel).at(-1)!.args[1] as Queued;

  beforeEach(() => {
    runtime = new BrowserNaraRuntime();
    calls = [];
    replies = {
      'local-db:sessions:get': { id: 's-1', agentKind: 'claude-code', workingDir: '/w' },
      'fs:stat-path': { resolvedPath: '/w' },
      'maker:create-session': { sessionId: 's-new' },
      'maker:session:create-and-enqueue': { status: 'created' },
      'maker:input:enqueue': { pendingQueue: [], queuePaused: false },
      'maker:input:steer': true,
      [CATALOG]: [DRAW, { manifest: { id: 'off', name: 'Off', command: 'off' }, enabled: false }],
    };
    vi.spyOn(runtime.controller, 'subscribe').mockResolvedValue(undefined);
    vi.spyOn(runtime.controller, 'invoke').mockImplementation(async (_device, channel, args) => {
      calls.push({ channel, args: args ?? [] });
      const reply = replies[channel];
      const value = typeof reply === 'function' ? reply(args) : reply;
      if (value instanceof Error) throw value;
      return (await value) as never;
    });
  });
  afterEach(() => runtime.dispose());

  it.each([
    ['send', 'maker:input:enqueue'],
    ['enqueue', 'maker:input:enqueue'],
    ['steer', 'maker:input:steer'],
  ] as const)('expands a command for the agent on %s and keeps what was typed in the history', async (mode, channel) => {
    await runtime.sendMessage(THREAD, '$draw a cat', mode);
    expect(sent(CATALOG).map((call) => call.args)).toEqual([['/w', { iconRefs: 1, omitIcons: true }]]);
    expect(splitGhostDirective(queued(channel).text)).toMatchObject({
      body: '$draw a cat',
      directive: { kind: 'command', ghostId: 'art', namespace: null },
    });
    expect(queued(channel)).toMatchObject({
      persistedContent: '$draw a cat',
      chatMessage: { content: '$draw a cat' },
    });
  });

  it('queues the expanded command when steering is refused', async () => {
    replies['maker:input:steer'] = false;
    await runtime.sendMessage(THREAD, '$draw a cat', 'steer');
    expect(queued().text).toBe(queued('maker:input:steer').text);
    expect(splitGhostDirective(queued().text)?.body).toBe('$draw a cat');
  });

  it('expands the first message of a new task, with and without a worktree', async () => {
    const payload = {
      executorId: 'dev-1',
      workingDir: '/w',
      agentKind: 'claude-code',
      model: 'opus',
      prompt: '$draw a cat',
    };
    await runtime.createThread(payload as never);
    expect(splitGhostDirective(queued().text)?.body).toBe('$draw a cat');

    await runtime.createThread({
      ...payload,
      worktree: { baseRepo: '/w', sourceBranch: 'main' },
    } as never);
    const request = sent('maker:session:create-and-enqueue')[0]!.args[0] as { firstMessage: Queued };
    expect(splitGhostDirective(request.firstMessage.text)?.body).toBe('$draw a cat');
    expect(request.firstMessage.persistedContent).toBe('$draw a cat');
  });

  it('creates no task when the plugins cannot be read', async () => {
    replies[CATALOG] = Object.assign(new Error('Not connected'), { code: 'NOT_CONNECTED' });
    await expect(
      runtime.createThread({ executorId: 'dev-1', workingDir: '/w', prompt: '$draw a cat' } as never),
    ).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(sent('maker:create-session')).toHaveLength(0);
  });

  it.each(['$nope a cat', '$off a cat', '$20 is too much', 'please $draw a cat', '$HOME'])(
    'leaves a message that names no usable plugin unchanged (%#)',
    async (text) => {
      await runtime.sendMessage(THREAD, text);
      expect(queued().text).toBe(text);
    },
  );

  it('does not ask for plugins when a message has no command', async () => {
    await runtime.sendMessage(THREAD, 'draw a cat');
    expect(sent(CATALOG)).toHaveLength(0);
  });

  it('does not ask the owner of a shared task for their plugins', async () => {
    await runtime.sendMessage(`${sharedTaskHostPeer('share-1', 'dev-1')}::s-1`, '$draw a cat');
    expect(sent(CATALOG)).toHaveLength(0);
    expect(queued().text).toBe('$draw a cat');
  });

  it('reads the queue back as it was typed, and steers it without a second lookup or expansion', async () => {
    await runtime.sendMessage(THREAD, '$draw a cat', 'enqueue');
    const full = queued().text;
    const [row] = normalizeInputProjection({ pendingQueue: [queued()] })!.pendingQueue;
    expect(row).toMatchObject({ text: '$draw a cat' });

    await runtime.sendMessage(THREAD, row!.text, 'enqueue');
    expect(queued().text).toBe(full);

    await runtime.steerQueuedInput(THREAD, row!);
    expect(queued('maker:input:steer').text).toBe(full);
    expect(queued('maker:input:steer').persistedContent).toBe('$draw a cat');
    expect(sent(CATALOG)).toHaveLength(2);
  });

  it('expands a queued command that was queued as plain text', async () => {
    await runtime.steerQueuedInput(THREAD, { clientId: 'c-1', text: '$draw a cat' });
    expect(splitGhostDirective(queued('maker:input:steer').text)?.body).toBe('$draw a cat');
  });

  it('never expands the same text twice, even when two plugins share the command', async () => {
    await runtime.sendMessage(THREAD, '$draw a cat');
    const once = queued().text;
    await runtime.sendMessage(THREAD, once);
    expect(queued().text).toBe(once);

    replies[CATALOG] = [DRAW, { ...DRAW, namespace: 'acme' }];
    await runtime.sendMessage(THREAD, '$draw a cat');
    const ambiguous = queued().text;
    expect(ambiguous).toContain('acme/art');
    await runtime.sendMessage(THREAD, ambiguous);
    expect(queued().text).toBe(ambiguous);

    await runtime.sendMessage(THREAD, '$draw a cat');
    const [row] = normalizeInputProjection({ pendingQueue: [queued()] })!.pendingQueue;
    expect(row).toMatchObject({ text: '$draw a cat' });
    await runtime.steerQueuedInput(THREAD, row!);
    expect(queued('maker:input:steer').text).toBe(ambiguous);
  });

  it('asks an older computer again without the options it refuses', async () => {
    replies[CATALOG] = (args: unknown[]) =>
      args.length > 1
        ? Object.assign(new Error('[INVALID_PARAMS] Too many arguments'), { code: 'INVALID_PARAMS' })
        : [DRAW];
    await runtime.sendMessage(THREAD, '$draw a cat');
    expect(sent(CATALOG).at(-1)!.args).toEqual(['/w']);
    expect(splitGhostDirective(queued().text)?.body).toBe('$draw a cat');
  });

  it('sends plain text to a computer without the plugin list', async () => {
    replies[CATALOG] = Object.assign(new Error('[CHANNEL_NOT_ALLOWED] nope'), {
      code: 'CHANNEL_NOT_ALLOWED',
    });
    await runtime.sendMessage(THREAD, '$draw a cat');
    expect(queued().text).toBe('$draw a cat');
  });

  it('holds the message back when the list times out, and does not call it unconfirmed', async () => {
    replies[CATALOG] = Object.assign(new Error('Invoke timed out'), { code: 'INVOKE_TIMEOUT' });
    const error = await runtime.sendMessage(THREAD, '$draw a cat').catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'INVOKE_TIMEOUT' });
    expect(isUncertainDeliveryError(error)).toBe(false);
    expect(sent('maker:input:enqueue')).toHaveLength(0);
  });

  it('confirms an earlier steer before it needs the plugins again', async () => {
    replies['maker:input:steer'] = Object.assign(new Error('Invoke timed out'), { code: 'INVOKE_TIMEOUT' });
    await runtime.sendMessage(THREAD, '$draw a cat', 'steer', [], { clientId: 'c-1' }).catch(() => null);
    replies[CATALOG] = Object.assign(new Error('Invoke timed out'), { code: 'INVOKE_TIMEOUT' });
    replies['local-db:messages:list'] = [{ id: 'm-1', clientId: 'c-1', role: 'user', content: '$draw a cat', createdAt: 1 }];
    await runtime.sendMessage(THREAD, '$draw a cat', 'steer', [], { clientId: 'c-1' });
    expect(sent(CATALOG)).toHaveLength(1);
    expect(sent('maker:input:steer')).toHaveLength(1);
  });

  it.each(['send', 'steer'] as const)('does not %s after Stop or an account change during the lookup', async (mode) => {
    const channel = mode === 'steer' ? 'maker:input:steer' : 'maker:input:enqueue';
    replies[CATALOG] = async () => {
      await runtime.abortThread(THREAD);
      return [DRAW];
    };
    await expect(runtime.sendMessage(THREAD, '$draw a cat', mode)).rejects.toMatchObject({
      code: 'CANCELLED_BY_STOP',
    });
    replies[CATALOG] = async () => {
      await runtime.abortThread(THREAD);
      throw Object.assign(new Error('Not connected'), { code: 'NOT_CONNECTED' });
    };
    await expect(runtime.sendMessage(THREAD, '$draw a cat', mode)).rejects.toMatchObject({
      code: 'CANCELLED_BY_STOP',
    });
    replies[CATALOG] = () => {
      runtime.state.scopeGeneration += 1;
      return [DRAW];
    };
    await expect(runtime.sendMessage(THREAD, '$draw a cat', mode)).rejects.toMatchObject({
      code: 'ACCOUNT_SCOPE_CHANGED',
    });
    expect(sent(channel)).toHaveLength(0);
  });
});
