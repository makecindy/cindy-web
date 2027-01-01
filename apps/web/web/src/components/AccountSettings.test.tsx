// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { AuthState } from '../types';
import { AccountSettings } from './AccountSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  settleAccountDeletion: vi.fn(),
  getAccountDeletionAvailability: vi.fn(),
  requestAccountDeletionChallenge: vi.fn(),
  confirmAccountDeletion: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const ACCOUNT = { region: 'global', userId: 'user-a' };
const AUTH: AuthState = {
  authenticated: true,
  region: 'global',
  deviceId: 'device',
  deviceName: 'Web',
  user: {
    id: 'user-a',
    displayName: 'Alex',
    email: 'alex@example.com',
    kind: 'personal',
    orgId: null,
    orgName: null,
    role: 'owner',
  },
  error: null,
};
const AVAILABLE = {
  available: true,
  verification: { channel: 'email', maskedTarget: 'a***@example.com' },
  manualAppleRevocationRequired: false,
};
const CHALLENGE = {
  challengeId: 'challenge',
  receiptToken: 'receipt',
  channel: 'email',
  maskedTarget: 'a***@example.com',
  expiresAt: '2030-01-01T00:10:00.000Z',
};
const failure = (code: string) => Object.assign(new Error(code), { code });

describe('AccountSettings', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onDeleted = vi.fn();

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === label,
    ) as HTMLButtonElement | undefined;
  const click = (label: string) => act(async () => button(label)!.click());
  const typeCode = (value: string) =>
    act(async () => {
      const input = container.querySelector<HTMLInputElement>('.nara-account-deletion-code')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const render = async () => {
    await act(async () =>
      root.render(
        <I18nProvider>
          <AccountSettings auth={AUTH} onDeleted={onDeleted} />
        </I18nProvider>,
      ),
    );
  };
  const openCodeStep = async () => {
    await render();
    await click('Continue');
    await click('Send code');
  };

  beforeEach(() => {
    vi.resetAllMocks();
    api.settleAccountDeletion.mockResolvedValue(false);
    api.getAccountDeletionAvailability.mockResolvedValue(AVAILABLE);
    api.requestAccountDeletionChallenge.mockResolvedValue(CHALLENGE);
    api.confirmAccountDeletion.mockResolvedValue(undefined);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('offers the deletion only when the server says so', async () => {
    api.getAccountDeletionAvailability.mockResolvedValue({ ...AVAILABLE, available: false });
    await render();
    expect(button('Continue')).toBeUndefined();
    expect(container.textContent).toContain("can't be deleted here right now");
  });

  it('names what is deleted, the 30 days and the way back before a code is sent', async () => {
    await render();
    await click('Continue');
    expect(container.textContent).toContain('every organization membership');
    expect(container.textContent).toContain('30-day waiting period. Signing in again');
    expect(container.textContent).toContain('a***@example.com');
    expect(api.requestAccountDeletionChallenge).not.toHaveBeenCalled();
  });

  it('needs the code, the acknowledgement and a click; Enter does nothing', async () => {
    await openCodeStep();
    expect(api.requestAccountDeletionChallenge).toHaveBeenCalledWith(ACCOUNT);
    await typeCode('12a34-567');
    const input = container.querySelector<HTMLInputElement>('.nara-account-deletion-code')!;
    expect(input.value).toBe('123456');
    expect(button('Delete account')!.disabled).toBe(true);
    await act(async () => container.querySelector<HTMLInputElement>('[type=checkbox]')!.click());
    expect(button('Delete account')!.disabled).toBe(false);

    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(input.closest('form')).toBeNull();
    expect(api.confirmAccountDeletion).not.toHaveBeenCalled();

    await click('Delete account');
    expect(api.confirmAccountDeletion).toHaveBeenCalledWith(ACCOUNT, CHALLENGE, '123456');
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unclear answer', failure('ACCOUNT_DELETION_UNCLEAR')],
    ['a sign-out that failed after the request was taken', Object.assign(failure('RPC_TIMEOUT'), { deletionTaken: true })],
  ])('only checks the status after %s', async (_what, error) => {
    await openCodeStep();
    await typeCode('123456');
    await act(async () => container.querySelector<HTMLInputElement>('[type=checkbox]')!.click());
    api.confirmAccountDeletion.mockRejectedValue(error);
    await click('Delete account');
    expect(button('Delete account')).toBeUndefined();

    // Still offline: the way to confirm again must not come back.
    api.settleAccountDeletion.mockRejectedValueOnce(failure('NETWORK_ERROR'));
    await click('Check again');
    expect(button('Delete account')).toBeUndefined();

    api.settleAccountDeletion.mockResolvedValueOnce(true);
    await click('Check again');
    expect(api.confirmAccountDeletion).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });
});
