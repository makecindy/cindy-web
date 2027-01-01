/**
 * The accounts kept in this browser next to the one in use. The one in use stays where it always
 * was (`browserAuth.ts`), so a tab that does not know this file goes on working.
 *
 * Every refresh uses a refresh token up. Renewing one and changing the account in use therefore
 * happen under one lock for all tabs, and a new token is written before anything else is done.
 */
import { AuthApiError, type AuthMembership, type AuthRegion } from '@cindy/auth-client';
import type { AccountScopeTarget } from './runtimeContract';

const STORAGE_KEY = 'nara_saved_accounts_v1';
const LOCK_NAME = 'nara_saved_accounts_v1';

export interface SavedAccount {
  region: AuthRegion;
  deviceId: string;
  /** Null once the server refused it: the account has to sign in again. */
  refreshToken: string | null;
  membership: AuthMembership;
}

export function normalizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : null;
}

/** The part of a membership that is kept in the browser; null when it cannot be one. */
export function parseStoredMembership(raw: unknown): AuthMembership | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  if (!id) return null;
  const displayName = typeof rec.displayName === 'string' ? rec.displayName : '';
  const kind = rec.kind === 'org' ? 'org' : rec.kind === 'personal' ? 'personal' : null;
  const role =
    rec.role === 'owner' || rec.role === 'admin' || rec.role === 'member' ? rec.role : null;
  if (!kind || !role) return null;
  const hasAvatarUrl =
    'avatarUrl' in rec && (typeof rec.avatarUrl === 'string' || rec.avatarUrl === null);
  return {
    id,
    displayName,
    kind,
    role,
    email: typeof rec.email === 'string' ? rec.email : null,
    orgId: typeof rec.orgId === 'string' ? rec.orgId : null,
    orgName: typeof rec.orgName === 'string' ? rec.orgName : null,
    ...(hasAvatarUrl ? { avatarUrl: normalizeAvatarUrl(rec.avatarUrl) } : {}),
    ...(typeof rec.passportId === 'string' && rec.passportId ? { passportId: rec.passportId } : {}),
  };
}

export const isAccount = (
  entry: { region: AuthRegion; membership: { id: string } },
  account: AccountScopeTarget,
): boolean => entry.region === account.region && entry.membership.id === account.userId;

export function readSavedAccounts(deviceId: string): SavedAccount[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as {
      version?: unknown;
      accounts?: unknown;
    } | null;
    if (parsed?.version !== 1 || !Array.isArray(parsed.accounts)) return [];
    return parsed.accounts.flatMap((raw: Partial<SavedAccount> | null): SavedAccount[] => {
      const membership = parseStoredMembership(raw?.membership);
      if (!membership || (raw?.region !== 'cn' && raw?.region !== 'global')) return [];
      // A session belongs to the device it was made for.
      const refreshToken =
        raw.deviceId === deviceId && typeof raw.refreshToken === 'string' && raw.refreshToken
          ? raw.refreshToken
          : null;
      return [{ region: raw.region, deviceId, refreshToken, membership }];
    });
  } catch {
    return [];
  }
}

export function writeSavedAccounts(accounts: readonly SavedAccount[]): void {
  if (accounts.length === 0) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, accounts }));
}

/** Replaces the entry of the same account in place, or adds it at the end. */
export function putSavedAccount(
  accounts: readonly SavedAccount[],
  entry: SavedAccount,
): SavedAccount[] {
  const same = (item: SavedAccount): boolean =>
    isAccount(item, { region: entry.region, userId: entry.membership.id });
  return accounts.some(same)
    ? accounts.map((item) => (same(item) ? entry : item))
    : [...accounts, entry];
}

export function withAccountLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request(LOCK_NAME, work) : work();
}

export const isSessionRefused = (error: unknown): boolean =>
  error instanceof AuthApiError && (error.statusCode === 401 || error.statusCode === 403);
