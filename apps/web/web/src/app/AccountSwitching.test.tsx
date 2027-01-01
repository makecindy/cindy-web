// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { SavedAccountView } from '../net/runtimeContract';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { api, login } = vi.hoisted(() => {
  const login = {
    getProviders: vi.fn(),
    requestCode: vi.fn(),
    verifyCode: vi.fn(),
    setRegion: vi.fn(),
    getAddedAccount: vi.fn(),
    completeAuthCallback: vi.fn(),
    cancel: vi.fn(),
  };
  return {
    login,
    api: {
      listSavedAccounts: vi.fn(),
      switchAccount: vi.fn(),
      getCachedThreads: vi.fn(),
      listThreads: vi.fn(async () => undefined),
      openAccountLogin: vi.fn(() => login),
      getAccountDeletionStatus: vi.fn(async () => null),
      verifyCode: vi.fn(),
      completeAuthCallback: vi.fn(),
    },
  };
});
vi.mock('../api', () => ({ api }));

import { LoginView } from '../components/LoginView';
import { SavedAccountList } from '../components/SavedAccountList';
import { AccountSwitchingDialogs, useAccountSwitching, type AccountDialog } from './AccountSwitching';

vi.mock('./lazyViews', async () => ({
  AppLoadingShell: () => null,
  LoginView: (await import('../components/LoginView')).LoginView,
}));

const saved = (id: string, region: 'cn' | 'global', expired = false): SavedAccountView => ({
  region,
  expired,
  user: {
    id,
    displayName: id,
    email: null,
    kind: 'personal',
    orgId: null,
    orgName: null,
    role: 'owner',
  },
});
const BO = saved('Bo', 'global');
const MEI = saved('Mei', 'cn', true);
const showToast = vi.fn();
const onSignOut = vi.fn(async () => undefined);
const failWith = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));

let root: Root;
let running = false;
let overArchived = false;
let openFirst: AccountDialog | null = null;

function Harness() {
  const switching = useAccountSwitching(useState(openFirst), showToast, overArchived);
  return (
    <>
      <SavedAccountList
        accounts={api.listSavedAccounts()}
        switchingTo={switching.switchingTo}
        onSelect={(account) => switching.select(account, running)}
      />
      <button type="button" onClick={() => switching.add('global', running)}>
        Add
      </button>
      <button type="button" onClick={switching.askSignOut}>
        Leave
      </button>
      <AccountSwitchingDialogs switching={switching} signingOut={false} onSignOut={onSignOut} />
    </>
  );
}

const button = (text: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].find(
    (item) => item.textContent?.includes(text) || item.getAttribute('aria-label') === text,
  );
const click = (text: string, within?: ParentNode) =>
  act(async () => button(text, within)!.click());
const dialog = () => document.querySelector('[role="dialog"]');
const type = (selector: string, value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

const render = () =>
  act(async () =>
    root.render(
      <I18nProvider>
        <Harness />
      </I18nProvider>,
    ),
  );

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  running = false;
  overArchived = false;
  openFirst = null;
  api.getCachedThreads.mockReturnValue(null);
  api.listSavedAccounts.mockReturnValue([BO, MEI]);
  api.switchAccount.mockResolvedValue(undefined);
  login.getProviders.mockResolvedValue({ email: true, phone: false, social: [] });
  login.setRegion.mockResolvedValue(undefined);
  login.requestCode.mockResolvedValue({ ok: true });
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe('choosing another account', () => {
  it('switches at once, and only after a confirmation while tasks are running', async () => {
    await click('Bo');
    expect(api.switchAccount).toHaveBeenCalledWith({ region: 'global', userId: 'Bo' });

    api.switchAccount.mockClear();
    running = true;
    await click('Bo');
    expect(dialog()?.textContent).toContain('still running');
    expect(api.switchAccount).not.toHaveBeenCalled();
    await click('Cancel');
    expect(dialog()).toBeNull();
    await click('Bo');
    await click('Continue');
    expect(api.switchAccount).toHaveBeenCalledTimes(1);
  });

  it('also knows about running tasks while the page lists archived ones', async () => {
    expect(api.listThreads).not.toHaveBeenCalled();
    overArchived = true;
    await render();
    expect(api.listThreads).toHaveBeenCalledWith('active');
    api.getCachedThreads.mockImplementation((status) => ({
      counts: { running: status === 'active' ? 1 : 0 },
    }));
    await click('Bo');
    expect(dialog()?.textContent).toContain('still running');
    expect(api.switchAccount).not.toHaveBeenCalled();
  });

  it('opens the sign-in for one that has to sign in again, also when that turns out late', async () => {
    await click('Mei');
    expect(api.switchAccount).not.toHaveBeenCalled();
    expect(api.openAccountLogin).toHaveBeenLastCalledWith('cn');
    await click('Close');
    expect(dialog()).toBeNull();

    api.switchAccount.mockImplementation(() => failWith('SAVED_ACCOUNT_EXPIRED'));
    await click('Bo');
    expect(api.openAccountLogin).toHaveBeenLastCalledWith('global');
    expect(dialog()).not.toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each([
    ['ACCOUNT_SWITCH_HANDOFF_UNAVAILABLE', 'Reload or close older tabs, then try again'],
    ['NETWORK_ERROR', "Couldn't switch, try again"],
    ['ACCOUNT_SCOPE_CHANGED', null],
  ])('tells what to do after %s', async (code, message) => {
    api.switchAccount.mockImplementation(() => failWith(code));
    await click('Bo');
    if (message) expect(showToast).toHaveBeenCalledWith(message, 'error');
    else expect(showToast).not.toHaveBeenCalled();
    expect(button('Bo')!.disabled).toBe(false);
  });
});

describe('adding an account', () => {
  it('signs in apart from the account in use and goes on as the new one', async () => {
    await click('Add');
    await type('.nara-add-account input', 'new@example.com');
    await click('Send code', dialog()!);
    const added = { region: 'global', userId: 'New' };
    login.getAddedAccount.mockReturnValue(added);
    login.verifyCode.mockResolvedValue({ loginId: '1', status: 'ok' });
    const inputs = [...document.querySelectorAll('.nara-add-account input')];
    inputs.at(-1)!.setAttribute('data-code', '');
    await type('[data-code]', '123456');
    await act(async () =>
      (inputs.at(-1)!.parentElement!.querySelector('button.nara-btn-primary') as HTMLElement).click(),
    );
    expect(login.verifyCode).toHaveBeenCalledWith('email', 'new@example.com', '123456');
    expect(api.verifyCode).not.toHaveBeenCalled();
    expect(api.switchAccount).toHaveBeenCalledWith(added);
  });

  describe('with a provider that comes back to a new page', () => {
    const comeBack = async (answer: object) => {
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement('div')));
      openFirst = {
        kind: 'add',
        region: 'cn',
        callback: { id: 'cb', region: 'cn', returnTo: '/', adding: true, ...answer } as never,
      };
      await render();
    };

    it('finishes there, apart from the account in use', async () => {
      const added = { region: 'cn', userId: 'New' };
      login.completeAuthCallback.mockResolvedValue({ loginId: '1', status: 'ok' });
      login.getAddedAccount.mockReturnValue(added);
      await comeBack({ kind: 'exchange', code: 'code-1', codeVerifier: 'verifier-1' });
      expect(api.openAccountLogin).toHaveBeenLastCalledWith('cn');
      expect(login.completeAuthCallback).toHaveBeenCalledTimes(1);
      expect(login.completeAuthCallback.mock.lastCall![0]).toMatchObject({ code: 'code-1' });
      expect(api.completeAuthCallback).not.toHaveBeenCalled();
      expect(api.switchAccount).toHaveBeenCalledWith(added);
    });

    it('tells why it failed and leaves the account in use alone', async () => {
      await comeBack({ kind: 'error', errorKey: 'login.errAuthExpired' });
      expect(dialog()!.querySelector('[role="alert"], .nara-login-error')?.textContent).toBeTruthy();
      expect(api.switchAccount).not.toHaveBeenCalled();
      await click('Close', dialog()!);
      expect(dialog()).toBeNull();
    });
  });

  it('is given up when the page is closed', async () => {
    await click('Add');
    expect(login.cancel).not.toHaveBeenCalled();
    await click('Close');
    expect(login.cancel).toHaveBeenCalledTimes(1);
    expect(api.switchAccount).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  it('asks first, and says so when it covers more than one account', async () => {
    await click('Leave');
    expect(dialog()?.textContent).toContain('all accounts of this browser');
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(onSignOut).not.toHaveBeenCalled();
    await click('Cancel');

    api.listSavedAccounts.mockReturnValue([]);
    await click('Leave');
    expect(dialog()?.textContent).toContain('local data of this account');
    await click('Sign out');
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});

describe('the sign-in page', () => {
  it('offers the saved accounts', async () => {
    const onAuthenticated = vi.fn();
    const onRegionChange = vi.fn(async () => undefined);
    Object.assign(api, { getProviders: login.getProviders });
    await act(async () =>
      root.render(
        <I18nProvider>
          <LoginView
            region="global"
            onRegionChange={onRegionChange}
            onAuthenticated={onAuthenticated}
          />
        </I18nProvider>,
      ),
    );
    await click('Mei');
    expect(onRegionChange).toHaveBeenCalledWith('cn', { skipSessionRestore: true });
    expect(onAuthenticated).not.toHaveBeenCalled();

    api.switchAccount.mockImplementationOnce(() => failWith('NETWORK_ERROR'));
    await click('Bo');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Couldn't switch, try again");
    await click('Bo');
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });
});
