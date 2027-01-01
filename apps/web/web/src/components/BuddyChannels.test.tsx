// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteActionInvokeRequest } from '@cindy/device-link';

const { remoteResourceInvoke } = vi.hoisted(() => ({ remoteResourceInvoke: vi.fn() }));
vi.mock('../api', () => ({ api: { remoteResourceInvoke } }));

import { I18nProvider } from '../i18n';
import type { UnifiedThread } from '../types';
import { BuddyChannels } from './BuddyChannels';

const thread = (sessionId: string, patch: Partial<UnifiedThread> = {}) =>
  ({
    sessionId,
    executorId: 'dev-1',
    companionId: 'bot-1',
    companionRole: 'channel',
    companionChannel: 'wechat',
    status: 'active',
    title: sessionId,
    updatedAt: Date.now(),
    ...patch,
  }) as UnifiedThread;

describe('BuddyChannels', () => {
  let container: HTMLDivElement;
  let root: Root;
  let connections: unknown[];
  let failingLanes: string | null;

  const invoke = async (_deviceId: string, request: RemoteActionInvokeRequest) => {
    const { op, args } = request.input as { op: string; args: Record<string, unknown> };
    if (op === 'channels.im.list') return { effects: [], result: { ok: true, value: { connections } } };
    if (args.id === failingLanes) return { effects: [], result: { ok: false, code: 'INTERNAL', message: '' } };
    const lanes =
      args.id === 'tg'
        ? [
            { sessionId: 'main', kind: 'owner-dm', chatId: '1', name: null, lastActivityAt: null },
            { sessionId: 'crew', kind: 'group', chatId: '-1', name: 'Crew', lastActivityAt: Date.now() },
          ]
        : [];
    return { effects: [], result: { ok: true, value: { lanes } } };
  };
  const render = (threads: UnifiedThread[] = []) =>
    act(async () => {
      root.render(
        <I18nProvider>
          <BuddyChannels
            executorId="dev-1"
            botId="bot-1"
            threads={threads}
            online
            describeError={(code) => `error:${code}`}
          />
        </I18nProvider>,
      );
    });
  const cards = () =>
    [...container.querySelectorAll('.nara-settings-card')].map((card) => [
      card.querySelector('.nara-settings-card-head')?.textContent,
      ...[...card.querySelectorAll('.nara-buddy-memory-row-title')].map((el) => el.textContent),
    ]);
  const alert = () => container.querySelector('[role="alert"]');

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.clearAllMocks();
    connections = [
      { id: 'tg', channel: 'telegram', identity: { username: '@clara' } },
      { id: 'lark', channel: 'feishu', service: 'lark', identity: { username: null } },
    ];
    failingLanes = null;
    remoteResourceInvoke.mockImplementation(invoke);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('lists each platform with links to its conversations', async () => {
    await render();
    expect(cards()).toEqual([['Telegram · @clara', 'Your DM', 'Crew'], ['Lark']]);
    expect(container.textContent).toContain('No sessions yet');
    expect([...container.querySelectorAll('a')].map((el) => el.getAttribute('href'))).toEqual([
      '/threads/dev-1/main',
      '/threads/dev-1/crew',
    ]);
  });

  it('adds conversations of platforms without a connection, but none the computer has put away', async () => {
    await render([
      thread('wx'),
      thread('archived-lane', { companionChannel: 'telegram' }),
      thread('crew', { companionChannel: 'im' }),
      thread('lark-lane', { companionChannel: 'feishu' }),
      thread('other-buddy', { companionId: 'bot-2' }),
      thread('other-computer', { executorId: 'dev-2' }),
      thread('own-chat', { companionRole: 'canonical' }),
      thread('done', { status: 'archived' }),
    ]);
    expect(cards()).toEqual([['Telegram · @clara', 'Your DM', 'Crew'], ['Lark'], ['WeChat', 'wx']]);
  });

  it('keeps the other platforms when one cannot be read, and reads again on retry', async () => {
    failingLanes = 'tg';
    await render();
    expect(cards()).toEqual([['Telegram · @clara'], ['Lark']]);
    failingLanes = null;
    await act(async () => alert()!.querySelector('button')!.click());
    expect(alert()).toBeNull();
    expect(cards()[0]).toEqual(['Telegram · @clara', 'Your DM', 'Crew']);
  });

  it('does not take a failed read for a buddy without platforms', async () => {
    remoteResourceInvoke.mockRejectedValueOnce(Object.assign(new Error('timed out'), { code: 'TIMEOUT' }));
    await render([thread('wx')]);
    expect(alert()?.textContent).toContain('error:TIMEOUT');
    expect(cards()).toEqual([]);

    connections = [];
    await act(async () => alert()!.querySelector('button')!.click());
    expect(cards()).toEqual([['WeChat', 'wx']]);
    await render();
    expect(container.textContent).toBe('No messaging platforms connected');
  });
});
