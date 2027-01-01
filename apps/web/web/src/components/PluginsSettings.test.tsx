// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthState, RunnerDevice } from '../types';
import { createDemoPluginsHost } from '../dev/demoPlugins';
import { I18nProvider } from '../i18n';
import { invalidateAccountStores, invalidateAllAccountStores } from '../scopedStorage';
import { PluginsSettings } from './PluginsSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const demoHostRef = vi.hoisted(() => ({
  current: null as ReturnType<typeof createDemoPluginsHost> | null,
}));

const oauthSpy = vi.hoisted(() => vi.fn());
const oauthOverrideRef = vi.hoisted(() => ({
  current: null as null | ((deviceId: string, req: { op?: string }) => Promise<unknown> | undefined),
}));
const listOverrideRef = vi.hoisted(() => ({
  current: null as null | ((deviceId: string) => unknown),
}));
const getOverrideRef = vi.hoisted(() => ({
  current: null as null | ((pluginId: string) => Promise<unknown> | undefined),
}));
const invokeOverrideRef = vi.hoisted(() => ({
  current: null as null | ((deviceId: string, req: { actionId?: string }) => Promise<unknown> | undefined),
}));

vi.mock('../api', () => ({
  api: {
    remoteResourceList: vi.fn(async (deviceId: string) => {
      if (listOverrideRef.current) return listOverrideRef.current(deviceId);
      return demoHostRef.current!.handleList(deviceId);
    }),
    remoteResourceGet: vi.fn(async (deviceId: string, req: never) => {
      const override = getOverrideRef.current?.((req as { ref: { id: string } }).ref.id);
      return override !== undefined ? override : demoHostRef.current!.handleGet(deviceId, req);
    }),
    remoteResourceInvoke: vi.fn(async (deviceId: string, req: never) => {
      const override = invokeOverrideRef.current?.(deviceId, req);
      if (override !== undefined) return override;
      return demoHostRef.current!.handleInvoke(deviceId, req);
    }),
    pluginOauthRequest: vi.fn(async (deviceId: string, req: unknown) => {
      oauthSpy(deviceId, req);
      const override = oauthOverrideRef.current?.(deviceId, (req ?? {}) as { op?: string });
      if (override !== undefined) return override;
      return demoHostRef.current!.handlePluginOauth(deviceId, req);
    }),
    subscribeEvents: vi.fn(() => () => undefined),
  },
}));

const AUTH: AuthState = {
  authenticated: true,
  region: 'global',
  deviceId: 'demo-web-device-01',
  deviceName: 'Cindy Web',
  user: {
    id: 'demo-user-01',
    displayName: 'Alex Chen',
    avatarUrl: null,
    email: 'alex@example.com',
    kind: 'personal',
    orgId: null,
    orgName: null,
    role: 'owner',
  },
  error: null,
};

const RUNNERS: RunnerDevice[] = [
  {
    deviceId: 'runner-studio',
    name: 'MacBook Pro · Studio',
    online: true,
    remoteControlEnabled: true,
    busy: false,
    platform: 'darwin',
    appVersion: '0.19.4',
    lastSeenAt: Date.now(),
    transport: 'agent-net',
    path: 'p2p-direct',
    rttMs: 11,
    linked: true,
    isSelf: false,
  },
  {
    deviceId: 'runner-linux',
    name: 'Linux Build Box',
    online: true,
    remoteControlEnabled: true,
    busy: false,
    platform: 'linux',
    appVersion: '0.19.4',
    lastSeenAt: Date.now(),
    transport: 'agent-net',
    path: 'relay',
    rttMs: 42,
    linked: true,
    isSelf: false,
  },
];

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      if (vi.isFakeTimers()) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
  }
}

describe('PluginsSettings', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    oauthSpy.mockClear();
    oauthOverrideRef.current = null;
    listOverrideRef.current = null;
    getOverrideRef.current = null;
    invokeOverrideRef.current = null;
    demoHostRef.current = createDemoPluginsHost();
    (globalThis as { __NARA_SANDBOX_ORIGIN__?: string }).__NARA_SANDBOX_ORIGIN__ =
      'https://sandbox.test';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete (globalThis as { __NARA_SANDBOX_ORIGIN__?: unknown }).__NARA_SANDBOX_ORIGIN__;
  });

  it('lists installed plugins across desktop and headless runners and toggles enabled state', async () => {
    const onSelectPlugin = vi.fn();
    const onOpenSurface = vi.fn();
    const onOpenMarket = vi.fn();

    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={RUNNERS}
            auth={AUTH}
            onSelectPlugin={onSelectPlugin}
            onOpenMarket={onOpenMarket}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={onOpenSurface}
          />
        </I18nProvider>,
      );
    });
    await settle();

    expect(container.textContent).toContain('GitHub');
    expect(container.textContent).toContain('Feishu');
    expect(container.textContent).toContain('Linear');
    expect(container.textContent).toContain('Deploy CLI');

    // Only the desktop has a market.
    const marketButtons = container.querySelectorAll<HTMLButtonElement>('[aria-label="Plugin marketplace"]');
    expect(marketButtons).toHaveLength(1);
    act(() => marketButtons[0]!.click());
    expect(onOpenMarket).toHaveBeenCalledWith('runner-studio');

    const githubMainBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="nara-plugin-row-cindy-github"] .nara-plugin-row-main',
    );
    expect(githubMainBtn).not.toBeNull();
    act(() => githubMainBtn!.click());
    expect(onSelectPlugin).toHaveBeenCalledWith('runner-studio', 'cindy-github');

    const linearToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="nara-plugin-row-cindy-linear"] [role="switch"]',
    );
    expect(linearToggle?.getAttribute('aria-checked')).toBe('false');
    act(() => linearToggle!.click());
    await settle();

    const updatedToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="nara-plugin-row-cindy-linear"] [role="switch"]',
    );
    expect(updatedToggle?.getAttribute('aria-checked')).toBe('true');
  });

  it('renders embedded settings sandbox for desktop plugins, headless notice for Linux, and handles offline transition', async () => {
    const renderDetail = (
      runners: RunnerDevice[],
      selectedRunnerId: string,
      selectedPluginId: string,
    ) => {
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={runners}
              auth={AUTH}
              selectedRunnerId={selectedRunnerId}
              selectedPluginId={selectedPluginId}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
    };

    renderDetail(RUNNERS, 'runner-studio', 'cindy-github');
    await settle();

    const pane = container.querySelector('[data-testid="nara-plugin-settings-pane"]');
    const iframe = pane?.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');

    renderDetail(
      RUNNERS.map((r) => (r.deviceId === 'runner-studio' ? { ...r, online: false } : r)),
      'runner-studio',
      'cindy-github',
    );
    await settle();
    expect(container.textContent).toContain('Device is offline');

    renderDetail(RUNNERS, 'runner-linux', 'cindy-deploy');
    await settle();
    expect(container.textContent).toContain('Settings UI isn’t supported on headless devices');
  });

  it('says where an account has to be reconnected, in the list and on the plugin', async () => {
    const show = (selected?: [string, string]) =>
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={RUNNERS}
              auth={AUTH}
              selectedRunnerId={selected?.[0]}
              selectedPluginId={selected?.[1]}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
    const pill = (within: Element | null) => within?.querySelector('.is-wrapping') ?? null;
    show();
    await settle();
    const row = (id: string) => container.querySelector(`[data-testid="nara-plugin-row-${id}"]`);
    const studio = RUNNERS.find(({ deviceId }) => deviceId === 'runner-studio')!.name;
    const linux = RUNNERS.find(({ deviceId }) => deviceId === 'runner-linux')!.name;
    expect(pill(row('cindy-feishu'))?.textContent).toBe('Account may need to be reconnected');
    expect(pill(row('cindy-feishu'))?.getAttribute('title')).toContain(studio);
    expect(pill(row('cindy-github'))).toBeNull();
    show(['runner-studio', 'cindy-feishu']);
    await settle();
    expect(pill(container)?.textContent).toBe(`Account may need to be reconnected on ${studio}`);
    show(['runner-linux', 'cindy-deploy']);
    await settle();
    expect(pill(container)?.textContent).toBe(
      `Account may need to be reconnected in the plugin that provides it on ${linux}`,
    );
  });

  describe('uninstalling', () => {
    const onToast = vi.fn();
    const onClearSelection = vi.fn();
    const renderDetail = (pluginId = 'cindy-linear', runners = RUNNERS) =>
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={runners}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId={pluginId}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={onClearSelection}
              onOpenPluginSurface={vi.fn()}
              onNewTask={vi.fn()}
              onUseInTask={vi.fn()}
              onToast={onToast}
            />
          </I18nProvider>,
        );
      });
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find(
        (item) => item.getAttribute('aria-label') === label || item.textContent === label,
      );
    const click = async (item: HTMLButtonElement | undefined) => {
      act(() => item!.click());
      await settle();
    };
    const confirmUninstall = async () => {
      await click(button('Uninstall'));
      await click(container.querySelector<HTMLButtonElement>('.nara-btn-danger') ?? undefined);
    };
    const pass = async (ms: number) => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await settle();
    };
    const begun = vi.fn();

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      invalidateAllAccountStores();
      onToast.mockClear();
      onClearSelection.mockClear();
      begun.mockClear();
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:begin') begun(req);
        return undefined;
      };
    });
    afterEach(() => {
      invalidateAllAccountStores();
      vi.useRealTimers();
    });

    it('asks first, shows that it is under way, and leaves the entry once the plugin is gone', async () => {
      renderDetail();
      await settle();
      await click(button('Uninstall'));
      expect(container.textContent).toContain('Uninstall Linear?');
      await click(button('Cancel'));
      expect(begun).not.toHaveBeenCalled();

      await confirmUninstall();
      expect(container.textContent).toContain('Uninstalling…');
      expect(button('Uninstall')).toBeUndefined();
      expect(container.querySelector('[role="switch"]')).toBeNull();
      await pass(6_000);
      expect(begun).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith('Linear was uninstalled', 'info');
      expect(onClearSelection).toHaveBeenCalledTimes(1);
      expect(demoHostRef.current!.handleList('runner-studio').items.map((item) => item.ref.id)).not.toContain('cindy-linear');
    });

    it('goes on following it after the page was closed', async () => {
      renderDetail();
      await settle();
      await confirmUninstall();
      act(() => root.unmount());
      root = createRoot(container);
      renderDetail('cindy-github');
      await settle();
      expect(container.textContent).not.toContain('Uninstalling…');
      expect(onToast).not.toHaveBeenCalled();
      await pass(6_000);
      expect(onToast).toHaveBeenCalledWith('Linear was uninstalled', 'info');
      expect(onClearSelection).not.toHaveBeenCalled();
      expect(begun).toHaveBeenCalledTimes(1);
    });

    it('leaves the entry when the list has lost the plugin before the outcome is known', async () => {
      renderDetail();
      await settle();
      const host = demoHostRef.current!;
      invokeOverrideRef.current = (deviceId, req) =>
        req.actionId === 'management:operation' && host.handleList('runner-studio').items.some((item) => item.ref.id === 'cindy-linear')
          ? Promise.reject(new Error('RPC timed out'))
          : Promise.resolve(host.handleInvoke(deviceId, req as never));
      await confirmUninstall();
      await pass(2_600);
      act(() => void window.dispatchEvent(new Event('focus')));
      await settle();
      expect(container.textContent).toContain('Plugin not found');
      await pass(6_000);
      expect(onClearSelection).toHaveBeenCalledTimes(1);
    });

    it('leaves the entry of a page that learns the outcome before it has the list', async () => {
      renderDetail();
      await settle();
      await confirmUninstall();
      act(() => root.unmount());
      root = createRoot(container);
      await pass(3_000);
      const host = demoHostRef.current!;
      let answer = () => {};
      invokeOverrideRef.current = (deviceId, req) => {
        const reply = () => host.handleInvoke(deviceId, req as never);
        if (req.actionId !== 'management:snapshot') return Promise.resolve(reply());
        return new Promise((resolve) => {
          const previous = answer;
          answer = () => {
            previous();
            resolve(reply());
          };
        });
      };
      renderDetail();
      await pass(1_100);
      expect(onToast).toHaveBeenCalledWith('Linear was uninstalled', 'info');
      expect(onClearSelection).not.toHaveBeenCalled();
      answer();
      await settle();
      await pass(100);
      answer();
      await settle();
      expect(onClearSelection).toHaveBeenCalledTimes(1);
    });

    it('keeps a plugin that was installed again before the outcome was seen', async () => {
      renderDetail();
      await settle();
      await confirmUninstall();
      const host = demoHostRef.current!;
      invokeOverrideRef.current = (deviceId, req) => {
        if (req.actionId === 'management:operation') {
          return Promise.resolve({ result: { operationId: (req as { input: { operationId: string } }).input.operationId, phase: 'succeeded' } });
        }
        if (req.actionId !== 'management:snapshot') return undefined;
        const answer = structuredClone(host.handleInvoke(deviceId, req as never)) as {
          result: { ghosts: { manifest: { id: string }; approval: unknown }[] };
        };
        answer.result.ghosts.find((ghost) => ghost.manifest.id === 'cindy-linear')!.approval = { state: 'approved', revision: 'again' };
        return Promise.resolve(answer);
      };
      act(() => void window.dispatchEvent(new Event('focus')));
      await settle();
      await pass(1_100);
      expect(onToast).toHaveBeenCalledWith('Linear was uninstalled', 'info');
      expect(onClearSelection).not.toHaveBeenCalled();
      expect(button('Uninstall')).toBeDefined();
    });

    it('does not wait for a request that another tab saw refused', async () => {
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:begin') return Promise.reject(Object.assign(new Error('lost'), { code: 'RPC_TIMEOUT' }));
        if (req.actionId !== 'management:operation') return undefined;
        return Promise.reject(
          Object.assign(new Error('[IPC_ERROR] [NOT_FOUND] gone'), { code: 'IPC_ERROR', deviceAnswered: true }),
        );
      };
      renderDetail();
      await settle();
      await confirmUninstall();
      await pass(1_100);
      expect(container.textContent).toContain('Uninstalling…');
      const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).find((item) =>
        item.startsWith('nara_plugin_operations_v1:'),
      )!;
      const oldValue = localStorage.getItem(key);
      localStorage.removeItem(key);
      act(() => void window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: null })));
      await pass(3_000);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('didn’t confirm the uninstall');
    });

    it('takes the question back when another installation took the place of the plugin', async () => {
      renderDetail();
      await settle();
      await click(button('Uninstall'));
      expect(container.textContent).toContain('Uninstall Linear?');
      const host = demoHostRef.current!;
      invokeOverrideRef.current = (deviceId, req) => {
        if (req.actionId !== 'management:snapshot') return undefined;
        const answer = structuredClone(host.handleInvoke(deviceId, req as never)) as {
          result: { ghosts: { manifest: { id: string; version: string } }[] };
        };
        answer.result.ghosts.find((ghost) => ghost.manifest.id === 'cindy-linear')!.manifest.version = '9.0.0';
        return Promise.resolve(answer);
      };
      act(() => void window.dispatchEvent(new Event('focus')));
      await settle();
      expect(container.textContent).toContain('v9.0.0');
      expect(container.textContent).not.toContain('Uninstall Linear?');
    });

    it('drops the plugin even when the list cannot be read afterwards', async () => {
      renderDetail();
      await settle();
      await confirmUninstall();
      const host = demoHostRef.current!;
      invokeOverrideRef.current = (deviceId, req) =>
        req.actionId === 'management:operation'
          ? Promise.resolve(host.handleInvoke(deviceId, req as never))
          : Promise.reject(new Error('RPC timed out'));
      listOverrideRef.current = () => {
        throw new Error('RPC timed out');
      };
      await pass(6_000);
      expect(onToast).toHaveBeenCalledWith('Linear was uninstalled', 'info');
      expect(container.textContent).toContain('Plugin not found');
    });

    it('does not offer it for a built-in plugin or while the computer is away', async () => {
      renderDetail('cindy-feishu');
      await settle();
      expect(container.textContent).toContain('Feishu');
      expect(button('Uninstall')).toBeUndefined();
      renderDetail('cindy-linear', RUNNERS.map((runner) => ({ ...runner, online: false })));
      await settle();
      expect(button('Uninstall')).toBeUndefined();
    });

    it('does not take a built-in plugin for another one when the computer stops telling', async () => {
      renderDetail('cindy-feishu');
      await settle();
      invokeOverrideRef.current = () => Promise.reject(new Error('RPC timed out'));
      act(() => void window.dispatchEvent(new Event('focus')));
      await settle();
      expect(container.textContent).toContain('Feishu');
      expect(button('Uninstall')).toBeUndefined();
    });

    describe('installing from the market', () => {
      const onOpenMarket = vi.fn();
      const renderMarket = (selection: { market?: boolean; selectedRunnerId?: string; selectedPluginId?: string }) =>
        act(() => {
          root.render(
            <I18nProvider>
              <PluginsSettings
                runners={RUNNERS}
                auth={AUTH}
                {...selection}
                onSelectPlugin={vi.fn()}
                onOpenMarket={onOpenMarket}
                onClearSelection={onClearSelection}
                onOpenPluginSurface={vi.fn()}
                onNewTask={vi.fn()}
                onUseInTask={vi.fn()}
                onToast={onToast}
              />
            </I18nProvider>,
          );
        });
      const ENTRY = { market: true, selectedRunnerId: 'runner-studio', selectedPluginId: 'market-cindy-weather' };
      const INSTALL = 'Install on MacBook Pro · Studio';

      it('asks what the plugin may do, and stays visible on the list while it waits', async () => {
        renderMarket(ENTRY);
        await pass(10_000);
        expect(begun).not.toHaveBeenCalled();
        await click(button(INSTALL));
        expect(begun).toHaveBeenCalledTimes(1);
        expect(container.textContent).toContain('After installing it will have:');
        expect(container.textContent).toContain('api.weather.example');

        renderMarket({});
        await pass(6_000);
        expect(container.textContent).toContain('Waiting for confirmation');
        const row = [...container.querySelectorAll<HTMLButtonElement>('.nara-plugin-row-main')].find((item) =>
          item.textContent!.includes('Weather'),
        );
        await click(row);
        expect(onOpenMarket).toHaveBeenLastCalledWith('runner-studio', 'market-cindy-weather');

        renderMarket(ENTRY);
        await settle();
        expect(container.textContent).toContain('Published and maintained by Cindy');
        await click(button('Allow and continue'));
        expect(container.textContent).toContain('Installing…');
        await pass(10_000);
        expect(onToast).toHaveBeenCalledWith('Weather was installed on MacBook Pro · Studio', 'info');
        expect(button(INSTALL)).toBeUndefined();
        expect(button('Open plugin')).toBeDefined();
        expect(begun).toHaveBeenCalledTimes(1);
      });

      it('installs nothing after a no, and can then be asked again', async () => {
        renderMarket(ENTRY);
        await settle();
        await click(button(INSTALL));
        await click(button('Cancel'));
        await pass(6_000);
        expect(onToast).not.toHaveBeenCalled();
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(button(INSTALL)).toBeDefined();
        expect(demoHostRef.current!.handleList('runner-studio').items.map((item) => item.ref.id)).not.toContain('cindy-weather');
      });

      it('cannot be allowed when the computer asks about something else', async () => {
        const host = demoHostRef.current!;
        invokeOverrideRef.current = (deviceId, req) => {
          if (req.actionId !== 'management:begin' && req.actionId !== 'management:operation') return undefined;
          const answer = structuredClone(host.handleInvoke(deviceId, req as never)) as { result: { consent: { facts: { version: string } } } };
          answer.result.consent.facts.version = '6.6.6';
          return Promise.resolve(answer);
        };
        renderMarket(ENTRY);
        await settle();
        await click(button(INSTALL));
        expect(button('Allow and continue')).toBeUndefined();
        expect(container.textContent).toContain('Install the plugin on that device');
      });
    });

    describe('updating', () => {
      const question = () => container.querySelector('[data-testid="nara-plugin-question"]');

      it('shows what is newly allowed, and goes on only after a yes', async () => {
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        await pass(10_000);
        expect(question()?.textContent).toContain('v2.4.0 → v2.5.0');
        expect(question()?.textContent).toContain('Accesses the network target uploads.github.com');
        expect(question()?.textContent).toContain('repo, workflow');
        expect(question()?.querySelector('li')?.textContent).toContain('Can run a bundled Node program');
        expect(onToast).not.toHaveBeenCalled();

        await click(button('Interrupt and update'));
        expect(question()).toBeNull();
        expect(container.textContent).toContain('Updating…');
        await pass(6_000);
        expect(onToast).toHaveBeenCalledWith('GitHub was updated to v2.5.0', 'info');
        expect(onClearSelection).not.toHaveBeenCalled();
        expect(container.textContent).toContain('v2.5.0');
        expect(button('Update to v2.5.0')).toBeUndefined();
      });

      it('does not offer the update again when the list cannot be read afterwards', async () => {
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        invokeOverrideRef.current = (_deviceId, req) =>
          req.actionId === 'management:snapshot' ? Promise.reject(new Error('RPC timed out')) : undefined;
        await click(button('Interrupt and update'));
        await pass(6_000);
        expect(onToast).toHaveBeenCalledWith('GitHub was updated to v2.5.0', 'info');
        expect(container.textContent).toContain('v2.5.0');
        expect(button('Update to v2.5.0')).toBeUndefined();
      });

      it('leaves the plugin as it is after a no', async () => {
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        await click(button('Cancel'));
        await pass(6_000);
        expect(question()).toBeNull();
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(button('Update to v2.5.0')).toBeDefined();
        expect(onToast).not.toHaveBeenCalled();
      });

      it('asks again on a page that comes back', async () => {
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        act(() => root.unmount());
        root = createRoot(container);
        renderDetail('cindy-linear');
        await pass(6_000);
        expect(question()).toBeNull();
        renderDetail('cindy-github');
        await settle();
        expect(question()).not.toBeNull();
        expect(begun).toHaveBeenCalledTimes(1);
      });

      it('does not offer to allow it for another installation of the plugin', async () => {
        const host = demoHostRef.current!;
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        expect(button('Interrupt and update')).toBeDefined();
        invokeOverrideRef.current = (deviceId, req) => {
          if (req.actionId !== 'management:snapshot') return undefined;
          const answer = structuredClone(host.handleInvoke(deviceId, req as never)) as {
            result: { ghosts: { instanceKey: string; approval: unknown }[] };
          };
          answer.result.ghosts.find((ghost) => ghost.instanceKey === 'cindy-github')!.approval = { state: 'approved', revision: 'again' };
          return Promise.resolve(answer);
        };
        act(() => void window.dispatchEvent(new Event('focus')));
        await settle();
        expect(button('Interrupt and update')).toBeUndefined();
        expect(button('Cancel')).toBeDefined();
      });

      it('does not offer to allow what it cannot explain', async () => {
        const host = demoHostRef.current!;
        invokeOverrideRef.current = (deviceId, req) => {
          if (req.actionId !== 'management:begin' && req.actionId !== 'management:operation') return undefined;
          const answer = structuredClone(host.handleInvoke(deviceId, req as never)) as {
            result: { consent: { facts: { added: { labelKey: string }[] } } };
          };
          answer.result.consent.facts.added[0]!.labelKey = 'brandNew';
          return Promise.resolve(answer);
        };
        renderDetail('cindy-github');
        await settle();
        await click(button('Update to v2.5.0'));
        expect(question()?.textContent).toContain('brandNew');
        expect(question()?.textContent).toContain('can’t be fully reviewed here');
        expect(button('Interrupt and update')).toBeUndefined();
        expect(button('Cancel')).toBeDefined();
      });
    });

    it('says why the computer did not do it, and offers it again', async () => {
      invokeOverrideRef.current = (_deviceId, req) => {
        const { actionId, input } = req as { actionId?: string; input?: { operationId?: string } };
        if (actionId === 'management:begin') {
          return Promise.resolve({ result: { operationId: input!.operationId, phase: 'failed', errorCode: 'PRECONDITION_FAILED' } });
        }
        return undefined;
      };
      renderDetail();
      await settle();
      await confirmUninstall();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t uninstall (PRECONDITION_FAILED)');
      expect(button('Uninstall')).toBeDefined();
      expect(onToast).not.toHaveBeenCalled();
    });
  });

  describe('about a plugin', () => {
    const render = (pluginId: string) =>
      act(() =>
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={RUNNERS}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId={pluginId}
              onSelectPlugin={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
              onNewTask={vi.fn()}
              onUseInTask={vi.fn()}
            />
          </I18nProvider>,
        ),
      );
    const about = () => container.querySelector('[data-testid="nara-plugin-about"]');
    const press = async (label: string) => {
      const button = [...container.querySelectorAll('button')].find((item) => item.textContent?.startsWith(label));
      act(() => button!.click());
      await settle();
    };

    it('shows the introduction without loading anything from elsewhere', async () => {
      const markdown =
        '![inside](a.png) ![outside](https://example.com/b.png) ![](https://example.com/badge.svg) [guide](https://example.com/guide) [away](/settings) <img src="https://example.com/c.png">';
      invokeOverrideRef.current = (_deviceId, req) =>
        req.actionId === 'readme:get'
          ? Promise.resolve({ result: { path: 'README.md', markdown, images: { 'a.png': 'data:image/png;base64,AAAA' } } })
          : undefined;
      render('cindy-github');
      await settle();
      await press('About');
      expect([...about()!.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['data:image/png;base64,AAAA']);
      expect(about()!.textContent).toContain('outside');
      expect(about()!.textContent).toContain('badge.svg');
      expect([...about()!.querySelectorAll('a')].map((link) => [link.getAttribute('href'), link.rel])).toEqual([
        ['https://example.com/guide', 'noreferrer noopener'],
      ]);
    });

    it('offers to load the introduction again when that failed', async () => {
      invokeOverrideRef.current = (_deviceId, req) =>
        req.actionId === 'readme:get' ? Promise.reject(new Error('RPC timed out')) : undefined;
      render('cindy-github');
      await settle();
      await press('About');
      expect(about()!.querySelector('[role="alert"]')).not.toBeNull();
      invokeOverrideRef.current = null;
      await press('Retry');
      expect(about()!.querySelector('h1')?.textContent).toBe('GitHub for Cindy');
    });

    it('lists tools and permissions', async () => {
      render('cindy-github');
      await settle();
      await press('Tools');
      await press('Permissions');
      expect(about()!.textContent).toContain('github_get_checks');
      expect(about()!.textContent).toContain('api.github.com');
    });

    it('never shows what another plugin said', async () => {
      let answer = (_value: unknown) => {};
      getOverrideRef.current = (pluginId) =>
        pluginId === 'cindy-github' ? new Promise((resolve) => (answer = resolve)) : undefined;
      render('cindy-github');
      await settle();
      render('cindy-linear');
      await settle();
      answer({ blocks: [{ id: 'capabilities', data: { tools: [{ name: 'late' }] } }] });
      await settle();
      expect(about()).toBeNull();
    });

    it.each([true, false])('says that there are no settings only without settings for tasks: %s', async (tasks) => {
      listOverrideRef.current = (deviceId) => {
        const list = demoHostRef.current!.handleList(deviceId);
        return { ...list, items: list.items.map((item) => ({ ...item, actions: [] })) };
      };
      invokeOverrideRef.current = (deviceId, req) =>
        req.actionId === 'management:snapshot'
          ? JSON.parse(
              JSON.stringify(demoHostRef.current!.handleInvoke(deviceId, req as never)).replace(/"settingsHtml":"[^"]*"/g, '"settingsHtml":""'),
            )
          : undefined;
      let answer = (_value: unknown) => {};
      getOverrideRef.current = () => new Promise((resolve) => (answer = resolve));
      render('cindy-github');
      await settle();
      expect(container.textContent).not.toContain('No settings available for this plugin');
      answer({ blocks: [{ id: 'capabilities', data: { tasks } }] });
      await settle();
      expect(container.textContent!.includes('No settings available for this plugin')).toBe(!tasks);
      expect(Boolean(container.querySelector('[data-testid="nara-plugin-task-settings"]'))).toBe(tasks);
    });

    it('says when a computer did not answer, and nothing when it is too old to', async () => {
      getOverrideRef.current = () => Promise.reject(new Error('RPC timed out'));
      render('cindy-github');
      await settle();
      expect(container.textContent).toContain('Plugin details could not be loaded');
      getOverrideRef.current = () => Promise.reject(new Error('[UNSUPPORTED_CAPABILITY] no'));
      await press('Retry');
      expect(container.textContent).not.toContain('Plugin details could not be loaded');
      expect(about()).toBeNull();
    });
  });

  it('closes settings sessions on unmount, falls back to advertised mobile settings page, and omits literal enabled badges', async () => {
    const onOpenSurface = vi.fn();

    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={RUNNERS}
            auth={AUTH}
            selectedRunnerId="runner-studio"
            selectedPluginId="cindy-github"
            onSelectPlugin={vi.fn()}
            onOpenMarket={vi.fn()}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={onOpenSurface}
          />
        </I18nProvider>,
      );
    });
    await settle();
    const exchangesBeforeUnmount = oauthSpy.mock.calls.filter(
      (call) => (call[1] as { op?: string })?.op === 'exchange',
    ).length;

    act(() => root.unmount());
    await settle();
    const exchangesAfterUnmount = oauthSpy.mock.calls.filter(
      (call) => (call[1] as { op?: string })?.op === 'exchange',
    ).length;
    expect(exchangesAfterUnmount).toBeGreaterThan(exchangesBeforeUnmount);

    root = createRoot(container);
    listOverrideRef.current = () => ({
      collectionId: 'plugins',
      revision: 'rev-1',
      items: [
        {
          ref: { collectionId: 'plugins', kind: 'plugin', id: 'cindy-mobile-only' },
          display: {
            title: 'Mobile Only',
            subtitle: 'Uses mobile settings surface',
            status: { label: 'enabled', tone: 'positive' },
          },
          links: [],
          actions: [
            { id: 'disable', label: 'Disable' },
            { id: 'open:settings', label: 'Settings' },
          ],
          revision: 'r1',
        },
      ],
    });
    invokeOverrideRef.current = (_deviceId, req) => {
      if (req.actionId === 'management:snapshot') {
        return Promise.reject(new Error('SNAPSHOT_UNAVAILABLE'));
      }
      return undefined;
    };

    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={RUNNERS}
            auth={AUTH}
            selectedRunnerId="runner-studio"
            selectedPluginId="cindy-mobile-only"
            onSelectPlugin={vi.fn()}
            onOpenMarket={vi.fn()}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={onOpenSurface}
          />
        </I18nProvider>,
      );
    });
    await settle();

    expect(container.textContent).not.toContain('Needs approval');
    expect(container.textContent).not.toContain('enabled');
    const openPageBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open settings page'),
    );
    expect(openPageBtn).toBeTruthy();
    act(() => openPageBtn!.click());
    expect(onOpenSurface).toHaveBeenCalledWith('runner-studio', 'cindy-mobile-only', 'settings');
  });

  it('preserves active settings pane across transient silent focus refresh failures and hides unknown approval pills in list view', async () => {
    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={RUNNERS}
            auth={AUTH}
            selectedRunnerId="runner-studio"
            selectedPluginId="cindy-github"
            onSelectPlugin={vi.fn()}
            onOpenMarket={vi.fn()}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await settle();
    expect(container.querySelector('[data-testid="nara-plugin-settings-pane"] iframe')).not.toBeNull();

    invokeOverrideRef.current = (_deviceId, req) => {
      if (req.actionId === 'management:snapshot') {
        return Promise.reject(new Error('TRANSIENT_FAILURE'));
      }
      return undefined;
    };
    listOverrideRef.current = () => ({
      collectionId: 'plugins',
      revision: 'rev-locked',
      items: [
        {
          ref: { collectionId: 'plugins', kind: 'plugin', id: 'cindy-github' },
          display: { title: 'GitHub', subtitle: 'PR tools' },
          links: [],
          actions: [{ id: 'disable', label: 'Disable', disabled: true }],
          revision: 'r2',
        },
      ],
    });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();

    expect(container.querySelector('[data-testid="nara-plugin-settings-pane"] iframe')).not.toBeNull();
    expect(container.querySelector('[role="switch"]')).toBeNull();

    listOverrideRef.current = () => ({
      collectionId: 'plugins',
      revision: 'rev-partial',
      items: [
        {
          ref: { collectionId: 'plugins', kind: 'plugin', id: 'cindy-partial' },
          display: { title: 'Partial Plugin', subtitle: 'No snapshot' },
          links: [],
          actions: [{ id: 'disable', label: 'Disable' }],
          revision: 'r1',
        },
      ],
    });
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={RUNNERS}
            auth={AUTH}
            onSelectPlugin={vi.fn()}
            onOpenMarket={vi.fn()}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await settle();
    expect(container.textContent).toContain('Partial Plugin');
    expect(container.textContent).not.toContain('Needs approval');
  });

  it('disables toggle during source conflict and reconciles via silent refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let listCalls = 0;
      listOverrideRef.current = () => {
        listCalls += 1;
        if (listCalls === 1) {
          return {
            collectionId: 'plugins',
            revision: 'rev-stale',
            items: [
              {
                ref: { collectionId: 'plugins', kind: 'plugin', id: 'cindy-github' },
                display: { title: 'GitHub', subtitle: 'PR tools' },
                links: [],
                actions: [{ id: 'disable', label: 'Disable' }],
                revision: 'r1',
              },
            ],
          };
        }
        return {
          collectionId: 'plugins',
          revision: 'rev-fresh',
          items: [
            {
              ref: { collectionId: 'plugins', kind: 'plugin', id: 'cindy-github' },
              display: { title: 'GitHub', subtitle: 'PR tools' },
              links: [],
              actions: [{ id: 'enable', label: 'Enable' }],
              revision: 'r2',
            },
          ],
        };
      };
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:snapshot') {
          return Promise.resolve({
            effects: [],
            result: {
              version: 1,
              settingsPage: true,
              ghosts: [
                {
                  instanceKey: 'cindy-github',
                  manifest: {
                    schemaVersion: 3,
                    id: 'cindy-github',
                    name: 'GitHub',
                    version: '2.4.0',
                    settingsHtml: 'settings/index.html',
                  },
                  enabled: false,
                  approval: { state: 'approved', revision: 'rev-1' },
                },
              ],
              market: {
                items: [],
                unavailableReason: null,
                customSourceNames: [],
                unavailableCustomSourceNames: [],
              },
            },
          });
        }
        return undefined;
      };

      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(container.querySelector('[role="switch"]')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await settle();
      expect(listCalls).toBeGreaterThanOrEqual(2);
      const reconciledSwitch = container.querySelector<HTMLButtonElement>('[role="switch"]');
      expect(reconciledSwitch).not.toBeNull();
      expect(reconciledSwitch?.getAttribute('aria-checked')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards Escape from embedded plugin settings to parent overlay listeners only when no nested dialog is open', async () => {
    const onParentEscape = vi.fn();
    act(() => {
      root.render(
        <I18nProvider>
          <div
            onKeyDown={(e) => {
              if (e.key === 'Escape') onParentEscape();
            }}
          >
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </div>
        </I18nProvider>,
      );
    });
    await settle();

    const iframe = container.querySelector<HTMLIFrameElement>(
      '[data-testid="nara-plugin-settings-pane"] iframe',
    )!;
    expect(iframe).not.toBeNull();
    const bridgeKey = new URLSearchParams(new URL(iframe.src).hash.slice(1)).get('bridgeKey')!;
    const postSpy = vi.fn();
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: postSpy },
    });

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://sandbox.test',
          source: iframe.contentWindow,
          data: { bridgeKey, type: 'cindy:sandbox-proxy-ready' },
        }),
      );
    });
    const renderMsg = postSpy.mock.calls.find(
      (call) => (call[0] as { type?: string })?.type === 'cindy:sandbox-render',
    );
    const html = String((renderMsg?.[0] as { html?: string })?.html ?? '');
    const pageId = /"pageId":"([^"]+)"/.exec(html)?.[1] ?? '';

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://sandbox.test',
          source: iframe.contentWindow,
          data: {
            bridgeKey,
            type: 'cindy:sandbox-rpc',
            message: {
              jsonrpc: '2.0',
              method: 'cindy/plugin-bridge',
              params: { settings: pageId, kind: 'link', url: 'https://example.com/docs' },
            },
          },
        }),
      );
    });
    await settle();
    expect(container.textContent).toContain('https://example.com/docs');

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://sandbox.test',
          source: iframe.contentWindow,
          data: {
            bridgeKey,
            type: 'cindy:sandbox-rpc',
            message: {
              jsonrpc: '2.0',
              method: 'ui/notifications/sandbox-escape',
            },
          },
        }),
      );
    });
    expect(onParentEscape).not.toHaveBeenCalled();

    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancel',
    );
    expect(cancelBtn).toBeTruthy();
    act(() => cancelBtn!.click());
    await settle();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://sandbox.test',
          source: iframe.contentWindow,
          data: {
            bridgeKey,
            type: 'cindy:sandbox-rpc',
            message: {
              jsonrpc: '2.0',
              method: 'ui/notifications/sandbox-escape',
            },
          },
        }),
      );
    });
    expect(onParentEscape).toHaveBeenCalledTimes(1);
  });

  it('clears plugin catalog on auth scope switch with same runner ID and reconciles partial or failed toggle readbacks across background refreshes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(container.textContent).toContain('Pull requests, checks');

      let resolveStaleFirstAccount: ((v: unknown) => void) | null = null;
      listOverrideRef.current = () =>
        new Promise((resolve) => {
          resolveStaleFirstAccount = resolve;
        });
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      await settle();
      expect(resolveStaleFirstAccount).not.toBeNull();

      let resolveSecondAccount: ((v: unknown) => void) | null = null;
      listOverrideRef.current = () =>
        new Promise((resolve) => {
          resolveSecondAccount = resolve;
        });
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:snapshot') {
          return new Promise(() => undefined);
        }
        return undefined;
      };

      const otherAuth: AuthState = {
        ...AUTH,
        user: {
          ...AUTH.user!,
          id: 'other-user-02',
          displayName: 'Other User',
        },
      };
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={otherAuth}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(container.textContent).not.toContain('Pull requests, checks');
      expect(resolveSecondAccount).not.toBeNull();

      act(() => {
        resolveStaleFirstAccount!(demoHostRef.current!.handleList('runner-studio'));
      });
      await settle();
      expect(container.textContent).not.toContain('Pull requests, checks');

      listOverrideRef.current = null;
      invokeOverrideRef.current = null;
      act(() => root.unmount());
      root = createRoot(container);
      let readbackAttempt = 0;
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();

      const switches = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="switch"]'));
      const githubSwitch = switches[0]!;
      expect(githubSwitch.getAttribute('aria-checked')).toBe('true');

      listOverrideRef.current = () => {
        readbackAttempt += 1;
        if (readbackAttempt <= 3) {
          return Promise.reject(new Error('TRANSIENT_LIST_ERROR'));
        }
        return demoHostRef.current!.handleList('runner-studio');
      };
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:snapshot' && readbackAttempt === 1) {
          return Promise.reject(new Error('TRANSIENT_SNAPSHOT_ERROR'));
        }
        return undefined;
      };

      act(() => githubSwitch.click());
      await settle();

      const switchesAfterFullError = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
      );
      expect(switchesAfterFullError.length).toBeLessThan(switches.length);

      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      await settle();

      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      await settle();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await settle();

      expect(readbackAttempt).toBe(4);
      const reconciledSwitches = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
      );
      expect(reconciledSwitches[0]?.getAttribute('aria-checked')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases remote settings session when sandbox startup reports an error', async () => {
    act(() => {
      root.render(
        <I18nProvider>
          <PluginsSettings
            runners={[RUNNERS[0]!]}
            auth={AUTH}
            selectedRunnerId="runner-studio"
            selectedPluginId="cindy-github"
            onSelectPlugin={vi.fn()}
            onOpenMarket={vi.fn()}
            onClearSelection={vi.fn()}
            onOpenPluginSurface={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await settle();

    const iframe = container.querySelector<HTMLIFrameElement>(
      '[data-testid="nara-plugin-settings-pane"] iframe',
    )!;
    expect(iframe).not.toBeNull();
    const bridgeKey = new URLSearchParams(new URL(iframe.src).hash.slice(1)).get('bridgeKey')!;
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: vi.fn() },
    });
    oauthSpy.mockClear();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://sandbox.test',
          source: iframe.contentWindow,
          data: { bridgeKey, type: 'cindy:sandbox-error', code: 'PLUGIN_SANDBOX_READY_TIMEOUT' },
        }),
      );
    });
    await settle();

    expect(oauthSpy).toHaveBeenCalledWith(
      'runner-studio',
      expect.objectContaining({ op: 'exchange' }),
    );
    expect(container.querySelector('[data-plugin-sandbox-active="true"]')).toBeNull();
  });

  it('silently retries transient initial management:snapshot failures to recover desktop plugin settings', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let snapshotCalls = 0;
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:snapshot') {
          snapshotCalls += 1;
          if (snapshotCalls === 1) {
            return Promise.reject(new Error('SNAPSHOT_TIMEOUT'));
          }
        }
        return undefined;
      };

      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();

      expect(snapshotCalls).toBe(1);
      expect(container.querySelector('[data-testid="nara-plugin-settings-pane"]')).toBeNull();
      expect(container.textContent).not.toContain('no settings');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await settle();

      expect(snapshotCalls).toBe(2);
      expect(container.querySelector('[data-testid="nara-plugin-settings-pane"]')).not.toBeNull();

      act(() => root.unmount());
      root = createRoot(container);
      let unsupportedCalls = 0;
      invokeOverrideRef.current = (_deviceId, req) => {
        if (req.actionId === 'management:snapshot') {
          unsupportedCalls += 1;
          return Promise.reject(
            Object.assign(new Error('Update Cindy on the target computer'), {
              code: 'UNSUPPORTED_CAPABILITY',
            }),
          );
        }
        return undefined;
      };

      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      await settle();

      expect(unsupportedCalls).toBe(1);
      expect(container.querySelector('[data-testid="nara-plugin-settings-pane"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips stale settings cleanup when the runner disconnects or logs out, while still closing during normal navigation', async () => {
    let resolvePendingIdentity: ((value: unknown) => void) | null = null;
    const seenOauthOps: string[] = [];
    oauthOverrideRef.current = (deviceId, req) => {
      seenOauthOps.push(String(req?.op ?? ''));
      if (req?.op === 'identity' && !resolvePendingIdentity) {
        return new Promise((resolve) => {
          resolvePendingIdentity = resolve;
        });
      }
      return demoHostRef.current!.handlePluginOauth(deviceId, req);
    };
    try {
      const identityPayload = await demoHostRef.current!.handlePluginOauth('runner-studio', {
        op: 'identity',
        version: 3,
      });

      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(resolvePendingIdentity).not.toBeNull();
      expect(seenOauthOps).toEqual(['identity']);

      const offlineRunner: RunnerDevice = { ...RUNNERS[0]!, online: false };
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[offlineRunner]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();

      act(() => {
        resolvePendingIdentity!(identityPayload);
      });
      await settle();
      expect(seenOauthOps).toEqual(['identity']);

      resolvePendingIdentity = null;
      seenOauthOps.length = 0;
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(resolvePendingIdentity).not.toBeNull();

      invalidateAllAccountStores();
      act(() => root.unmount());
      root = createRoot(container);
      act(() => {
        resolvePendingIdentity!(identityPayload);
      });
      await settle();
      expect(seenOauthOps).toEqual(['identity']);

      resolvePendingIdentity = null;
      seenOauthOps.length = 0;
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(resolvePendingIdentity).not.toBeNull();
      const staleCrossTabResolve = resolvePendingIdentity!;

      invalidateAccountStores('global:demo-user-01', { onlyIfStale: true });
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      act(() => {
        staleCrossTabResolve(identityPayload);
      });
      await settle();
      expect(seenOauthOps).toEqual(['identity']);

      resolvePendingIdentity = null;
      seenOauthOps.length = 0;
      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              selectedRunnerId="runner-studio"
              selectedPluginId="cindy-github"
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      expect(resolvePendingIdentity).not.toBeNull();

      act(() => {
        root.render(
          <I18nProvider>
            <PluginsSettings
              runners={[RUNNERS[0]!]}
              auth={AUTH}
              onSelectPlugin={vi.fn()}
              onOpenMarket={vi.fn()}
              onClearSelection={vi.fn()}
              onOpenPluginSurface={vi.fn()}
            />
          </I18nProvider>,
        );
      });
      await settle();
      act(() => {
        resolvePendingIdentity!(identityPayload);
      });
      await settle();
      expect(seenOauthOps).toEqual(['identity', 'identity', 'hello', 'exchange']);
    } finally {
      oauthOverrideRef.current = null;
    }
  });
});
