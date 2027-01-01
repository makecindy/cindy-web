// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { HOST_ENDPOINTS, createEndpointInvoker, type EndpointHost } from '../net/endpoints';
import { formatNaraUrl, isOverlayRoute, parseNaraUrl, resolveBackgroundWorkspaceRoute } from '../router';
import { buildTranscriptItems } from '../transcriptModel';
import type { BuddyProfile, RawMessage, RunnerDevice } from '../types';
import { BuddyDirectModal } from './BuddyDirectModal';
import { TranscriptItemRow } from './thread/TranscriptItemRow';

const dash = { id: 'studio::dash', botId: 'dash', executorId: 'studio', name: 'Dash' } as BuddyProfile;
const cindy = {
  id: 'buddy:cindy',
  botId: 'cindy',
  executorId: 'laptop',
  name: 'Cindy (new name)',
  memberKeys: [
    { executorId: 'laptop', botId: 'cindy' },
    { executorId: 'studio', botId: 'cindy' },
  ],
} as BuddyProfile;

const item = (sequence: number, sender: string, content: string) => ({
  id: `m${sequence}`,
  sequence,
  senderBotId: sender,
  senderBotName: sender === 'dash' ? 'Dash' : 'Cindy',
  recipientBotId: sender === 'dash' ? 'cindy' : 'dash',
  recipientBotName: 'x',
  content,
  createdAt: Date.UTC(2026, 9, 1, 10, sequence),
});
const thread = {
  id: 'direct-1',
  botAId: 'cindy',
  botAName: 'Cindy',
  botBId: 'dash',
  botBName: 'Dash',
  status: 'closed' as const,
  closeReason: null as null | 'message-limit',
  messageCount: 2,
  maxMessages: 20,
  createdAt: 1,
  updatedAt: 2,
  closedAt: 3,
  messages: [item(1, 'cindy', 'Can you **hold** the canary?'), item(2, 'dash', 'Yes.')],
};

describe('reading a conversation between two buddies', () => {
  const read = (reply: () => Promise<unknown>) => {
    const invoke = vi.fn(reply);
    const host = {
      controller: { invoke },
      runOrProxy: (_m: string, _a: unknown[], run: () => Promise<unknown>) => run(),
    } as unknown as EndpointHost;
    const call = createEndpointInvoker(
      'readBuddyDirectThread',
      HOST_ENDPOINTS.readBuddyDirectThread as never,
      { runnerInvoke: 5_000 } as never,
    ) as (host: EndpointHost, ...args: unknown[]) => Promise<unknown>;
    return { invoke, call: () => call(host, 'studio', 'direct-1', 'dash') };
  };

  it('asks for the conversation as the buddy whose chat it is', async () => {
    const { invoke, call } = read(async () => ({ ok: true, thread }));
    await expect(call()).resolves.toEqual(thread);
    expect(invoke.mock.calls[0]!.slice(0, 3)).toEqual([
      'studio',
      'maker:bot-direct-message-thread:get',
      ['direct-1', 'dash'],
    ]);
  });

  it('tells a conversation that is gone from an answer that cannot be trusted', async () => {
    const gone = Object.assign(new Error('[NOT_FOUND] Resource does not exist'), { code: 'IPC_ERROR' });
    await expect(read(async () => ({ ok: false, errorCode: 'NOT_FOUND', message: '' })).call()).resolves.toBeNull();
    await expect(read(() => Promise.reject(gone)).call()).resolves.toBeNull();

    const old = Object.assign(new Error('[NOT_FOUND] no local IPC handler for x'), { code: 'IPC_ERROR' });
    await expect(read(() => Promise.reject(old)).call()).rejects.toBe(old);
    for (const reply of [
      { ok: false, errorCode: 'HOST_NOT_READY', message: '' },
      { ok: true, thread: { ...thread, id: 'direct-2' } },
      { ok: true, thread: { ...thread, botBId: 'clara' } },
    ]) {
      await expect(read(async () => reply).call()).rejects.toThrow();
    }
    const broken = { ...thread.messages[0]!, createdAt: 1e300 };
    const reply = { ok: true, thread: { ...thread, messages: [broken, thread.messages[1]] } };
    await expect(read(async () => reply).call()).resolves.toMatchObject({ messages: [{ id: 'm2' }] });
  });
});

describe('BuddyDirectModal', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollTo ??= () => undefined;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = async (online = true, remoteControlEnabled = true) => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BuddyDirectModal
            deviceId="studio"
            botId="dash"
            directId="direct-1"
            buddies={[cindy, dash]}
            runners={[
              { deviceId: 'studio', name: 'Studio', online, remoteControlEnabled } as RunnerDevice,
            ]}
            onClose={() => undefined}
          />
        </I18nProvider>,
      );
    });
  };

  it('shows both sides under the names the buddies have now, and has nothing to write in', async () => {
    vi.spyOn(api, 'readBuddyDirectThread').mockResolvedValue({ ...thread, closeReason: 'message-limit' });
    await render();
    expect(container.querySelector('h3')!.textContent).toBe('Dash ⇄ Cindy (new name)');
    expect(
      [...container.querySelectorAll('article')].map((row) => [
        row.querySelector('.nara-buddy-direct-author')!.textContent,
        row.querySelector('.nara-bg-bot-text')!.textContent!.trim(),
      ]),
    ).toEqual([
      ['Cindy (new name)', 'Can you hold the canary?'],
      ['Dash', 'Yes.'],
    ]);
    expect(container.textContent).toContain('This conversation reached its limit');
    expect(container.querySelector('textarea, input, [contenteditable="true"]')).toBeNull();
  });

  it('waits for an offline computer, then keeps what it read when the computer leaves', async () => {
    const read = vi.spyOn(api, 'readBuddyDirectThread').mockResolvedValue(thread);
    await render(false);
    await render(true, false);
    expect(read).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Studio is offline');

    await render(true);
    expect(container.querySelectorAll('article')).toHaveLength(2);
    await render(false);
    expect(container.querySelectorAll('article')).toHaveLength(2);
  });

  it('says that a conversation still going on may have more when the computer leaves', async () => {
    vi.spyOn(api, 'readBuddyDirectThread').mockResolvedValue({ ...thread, status: 'active' });
    await render();
    await render(false);
    expect(container.querySelectorAll('article')).toHaveLength(2);
    expect(container.querySelector('.is-problem')!.textContent).toContain('Studio is offline');
  });

  it('opens files in the messages on the computer they are on', async () => {
    const messages = [item(1, 'dash', 'See [the log](/Users/dash/build.log)')];
    vi.spyOn(api, 'readBuddyDirectThread').mockResolvedValue({ ...thread, messages });
    await render();
    expect(container.querySelector('button.nara-md-file-link')!.textContent).toBe('the log');
  });

  it('offers another try after a failure, but not while offline or for a conversation that is gone', async () => {
    const read = vi
      .spyOn(api, 'readBuddyDirectThread')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(null);
    const retry = () =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    await render();
    expect(retry()).toBeDefined();
    await render(false);
    expect(retry()).toBeUndefined();
    await render();
    await act(async () => retry()!.click());
    expect(read).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('This conversation is no longer available');
    expect(retry()).toBeUndefined();
  });

  it('follows a conversation that is still going on until it is closed', async () => {
    vi.useFakeTimers();
    try {
      const read = vi
        .spyOn(api, 'readBuddyDirectThread')
        .mockResolvedValueOnce({ ...thread, status: 'active', messages: thread.messages.slice(0, 1) })
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue(thread);
      const problem = () => container.querySelector('.is-problem')?.textContent;
      await render();
      expect(problem()).toBeUndefined();
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(container.querySelectorAll('article')).toHaveLength(1);
      expect(problem()).toBe('Couldn’t load this conversation');
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(container.querySelectorAll('article')).toHaveLength(2);
      expect(problem()).toBeUndefined();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  function renderLine(executorId: string, buddies: BuddyProfile[]) {
    const messages: RawMessage[] = [
      {
        id: 'm1',
        clientId: 'line',
        role: 'assistant',
        content: '',
        createdAt: 1,
        agentMeta: {
          botDirectMessage: {
            v: 1,
            threadId: 'direct-1',
            viewerBotId: 'dash',
            peerBotId: 'cindy',
            peerBotName: 'Cindy',
            direction: 'received',
            sequence: 1,
            preview: 'Can you hold the canary?',
          },
        },
      },
    ];
    act(() => {
      root.render(
        <I18nProvider>
          <BuddyLookupContext.Provider value={buddies}>
            <TranscriptItemRow
              item={buildTranscriptItems(messages)[0]!}
              executorId={executorId}
              executorOnline
              visible
              onPreviewImage={() => undefined}
              isBuddyThread
              companionId="dash"
            />
          </BuddyLookupContext.Provider>
        </I18nProvider>,
      );
    });
    return container.querySelector('.nara-syscard-trace')!;
  }

  it('links the line in the chat to an address of its own, only for a buddy of that computer', () => {
    const href = renderLine('studio', [cindy, dash]).getAttribute('href')!;
    expect(href).toBe('/buddies/studio/dash/direct/direct-1');
    const route = parseNaraUrl(href);
    expect(isOverlayRoute(route)).toBe(true);
    expect(formatNaraUrl(route)).toBe(href);
    expect(resolveBackgroundWorkspaceRoute(route, null)).toEqual({ kind: 'buddy', buddyId: 'studio::dash' });

    expect(renderLine('laptop', [cindy, dash]).tagName).toBe('DIV');
  });
});
