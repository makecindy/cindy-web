// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_RESOURCE_CHANGED_CHANNEL } from '@cindy/device-link';
import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { parsePluginTaskShortcuts } from '../../plugins/taskShortcuts';
import { TaskPluginShortcuts } from './TaskPluginShortcuts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const events = vi.hoisted(() => new Set<(event: unknown) => void>());
vi.mock('../../api', () => ({
  api: {
    remoteResourceGet: vi.fn(),
    remoteResourceList: vi.fn(),
    remoteResourceInvoke: vi.fn(),
    subscribeEvents: (listener: (event: unknown) => void) => {
      events.add(listener);
      return () => events.delete(listener);
    },
  },
}));

const SESSION = 'sess-1';
const block = (callId: string, item: object = {}, revision = 'r1') => ({
  id: callId,
  primitive: 'plugin-card-actions',
  fallbackMarkdown: '',
  data: {
    pluginId: 'preview',
    revision,
    items: [{ id: 'open', label: 'Open', disabled: false, taskShortcut: { icon: 'globe', title: callId }, ...item }],
  },
});
const answer = (...blocks: object[]) => ({ ref: {}, display: { title: '' }, links: [], revision: 'x', blocks }) as never;
const refusal = (message: string) => Object.assign(new Error(message), { code: 'IPC_ERROR' });

describe('parsePluginTaskShortcuts', () => {
  it('keeps only actions that need nothing but a press', () => {
    const parsed = parsePluginTaskShortcuts([
      block('ok'),
      block('same', { taskShortcut: { icon: 'panel', title: 'Open' } }),
      block('ok', { label: 'Later' }),
      block('disabled', { disabled: true }),
      block('prompt', { prompt: '' }),
      block('link', { url: 'https://example.com' }),
      block('form', { submit: true }),
      block('copy', { copy: 'text' }),
      block('model', { modelSelect: true }),
      block('switch', { toggle: { on: true, title: 'x' } }),
      block('plain', { taskShortcut: undefined }),
      block('icon', { taskShortcut: { icon: 'skull' } }),
      block('nameless', { label: ' ' }),
      { ...block('odd'), data: null },
      { ...block('other'), primitive: 'markdown' },
    ] as never);
    expect(parsed.map(({ callId, label, icon }) => [callId, label, icon])).toEqual([
      ['ok', 'Later · ok', 'globe'],
      ['same', 'Open', 'panel'],
    ]);
  });
});

describe('TaskPluginShortcuts', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onToast = vi.fn();
  const get = vi.mocked(api.remoteResourceGet);
  const invoke = vi.mocked(api.remoteResourceInvoke);
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const buttons = () => [...container.querySelectorAll('button')].map((button) => button.textContent);
  const render = async (over: { online?: boolean; visible?: boolean; sessionId?: string } = {}) => {
    act(() =>
      root.render(
        <I18nProvider>
          <TaskPluginShortcuts
            deviceId="dev-1"
            sessionId={SESSION}
            accountScope="account"
            online
            visible
            onToast={onToast}
            {...over}
          />
        </I18nProvider>,
      ),
    );
    await pass(0);
  };
  const changed = (id: string, deviceId = 'dev-1') =>
    act(() => {
      for (const listener of events) {
        listener({
          type: 'remote-push',
          data: {
            deviceId,
            channel: REMOTE_RESOURCE_CHANGED_CHANNEL,
            payload: {
              collectionId: 'plugin-results',
              revision: '2',
              resourceRefs: [{ collectionId: 'plugin-results', kind: 'card', id }],
            },
          },
        });
      }
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    get.mockResolvedValue(answer(block('a')));
    invoke.mockImplementation(async (_device, request) =>
      request.actionId === 'open-interaction'
        ? { effects: [], result: { pageId: 'page-1' } }
        : request.actionId === 'poll'
          ? { effects: [], result: { events: [], notifications: [], confirms: [] } }
          : { effects: [] },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('asks the computer for the shortcuts of the task and starts one', async () => {
    await render();
    expect(get).toHaveBeenCalledWith('dev-1', {
      client: expect.objectContaining({ primitives: ['plugin-card-actions'], locale: 'en' }),
      ref: { collectionId: 'plugin-results', kind: 'card', id: SESSION },
      query: 'task-shortcuts',
    });
    expect(buttons()).toEqual(['Open · a']);
    act(() => container.querySelector('button')!.click());
    await pass(50);
    const sent = invoke.mock.calls.map(([, request]) => request).find((request) => request.actionId === 'open');
    expect(sent).toMatchObject({
      resourceRef: { collectionId: 'plugin-results', kind: 'card', id: JSON.stringify([SESSION, 'a']) },
      input: { revision: 'r1', pageId: 'page-1' },
    });
  });

  it('tells when an action could not be started', async () => {
    await render();
    invoke.mockRejectedValue(refusal('[PRECONDITION_FAILED] Card changed'));
    act(() => container.querySelector('button')!.click());
    await pass(50);
    expect(onToast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(container.querySelector('button')!.disabled).toBe(false);
  });

  it('follows changes of its own task only', async () => {
    await render();
    get.mockResolvedValue(answer(block('a'), block('b')));
    changed(JSON.stringify(['sess-2', 'b']));
    changed(JSON.stringify([SESSION, 'b']), 'elsewhere');
    await pass(1_000);
    expect(get).toHaveBeenCalledTimes(1);
    changed(JSON.stringify([SESSION, 'b']));
    await pass(1_000);
    expect(buttons()).toEqual(['Open · a', 'Open · b']);
  });

  it('reads again while a card keeps changing', async () => {
    await render();
    for (let i = 0; i < 10; i += 1) {
      changed(JSON.stringify([SESSION, 'a']));
      await pass(100);
    }
    expect(get.mock.calls.length).toBeGreaterThan(3);
  });

  it('keeps the link of an action whose shortcut is gone', async () => {
    invoke.mockImplementation(async (_device, request) => {
      if (request.actionId === 'open-interaction') return { effects: [], result: { pageId: 'page-1' } };
      const intents = [{ id: 'i1', pluginId: 'preview', ghostName: '', kind: 'preview', url: 'https://app.example.com/' }];
      return { effects: [], result: { events: [], notifications: [], confirms: [], intents } };
    });
    await render();
    act(() => container.querySelector('button')!.click());
    await pass(1_500);
    get.mockResolvedValue(answer());
    changed(JSON.stringify([SESSION, 'a']));
    await pass(1_000);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://app.example.com/');
    expect(container.querySelector('.is-gone .nara-gcard-footer button')).toHaveProperty('disabled', true);
  });

  it('leaves a computer without shortcuts alone until it reconnects', async () => {
    get.mockRejectedValue(refusal('[NOT_FOUND] Card does not exist'));
    await render();
    changed(JSON.stringify([SESSION, 'a']));
    await render({ visible: false });
    await render();
    await pass(30_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
    get.mockResolvedValue(answer(block('a')));
    await render({ online: false });
    await render();
    expect(buttons()).toEqual(['Open · a']);
  });

  it('tries a few times after a lost answer', async () => {
    get.mockRejectedValue(new Error('RPC timed out'));
    await render();
    await pass(60_000);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('asks nothing while the task is hidden or the computer is away', async () => {
    await render({ visible: false });
    await render({ online: false });
    await pass(1_000);
    expect(get).not.toHaveBeenCalled();
  });

  it('drops an answer for the task that was open before', async () => {
    let late!: (value: never) => void;
    get.mockReturnValueOnce(new Promise((resolve) => (late = resolve)) as never);
    await render();
    get.mockResolvedValue(answer());
    await render({ sessionId: 'sess-2' });
    await act(async () => late(answer(block('a'))));
    expect(buttons()).toEqual([]);
  });
});
