import {
  isContextOverflowErrorMessage,
  isContextOverflowReason,
} from '@cindy/maker-shared/context-overflow-error';
import {
  ACP_ACTION_REQUIRED_REASON,
  ACP_POLICY_REFUSAL_REASON,
  isAcpTransientExecutorStepErrorMessage,
  isProviderSafetyRefusalError,
  isRemoteCompactEncryptedContentError,
  isTlsCertificateError,
  parseAgentErrorCode,
  parseGeminiInputRateLimit,
  requiresAgentErrorConfigurationChange,
  TURN_OUTCOME_UNKNOWN_REASON,
  UPSTREAM_SERVER_ERROR_REASON,
} from '@cindy/maker-shared/error-redaction';
import { isQueueEffectivelyPaused } from '@cindy/maker-shared/queue';
import { hasPendingSessionInterruption } from '@cindy/maker-shared/session-activity';
import {
  APP_EXIT_INTERRUPTED_REASON,
  CONTINUE_AFTER_APP_EXIT_PROMPT,
  CONTINUE_AFTER_ERROR_PROMPT,
} from '@cindy/maker-shared/synthetic-trigger';
import { isStreamInterruptedErrorMessage } from './autoResume';
import {
  isCompanionModelRefusal,
  isTurnPermissionPolicyUnsupportedReason,
  stripTransportPrefix,
} from './codedError';
import { parseMessageTimestamp } from './messageOrder';
import { asRecord } from './record';
import { parseRouteDivider } from './routeDivider';
import { parseTaskMoveDivider } from './taskMove';
import { parseContent, readString } from './transcript/contentParsing';
import { parseSystemCardMessage } from './transcript/systemCards';
import { isUserTurnBoundaryMessage } from './transcript/turnUsage';
import type { RawMessage, ThreadInputProjection } from './types';

const SESSION_FIELDS = [
  'status',
  'createdAt',
  'clearedAt',
  'activeTurnStartedAt',
  'lastTurnEndedAt',
  'interruptedTurnStartedAt',
  'interruptedAwaitingAnswerAt',
  'autoContinuePending',
] as const;

/** How a task's last turn ended, from a read made over the current connection. */
export interface TurnTail {
  threadId: string;
  /** Null when the messages were read but the task's own record was not. */
  session: Readonly<Record<string, unknown>> | null;
}

export type TailNoticeTarget =
  | { kind: 'error'; threadId: string; clientId: string }
  | { kind: 'interrupted'; threadId: string; startedAt: number };

export function tailNoticeKey(target: TailNoticeTarget): string {
  return [
    target.threadId,
    target.kind,
    target.kind === 'error' ? target.clientId : target.startedAt,
  ].join('\u0000');
}

export type TailNotice = {
  key: string;
  target: TailNoticeTarget;
  /** The saved error text; null when the computer's app exited during the turn. */
  error: { text: string; reason: string | null; hasAttachments?: boolean } | null;
  /** What Continue sends, or null when sending more cannot help. */
  prompt: string | null;
};

export interface SavedErrorTail {
  /** The message id, which is also the key of its transcript row. */
  id: string;
  clientId: string;
  text: string;
  reason: string | null;
  dismissed: boolean;
  createdAt: number | null;
}

export function pickTurnTailFields(record: unknown): Record<string, unknown> | null {
  const source = asRecord(record);
  if (!source) return null;
  const picked: Record<string, unknown> = {};
  for (const field of SESSION_FIELDS) {
    if (source[field] !== undefined) picked[field] = source[field];
  }
  return picked;
}

export interface TurnTailRead {
  session?: unknown;
  sessionKnown?: boolean;
  pendingInteractionsKnown?: boolean;
}

export function readTurnTail(
  threadId: string,
  read: TurnTailRead,
): TurnTail | null {
  // Without the pending questions, the task may be waiting for an answer.
  if (read.pendingInteractionsKnown === false) return null;
  return {
    threadId,
    session: read.sessionKnown === false ? null : pickTurnTailFields(read.session),
  };
}

/** Rows that record a change to the task, not a reply that came after the error. */
function isTaskChangeRow(message: RawMessage, parsed: unknown): boolean {
  if (parseRouteDivider(message.role, parsed, message.agentMeta)) return true;
  if (message.role !== 'assistant') return false;
  if (parseTaskMoveDivider(message.agentMeta)) return true;
  const cardType = parseSystemCardMessage(message, parsed)?.cardType;
  return cardType === 'compact' || cardType === 'session-import';
}

export function findSavedErrorTail(messages: readonly RawMessage[]): SavedErrorTail | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    const parsed = parseContent(message.content);
    if (isTaskChangeRow(message, parsed)) continue;
    if (message.role !== 'error' || !message.id || !message.clientId) return null;
    const content = asRecord(parsed);
    if (content?.diagnosticOnly === true) return null;
    const text = readString(content ? (content.message ?? content.text) : parsed);
    if (!text) return null;
    return {
      id: message.id,
      clientId: message.clientId,
      text,
      reason: readString(content?.reason),
      dismissed: content?.dismissed === true,
      createdAt: parseMessageTimestamp(message.createdAt),
    };
  }
  return null;
}

export function lastInputHasAttachments(messages: readonly RawMessage[]): boolean {
  const input = messages.findLast(isUserTurnBoundaryMessage);
  const parsed = parseContent(input?.content);
  if (Array.isArray(parsed)) {
    return parsed.some((block) => ['image', 'file'].includes(String(asRecord(block)?.type)));
  }
  const content = asRecord(parsed);
  return [content?.images, content?.files].some((items) => Array.isArray(items) && items.length > 0);
}

const AGENT_NOT_AUTHENTICATED_RE =
  /^(?:\[[A-Z_]+\] )?(?:[A-Z][A-Z0-9_]*: )?(?:claude-code|codex|pi) not authenticated: ?(.*)$/;
const SHARED_CODEX_LINK_DOWN = 'codex_shared_auth_link_unavailable';
const SHARE_PAUSED_RE = /\[REMOTE_AGENT_(?:OWNER_TOKEN_LIMIT|MEMBER_TOKEN_LIMIT|MEMBER_BUDGET)_PAUSED\]/;

function canContinueAfterError(raw: string, reason: string | null): boolean {
  const text = stripTransportPrefix(raw);
  if (reason === ACP_ACTION_REQUIRED_REASON) return true;
  if (reason === TURN_OUTCOME_UNKNOWN_REASON) return false;
  if (reason === ACP_POLICY_REFUSAL_REASON || isProviderSafetyRefusalError(text, reason)) return false;
  if (isCompanionModelRefusal(text) || SHARE_PAUSED_RE.test(text)) return false;
  if (requiresAgentErrorConfigurationChange(text)) return false;
  const signIn = AGENT_NOT_AUTHENTICATED_RE.exec(text.trim());
  if (signIn) return signIn[1] === SHARED_CODEX_LINK_DOWN;
  if (/thread not found/i.test(text)) return false;
  if (isRemoteCompactEncryptedContentError(text, reason)) return true;
  if (isContextOverflowReason(reason) || (!reason && isContextOverflowErrorMessage(text))) return false;
  return !/invalid_encrypted_content/i.test(text);
}

const UPSTREAM_STATUS_5XX_RE = /\b5\d{2}\s+status code\b/i;
const OVERLOADED_RE =
  /\bat capacity\b|\bcurrently overloaded\b|\boverloaded_error\b|(?<!- free space on that volume: )\b529\b/i;
const NETWORK_RE =
  /(?<!- free space on that volume: )\b50[234]\b|Bad Gateway|\bService(?:\s+is)?(?:\s+temporarily)?\s+Unavailable\b|\bmodel(?:'s)?\s+availability\s+is\s+(?:currently\s+)?degraded\b|Gateway Time-?out|upstream unreachable|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|EPIPE|EAI_AGAIN|fetch failed|network error|socket hang up|AggregateError|Request timed out|^API Error:\s*The operation timed out|^The operation timed out|stream ended before a terminal|Connection error|upstream stream error/i;
const TRANSIENT_REASONS: ReadonlySet<string> = new Set([
  UPSTREAM_SERVER_ERROR_REASON,
  'UPSTREAM_OVERLOADED',
  'acp-overloaded',
]);

function isTransientError(raw: string, reason: string | null): boolean {
  const text = stripTransportPrefix(raw);
  if (reason === ACP_ACTION_REQUIRED_REASON || parseGeminiInputRateLimit(text) !== null) return false;
  return (
    (reason !== null && TRANSIENT_REASONS.has(reason)) ||
    isAcpTransientExecutorStepErrorMessage(text, reason) ||
    isTlsCertificateError(text, reason) ||
    isStreamInterruptedErrorMessage(text, reason) ||
    OVERLOADED_RE.test(text) ||
    UPSTREAM_STATUS_5XX_RE.test(text) ||
    (!parseAgentErrorCode(text) && NETWORK_RE.test(text))
  );
}

/** After Ignore, a failure that passes by itself can still be retried from its row. */
export function findRetryableIgnoredError(
  tail: TurnTail,
  messages: readonly RawMessage[],
): SavedErrorTail | null {
  if (isContinuingByItself(tail)) return null;
  const saved = findSavedErrorTail(messages);
  return saved?.dismissed &&
    saved.reason !== APP_EXIT_INTERRUPTED_REASON &&
    canContinueAfterError(saved.text, saved.reason) &&
    isTransientError(saved.text, saved.reason)
    ? saved
    : null;
}

function isContinuingByItself(tail: TurnTail): boolean {
  return tail.session?.autoContinuePending === true;
}

/** Computers that do not report `interruptedAwaitingAnswerAt` still keep the question in the messages. */
function stoppedAtQuestion(messages: readonly RawMessage[], startedAt: number | null): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (isUserTurnBoundaryMessage(message)) return false;
    if (message.role !== 'ask_user') continue;
    const askedAt = parseMessageTimestamp(message.createdAt);
    if (startedAt !== null && askedAt !== null && askedAt < startedAt) return false;
    const content = asRecord(parseContent(message.content));
    if (!content || content.delivery === 'async') continue;
    return (
      content.status === 'pending' ||
      (content.status === 'cancelled' && !readString(content.withdrawalReason))
    );
  }
  return false;
}

function interruptedTurn(tail: TurnTail): number | null {
  const session = tail.session;
  if (!session) return null;
  const startedAt = session.interruptedTurnStartedAt;
  if (typeof startedAt !== 'number') return null;
  const clearedAt = parseMessageTimestamp(session.clearedAt);
  const pending = hasPendingSessionInterruption({
    interruptedTurnStartedAt: startedAt,
    activeTurnStartedAt: parseMessageTimestamp(session.activeTurnStartedAt),
    lastTurnEndedAt: parseMessageTimestamp(session.lastTurnEndedAt),
    clearedAt: clearedAt === null ? null : new Date(clearedAt).toISOString(),
    status: readString(session.status) ?? undefined,
  });
  return pending ? startedAt : null;
}

function waitsForAnswer(tail: TurnTail, messages: readonly RawMessage[]): boolean {
  const startedAt = tail.session?.interruptedTurnStartedAt;
  if (typeof startedAt !== 'number') return stoppedAtQuestion(messages, null);
  return (
    tail.session?.interruptedAwaitingAnswerAt === startedAt || stoppedAtQuestion(messages, startedAt)
  );
}

/** A task made from another one starts with that one's messages, including the error that ended it. */
function isInheritedError(tail: TurnTail, saved: SavedErrorTail): boolean {
  const madeAt = parseMessageTimestamp(tail.session?.createdAt);
  return madeAt !== null && saved.createdAt !== null && saved.createdAt < madeAt;
}

export function resolveTailNotice(
  tail: TurnTail,
  messages: readonly RawMessage[],
): TailNotice | null {
  if (isContinuingByItself(tail)) return null;
  const { threadId } = tail;
  const saved = findSavedErrorTail(messages);
  if (saved) {
    // The transcript row of this error already offers another model.
    if (saved.dismissed || isTurnPermissionPolicyUnsupportedReason(saved.reason)) return null;
    if (isInheritedError(tail, saved)) return null;
    const appExited = saved.reason === APP_EXIT_INTERRUPTED_REASON;
    if (appExited && waitsForAnswer(tail, messages)) return null;
    const target: TailNoticeTarget = { kind: 'error', threadId, clientId: saved.clientId };
    return {
      key: tailNoticeKey(target),
      target,
      error: appExited
        ? null
        : {
            text: saved.text,
            reason: saved.reason,
            ...(saved.reason === TURN_OUTCOME_UNKNOWN_REASON && lastInputHasAttachments(messages)
              ? { hasAttachments: true }
              : {}),
          },
      prompt: appExited
        ? CONTINUE_AFTER_APP_EXIT_PROMPT
        : canContinueAfterError(saved.text, saved.reason)
          ? CONTINUE_AFTER_ERROR_PROMPT
          : null,
    };
  }
  const startedAt = interruptedTurn(tail);
  if (startedAt === null || waitsForAnswer(tail, messages)) return null;
  const target: TailNoticeTarget = { kind: 'interrupted', threadId, startedAt };
  return {
    key: tailNoticeKey(target),
    target,
    error: null,
    prompt: CONTINUE_AFTER_APP_EXIT_PROMPT,
  };
}

/** True when the computer reported this task's input state and nothing in it is waiting or being retried. */
export function isInputQuiet(
  projection: ThreadInputProjection | null,
  messages: readonly RawMessage[],
): boolean {
  const inHistory = (clientId: string) => messages.some((m) => m.id && m.clientId === clientId);
  return Boolean(
    projection &&
      !projection.error &&
      projection.turnInProgress !== true &&
      projection.pendingQueue.length === 0 &&
      !projection.queueSnapshot?.dispatchClientId &&
      !projection.hasHiddenQueuedInput &&
      !isQueueEffectivelyPaused(projection) &&
      (projection.deliveringClientIds ?? []).every(inHistory) &&
      (projection.unsentInputs ?? []).every(({ item }) => inHistory(item.clientId)) &&
      !projection.autoResumePending &&
      !projection.autoResumeRecovery &&
      !projection.usageLimitWait &&
      !projection.networkRecoveryWait,
  );
}

export function markErrorDismissed(
  messages: readonly RawMessage[],
  clientId: string,
): RawMessage[] | null {
  const index = messages.findIndex((m) => m.role === 'error' && m.clientId === clientId);
  const parsed = parseContent(messages[index]?.content);
  const content = asRecord(parsed) ?? (typeof parsed === 'string' ? { message: parsed } : null);
  if (index < 0 || !content || content.dismissed === true) return null;
  const next = [...messages];
  next[index] = { ...messages[index]!, content: { ...content, dismissed: true } };
  return next;
}
