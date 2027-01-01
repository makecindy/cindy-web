// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeviceWake } from '../deviceWake';
import { I18nProvider } from '../i18n';
import { DeviceWakeButton, DeviceWakeNotice } from './DeviceWake';

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('wakes once, shows the progress and explains how it ended', () => {
  const wake = vi.fn();
  const show = (state: Partial<DeviceWake>) => {
    const full: DeviceWake = { canWake: true, phase: null, notice: null, wake, ...state };
    act(() =>
      root.render(
        <I18nProvider>
          <DeviceWakeButton name="Mini" state={full} />
          <DeviceWakeNotice name="Mini" state={full} />
        </I18nProvider>,
      ),
    );
    return container.querySelector('button')!;
  };
  const press = (button: HTMLElement) => act(() => button.click());

  press(show({}));
  expect(wake).toHaveBeenCalledTimes(1);
  const waiting = show({ phase: 'waiting' });
  press(waiting);
  expect(wake).toHaveBeenCalledTimes(1);
  expect(waiting.getAttribute('aria-disabled')).toBe('true');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  show({ notice: 'timeout' });
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('Mini');
});
