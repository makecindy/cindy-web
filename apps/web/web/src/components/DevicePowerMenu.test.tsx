// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { RunnerDevice } from '../types';

const mocks = vi.hoisted(() => ({
  readDevicePower: vi.fn(),
  requestDevicePower: vi.fn(),
  remoteDesktopRequest: vi.fn(),
}));
vi.mock('../api', () => ({ api: mocks }));

import { DevicePowerMenu } from './DevicePowerMenu';

const device = { deviceId: 'd1', name: 'Studio', online: true, platform: 'darwin' } as RunnerDevice;
const viewer = { peerDeviceId: 'phone', displayIds: ['1'], controlling: true, kind: 'desktop' };

describe('DevicePowerMenu', () => {
  let container: HTMLDivElement;
  let root: Root;
  let sessions: unknown[];

  beforeEach(() => {
    sessions = [];
    mocks.readDevicePower.mockReset().mockResolvedValue({
      remotePowerEnabled: true,
      supportedPowerActions: ['sleep', 'restart', 'shutdown'],
    });
    mocks.requestDevicePower.mockReset().mockResolvedValue({ accepted: true });
    mocks.remoteDesktopRequest.mockReset().mockImplementation(async (_id: string, request: { op: string }) => {
      if (request.op === 'sessions') return { sessions };
      if (request.op === 'lockScreen') return { locked: true };
      return { stopped: 1, locked: true };
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<I18nProvider><DevicePowerMenu device={device} /></I18nProvider>));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const click = (el: HTMLElement) => act(async () => el.click());
  const open = () => click(container.querySelector('button')!);
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
  const labels = () => [...menu()!.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  const choose = (label: string) =>
    click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === label)!);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const press = (label: string) =>
    click([...dialog()!.querySelectorAll('button')].find((el) => el.textContent === label)!);

  it('sends nothing until the menu is opened, then offers what the computer supports', async () => {
    expect(mocks.readDevicePower).not.toHaveBeenCalled();
    mocks.readDevicePower.mockResolvedValue({ remotePowerEnabled: true, supportedPowerActions: ['sleep'] });
    await open();
    expect(labels()).toEqual(['Lock screen', 'Sleep']);
  });

  it('locks at once, and says when that did not work', async () => {
    await open();
    mocks.remoteDesktopRequest.mockRejectedValueOnce(new Error('UNSUPPORTED_CAPABILITY'));
    await choose('Lock screen');
    expect(menu()!.querySelector('[role="alert"]')!.textContent).toContain('Studio');
    await choose('Lock screen');
    expect(mocks.remoteDesktopRequest).toHaveBeenLastCalledWith('d1', { op: 'lockScreen' });
    expect(menu()).toBeNull();
  });

  it('shuts down only after a confirmation, and keeps the dialog open when refused', async () => {
    await open();
    await choose('Shut down');
    expect(menu()).toBeNull();
    expect(mocks.requestDevicePower).not.toHaveBeenCalled();
    mocks.requestDevicePower.mockRejectedValueOnce(new Error('[WOL_RATE_LIMITED]'));
    await press('Shut down');
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
    await press('Shut down');
    expect(mocks.requestDevicePower).toHaveBeenLastCalledWith('d1', 'shutdown');
    expect(dialog()).toBeNull();
  });

  it('does not wait for the remote desktop, and leaves a reopened menu to itself', async () => {
    let locked!: (value: unknown) => void;
    mocks.remoteDesktopRequest.mockImplementation((_id: string, request: { op: string }) =>
      request.op === 'lockScreen' ? new Promise((resolve) => (locked = resolve)) : new Promise(() => {}),
    );
    await open();
    expect(labels()).toEqual(['Lock screen', 'Sleep', 'Restart', 'Shut down']);
    await choose('Lock screen');
    await open();
    expect(menu()).toBeNull();
    await open();
    await act(async () => locked({ locked: true }));
    expect(menu()).not.toBeNull();
    await choose('Sleep');
    await press('Cancel');
    expect(document.activeElement).toBe(container.querySelector('button'));
  });

  it('keeps the focus where it is when late items move the menu', async () => {
    let resized!: () => void;
    let height = 100;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback; }
      observe() {}
      disconnect() {}
    });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu'
        ? new DOMRect(0, 0, 200, height)
        : new DOMRect(0, window.innerHeight - 40, 30, 30);
    });
    try {
      await open();
      const items = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(document.activeElement).toBe(items[0]);
      const top = menu()!.style.top;
      items[1]!.focus();
      height = 160;
      act(() => resized());
      expect(menu()!.style.top).not.toBe(top);
      expect(document.activeElement).toBe(items[1]);
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('explains why power actions are missing', async () => {
    mocks.readDevicePower.mockResolvedValue({ remotePowerEnabled: false });
    await open();
    expect(labels()).toEqual(['Lock screen']);
    expect(menu()!.textContent).toContain('turned off');
    await open();
    // An older app does not know the channel; a computer that denies it is not outdated.
    const refused = (code: string, message: string) => Object.assign(new Error(message), { code });
    for (const [error, outdated] of [
      [refused('CHANNEL_NOT_ALLOWED', 'channel is not allowed remotely'), true],
      [refused('UNSUPPORTED_CAPABILITY', 'unsupported'), true],
      [refused('CHANNEL_NOT_ALLOWED', 'denied by policy'), false],
    ] as const) {
      mocks.readDevicePower.mockRejectedValue(error);
      await open();
      expect(menu()!.textContent!.includes('Update Cindy')).toBe(outdated);
      await open();
    }
  });

  it('ends remote desktop sessions, and does not report a lock that did not happen', async () => {
    sessions = [viewer];
    await open();
    await choose('Disconnect');
    mocks.remoteDesktopRequest.mockResolvedValueOnce({ stopped: 1, locked: false });
    await press('Disconnect & lock');
    expect(mocks.remoteDesktopRequest).toHaveBeenLastCalledWith('d1', { op: 'forceStop', lockScreen: true });
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain('lock');
    await press('Lock screen');
    expect(mocks.remoteDesktopRequest).toHaveBeenLastCalledWith('d1', { op: 'lockScreen' });
    expect(dialog()).toBeNull();

    await open();
    await choose('Disconnect');
    await press('Disconnect only');
    expect(mocks.remoteDesktopRequest).toHaveBeenLastCalledWith('d1', { op: 'forceStop' });
    expect(dialog()).toBeNull();
  });
});
