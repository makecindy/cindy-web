// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { ShareReceiveReply } from '../providerShare';
import type { ShareComputer } from '../providerShareReceiver';
import { ProviderSharing } from './ProviderSharing';

const mocks = vi.hoisted(() => ({
  receive: vi.fn<(...args: unknown[]) => Promise<ShareReceiveReply>>(),
  catalogs: vi.fn(async (_deviceId: string) => null),
}));
vi.mock('../api', () => ({
  api: {
    receiveProviderShare: mocks.receive,
    getRunnerRemoteCatalogs: mocks.catalogs,
    getOwnedProviderShares: async () => [],
  },
}));

const LINK = `https://share.example/provider-share/join#${'a'.repeat(43)}`;
const STUDIO = { deviceId: 'studio', name: 'Studio' };
const OFFICE = { deviceId: 'office', name: 'Office' };
const OFFERED: ShareReceiveReply = { status: 'offer', offer: { owner: 'Mia', provider: 'Claude Max' } };

describe('ProviderSharing', () => {
  let container: HTMLElement;
  let root: Root;
  let account = 0;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    mocks.receive.mockReset().mockResolvedValue(OFFERED);
    mocks.catalogs.mockClear();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    account += 1;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = (computers: ShareComputer[], scope = `account-${account}`) =>
    act(async () =>
      root.render(
        <I18nProvider>
          <ProviderSharing key={scope} accountScope={scope} computers={computers} />
        </I18nProvider>,
      ),
    );
  const text = () => container.textContent ?? '';
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (item) => item.textContent === label || item.getAttribute('aria-label') === label,
    );
  const click = (label: string) => act(async () => button(label)!.click());
  const paste = async (value: string) => {
    const input = container.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Open share link');
  };

  it('names the person, provider and computer, and accepts only on a click', async () => {
    await show([STUDIO, OFFICE]);
    await paste(LINK);
    expect(mocks.receive).not.toHaveBeenCalled();
    await click('Office');
    expect(text()).toContain('Mia invited you to use Claude Max');
    expect(text()).toContain('Accept on Office.');
    expect(mocks.receive.mock.calls).toEqual([['office', { operation: 'preview', link: LINK }]]);

    mocks.receive.mockResolvedValue({ status: 'joined' });
    await click('Accept Share');
    expect(mocks.receive).toHaveBeenLastCalledWith('office', { operation: 'accept', link: LINK });
    expect(text()).toContain('model list on Office');
    expect(mocks.catalogs).toHaveBeenCalledExactlyOnceWith('office');
  });

  it('does not accept on a computer that went away', async () => {
    await show([STUDIO]);
    await paste(LINK);
    expect(button('Accept Share')!.disabled).toBe(false);
    await show([OFFICE]);
    expect(button('Accept Share')!.disabled).toBe(true);
    expect(text()).toContain('Accept on Studio.');
  });

  it('does not hand the link to another computer on Retry', async () => {
    mocks.receive.mockRejectedValueOnce(Object.assign(new Error('Not connected'), { code: 'NOT_CONNECTED' }));
    await show([STUDIO]);
    await paste(LINK);
    await show([OFFICE]);
    await click('Retry');
    expect(mocks.receive).toHaveBeenCalledTimes(1);
    expect(button('Office')).toBeDefined();
  });

  it('keeps a request for the account it was made with', async () => {
    await show([STUDIO]);
    await paste(LINK);
    mocks.receive.mockResolvedValue({ status: 'waiting' }).mockResolvedValueOnce({
      status: 'pending',
      code: '4821',
      requestId: 'r1',
      expiresAtMs: Date.now() + 60_000,
    });
    await click('Accept Share');
    expect(text()).toContain('4821');

    await act(async () => root.render(null));
    await show([STUDIO]);
    expect(text()).toContain('4821');

    await show([STUDIO], `other-${account}`);
    expect(text()).not.toContain('4821');
    expect(container.querySelector('input')).not.toBeNull();
  });

  it('finds the link in a pasted message of several lines', async () => {
    await show([STUDIO]);
    const input = container.querySelector('input')!;
    const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { getData: () => `Use my Claude\n${LINK}\nSee you` },
    });
    await act(async () => void input.dispatchEvent(event));
    expect(input.value).toBe(LINK);
  });

  it('says so when the text is not a share link', async () => {
    await show([STUDIO]);
    await paste('https://share.example/other');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('invalid');
    expect(mocks.receive).not.toHaveBeenCalled();
  });
});
