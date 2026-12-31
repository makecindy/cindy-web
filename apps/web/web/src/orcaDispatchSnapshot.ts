import { parseMessageTimestamp } from './messageOrder';
import type { RawMessage, UnifiedThread } from './types';

const MIN_STRICT_SPAN_MS = 1_000;
const MIN_RETAINED_SPAN_MS = 100;
const COMPACT_WINDOW_MS = 60_000;

/**
 * Where the Worker starts reading the Lead's conversation: it asks for the first 8 messages from this
 * time on, so the time has to fall just before the latest ones. The computer also tells assignments
 * apart by it, so one time must never serve two tasks. Follows the mobile app's
 * `resolveOrcaDispatchSnapshotBeforeMs`.
 */
export function resolveOrcaDispatchSnapshotBeforeMs(params: {
  messages: readonly Pick<RawMessage, 'role' | 'createdAt'>[];
  session: Pick<UnifiedThread, 'userSendAt' | 'updatedAt' | 'createdAt'> | null;
  hasOlderMessages: boolean;
  usedSnapshotMs: ReadonlySet<number>;
  nowMs: number;
  salt: number;
  recentLimit?: number;
}): number {
  const nowMs = Math.max(0, Math.floor(params.nowMs));
  const recentLimit = Math.max(1, params.recentLimit ?? 8);
  const parseMs = (value: unknown): number | null => {
    const ms = parseMessageTimestamp(value);
    return ms !== null && ms >= 0 ? Math.floor(ms) : null;
  };

  const history: number[] = [];
  for (const message of params.messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const ms = parseMs(message.createdAt);
    if (ms !== null) history.push(ms);
  }
  history.sort((a, b) => a - b);

  const windowStart = Math.max(0, history.length - recentLimit);
  const baseMs =
    history[windowStart] ??
    parseMs(params.session?.userSendAt) ??
    parseMs(params.session?.updatedAt) ??
    parseMs(params.session?.createdAt);

  const maxAllowedMs = Math.max(0, nowMs - 1);
  let upperBound = baseMs !== null ? Math.min(baseMs, maxAllowedMs) : maxAllowedMs;
  let lowerBound = Math.max(0, upperBound - COMPACT_WINDOW_MS + 1);
  if (history.length > 0 && (windowStart > 0 || params.hasOlderMessages)) {
    // Something older exists, so stay inside a gap between two messages rather than before them all.
    let selected: { lo: number; hi: number } | null = null;
    let widest: { lo: number; hi: number; span: number } | null = null;
    for (let i = Math.max(1, windowStart); i < history.length; i += 1) {
      const hi = Math.min(history[i]!, maxAllowedMs);
      const previous = history[i - 1]!;
      const lo = previous < hi ? previous + 1 : hi;
      const span = hi - lo + 1;
      if (span >= MIN_STRICT_SPAN_MS) {
        selected = { lo, hi };
        break;
      }
      if (!widest || span > widest.span) widest = { lo, hi, span };
    }
    selected ??= widest && widest.span >= MIN_RETAINED_SPAN_MS ? widest : null;
    if (selected) {
      lowerBound = selected.lo;
      upperBound = selected.hi;
    }
  }

  const span = upperBound - lowerBound + 1;
  const used = params.usedSnapshotMs;
  let candidate = upperBound;
  if (span > 1) {
    const mixed = Math.imul((nowMs & 0xffffffff) ^ (params.salt & 0xffffffff), 2654435761) >>> 0;
    candidate = upperBound - (mixed % span);
  }
  if (!used.has(candidate)) return candidate;
  for (let step = 1; step < span; step += 1) {
    const next = lowerBound + ((candidate - lowerBound - step + span) % span);
    if (!used.has(next)) return next;
  }
  candidate = lowerBound;
  while (candidate > 0 && used.has(candidate)) candidate -= 1;
  while (used.has(candidate)) candidate += 1;
  return candidate;
}
