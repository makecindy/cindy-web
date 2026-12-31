// @vitest-environment jsdom
import type { PeerAppUpdateStatus } from '@cindy/device-link';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceVitals } from '../deviceVitals';
import { I18nProvider } from '../i18n';
import type { RunnerDevice } from '../types';
import { DeviceUpdateNote } from './DeviceUpdate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const install = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined));
const refresh = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true));
const setPolicy = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true));
const latest = vi.hoisted(() => ({ vitals: undefined as unknown }));
vi.mock('../deviceVitals', async (original) => ({
  ...(await original<typeof import('../deviceVitals')>()),
  installDeviceUpdate: install,
  refreshDeviceUpdate: refresh,
  setDeviceUpdatePolicy: setPolicy,
  currentDeviceVitals: () => latest.vitals,
}));

const device = {
  deviceId: 'mac-1',
  name: 'Studio',
  online: true,
  remoteControlEnabled: true,
  platform: 'darwin',
  appVersion: '1.0.0',
} as RunnerDevice;

const vitals = (update: Partial<PeerAppUpdateStatus>, patch: Partial<DeviceVitals> = {}): DeviceVitals => ({
  status: null,
  readAt: 0,
  update: { version: 1, currentVersion: '1.0.0', state: 'available', targetVersion: '1.1.0', ...update },
  installSeenAt: null,
  failedOnVersion: null,
  ...patch,
});

describe('DeviceUpdateNote', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    install.mockClear();
    setPolicy.mockClear();
    refresh.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (value: DeviceVitals | undefined) => {
    latest.vitals = value;
    return act(() =>
      root.render(
        <I18nProvider>
          <DeviceUpdateNote device={device} vitals={value} />
        </I18nProvider>,
      ),
    );
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const confirmButton = () => dialog()!.querySelector<HTMLButtonElement>('.nara-btn-primary')!;
  const click = (el: HTMLElement) => act(async () => el.click());

  it('installs exactly the version the dialog shows, after a confirmation', async () => {
    render(vitals({ busy: true }));
    await click(container.querySelector('button')!);
    expect(refresh).toHaveBeenCalledWith(device);
    expect(install).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain('1.1.0');
    expect(dialog()!.textContent).toContain('running on that device');

    render(vitals({ targetVersion: '1.2.0' }));
    expect(dialog()!.textContent).toContain('1.2.0');
    await click(confirmButton());
    expect(install).toHaveBeenCalledWith(device, '1.2.0');
    expect(dialog()).toBeNull();
  });

  it('asks again when work started or the version changed while the dialog was open', async () => {
    render(vitals({}));
    await click(container.querySelector('button')!);
    refresh.mockImplementationOnce(async () => {
      latest.vitals = vitals({ hasNonResumableBackgroundWork: true });
      return true;
    });
    await click(confirmButton());
    expect(install).not.toHaveBeenCalled();
    render(vitals({ hasNonResumableBackgroundWork: true }));
    expect(dialog()!.textContent).toContain('running on that device');
    refresh.mockImplementationOnce(async () => {
      latest.vitals = vitals({ hasNonResumableBackgroundWork: true, targetVersion: '1.2.0' });
      return true;
    });
    await click(confirmButton());
    expect(install).not.toHaveBeenCalled();
    render(vitals({ hasNonResumableBackgroundWork: true, targetVersion: '1.2.0' }));
    await click(confirmButton());
    expect(install).toHaveBeenCalledWith(device, '1.2.0');
  });

  it('warns about work the computer only shows as busy', async () => {
    act(() =>
      root.render(
        <I18nProvider>
          <DeviceUpdateNote device={{ ...device, busy: true }} vitals={vitals({})} />
        </I18nProvider>,
      ),
    );
    await click(container.querySelector('button')!);
    expect(dialog()!.textContent).toContain('running on that device');
  });

  it('opens the settings of an up-to-date computer that can install by itself', async () => {
    const policy = {
      state: 'up-to-date',
      targetVersion: undefined,
      canManageAutoUpdate: true,
      unattendedInstallSupported: true,
      autoRelaunchOnIdle: false,
      autoUpdateWindow: null,
      timeZone: 'Asia/Shanghai',
    } as const;
    render(vitals({ ...policy, unattendedInstallSupported: false }));
    expect(container.querySelector('button')).toBeNull();

    render(vitals(policy));
    await click(container.querySelector('button')!);
    expect(dialog()!.textContent).toContain('Update settings');
    expect(dialog()!.querySelector('.nara-btn-primary')).toBeNull();
    expect(dialog()!.querySelector('select[aria-label="Start time"]')).not.toBeNull();
    await click(dialog()!.querySelector('input')!);
    expect(setPolicy).toHaveBeenLastCalledWith(device, { autoRelaunchOnIdle: true });

    render(vitals({ ...policy, autoRelaunchOnIdle: true }));
    const pick = (label: string, value: string) =>
      act(async () => {
        const select = dialog()!.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    latest.vitals = vitals({ ...policy, autoUpdateWindow: undefined });
    await pick('Start time', '3');
    expect(setPolicy).toHaveBeenCalledTimes(1);
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
    latest.vitals = vitals(policy);
    await pick('Start time', '3');
    expect(setPolicy).toHaveBeenLastCalledWith(device, { autoUpdateWindow: { startHour: 3, durationHours: 2 } });

    render(vitals({ ...policy, autoRelaunchOnIdle: true, autoUpdateWindow: { startHour: 3, durationHours: 2 } }));
    // Another client moved the start meanwhile; changing the length must not move it back.
    latest.vitals = vitals({ ...policy, autoUpdateWindow: { startHour: 6, durationHours: 2 } });
    setPolicy.mockResolvedValueOnce(false);
    await pick('Duration', '5');
    expect(setPolicy).toHaveBeenLastCalledWith(device, { autoUpdateWindow: { startHour: 6, durationHours: 5 } });
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
    await pick('Start time', 'any');
    expect(setPolicy).toHaveBeenLastCalledWith(device, { autoUpdateWindow: null });
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('edits settings only from a fresh answer, and never installs while they are being saved', async () => {
    const policy = {
      canManageAutoUpdate: true,
      unattendedInstallSupported: true,
      autoRelaunchOnIdle: false,
      autoUpdateWindow: null,
    } as const;
    const toggle = () => dialog()!.querySelector<HTMLInputElement>('input')!;
    const confirm = () => dialog()!.querySelector<HTMLButtonElement>('.nara-btn-primary')!;
    let answer!: (answered: boolean) => void;
    refresh.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    render(vitals(policy));
    await click(container.querySelector('button')!);
    expect(toggle().disabled).toBe(true);
    await act(async () => answer(true));
    expect(toggle().disabled).toBe(false);

    let saved!: (kept: boolean) => void;
    setPolicy.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    await click(toggle());
    const cancel = dialog()!.querySelector<HTMLButtonElement>('.nara-btn-secondary')!;
    expect(confirm().disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    await act(async () => saved(true));
    expect(confirm().disabled).toBe(false);
    expect(cancel.disabled).toBe(false);

    setPolicy.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    await click(toggle());
    render(vitals({ ...policy, canManageAutoUpdate: false }));
    await act(async () => saved(false));
    expect(cancel.disabled).toBe(false);
    render(vitals(policy));

    // Nobody knows what was saved, so the next edit has to wait for another reading.
    setPolicy.mockResolvedValueOnce(false);
    refresh.mockResolvedValueOnce(false);
    await click(toggle());
    expect(toggle().disabled).toBe(true);
    expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('explains a refusal and stays open', async () => {
    install.mockRejectedValueOnce(new Error('[PEER_APP_UPDATE_VERSION_CHANGED] peer app update failed'));
    render(vitals({}));
    await click(container.querySelector('button')!);
    await click(confirmButton());
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain('changed');
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('waits for a fresh answer from the computer before it can be confirmed', async () => {
    let answer!: (value: boolean) => void;
    refresh.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    render(vitals({}));
    await click(container.querySelector('button')!);
    expect(confirmButton().disabled).toBe(true);
    render(vitals({ hasNonResumableBackgroundWork: true }));
    await act(async () => answer(true));
    expect(confirmButton().disabled).toBe(false);
    expect(dialog()!.textContent).toContain('running on that device');
  });

  it('keeps working when its check runs twice and the first answer comes last', async () => {
    let first!: (value: boolean) => void;
    refresh.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
    act(() =>
      root.render(
        <StrictMode>
          <I18nProvider>
            <DeviceUpdateNote device={device} vitals={(latest.vitals = vitals({})) as DeviceVitals} />
          </I18nProvider>
        </StrictMode>,
      ),
    );
    await click(container.querySelector('button')!);
    await act(async () => first(false));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(confirmButton().disabled).toBe(false);
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps a failure visible when there is nothing left to install', () => {
    render(vitals({ state: 'failed', targetVersion: undefined }, { failedOnVersion: '1.0.0' }));
    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('.is-failed')!.getAttribute('aria-label')).toContain('Could not update');
  });

  it('cannot be confirmed when the computer does not answer', async () => {
    refresh.mockResolvedValueOnce(false);
    render(vitals({}));
    await click(container.querySelector('button')!);
    expect(confirmButton().disabled).toBe(true);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain('check for updates');
  });

  it('does not reopen after an install that started elsewhere', async () => {
    render(vitals({}));
    await click(container.querySelector('button')!);
    render(vitals({ state: 'relaunching' }, { installSeenAt: 1 }));
    render(vitals({ state: 'up-to-date', currentVersion: '1.1.0', targetVersion: undefined }));
    expect(dialog()).toBeNull();
  });

  it('has nothing to confirm once the update is gone', async () => {
    render(vitals({}));
    await click(container.querySelector('button')!);
    render(vitals({ state: 'up-to-date', targetVersion: undefined }));
    expect(confirmButton().disabled).toBe(true);
  });

  it('shows progress instead of the button while installing', () => {
    render(vitals({ state: 'relaunching' }, { installSeenAt: 1 }));
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('[role="status"]')!.getAttribute('aria-label')).toContain('1.1.0');
  });

  it('offers no action when the computer has no update', () => {
    render(vitals({ state: 'up-to-date', targetVersion: undefined }));
    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).toBe('v1.0.0');
  });
});
