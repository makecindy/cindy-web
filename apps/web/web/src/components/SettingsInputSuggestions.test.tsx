// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { resolveShortcutBindings } from '../shortcuts';
import { SettingsView } from './SettingsView';

it('offers input suggestions as a switch that is on until switched off', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollTo ??= () => {};
  localStorage.clear();
  const noop = vi.fn();
  const props: ComponentProps<typeof SettingsView> = {
    section: 'general',
    runners: [],
    onManageDevice: async () => ({ kind: 'page', items: [] }),
    theme: 'system',
    palette: 'ocean',
    textSize: 'default',
    colorBlind: false,
    bindings: resolveShortcutBindings({}),
    overrides: {},
    allowPwaAliases: false,
    sendMode: 'multiline-mod-enter',
    defaultPermissionMode: 'auto',
    notificationsEnabled: false,
    notificationCapability: 'unsupported',
    autoReloadOnUpdate: false,
    diagnosticsEnabled: false,
    installHintKind: 'browser',
    onChangeSendMode: noop,
    onChangeDefaultPermissionMode: noop,
    onThemeChange: noop,
    onPaletteChange: noop,
    onTextSizeChange: noop,
    onColorBlindChange: noop,
    onToggleNotifications: noop,
    onTestNotification: noop,
    onToggleAutoReload: noop,
    onToggleDiagnostics: noop,
    onInstallApp: noop,
    onSectionChange: noop,
    onUpdateShortcut: noop,
    onResetShortcut: noop,
    onResetAllShortcuts: noop,
    onRecordingChange: noop,
    onClose: noop,
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () =>
    act(() =>
      root.render(
        <I18nProvider initialLocale="en">
          <SettingsView {...props} />
        </I18nProvider>,
      ),
    );
  const toggle = () =>
    container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Input suggestions"]')!;

  render();
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  act(() => toggle().click());
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  act(() => root.render(null));
  render();
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  act(() => root.unmount());
});
