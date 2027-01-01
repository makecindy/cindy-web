// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteActionInvokeRequest, RemoteResourceGetRequest } from '@cindy/device-link';

const { remoteResourceGet, remoteResourceInvoke } = vi.hoisted(() => ({
  remoteResourceGet: vi.fn(),
  remoteResourceInvoke: vi.fn(),
}));
vi.mock('../api', () => ({ api: { remoteResourceGet, remoteResourceInvoke } }));

import { I18nProvider } from '../i18n';
import { BuddyAutomations } from './BuddyAutomations';

const ROOT = 'settings:bot-1/automations';
interface HostAutomation {
  id: string;
  name: string;
  status: 'active' | 'paused' | 'expired';
  runs: number;
}

describe('BuddyAutomations', () => {
  let container: HTMLDivElement;
  let root: Root;
  let automations: HostAutomation[];
  const onChanged = vi.fn();

  const get = async (_deviceId: string, { ref }: RemoteResourceGetRequest) => {
    const base = { ref, revision: 'r', display: { title: '' }, links: [] };
    const block = { fallbackMarkdown: '' };
    if (ref.id === ROOT) {
      if (!automations.length) return { ...base, blocks: [{ ...block, id: 'automations', primitive: 'markdown' }] };
      const values = Object.fromEntries(automations.map((item) => [item.id, item.status === 'active']));
      const entries = automations.map(({ id, name }) => ({ id, title: name, subtitle: 'Daily at 09:00' }));
      return { ...base, blocks: [{ ...block, id: 'automations', primitive: 'form', data: { values, entries } }] };
    }
    const item = automations.find((entry) => ref.id === `${ROOT}/${entry.id}`);
    if (!item) throw new Error('[IPC_ERROR] [NOT_FOUND] Automation unavailable');
    const actionId = `grant-${item.id}`;
    return {
      ...base,
      blocks: [
        { ...block, id: 'automation', primitive: 'form', data: { actionId, values: { active: item.status === 'active' } } },
      ],
      actions: [
        {
          id: actionId,
          label: '',
          disabled: item.status === 'expired',
          ...(item.runs
            ? {
                confirmation: {
                  title: { fallback: `Pause ${item.name}?` },
                  body: { fallback: `${item.runs} running` },
                  confirmLabel: { fallback: 'Pause' },
                },
              }
            : {}),
        },
      ],
    };
  };
  const invoke = async (_deviceId: string, request: RemoteActionInvokeRequest) => {
    const item = automations.find((entry) => request.actionId === `grant-${entry.id}`)!;
    item.status = request.input!.active ? 'active' : 'paused';
    item.runs = 0;
    return { effects: [] };
  };

  const render = (shown = true) =>
    act(async () => {
      root.render(
        <I18nProvider>
          <BuddyAutomations
            executorId="dev-1"
            botId="bot-1"
            buddyName="Clara"
            active={shown}
            online
            describeError={(code) => `error:${code}`}
            trackWork={() => undefined}
            onChanged={onChanged}
          />
        </I18nProvider>,
      );
    });
  const toggle = (name: string) => container.querySelector(`[role="switch"][aria-label="${name}"]`)!;
  const isOn = (name: string) => toggle(name).getAttribute('aria-checked') === 'true';
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === text);
  const alert = () => container.querySelector('.nara-buddy-settings-alert-text')?.textContent ?? null;
  const click = (el: Element) => act(async () => (el as HTMLElement).click());

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.clearAllMocks();
    automations = [
      { id: 'audit', name: 'Audit', status: 'active', runs: 0 },
      { id: 'digest', name: 'Digest', status: 'active', runs: 2 },
      { id: 'once', name: 'Once', status: 'expired', runs: 0 },
    ];
    remoteResourceGet.mockImplementation(get);
    remoteResourceInvoke.mockImplementation(invoke);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('turns an automation off and on, and links to its page', async () => {
    await render();
    expect(container.querySelector('a')?.getAttribute('href')).toContain('/automations/dev-1/audit');
    await click(toggle('Audit'));
    expect(isOn('Audit')).toBe(false);
    await click(toggle('Audit'));
    expect(isOn('Audit')).toBe(true);
    expect(remoteResourceInvoke.mock.calls.map(([, request]) => request.input)).toEqual([
      { active: false },
      { active: true },
    ]);
  });

  it('asks before it stops runs that are under way', async () => {
    await render();
    await click(toggle('Digest'));
    expect(container.textContent).toContain('2 running');
    expect(remoteResourceInvoke).not.toHaveBeenCalled();
    expect(isOn('Digest')).toBe(true);
    await click(button('Cancel')!);
    expect(container.textContent).not.toContain('2 running');

    await click(toggle('Digest'));
    await click(button('Pause')!);
    expect(isOn('Digest')).toBe(false);
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(1);
  });

  it('shows the real state after a lost answer', async () => {
    await render();
    remoteResourceInvoke.mockImplementationOnce(async (deviceId, request) => {
      await invoke(deviceId, request);
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    });
    await click(toggle('Audit'));
    expect(isOn('Audit')).toBe(false);
    expect(alert()).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);

    remoteResourceInvoke.mockRejectedValueOnce(Object.assign(new Error('timed out'), { code: 'TIMEOUT' }));
    await click(toggle('Audit'));
    expect(isOn('Audit')).toBe(false);
    expect(alert()).toBe('error:TIMEOUT');
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(2);
  });

  it('says why an ended or deleted automation cannot be switched', async () => {
    await render();
    await click(toggle('Once'));
    expect(alert()).toBe('Ended');
    automations.shift();
    await click(toggle('Audit'));
    expect(alert()).toContain('may have been deleted');
    // The tab stays mounted while another one is open.
    await render(false);
    await render();
    expect(alert()).toBeNull();
    expect(toggle('Audit')).toBeNull();
    expect(remoteResourceInvoke).not.toHaveBeenCalled();
  });

  it('says that a buddy has no automations', async () => {
    automations = [];
    await render();
    expect(container.textContent).toContain('Clara has no automations yet');
  });
});
