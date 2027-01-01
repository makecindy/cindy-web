// @vitest-environment jsdom
// Basis: When a user enters an enterprise SSO identifier that matches the opposite region, LoginView must switch to that region automatically without confirmation, show a notice, and proceed directly with SSO.
// Coverage gap: Existing Nara tests only exercised reconcileLoginTab as a pure helper and never mounted LoginView to verify cross-region SSO auto-switch, notice rendering, and authorize jump.
// Minimal failing input: Mounting LoginView on region='global', entering an org discovered in region='cn', and submitting Enterprise SSO must call onRegionChange('cn', { skipSessionRestore: true }), display the notice, and open the CN authorize URL.
// Tier: unit
import React, { StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { api } from '../api';
import { hasUnsentFormOrModal } from '../app/useAppLifecycle';
import { I18nProvider } from '../i18n';
import {
  clearCapturedAuthCallback,
  webAuthNavigator,
  type CapturedWebAuthCallback,
} from '../net/webAuthCallback';
import { LoginView } from './LoginView';

async function flushUi(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 40));
  await new Promise((resolve) => setTimeout(resolve, 0));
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
    clearCapturedAuthCallback();
    vi.restoreAllMocks();
  });

  it('auto-switches region with notice and redirects top-level window when single-connection org matches the peer region', async () => {
    const regionChanges: Array<{ next: 'cn' | 'global'; opts?: { skipSessionRestore?: boolean } }> = [];
    const assignSpy = vi.spyOn(webAuthNavigator, 'assign').mockImplementation(() => undefined);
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
      status: 'redirecting',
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
    expect(assignSpy).toHaveBeenCalledWith(
      'https://auth.cindy.com.cn/api/auth/sso/conn-xd/authorize',
    );

    const cnTab = container.querySelector('#nara-login-tab-cn');
    expect(cnTab?.getAttribute('aria-selected')).toBe('true');

    const notice = container.querySelector('.nara-login-notice');
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain('XD Inc');
  });

  it('auto-switches region with notice and shows connection choices when multi-connection org matches peer region, and does not show notice when current region matches', async () => {
    const regionChanges: Array<{ next: 'cn' | 'global'; opts?: { skipSessionRestore?: boolean } }> = [];
    const assignSpy = vi.spyOn(webAuthNavigator, 'assign').mockImplementation(() => undefined);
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
      status: 'redirecting',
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
    expect(assignSpy).not.toHaveBeenCalled();
    expect(container.querySelector('.nara-login-notice')?.textContent).toContain('Acme Corp');

    const oktaBtn = [...container.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Okta'),
    );
    expect(oktaBtn).toBeTruthy();
    oktaBtn!.click();
    await flushUi();

    expect(startSpy).toHaveBeenCalledWith('acme', 'conn-okta', globalMultiDiscovery);
    expect(assignSpy).toHaveBeenCalledWith(
      'https://auth.cindy.app/api/auth/sso/conn-okta/authorize',
    );

    // Simulate returning via browser Back from bfcache so controls re-enable.
    const backEvent = new Event('pageshow');
    Object.defineProperty(backEvent, 'persisted', { value: true });
    window.dispatchEvent(backEvent);
    await flushUi();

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

  it('completes a captured PKCE callback once under StrictMode and handles select_account and callback errors', async () => {
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'global',
      attribution: 'email',
      email: true,
      phone: false,
      social: ['google', 'apple'],
    });
    const onAuthenticated = vi.fn();
    const completeSpy = vi.spyOn(api, 'completeAuthCallback').mockResolvedValue({
      loginId: 'login-cb-1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      authorizeUrl: '',
      status: 'select_account',
      accounts: [
        { id: 'acc-personal', displayName: 'Alex Personal', kind: 'personal', orgName: null },
        { id: 'acc-org', displayName: 'Alex Corp', kind: 'org', orgName: 'Acme Corp' },
      ],
    });
    const selectSpy = vi.spyOn(api, 'selectSsoAccount').mockResolvedValue({
      loginId: 'login-cb-1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      authorizeUrl: '',
      status: 'ok',
    });

    const exchangeCallback: CapturedWebAuthCallback = {
      kind: 'exchange',
      id: 'cb-strict-1',
      code: 'pkce-code-1',
      codeVerifier: 'pkce-verifier-1',
      region: 'global',
      expectedDeviceId: 'dev-1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      returnTo: '/threads',
    };

    function CallbackHarness({ initial }: { initial: CapturedWebAuthCallback | null }) {
      const [cb, setCb] = useState<CapturedWebAuthCallback | null>(initial);
      return (
        <StrictMode>
          <I18nProvider>
            <LoginView
              region="global"
              initialAuthCallback={cb}
              onClearAuthCallback={() => setCb(null)}
              onRegionChange={async () => undefined}
              onAuthenticated={onAuthenticated}
            />
          </I18nProvider>
        </StrictMode>
      );
    }

    root.render(<CallbackHarness initial={exchangeCallback} />);
    await vi.waitFor(() => {
      expect(completeSpy).toHaveBeenCalledTimes(1);
    });
    expect(completeSpy).toHaveBeenCalledWith({
      code: 'pkce-code-1',
      codeVerifier: 'pkce-verifier-1',
      region: 'global',
      expectedDeviceId: 'dev-1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
    });

    const orgAccountBtn = await vi.waitFor(() => {
      const btn = [...container.querySelectorAll('button')].find((b) =>
        (b.textContent ?? '').includes('Alex Corp'),
      );
      expect(btn).toBeTruthy();
      return btn!;
    });
    expect(hasUnsentFormOrModal()).toBe(true);
    orgAccountBtn.click();
    await vi.waitFor(() => {
      expect(selectSpy).toHaveBeenCalledWith('login-cb-1', 'acc-org');
      expect(onAuthenticated).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(hasUnsentFormOrModal()).toBe(false);
    });

    // Also verify callback error rendering
    root.render(
      <CallbackHarness
        key="cb-err"
        initial={{
          kind: 'error',
          id: 'cb-err-1',
          errorKey: 'login.errCallbackStateMismatch',
          returnTo: '/',
        }}
      />,
    );
    await vi.waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'Sign-in could not be verified',
      );
    });
  });

  it('restores controls when authorize navigation fails and localizes callback exchange errors', async () => {
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'global',
      attribution: 'email',
      email: true,
      phone: false,
      social: ['google', 'apple'],
    });
    vi.spyOn(api, 'startSocial').mockResolvedValue({
      loginId: 'login-nav-fail',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      authorizeUrl: 'https://auth.cindy.app/api/auth/social/google/authorize',
      status: 'redirecting',
    });
    vi.spyOn(webAuthNavigator, 'assign').mockImplementation(() => {
      throw new Error('Navigation blocked');
    });

    root.render(
      <I18nProvider>
        <LoginView
          region="global"
          onRegionChange={async () => undefined}
          onAuthenticated={() => undefined}
        />
      </I18nProvider>,
    );
    await flushUi();

    const googleBtn = [...container.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Google'),
    ) as HTMLButtonElement | undefined;
    expect(googleBtn).toBeTruthy();
    googleBtn!.click();
    await flushUi();

    // Navigation threw -> controls must be re-enabled immediately and error displayed.
    expect(googleBtn!.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Navigation blocked');

    // Single-connection SSO navigation failure also restores controls immediately.
    vi.spyOn(api, 'discoverSso').mockResolvedValue({
      region: 'global',
      orgName: 'Single Corp',
      connections: [{ connectionId: 'conn-1', connectionName: 'Okta', protocol: 'oidc' }],
    });
    vi.spyOn(api, 'startSso').mockResolvedValue({
      loginId: 'login-sso-nav-fail',
      org: 'single',
      orgName: 'Single Corp',
      connectionId: 'conn-1',
      connectionName: 'Okta',
      authorizeUrl: 'https://auth.cindy.app/api/auth/sso/conn-1/authorize',
      status: 'redirecting',
    });
    const ssoTab = [...container.querySelectorAll('button')].find((b) =>
      b.classList.contains('nara-login-method-tab') && /SSO/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement;
    ssoTab.click();
    await flushUi();
    const orgInput = container.querySelector('#nara-org') as HTMLInputElement;
    setNativeInputValue(orgInput, 'single');
    await flushUi();
    const continueBtn = orgInput.parentElement?.querySelector('button') as HTMLButtonElement;
    continueBtn.click();
    await flushUi();
    expect(continueBtn.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Navigation blocked');

    // Callback exchange rejection with REQUEST_TIMEOUT maps to localized timeout copy, not raw English prose.
    vi.spyOn(api, 'completeAuthCallback').mockRejectedValue(
      Object.assign(new Error('Raw English transport error'), { code: 'REQUEST_TIMEOUT' }),
    );
    root.render(
      <I18nProvider>
        <LoginView
          key="timeout-cb"
          region="global"
          initialAuthCallback={{
            kind: 'exchange',
            id: 'cb-timeout',
            code: 'c-1',
            codeVerifier: 'v-1',
            region: 'global',
            expectedDeviceId: 'dev-1',
            org: 'google',
            orgName: 'Google',
            connectionId: 'google',
            connectionName: 'Google',
            returnTo: '/',
          }}
          onRegionChange={async () => undefined}
          onAuthenticated={() => undefined}
        />
      </I18nProvider>,
    );
    await flushUi();

    const alertText = container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alertText).toContain('Authorization timed out');
    expect(alertText).not.toContain('Raw English transport error');
  });

  it('restores intended region with skipSessionRestore on matched cross-region error callback and keeps callback active until dismissed', async () => {
    const regionChanges: Array<{ next: 'cn' | 'global'; opts?: { skipSessionRestore?: boolean } }> = [];
    const onClearAuthCallback = vi.fn();
    vi.spyOn(api, 'getProviders').mockImplementation(async () => ({
      region: regionChanges.at(-1)?.next ?? 'global',
      attribution: regionChanges.at(-1)?.next === 'cn' ? 'phone' : 'email',
      email: regionChanges.at(-1)?.next !== 'cn',
      phone: regionChanges.at(-1)?.next === 'cn',
      social: regionChanges.at(-1)?.next === 'cn' ? ['wechat', 'apple'] : ['google', 'apple'],
    }));

    function Harness() {
      const [region, setRegion] = useState<'cn' | 'global'>('global');
      return (
        <I18nProvider>
          <LoginView
            region={region}
            initialAuthCallback={{
              kind: 'error',
              id: 'cb-cross-region-err',
              region: 'cn',
              errorKey: 'login.errSsoFailed',
              errorCode: 'access_denied',
              returnTo: '/',
            }}
            canDismissCallback
            onClearAuthCallback={onClearAuthCallback}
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

    expect(regionChanges).toEqual([{ next: 'cn', opts: { skipSessionRestore: true } }]);
    expect(onClearAuthCallback).not.toHaveBeenCalled();
    expect(container.querySelector('#nara-login-tab-cn')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('access_denied');

    const closeBtn = container.querySelector('.nara-login-header button') as HTMLButtonElement | null;
    expect(closeBtn).toBeTruthy();
    closeBtn!.click();
    expect(onClearAuthCallback).toHaveBeenCalledTimes(1);
  });

  it('preserves failed exchange and binding_required callbacks until explicitly dismissed so a concurrent session does not hide errors', async () => {
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'global',
      attribution: 'email',
      email: true,
      phone: false,
      social: ['google', 'apple'],
    });
    const onClearAuthCallback = vi.fn();
    vi.spyOn(api, 'completeAuthCallback').mockResolvedValueOnce({
      loginId: 'login-bind-1',
      org: 'google',
      orgName: 'Google',
      connectionId: 'google',
      connectionName: 'Google',
      authorizeUrl: '',
      status: 'binding_required',
      error: 'Complete binding first',
    });

    root.render(
      <I18nProvider>
        <LoginView
          key="bind-cb"
          region="global"
          initialAuthCallback={{
            kind: 'exchange',
            id: 'cb-bind-1',
            code: 'c-bind',
            codeVerifier: 'v-bind',
            region: 'global',
            expectedDeviceId: 'dev-1',
            org: 'google',
            orgName: 'Google',
            connectionId: 'google',
            connectionName: 'Google',
            returnTo: '/',
          }}
          canDismissCallback
          onClearAuthCallback={onClearAuthCallback}
          onRegionChange={async () => undefined}
          onAuthenticated={() => undefined}
        />
      </I18nProvider>,
    );
    await flushUi();

    expect(onClearAuthCallback).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Complete binding first');

    // Switching tabs to try another login method must not clear the callback guard either.
    const ssoTab = [...container.querySelectorAll('button')].find((b) =>
      b.classList.contains('nara-login-method-tab') && /SSO/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement;
    ssoTab.click();
    await flushUi();
    expect(onClearAuthCallback).not.toHaveBeenCalled();

    // Rejection on exchange also preserves callback until explicitly dismissed.
    vi.spyOn(api, 'completeAuthCallback').mockRejectedValueOnce(
      Object.assign(new Error('expired'), { code: 'AUTH_CODE_EXPIRED' }),
    );
    root.render(
      <I18nProvider>
        <LoginView
          key="reject-cb"
          region="global"
          initialAuthCallback={{
            kind: 'exchange',
            id: 'cb-reject-1',
            code: 'c-reject',
            codeVerifier: 'v-reject',
            region: 'global',
            expectedDeviceId: 'dev-1',
            org: 'google',
            orgName: 'Google',
            connectionId: 'google',
            connectionName: 'Google',
            returnTo: '/',
          }}
          canDismissCallback
          onClearAuthCallback={onClearAuthCallback}
          onRegionChange={async () => undefined}
          onAuthenticated={() => undefined}
        />
      </I18nProvider>,
    );
    await flushUi();

    expect(onClearAuthCallback).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Authorization expired');

    const closeBtn = container.querySelector('.nara-login-header button') as HTMLButtonElement | null;
    expect(closeBtn).toBeTruthy();
    closeBtn!.click();
    expect(onClearAuthCallback).toHaveBeenCalledTimes(1);
  });

  it('does not revert region when an in-flight callback exchange fails after another tab switched regions', async () => {
    vi.spyOn(api, 'getProviders').mockResolvedValue({
      region: 'global',
      attribution: 'email',
      email: true,
      phone: false,
      social: ['google', 'apple'],
    });
    const onRegionChange = vi.fn(async () => undefined);
    let rejectExchange!: (err: unknown) => void;
    vi.spyOn(api, 'completeAuthCallback').mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectExchange = reject;
        }),
    );

    const exchangeCb: CapturedWebAuthCallback = {
      kind: 'exchange',
      id: 'cb-stale-region-reject',
      code: 'c-cn',
      codeVerifier: 'v-cn',
      region: 'cn',
      expectedDeviceId: 'dev-1',
      org: 'xd',
      orgName: 'XD',
      connectionId: 'conn-xd',
      connectionName: 'Feishu',
      returnTo: '/',
    };

    root.render(
      <I18nProvider>
        <LoginView
          region="global"
          initialAuthCallback={exchangeCb}
          onRegionChange={onRegionChange}
          onAuthenticated={() => undefined}
        />
      </I18nProvider>,
    );
    await flushUi();

    rejectExchange(Object.assign(new Error('expired'), { code: 'AUTH_CODE_EXPIRED' }));
    await flushUi();

    expect(onRegionChange).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Authorization expired');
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
