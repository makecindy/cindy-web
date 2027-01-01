// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodexResetResult, CodexResets } from '../codexReset';
import { I18nProvider } from '../i18n';
import { CodexReset } from './CodexReset';

const mocks = vi.hoisted(() => ({
  read: vi.fn<(...args: unknown[]) => Promise<CodexResets | null>>(),
  use: vi.fn<(...args: unknown[]) => Promise<CodexResetResult>>(),
}));
vi.mock('../api', () => ({ api: { readCodexResets: mocks.read, useCodexReset: mocks.use } }));

const resets = (available: number, key: string | null): CodexResets => ({
  account: 'de***@acme.dev',
  available,
  offer: key ? { key, expiresAtMs: null, continues: false } : null,
  auto: null,
});

describe('CodexReset', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    mocks.read.mockReset().mockResolvedValue(resets(2, 'key-1'));
    mocks.use.mockReset();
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
          <CodexReset deviceId="mac-1" providerId="openai" />
        </I18nProvider>,
      ),
    );
  const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
  const confirm = () => dialog()!.querySelector<HTMLButtonElement>('.nara-btn-primary');
  const alert = () => dialog()!.querySelector('[role="alert"]')?.textContent ?? null;
  const click = (button: HTMLElement) => act(async () => button.click());
  const openDialog = async () => {
    await show();
    await click(container.querySelector('button')!);
  };

  it('stays away without a reset that can be used', async () => {
    mocks.read.mockResolvedValue(resets(0, null));
    await show();
    expect(container.textContent).toBe('');
  });

  it('picks up resets granted or used elsewhere while it stays on screen', async () => {
    vi.useFakeTimers();
    try {
      mocks.read.mockResolvedValue(resets(0, null));
      await show();
      mocks.read.mockResolvedValue(resets(1, 'granted'));
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(container.textContent).toContain('1');
      mocks.read.mockRejectedValueOnce(new Error('offline'));
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(container.textContent).toContain('1');
      mocks.read.mockResolvedValue(resets(0, null));
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(container.textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the offer read when the dialog opened, once, and shows the outcome', async () => {
    mocks.read.mockResolvedValueOnce(resets(2, 'old')).mockResolvedValueOnce(resets(2, 'fresh'));
    let answer!: (result: CodexResetResult) => void;
    mocks.use.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await openDialog();
    expect(dialog()!.textContent).toContain('de***@acme.dev');
    expect(mocks.use).not.toHaveBeenCalled();
    await click(confirm()!);
    await click(confirm()!);
    expect(mocks.use.mock.calls).toEqual([['mac-1', 'openai', 'fresh']]);
    await act(async () => answer({ outcome: 'reset', resets: resets(1, 'next') }));
    expect(dialog()!.textContent).toContain('has been reset');
    expect(confirm()).toBeNull();
    expect(container.textContent).toContain('1');
  });

  it('sends the same reset again after a lost answer', async () => {
    mocks.use.mockRejectedValueOnce(new Error('timeout'));
    mocks.use.mockResolvedValueOnce({ outcome: 'alreadyRedeemed', resets: resets(1, 'key-2') });
    await openDialog();
    await click(confirm()!);
    expect(alert()).toContain('No answer');
    await click(confirm()!);
    expect(mocks.use.mock.calls.map((call) => call[2])).toEqual(['key-1', 'key-1']);
    expect(dialog()!.textContent).toContain('already processed');
  });

  it('says so when the reset sent before is finished and another one would be used', async () => {
    mocks.use.mockRejectedValueOnce(new Error('timeout'));
    await openDialog();
    await click(confirm()!);
    mocks.read.mockResolvedValue(resets(1, 'key-2'));
    // The narrow layout unmounts the sidebar when it closes.
    act(() => root.unmount());
    root = createRoot(container);
    await openDialog();
    expect(alert()).toContain('uses another one');
    expect(mocks.use).toHaveBeenCalledTimes(1);
    mocks.use.mockResolvedValueOnce({ outcome: 'reset', resets: resets(1, 'key-3') });
    await click(confirm()!);
    await click(dialog()!.querySelector<HTMLElement>('.nara-btn-secondary')!);
    await click(container.querySelector('button')!);
    expect(alert()).toBeNull();
  });

  it('asks for another confirmation when the offer has expired', async () => {
    mocks.use.mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [PRECONDITION_FAILED] OFFER_EXPIRED'), { code: 'IPC_ERROR' }),
    );
    await openDialog();
    mocks.read.mockResolvedValueOnce(resets(2, 'key-3'));
    await click(confirm()!);
    expect(alert()).toContain('expired');
    expect(mocks.use).toHaveBeenCalledTimes(1);
    expect(confirm()!.disabled).toBe(false);
  });

  it('still warns when the second try of a lost reset is refused', async () => {
    mocks.use.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [PRECONDITION_FAILED] OFFER_EXPIRED: x'), { code: 'IPC_ERROR' }),
    );
    await openDialog();
    await click(confirm()!);
    mocks.read.mockResolvedValueOnce(resets(1, 'key-5'));
    await click(confirm()!);
    expect(alert()).toContain('uses another one');
    mocks.use.mockResolvedValueOnce({ outcome: 'reset', resets: null });
    await click(confirm()!);
  });

  it('says that an unfinished reset is continued, also when none are left', async () => {
    mocks.read.mockResolvedValue({
      ...resets(0, null),
      offer: { key: 'sent-before', expiresAtMs: null, continues: true },
    });
    await openDialog();
    expect(alert()).toContain('continues the same reset');
    mocks.use.mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [PRECONDITION_FAILED] OFFER_EXPIRED: x'), { code: 'IPC_ERROR' }),
    );
    mocks.read.mockResolvedValue(resets(1, 'key-7'));
    await click(confirm()!);
    expect(alert()).toContain('uses another one');
    mocks.use.mockResolvedValueOnce({ outcome: 'reset', resets: null });
    await click(confirm()!);
  });

  it('names the new account when it changed', async () => {
    mocks.use.mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [PRECONDITION_FAILED] ACCOUNT_CHANGED: x'), { code: 'IPC_ERROR' }),
    );
    await openDialog();
    mocks.read.mockResolvedValueOnce({ ...resets(1, 'key-9'), account: 'de***@acme.dev · …other1' });
    await click(confirm()!);
    expect(alert()).toContain('workspace has changed');
    expect(dialog()!.textContent).toContain('…other1');
  });

  it('cannot be confirmed when the resets cannot be read', async () => {
    mocks.read.mockResolvedValueOnce(resets(2, 'key-1')).mockRejectedValueOnce(new Error('offline'));
    await openDialog();
    expect(confirm()!.disabled).toBe(true);
    expect(alert()).toContain('Could not read');
    await click(dialog()!.querySelector<HTMLElement>('.nara-btn-secondary')!);
    await click(container.querySelector('button')!);
    expect(confirm()!.disabled).toBe(false);
  });

  it('ignores a reading that a later one replaced', async () => {
    await show();
    let answer!: (next: CodexResets) => void;
    mocks.read.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await click(container.querySelector('button')!);
    await click(dialog()!.querySelector<HTMLElement>('.nara-btn-secondary')!);
    mocks.read.mockResolvedValueOnce(resets(2, 'newer'));
    await click(container.querySelector('button')!);
    mocks.use.mockReturnValueOnce(new Promise(() => undefined));
    await click(confirm()!);
    await act(async () => answer(resets(2, 'older')));
    expect(confirm()!.disabled).toBe(true);
    expect(mocks.use.mock.calls).toEqual([['mac-1', 'openai', 'newer']]);
  });
});
