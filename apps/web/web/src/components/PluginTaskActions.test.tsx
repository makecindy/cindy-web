// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { createDemoPluginsHost } from '../dev/demoPlugins';
import { I18nProvider } from '../i18n';
import type { DraftChange } from '../pluginCommands';
import { listRunnerPlugins, type RunnerPluginCatalogState } from '../plugins/pluginClient';
import type { UnifiedThread } from '../types';
import { PluginTaskActions } from './PluginTaskActions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../api', () => ({
  api: {
    remoteResourceList: vi.fn(),
    remoteResourceGet: vi.fn(),
    remoteResourceInvoke: vi.fn(),
    listThreads: vi.fn(),
  },
}));

const DEVICE = 'runner-studio';
const USAGE = {
  taskUsable: true,
  hasSettings: false,
  approvalRequired: false,
  builtin: false,
  retired: false,
  setup: { state: 'ready', missing: [], expired: [] },
};
const thread = (id: string, over: Partial<UnifiedThread> = {}) =>
  ({
    id,
    executorId: DEVICE,
    title: `Task ${id}`,
    projectName: null,
    status: 'active',
    updatedAt: null,
    ...over,
  }) as UnifiedThread;
const answer = (threads: UnifiedThread[], over = {}) => ({ threads, errors: [], ...over }) as never;

describe('PluginTaskActions', () => {
  let container: HTMLDivElement;
  let root: Root;
  let catalog: RunnerPluginCatalogState;
  const onNewTask = vi.fn<(change: DraftChange) => void>();
  const onUseInTask = vi.fn<(thread: UnifiedThread, change: DraftChange) => void>();

  beforeEach(async () => {
    vi.clearAllMocks();
    const host = createDemoPluginsHost();
    vi.mocked(api.remoteResourceList).mockImplementation(async (id) => host.handleList(id));
    vi.mocked(api.remoteResourceGet).mockImplementation(async (id, req) => host.handleGet(id, req)!);
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => host.handleInvoke(id, req));
    catalog = await listRunnerPlugins(DEVICE);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = async (id = 'cindy-github', from = catalog) => {
    await act(async () =>
      root.render(
        <I18nProvider>
          <PluginTaskActions
            deviceId={DEVICE}
            plugin={from.plugins.find((plugin) => plugin.id === id)!}
            catalog={from}
            onNewTask={onNewTask}
            onUseInTask={onUseInTask}
          />
        </I18nProvider>,
      ),
    );
  };
  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
  const click = (label: string) => act(async () => button(label)!.click());
  const reports = (data: unknown) =>
    vi.mocked(api.remoteResourceGet).mockResolvedValue({ blocks: [{ id: 'capabilities', data }] } as never);

  it('starts a new task with the command of the plugin in front of what was already typed', async () => {
    await render();
    await click('Use in a new task');
    const change = onNewTask.mock.calls[0]![0];
    expect(change('')).toBe('$github ');
    expect(change('review my open pull requests')).toBe('$github review my open pull requests');
  });

  it('names the plugin in words when it has no command or the computer does not tell it', async () => {
    vi.mocked(api.remoteResourceInvoke).mockRejectedValue(new Error('[ACTION_NOT_FOUND] no snapshot'));
    await render('cindy-github', await listRunnerPlugins(DEVICE));
    await click('Use in a new task');
    expect(onNewTask.mock.calls[0]![0]('')).toBe('Use the GitHub plugin to ');
  });

  it.each([
    ['offers nothing a task could use', { taskUsable: false }],
    ['was withdrawn', { retired: true }],
    ['waits for approval', { approvalRequired: true }],
    ['was stopped after crashing again and again', { runtimeIssue: 'fused' }],
  ])('offers nothing for a plugin that %s', async (_name, over) => {
    reports({ usage: { ...USAGE, ...over } });
    await render();
    expect(container.textContent).toBe('');
  });

  it('follows a plugin that becomes unusable while its page is open', async () => {
    await render();
    expect(button('Use in a new task')).toBeDefined();
    reports({ usage: { ...USAGE, runtimeIssue: 'fused' } });
    await render('cindy-github', { ...catalog });
    expect(container.textContent).toBe('');
  });

  it('offers nothing for a plugin that was removed meanwhile', async () => {
    vi.mocked(api.remoteResourceGet).mockRejectedValue(
      Object.assign(new Error('[NOT_FOUND] Plugin page is no longer available'), { code: 'IPC_ERROR' }),
    );
    await render();
    expect(container.textContent).toBe('');
    vi.mocked(api.remoteResourceGet).mockResolvedValue(null as never);
    await render('cindy-github', { ...catalog });
    expect(container.textContent).toBe('');
  });

  it('keeps the last answer when the computer cannot be asked again', async () => {
    vi.mocked(api.remoteResourceGet).mockRejectedValueOnce(new Error('timeout'));
    await render();
    expect(container.textContent).toBe('');
    reports({ usage: USAGE });
    await render('cindy-github', { ...catalog });
    expect(button('Use in a new task')).toBeDefined();
    vi.mocked(api.remoteResourceGet).mockRejectedValueOnce(new Error('timeout'));
    await render('cindy-github', { ...catalog });
    expect(button('Use in a new task')).toBeDefined();
    reports({ usage: { ...USAGE, retired: true } });
    await render('cindy-github', { ...catalog });
    vi.mocked(api.remoteResourceGet).mockRejectedValueOnce(new Error('timeout'));
    await render('cindy-github', { ...catalog });
    expect(container.textContent).toBe('');
  });

  it('asks again by itself after the computer could not be asked', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.remoteResourceGet)
        .mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValueOnce(new Error('timeout'));
      await render();
      expect(container.textContent).toBe('');
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(container.textContent).toBe('');
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(button('Use in a new task')).toBeDefined();
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(api.remoteResourceGet).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still offers a plugin that needs setup, and one on a computer that reports no usage', async () => {
    reports({ usage: { ...USAGE, setup: { ...USAGE.setup, state: 'required', missing: ['Token'] } } });
    await render();
    expect(button('Use in a new task')).toBeDefined();
    reports({ tools: [] });
    await render('cindy-github', { ...catalog });
    expect(button('Use in a new task')).toBeDefined();
  });

  it('lists only the tasks of that computer that take messages, and hands over the chosen one', async () => {
    vi.mocked(api.listThreads).mockResolvedValue(
      answer([
        thread('one', { projectName: 'nara' }),
        thread('two'),
        thread('elsewhere', { executorId: 'runner-linux' }),
        thread('buddy', { isBuddyThread: true }),
        thread('worker', { orcaRole: 'worker' }),
        thread('remote-worker', {
          orcaRemoteLead: { leadDeviceId: 'runner-other', leadSessionId: 'lead-1', releasedAt: null },
        }),
        thread('released-worker', {
          orcaRemoteLead: { leadDeviceId: 'runner-other', leadSessionId: 'lead-1', releasedAt: 100 },
        }),
        thread('page', { source: 'plugin-page' }),
        thread('old', { status: 'archived' }),
      ]),
    );
    await render();
    await click('Use in an existing task');
    expect(api.listThreads).toHaveBeenCalledWith('active', 500, DEVICE);
    const rows = () => [...document.querySelectorAll('.nara-popover-row-title')].map((row) => row.textContent);
    expect(rows()).toEqual(['Task one', 'Task two', 'Task released-worker']);
    const search = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'NARA');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toEqual(['Task one']);
    await click('Task one');
    expect(onUseInTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'one' }), expect.any(Function));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('says when the tasks could not be read, and reads them again on request', async () => {
    vi.mocked(api.listThreads)
      .mockResolvedValueOnce(answer([], { errors: [{ executorId: DEVICE }] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer([]));
    await render();
    await click('Use in an existing task');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Couldn’t load tasks');
    await click('Retry');
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await click('Retry');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('No tasks');
  });
});
