// @vitest-environment jsdom
// Basis: When a user enters an enterprise SSO identifier that matches the opposite region, LoginView must switch to that region automatically without confirmation, show a notice, and proceed directly with SSO.
// Coverage gap: Existing Nara tests only exercised reconcileLoginTab as a pure helper and never mounted LoginView to verify cross-region SSO auto-switch, notice rendering, and authorize jump.
// Minimal failing input: Mounting LoginView on region='global', entering an org discovered in region='cn', and submitting Enterprise SSO must call onRegionChange('cn', { skipSessionRestore: true }), display the notice, and open the CN authorize URL.
// Tier: unit
import React, { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { LoginView } from './LoginView';

async function flushUi(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('LoginView enterprise SSO region auto-switch', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    root.unmount();
    container.remove();
    vi.restoreAllMocks();
  });

  it('auto-switches region with notice and opens authorize page when single-connection org matches the peer region', async () => {
    const regionChanges: Array<{ next: 'cn' | 'global'; opts?: { skipSessionRestore?: boolean } }> = [];
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'global',
      attribution: 'email',
      email: true,
      phone: false,
      social: ['google', 'apple'],
    });
    const cnDiscovery = {
      region: 'cn' as const,
      orgName: 'XD Inc',
      connections: [{ connectionId: 'conn-xd', connectionName: 'Feishu', protocol: 'oidc' }],
    };
    const discoverSpy = vi.spyOn(api, 'discoverSso').mockResolvedValue(cnDiscovery);
    const startSpy = vi.spyOn(api, 'startSso').mockResolvedValue({
      loginId: 'login-1',
      org: 'xd',
      orgName: 'XD Inc',
      connectionId: 'conn-xd',
      connectionName: 'Feishu',
      authorizeUrl: 'https://auth.cindy.com.cn/api/auth/sso/conn-xd/authorize',
      status: 'polling',
    });

    function Harness() {
      const [region, setRegion] = useState<'cn' | 'global'>('global');
      return (
        <I18nProvider>
          <LoginView
            region={region}
            onRegionChange={async (next, opts) => {
              regionChanges.push({ next, opts });
              setRegion(next);
            }}
            onAuthenticated={() => undefined}
          />
        </I18nProvider>
      );
    }

    root.render(<Harness />);
    await flushUi();

    const ssoTab = [...container.querySelectorAll('button')].find((b) =>
      b.classList.contains('nara-login-method-tab') && /SSO/i.test(b.textContent ?? ''),
    );
    expect(ssoTab).toBeTruthy();
    ssoTab!.click();
    await flushUi();

    const orgInput = container.querySelector('#nara-org') as HTMLInputElement | null;
    expect(orgInput).toBeTruthy();
    setNativeInputValue(orgInput!, 'xd');
    await flushUi();

    const continueBtn = orgInput!.parentElement?.querySelector('button') as HTMLButtonElement | null;
    expect(continueBtn).toBeTruthy();
    continueBtn!.click();
    await flushUi();

    expect(discoverSpy).toHaveBeenCalledWith('xd');
    expect(regionChanges).toEqual([{ next: 'cn', opts: { skipSessionRestore: true } }]);
    expect(startSpy).toHaveBeenCalledWith('xd', 'conn-xd', cnDiscovery);
    expect(openSpy).toHaveBeenCalledWith(
      'https://auth.cindy.com.cn/api/auth/sso/conn-xd/authorize',
      '_blank',
      'noopener,noreferrer',
    );

    const cnTab = container.querySelector('#nara-login-tab-cn');
    expect(cnTab?.getAttribute('aria-selected')).toBe('true');

    const notice = container.querySelector('.nara-login-notice');
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain('XD Inc');
  });

  it('auto-switches region with notice and shows connection choices when multi-connection org matches peer region, and does not show notice when current region matches', async () => {
    const regionChanges: Array<{ next: 'cn' | 'global'; opts?: { skipSessionRestore?: boolean } }> = [];
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'cn',
      attribution: 'phone',
      email: false,
      phone: true,
      social: ['wechat', 'apple'],
    });
    const globalMultiDiscovery = {
      region: 'global' as const,
      orgName: 'Acme Corp',
      connections: [
        { connectionId: 'conn-okta', connectionName: 'Okta', protocol: 'oidc' },
        { connectionId: 'conn-saml', connectionName: 'SAML', protocol: 'saml' },
      ],
    };
    const discoverSpy = vi.spyOn(api, 'discoverSso').mockResolvedValueOnce(globalMultiDiscovery);
    const startSpy = vi.spyOn(api, 'startSso').mockResolvedValue({
      loginId: 'login-2',
      org: 'acme',
      orgName: 'Acme Corp',
      connectionId: 'conn-okta',
      connectionName: 'Okta',
      authorizeUrl: 'https://auth.cindy.app/api/auth/sso/conn-okta/authorize',
      status: 'polling',
    });

    function Harness() {
      const [region, setRegion] = useState<'cn' | 'global'>('cn');
      return (
        <I18nProvider>
          <LoginView
            region={region}
            onRegionChange={async (next, opts) => {
              regionChanges.push({ next, opts });
              setRegion(next);
            }}
            onAuthenticated={() => undefined}
          />
        </I18nProvider>
      );
    }

    root.render(<Harness />);
    await flushUi();

    const ssoTab = [...container.querySelectorAll('button')].find((b) =>
      b.classList.contains('nara-login-method-tab') && /SSO/i.test(b.textContent ?? ''),
    );
    ssoTab!.click();
    await flushUi();

    const orgInput = container.querySelector('#nara-org') as HTMLInputElement;
    setNativeInputValue(orgInput, 'acme');
    await flushUi();

    const continueBtn = orgInput.parentElement?.querySelector('button') as HTMLButtonElement;
    continueBtn.click();
    await flushUi();

    expect(regionChanges).toEqual([{ next: 'global', opts: { skipSessionRestore: true } }]);
    expect(openSpy).not.toHaveBeenCalled();
    expect(container.querySelector('.nara-login-notice')?.textContent).toContain('Acme Corp');

    const oktaBtn = [...container.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Okta'),
    );
    expect(oktaBtn).toBeTruthy();
    oktaBtn!.click();
    await flushUi();

    expect(startSpy).toHaveBeenCalledWith('acme', 'conn-okta', globalMultiDiscovery);
    expect(openSpy).toHaveBeenCalledWith(
      'https://auth.cindy.app/api/auth/sso/conn-okta/authorize',
      '_blank',
      'noopener,noreferrer',
    );

    // Subsequent lookup matching the now-current global region clears notice and does not call onRegionChange again
    discoverSpy.mockResolvedValueOnce({
      region: 'global',
      orgName: 'Same Region Org',
      connections: [{ connectionId: 'conn-same', connectionName: 'Google Workspace', protocol: 'oidc' }],
    });
    setNativeInputValue(orgInput, 'same-org');
    await flushUi();
    continueBtn.click();
    await flushUi();

    expect(regionChanges).toHaveLength(1);
    expect(container.querySelector('.nara-login-notice')).toBeNull();
  });

  it('tells until when a deleted account can be kept, and forgets it once dismissed', async () => {
    vi.spyOn(api, 'getProviders').mockRejectedValue(new Error('offline'));
    vi.spyOn(api, 'getAccountDeletionStatus').mockResolvedValue({
      status: 'pending',
      requestedAt: '2030-01-01T12:00:00.000Z',
      deleteAfter: '2030-01-31T12:00:00.000Z',
    });
    const dismiss = vi.spyOn(api, 'dismissAccountDeletion').mockReturnValue(undefined);
    root.render(
      <I18nProvider>
        <LoginView region="global" onRegionChange={async () => undefined} onAuthenticated={() => undefined} />
      </I18nProvider>,
    );
    await flushUi();
    const notice = container.querySelector('.nara-login-notice');
    expect(notice?.textContent).toMatch(/Jan 31, 2030.*Sign in now to keep it/);
    notice!.querySelector('button')!.click();
    await flushUi();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.nara-login-notice')).toBeNull();
  });

  it('shows that a deletion is being processed', async () => {
    vi.spyOn(api, 'getProviders').mockRejectedValue(new Error('offline'));
    vi.spyOn(api, 'getAccountDeletionStatus').mockResolvedValue({
      status: 'processing',
      requestedAt: '2030-01-01T12:00:00.000Z',
      deleteAfter: '2030-01-31T12:00:00.000Z',
    });
    root.render(
      <I18nProvider>
        <LoginView region="global" onRegionChange={async () => undefined} onAuthenticated={() => undefined} />
      </I18nProvider>,
    );
    await flushUi();
    expect(container.querySelector('.nara-login-notice .nara-spin')).not.toBeNull();
  });

  it('keeps a dismissed notice closed when a check was still on its way', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    vi.spyOn(api, 'getProviders').mockRejectedValue(new Error('offline'));
    const pending = {
      status: 'pending',
      requestedAt: '2030-01-01T12:00:00.000Z',
      deleteAfter: '2030-01-31T12:00:00.000Z',
    } as const;
    let answer!: (status: typeof pending) => void;
    const check = vi
      .spyOn(api, 'getAccountDeletionStatus')
      .mockResolvedValueOnce(pending)
      .mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.spyOn(api, 'dismissAccountDeletion').mockReturnValue(undefined);
    root.render(
      <I18nProvider>
        <LoginView region="global" onRegionChange={async () => undefined} onAuthenticated={() => undefined} />
      </I18nProvider>,
    );
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersToNextTimerAsync();
    expect(check).toHaveBeenCalledTimes(2);
    container.querySelector<HTMLButtonElement>('.nara-login-notice button')!.click();
    answer(pending);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(container.querySelector('.nara-login-notice')).toBeNull();
    expect(check).toHaveBeenCalledTimes(2);
  });
});
