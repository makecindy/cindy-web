// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginModelSelection, RemoteActionInvokeRequest } from '@cindy/device-link';
import { api } from '../api';
import { createDemoPluginsHost } from '../dev/demoPlugins';
import { I18nProvider } from '../i18n';
import { PluginAbout } from './PluginAbout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../api', () => ({ api: { remoteResourceGet: vi.fn(), remoteResourceInvoke: vi.fn(), subscribeEvents: vi.fn() } }));
vi.mock('../useRunnerModelCatalog', () => ({
  useRunnerModelCatalog: () => ({
    catalog: {
      allItems: [{ providerId: 'openai', modelId: 'gpt-x', displayName: 'GPT X', harnesses: [] }],
    },
    loading: false,
  }),
}));
const picker = vi.hoisted(() => ({ submit: null as null | ((route: PluginModelSelection | null) => void) }));
vi.mock('./PluginDialogs', async (load) => ({
  ...(await load<typeof import('./PluginDialogs')>()),
  PluginModelPickerModal: ({ onSubmit, error }: { onSubmit: typeof picker.submit; error: string | null }) => {
    picker.submit = onSubmit;
    return <div data-testid="picker">{error}</div>;
  },
}));

const DEVICE = 'runner-studio';
const ROUTE: PluginModelSelection = {
  agentKind: 'codex',
  providerId: 'openai',
  model: 'gpt-x',
  effort: 'high',
  fastMode: false,
};

describe('PluginTaskSettings', () => {
  let container: HTMLDivElement;
  let root: Root;
  let host: ReturnType<typeof createDemoPluginsHost>;
  const q = <T extends Element>(selector: string) => document.querySelector<T>(selector);
  const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const click = async (element: Element | null | undefined) => {
    act(() => (element as HTMLElement).click());
    await flush();
  };
  const modelButton = () => q<HTMLButtonElement>('.nara-plugin-task-choice .nara-btn-secondary')!;
  const permission = () => q<HTMLSelectElement>('.nara-plugin-task-choice select')!;
  const choose = async (mode: string) => {
    act(() => {
      permission().value = mode;
      permission().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
  };
  const answer = (accept: boolean) =>
    click([...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].at(accept ? -1 : -2));
  const saved = () =>
    vi
      .mocked(api.remoteResourceInvoke)
      .mock.calls.map(([, request]) => request as RemoteActionInvokeRequest)
      .filter((request) => request.actionId === 'task-settings:set')
      .map((request) => request.input);

  beforeEach(() => {
    vi.clearAllMocks();
    host = createDemoPluginsHost();
    vi.mocked(api.subscribeEvents).mockReturnValue(() => undefined);
    vi.mocked(api.remoteResourceGet).mockImplementation(async (id, req) => host.handleGet(id, req)!);
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => host.handleInvoke(id, req));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = async (pluginId = 'cindy-github', running = true) => {
    act(() =>
      root.render(
        <I18nProvider>
          <PluginAbout deviceId={DEVICE} pluginId={pluginId} running={running} />
        </I18nProvider>,
      ),
    );
    await flush();
  };

  it.each([
    ['cindy-linear', true],
    ['cindy-github', false],
  ])('shows and asks nothing for %s, running: %s', async (id, running) => {
    await render(id, running);
    expect(q('[data-testid="nara-plugin-task-settings"]')).toBeNull();
    expect(api.remoteResourceInvoke).not.toHaveBeenCalled();
  });

  it('saves a model with its computer and goes back to the default', async () => {
    await render();
    expect(modelButton().textContent).toBe('Follow defaults');
    await click(modelButton());
    await act(async () => picker.submit!({ ...ROUTE, agentDeviceId: 'runner-linux' }));
    await act(async () => picker.submit!(ROUTE));
    await flush();
    expect(q('[data-testid="picker"]')).toBeNull();
    await click(modelButton());
    await act(async () => picker.submit!(ROUTE));
    await flush();
    expect(modelButton().textContent).toBe('GPT X');
    await click(q('button[aria-label="Follow defaults"]'));
    expect(modelButton().textContent).toBe('Follow defaults');
    expect(saved()).toEqual([
      { expectedRevision: '1', model: { ...ROUTE, agentDeviceId: 'runner-linux' } },
      { expectedRevision: '2', model: { ...ROUTE, agentDeviceId: null } },
      { expectedRevision: '3', model: null },
    ]);
  });

  it.each(['auto', 'bypassPermissions'])('asks before it saves %s', async (mode) => {
    await render();
    await choose(mode);
    expect(saved()).toEqual([]);
    await answer(false);
    expect(permission().value).toBe('');
    expect(saved()).toEqual([]);
    await choose(mode);
    await answer(true);
    expect(saved()).toEqual([{ expectedRevision: '1', permissionMode: mode }]);
    expect(permission().value).toBe(mode);
    await choose('');
    expect(saved().at(-1)).toEqual({ expectedRevision: '2', permissionMode: null });
  });

  it('shows what the computer has when it refuses a change', async () => {
    await render();
    host.handleInvoke(DEVICE, {
      actionId: 'task-settings:set',
      resourceRef: { id: 'cindy-github' },
      input: { expectedRevision: '1', permissionMode: 'auto' },
    } as never);
    await choose('ask');
    expect(q('[role="alert"]')?.textContent).toContain('Could not save');
    expect(permission().value).toBe('auto');
    expect(saved()).toHaveLength(1);
    await choose('ask');
    expect(permission().value).toBe('ask');
    expect(q('[role="alert"]')).toBeNull();
  });

  it('keeps the picker open with the reason when a model is not available', async () => {
    await render();
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => {
      if (req.actionId === 'task-settings:set') throw new Error('[IPC_ERROR] PLUGIN_MODEL_UNAVAILABLE');
      return host.handleInvoke(id, req);
    });
    await click(modelButton());
    await act(async () => picker.submit!(ROUTE));
    await flush();
    expect(q('[data-testid="picker"]')?.textContent).toContain('isn’t available');
  });

  const answerWith = (over: object) =>
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => {
      const reply = host.handleInvoke(id, req);
      return { ...reply, result: { ...(reply.result as object), ...over } };
    });

  it('asks before it goes back to a default that allows more', async () => {
    answerWith({ defaultPermissionMode: ' bypassPermissions ' });
    await render();
    await choose('ask');
    await choose('');
    expect(saved()).toHaveLength(1);
    await answer(true);
    expect(saved().at(-1)).toEqual({ expectedRevision: '2', permissionMode: null });
  });

  it('shows but does not offer permissions that it cannot explain', async () => {
    answerWith({ permissionModes: ['ask', 'sandboxed'], config: { permissionMode: 'sandboxed' } });
    await render();
    expect([...permission().options].map((option) => [option.value, option.textContent, option.disabled])).toEqual([
      ['', 'Follow defaults (Default permissions)', false],
      ['sandboxed', 'Other', true],
      ['ask', 'Default permissions', false],
    ]);
    expect(permission().value).toBe('sandboxed');
  });

  it('takes a change as saved when only the answer got lost', async () => {
    await render();
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => {
      const reply = host.handleInvoke(id, req);
      if (req.actionId === 'task-settings:set') throw new Error('RPC timed out');
      return reply;
    });
    await choose('ask');
    expect(permission().value).toBe('ask');
    await click(modelButton());
    await act(async () => picker.submit!(ROUTE));
    await flush();
    expect(modelButton().textContent).toBe('GPT X');
    expect(q('[data-testid="picker"]')).toBeNull();
    expect(q('[role="alert"]')).toBeNull();
  });

  it('stops showing settings that it could not check after a failed change', async () => {
    await render();
    vi.mocked(api.remoteResourceInvoke).mockRejectedValue(new Error('RPC timed out'));
    await choose('ask');
    expect(permission()).toBeNull();
    vi.mocked(api.remoteResourceInvoke).mockImplementation(async (id, req) => host.handleInvoke(id, req));
    await click(q('[role="alert"] button'));
    expect(permission().value).toBe('');
    expect(permission().disabled).toBe(false);
  });

  it.each([{ model: {} }, []])('offers to read again when the answer makes no sense: %j', async (config) => {
    answerWith({ config });
    await render();
    expect(q('[role="alert"]')?.textContent).toContain('Could not load');
  });

  it('shows that it reads the settings', async () => {
    vi.mocked(api.remoteResourceInvoke).mockReturnValue(new Promise(() => {}));
    await render();
    expect(q('[role="status"]')?.textContent).toContain('Loading');
  });

  it('follows changes made elsewhere, but not while the user is choosing', async () => {
    await render();
    const elsewhere = async (permissionMode: string, expectedRevision: string) => {
      host.handleInvoke(DEVICE, {
        ...(vi.mocked(api.remoteResourceInvoke).mock.calls[0]![1] as RemoteActionInvokeRequest),
        actionId: 'task-settings:set',
        input: { expectedRevision, permissionMode },
      });
      act(() => void window.dispatchEvent(new Event('focus')));
      await flush();
    };
    await elsewhere('auto', '1');
    expect(permission().value).toBe('auto');
    await choose('bypassPermissions');
    await elsewhere('plan', '2');
    expect(permission().value).toBe('auto');
    await answer(false);
    expect(permission().value).toBe('plan');

    // A read that fails in the background says nothing.
    vi.mocked(api.remoteResourceInvoke).mockRejectedValueOnce(new Error('[IPC_ERROR] [TIMEOUT]'));
    act(() => void window.dispatchEvent(new Event('focus')));
    await flush();
    expect(q('[role="alert"]')).toBeNull();
    expect(permission().value).toBe('plan');
  });

  it('offers to read again after a failure', async () => {
    vi.mocked(api.remoteResourceInvoke).mockRejectedValueOnce(new Error('[IPC_ERROR] [TIMEOUT]'));
    await render();
    expect(q('[role="alert"]')?.textContent).toContain('Could not load');
    await click(q('[role="alert"] button'));
    expect(permission().value).toBe('');
  });
});
