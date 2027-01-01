import type { AccountLoginPort } from '../net/browserAuth';
import { isAccount, type SavedAccount } from '../net/accountVault';
import type { AccountScopeTarget } from '../net/runtimeContract';

const STORAGE_KEY = 'nara_demo_accounts_v1';

const account = (
  region: SavedAccount['region'],
  id: string,
  displayName: string,
  rest: Partial<SavedAccount['membership']> = {},
  refreshToken: string | null = 'demo',
): SavedAccount => ({
  region,
  deviceId: 'demo-web-device-01',
  refreshToken,
  membership: {
    id,
    passportId: id,
    displayName,
    kind: 'personal',
    role: 'owner',
    email: null,
    orgId: null,
    orgName: null,
    ...rest,
  },
});

interface DemoAccounts {
  /** Null while the account of the demo tasks is in use. */
  active: SavedAccount | null;
  saved: SavedAccount[];
}

/** The accounts of the demo. They outlive the reload after a switch, but not the tab. */
export function createDemoAccounts(main: SavedAccount) {
  const initial = (): DemoAccounts => ({
    active: null,
    saved: [
      account('global', 'demo-user-02', main.membership.displayName, {
        passportId: main.membership.passportId,
        kind: 'org',
        role: 'member',
        orgId: 'demo-org-01',
        orgName: 'Northwind Labs',
      }),
      account('cn', 'demo-user-03', 'Mei Lin', {}, null),
    ],
  });
  const read = (): DemoAccounts => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as DemoAccounts) : initial();
    } catch {
      return initial();
    }
  };
  let state = read();
  const write = (next: DemoAccounts): void => {
    state = next;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Kept for this page only.
    }
  };

  return {
    active: (): SavedAccount | null => state.active,
    list: (): SavedAccount[] => state.saved,
    /** Signs in at a region: as a new account, or as the one that had to sign in again. */
    add: (region: SavedAccount['region']): AccountScopeTarget => {
      const added =
        region === 'cn'
          ? account('cn', 'demo-user-03', 'Mei Lin')
          : account('global', 'demo-user-04', 'Robin Park', { email: 'robin@example.com' });
      const target = { region, userId: added.membership.id };
      write({ ...state, saved: [...state.saved.filter((item) => !isAccount(item, target)), added] });
      return target;
    },
    switchTo: (target: AccountScopeTarget, signedIn: boolean): SavedAccount => {
      const next = state.saved.find((item) => isAccount(item, target));
      if (!next?.refreshToken) {
        throw Object.assign(new Error('Sign in again'), { code: 'SAVED_ACCOUNT_EXPIRED' });
      }
      write({
        active: next.membership.id === main.membership.id ? null : next,
        saved: [
          ...(signedIn ? [state.active ?? main] : []),
          ...state.saved.filter((item) => item !== next),
        ],
      });
      return next;
    },
    forget: (samePerson: boolean): AccountScopeTarget[] => {
      const person = (state.active ?? main).membership.passportId;
      const gone = state.saved.filter(
        (item) => !samePerson || item.membership.passportId === person,
      );
      write({ active: null, saved: state.saved.filter((item) => !gone.includes(item)) });
      return gone.map(({ region, membership }) => ({ region, userId: membership.id }));
    },
  };
}

export type DemoLoginSteps = Pick<
  AccountLoginPort,
  | 'completeAuthCallback'
  | 'discoverSso'
  | 'getProviders'
  | 'requestSsoVerificationCode'
  | 'requestVerificationCode'
  | 'selectAccount'
  | 'startSocialLogin'
  | 'startSsoLogin'
  | 'verifyLoginCode'
  | 'verifySsoCode'
>;
