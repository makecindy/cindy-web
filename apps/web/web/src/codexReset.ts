import type {
  CodexResetAutoUseSettings,
  MobileCodexRateLimitResetResult,
} from '@cindy/maker-shared/device-link-contract';
import { asRecord } from './record';

export type CodexResetOutcome = MobileCodexRateLimitResetResult['outcome'];

export type CodexResetRules = CodexResetAutoUseSettings;

export interface CodexResets {
  /** The account the next reset is used for, already shortened by the computer. */
  account: string | null;
  available: number;
  /** `continues`: the computer has already sent this reset and does not know how it ended. */
  offer: { key: string; expiresAtMs: number | null; continues: boolean } | null;
  /** When the computer uses resets by itself; `null` where it cannot. `accountKey` names the account they are for. */
  auto: { accountKey: string; rules: CodexResetRules; lastUsedAtMs: number | null } | null;
}

export interface CodexResetResult {
  outcome: CodexResetOutcome;
  resets: CodexResets | null;
}

const OUTCOMES: ReadonlySet<unknown> = new Set<CodexResetOutcome>([
  'reset',
  'nothingToReset',
  'noCredit',
  'alreadyRedeemed',
]);

/** An app that ignores the provider answers for its built-in account, whose resets must not be offered here. */
function answersFor(record: Record<string, unknown>, providerId: string): boolean {
  return providerId === 'openai' || record.providerId === providerId;
}

function parseAuto(raw: unknown): CodexResets['auto'] {
  const auto = asRecord(raw);
  const rules = asRecord(auto?.settings);
  const { enabled, lowQuota, minimumDays, expiring, expiryMinutes } = rules ?? {};
  if (
    typeof auto?.accountKey !== 'string' ||
    !auto.accountKey ||
    typeof enabled !== 'boolean' ||
    typeof lowQuota !== 'boolean' ||
    typeof expiring !== 'boolean' ||
    typeof minimumDays !== 'number' ||
    typeof expiryMinutes !== 'number'
  ) {
    return null;
  }
  return {
    accountKey: auto.accountKey,
    rules: { enabled, lowQuota, minimumDays, expiring, expiryMinutes },
    lastUsedAtMs: typeof auto.lastUsedAt === 'number' ? auto.lastUsedAt : null,
  };
}

export function parseCodexResets(raw: unknown, providerId: string): CodexResets | null {
  const record = asRecord(raw);
  if (!record || !answersFor(record, providerId)) return null;
  const count = asRecord(record.rateLimitResetCredits)?.availableCount;
  const account = asRecord(record.account);
  const offer = asRecord(record.resetOffer);
  const key = offer?.idempotencyKey;
  const expiresAt = offer?.expiresAt;
  // One address can belong to several workspaces, each with its own resets.
  const names = [account?.email, account?.accountId].filter((name) => typeof name === 'string' && name);
  return {
    account: names.length > 0 ? names.join(' · ') : null,
    available: typeof count === 'number' && count > 0 ? Math.floor(count) : 0,
    offer:
      typeof key === 'string' && key
        ? {
            key,
            expiresAtMs: typeof expiresAt === 'number' ? expiresAt * 1000 : null,
            continues: offer?.retryOnly === true,
          }
        : null,
    auto: parseAuto(record.autoUse),
  };
}

export function parseCodexResetResult(raw: unknown, providerId: string): CodexResetResult {
  const record = asRecord(raw);
  if (!record || !OUTCOMES.has(record.outcome) || !answersFor(record, providerId)) {
    throw new Error('Unreadable Codex reset result');
  }
  return {
    outcome: record.outcome as CodexResetOutcome,
    resets: record.rateLimits ? parseCodexResets(record.rateLimits, providerId) : null,
  };
}
