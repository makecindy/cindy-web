// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccountCaches } from '../accountCacheReset';
import type { CodexResetRules, CodexResets } from '../codexReset';
import { I18nProvider } from '../i18n';
import { ProviderUsageScopeContext, type ProviderUsageScope } from '../providerUsageScope';
import { CodexReset } from './CodexReset';

const mocks = vi.hoisted(() => ({
  read: vi.fn<(...args: unknown[]) => Promise<CodexResets | null>>(),
  save: vi.fn<(...args: unknown[]) => Promise<CodexResets | null>>(),
}));
vi.mock('../api', () => ({ api: { readCodexResets: mocks.read, setCodexResetRules: mocks.save } }));

const OFF: CodexResetRules = { enabled: false, lowQuota: true, minimumDays: 3, expiring: true, expiryMinutes: 60 };
const resets = (rules: Partial<CodexResetRules> = {}, accountKey = 'account-1', available = 2): CodexResets => ({
  account: accountKey === 'account-1' ? 'de***@acme.dev' : 'ot***@acme.dev',
  available,
  offer: available > 0 ? { key: 'key-1', expiresAtMs: null, continues: false } : null,
  auto: { accountKey, rules: { ...OFF, ...rules }, lastUsedAtMs: null },
});
const scope = {
  runners: [{ deviceId: 'mac-1', name: 'Studio Mac', online: true }],
} as unknown as ProviderUsageScope;

describe('CodexResetAuto', () => {
  let container: HTMLElement;
  let root: Root;
  const onOpenChange = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    mocks.read.mockReset().mockResolvedValue(resets());
    mocks.save.mockReset();
    clearAccountCaches();
    onOpenChange.mockReset();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = () =>
    act(async () =>
      root.render(
        <I18nProvider>
          <ProviderUsageScopeContext.Provider value={scope}>
            <CodexReset deviceId="mac-1" providerId="openai-work" onOpenChange={onOpenChange} />
          </ProviderUsageScopeContext.Provider>
        </I18nProvider>,
      ),
    );
  const opener = () => container.querySelector<HTMLButtonElement>('[aria-label^="Use resets automatically"]');
  const dialog = () => document.querySelector('[role="dialog"]');
  const save = () => dialog()!.querySelector<HTMLButtonElement>('.nara-btn-primary')!;
  const alert = () => dialog()!.querySelector('[role="alert"]')?.textContent ?? null;
  const boxes = () => [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const click = (element: HTMLElement) => act(async () => element.click());
  const choose = (index: number, value: string) =>
    act(async () => {
      const select = dialog()!.querySelectorAll('select')[index]!;
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const open = async () => {
    await show();
    await click(opener()!);
  };

  it('is offered only by a computer that can do it, and also without resets while it is on', async () => {
    mocks.read.mockResolvedValue({ ...resets(), auto: null });
    await show();
    expect(container.textContent).toContain('Resets left');
    expect(opener()).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    mocks.read.mockResolvedValue(resets({}, 'account-1', 0));
    await show();
    expect(container.textContent).toBe('');
    act(() => root.unmount());
    root = createRoot(container);
    mocks.read.mockResolvedValue(resets({ enabled: true }, 'account-1', 0));
    await show();
    expect(opener()!.title).toBe('Use resets automatically: on');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Reset Codex usage"]')!.disabled).toBe(true);
  });

  it('changes nothing until saved, and then exactly what is shown for the account and computer shown', async () => {
    await open();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(dialog()!.textContent).toContain('de***@acme.dev · Studio Mac');
    expect(boxes().map((box) => box.checked)).toEqual([false, false]);
    expect(dialog()!.textContent).toContain('No reset is used unless you use one yourself.');
    expect(save().disabled).toBe(true);
    await click(boxes()[1]!);
    await choose(0, '360');
    expect(dialog()!.textContent).toContain('While Cindy runs on Studio Mac');
    expect(dialog()!.textContent).toContain("can't be undone");
    expect(mocks.save).not.toHaveBeenCalled();
    const next = { enabled: true, lowQuota: false, expiring: true, expiryMinutes: 360 };
    mocks.save.mockResolvedValueOnce(resets(next));
    mocks.read.mockResolvedValue(resets(next));
    await click(save());
    expect(mocks.save.mock.calls).toEqual([
      ['mac-1', 'openai-work', 'account-1', { ...OFF, ...next }],
    ]);
    expect(dialog()).toBeNull();
    expect(opener()!.title).toBe('Use resets automatically: on');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('turns itself off with the last rule and leaves the stored ones alone', async () => {
    mocks.read.mockResolvedValue(resets({ enabled: true, expiring: false, minimumDays: 10 }));
    await open();
    expect(dialog()!.querySelector('select')!.selectedOptions[0]!.textContent).toBe('At least 10 days');
    await choose(0, '3');
    expect(dialog()!.querySelector('option[value="10"]')).not.toBeNull();
    await click(boxes()[0]!);
    mocks.save.mockResolvedValueOnce(resets());
    await click(save());
    expect(mocks.save.mock.calls[0]![3]).toEqual({ enabled: false });
  });

  it('shows the rules of the new account instead of saving the old ones when the account changed', async () => {
    await open();
    await click(boxes()[0]!);
    mocks.save.mockRejectedValueOnce(
      Object.assign(new Error('PRECONDITION_FAILED: ChatGPT account changed'), { code: 'IPC_ERROR' }),
    );
    mocks.read.mockResolvedValue(resets({ enabled: true, lowQuota: false }, 'account-2'));
    await click(save());
    expect(alert()).toContain('has changed');
    expect(dialog()!.textContent).toContain('ot***@acme.dev');
    expect(boxes().map((box) => box.checked)).toEqual([false, true]);
    expect(save().disabled).toBe(true);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it('says that a refused change was not saved', async () => {
    await open();
    await click(boxes()[0]!);
    mocks.save.mockRejectedValueOnce(
      Object.assign(new Error('[UNSUPPORTED_CAPABILITY] unavailable'), { code: 'IPC_ERROR', deviceAnswered: true }),
    );
    await click(save());
    expect(alert()).toContain("Couldn't save");
    expect(boxes()[0]!.checked).toBe(true);
    const offline = Object.assign(new Error('offline'), { code: 'DEVICE_OFFLINE', inFlight: false });
    mocks.save.mockRejectedValueOnce(offline);
    mocks.read.mockRejectedValueOnce(offline);
    await click(save());
    expect(alert()).toContain("Couldn't save");
  });

  it('looks at the computer when the answer got lost, and lets the change be taken back', async () => {
    await open();
    await click(boxes()[0]!);
    const lost = Object.assign(new Error('late'), { code: 'INVOKE_TIMEOUT' });
    mocks.save.mockRejectedValue(lost);
    await click(save());
    expect(alert()).toContain('may have been saved');
    mocks.read.mockRejectedValueOnce(new Error('offline'));
    await click(save());
    expect(alert()).toContain('may have been saved');
    await click(boxes()[0]!);
    // Still off is no proof: the first change may arrive after this one failed.
    mocks.save.mockRejectedValueOnce(Object.assign(new Error('no'), { code: 'IPC_ERROR', deviceAnswered: true }));
    await click(save());
    expect(mocks.save.mock.lastCall![3]).toEqual({ enabled: false });
    expect(alert()).toContain('may have been saved');
    await click(boxes()[0]!);
    mocks.read.mockResolvedValue(resets({ enabled: true, expiring: false }));
    await click(save());
    expect(dialog()).toBeNull();
    expect(opener()!.title).toBe('Use resets automatically: on');
  });

  it('remembers a change without an answer after it was closed, until the computer shows it', async () => {
    await open();
    await click(boxes()[0]!);
    mocks.save.mockRejectedValue(Object.assign(new Error('late'), { code: 'INVOKE_TIMEOUT' }));
    await click(save());
    const reopen = async () => {
      await click(dialog()!.querySelector<HTMLButtonElement>('.nara-btn-secondary')!);
      await click(opener()!);
    };
    await reopen();
    expect(alert()).toContain('may have been saved');
    expect(boxes().map((box) => box.checked)).toEqual([false, false]);
    expect(save().disabled).toBe(false);
    mocks.read.mockResolvedValue(resets({ enabled: true, expiring: false }));
    await reopen();
    expect(alert()).toBeNull();
    expect(boxes()[0]!.checked).toBe(true);

    // Off arrived too, but of two changes without an answer the other one may still follow.
    mocks.read.mockResolvedValue(resets({ enabled: true, expiring: false, minimumDays: 1 }));
    await reopen();
    await click(boxes()[0]!);
    await click(save());
    await click(boxes()[0]!);
    await click(save());
    mocks.read.mockResolvedValue(resets());
    await reopen();
    expect(alert()).toContain('may have been saved');
    mocks.save.mockResolvedValueOnce(resets());
    await click(save());
    expect(dialog()).toBeNull();
    await click(opener()!);
    expect(alert()).toBeNull();
  });

  it('offers no rules it could not read', async () => {
    mocks.read.mockResolvedValueOnce(resets()).mockRejectedValueOnce(new Error('offline'));
    await open();
    expect(alert()).toContain('Could not read');
    expect(boxes()).toEqual([]);
    expect(save().disabled).toBe(true);
  });
});
