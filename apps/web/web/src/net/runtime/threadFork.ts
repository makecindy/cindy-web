import { remoteAgentErrorCode } from '@cindy/device-link';
import type { BrowserRuntimeContext } from './context';
import { createRuntimeError } from './helpers';
import {
  createForkRequestId,
  isForkTransportFailure,
  recoverForkRequest,
  shouldForgetForkRequest,
  type ForkOutcome,
  type ForkReceipt,
  type ForkRequest,
} from '@cindy/maker-shared/fork-request';
import { makeThreadKey } from '../../threadKey';
import {
  extractSessionClearedAt,
  hasRemoteRowsTrimmed,
  parseMessageTimestamp,
  unwrapMessages,
} from '../../messageOrder';
import { readHostErrorCode } from '../channelErrors';
import { isAnswerLost } from '../uncertainDelivery';
import type { ForkFailure, ForkThreadOptions, ForkThreadResult, RawMessage } from '../../types';

async function resolveLatestForkableAssistantClientId(runtime: BrowserRuntimeContext, executorId: string, sessionId: string): Promise<string> {
  const rawSession = await runtime.controller
    .invoke<Record<string, unknown> | null>(executorId, 'local-db:sessions:get', [sessionId])
    .catch(() => null);
  const clearedAt = extractSessionClearedAt(rawSession);
  const activeTurnStartedAt = parseMessageTimestamp(rawSession?.activeTurnStartedAt) ?? 0;
  const lastTurnEndedAt = parseMessageTimestamp(rawSession?.lastTurnEndedAt) ?? 0;
  const inFlight = activeTurnStartedAt > lastTurnEndedAt;
  const completedBefore = inFlight
    ? lastTurnEndedAt > 0
      ? lastTurnEndedAt + 1
      : activeTurnStartedAt
    : null;

  const findAnchor = (list: readonly RawMessage[]): string | null => {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const msg = list[i]!;
      if ((msg as { rewindAt?: unknown }).rewindAt != null) continue;
      const ts = parseMessageTimestamp(msg.createdAt);
      if (clearedAt !== null && ts !== null && ts <= clearedAt) continue;
      if (completedBefore !== null && ts !== null && ts >= completedBefore) continue;
      if (msg.role === 'assistant' && typeof msg.clientId === 'string' && msg.clientId.trim()) {
        return msg.clientId.trim();
      }
    }
    return null;
  };

  const pageSize = 100;
  let beforeId: string | undefined;
  let sawAnyVisibleMessage = false;
  for (let page = 0; page < 3; page += 1) {
    const opts: Record<string, unknown> = beforeId
      ? { limit: pageSize, before: beforeId }
      : completedBefore !== null
        ? { limit: pageSize, beforeTs: completedBefore }
        : { limit: pageSize };
    const raw = await runtime.controller.invoke(executorId, 'local-db:messages:list', [sessionId, opts]);
    const list = unwrapMessages(raw);
    if (list.length === 0) break;
    if (
      !sawAnyVisibleMessage &&
      list.some((m) => {
        if ((m as { rewindAt?: unknown }).rewindAt != null) return false;
        const ts = parseMessageTimestamp(m.createdAt);
        return clearedAt === null || ts === null || ts > clearedAt;
      })
    ) {
      sawAnyVisibleMessage = true;
    }
    const anchor = findAnchor(list);
    if (anchor) return anchor;
    if (list.length < pageSize && !hasRemoteRowsTrimmed(raw)) break;
    const oldest = list[0];
    const nextBefore =
      (typeof oldest?.id === 'string' && oldest.id) ||
      (typeof oldest?.clientId === 'string' && oldest.clientId) ||
      undefined;
    if (!nextBefore || nextBefore === beforeId) break;
    beforeId = nextBefore;
  }

  if (!sawAnyVisibleMessage) {
    throw createRuntimeError('Source session has not run yet', {
      code: 'SOURCE_NEVER_RAN',
    });
  }
  throw createRuntimeError('Wait for the first completed reply', {
    code: 'NO_PRIOR_ASSISTANT',
  });
}

function pendingForkStorageKey(runtime: BrowserRuntimeContext, executorId: string, sessionId: string, anchorKey: string): string {
  const scope = runtime.activeScope ?? runtime.getCurrentScope() ?? 'anon';
  return `nara.fork-request.v1:${JSON.stringify([scope, executorId, sessionId, anchorKey])}`;
}

/** Results by request, for a tab that asks again because the first answer never reached it. */
const finishedForks = new WeakMap<BrowserRuntimeContext, Map<string, ForkThreadResult>>();

function rememberFinishedFork(runtime: BrowserRuntimeContext, keys: readonly string[], result: ForkThreadResult): void {
  const known = [...(finishedForks.get(runtime) ?? [])].slice(-20);
  finishedForks.set(runtime, new Map([...known, ...keys.map((key) => [key, result] as const)]));
}

/** What the browser's storage could not take. */
const unsavedForkRequests = new Map<string, string>();

function parsePendingForkRequest(value: unknown, sessionId: string): ForkRequest[] {
  const parsed = value as Partial<ForkRequest> | null;
  if (
    !parsed ||
    parsed.version !== 1 ||
    (parsed.action !== 'create' && parsed.action !== 'status') ||
    parsed.sourceSessionId !== sessionId ||
    typeof parsed.requestId !== 'string' ||
    !parsed.requestId.trim() ||
    typeof parsed.messageClientId !== 'string' ||
    !parsed.messageClientId.trim()
  ) {
    return [];
  }
  return [
    {
      version: 1,
      action: 'status',
      requestId: parsed.requestId,
      sourceSessionId: parsed.sourceSessionId,
      messageClientId: parsed.messageClientId,
      // The computer refuses to look a request up without the target it was made with.
      ...(parsed.target ? { target: parsed.target } : {}),
    },
  ];
}

/** The requests without a known result. There are several after another model was chosen meanwhile. */
function readPendingForkRequests(storageKey: string, sessionId: string): ForkRequest[] {
  try {
    const raw = unsavedForkRequests.get(storageKey) ?? globalThis.localStorage?.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((value) => parsePendingForkRequest(value, sessionId));
  } catch {
    return [];
  }
}

function writePendingForkRequests(storageKey: string, requests: readonly ForkRequest[]): void {
  unsavedForkRequests.delete(storageKey);
  const raw = JSON.stringify(requests.slice(-8));
  try {
    if (requests.length > 0) localStorage.setItem(storageKey, raw);
    else localStorage.removeItem(storageKey);
  } catch {
    unsavedForkRequests.set(storageKey, raw);
  }
}

/**
 * A real computer answers `IPC_ERROR` with its own code in the message, and the shared fork helpers
 * would stop at the outer one: a refusal would then never count as definite.
 */
function withHostCode(error: unknown): unknown {
  const code = readHostErrorCode(error);
  return error instanceof Error && code ? Object.assign(error, { code }) : error;
}

const forkUnknown = (failure: ForkFailure = {}) =>
  createRuntimeError('Fork outcome unknown', { code: 'FORK_OUTCOME_UNKNOWN', ...failure });
const forkNotCreated = (failure: ForkFailure = {}) =>
  createRuntimeError('Fork failed', { code: 'FORK_NOT_CREATED', ...failure });

/**
 * Starts a new session from a message. One request creates at most one session: while its result is
 * unknown it is kept and only asked about, and `checkOnly` never starts another. `target` hands the
 * chat history to that model in a request of its own.
 */
export async function forkThread(
  runtime: BrowserRuntimeContext,
  threadId: string,
  opts?: ForkThreadOptions,
): Promise<ForkThreadResult> {
  return runtime.runOrProxy(
    'forkThread',
    [threadId, opts],
    async () => {
      const parsed = runtime.requireThreadKey(threadId);
      const { executorId, sessionId } = parsed;
      const { target, checkOnly = false } = opts ?? {};
      const explicitMessageClientId =
        typeof opts?.messageClientId === 'string' && opts.messageClientId.trim()
          ? opts.messageClientId.trim()
          : undefined;
      const anchorKey = explicitMessageClientId ?? '__latest__';
      const storageKey = pendingForkStorageKey(runtime, executorId, sessionId, anchorKey);
      const saved = readPendingForkRequests(storageKey, sessionId);
      const requestId = opts?.requestId?.trim() || createForkRequestId();
      const finishedKey = (id: string) => `${storageKey}:${id}`;
      const finished = checkOnly && finishedForks.get(runtime)?.get(finishedKey(requestId));
      if (finished) return finished;
      /** What has to be settled first. The user chose a target knowing that these may still finish. */
      const pending = target ? [] : checkOnly ? saved.filter((request) => request.requestId === requestId) : saved;
      const forget = (id: string) =>
        writePendingForkRequests(
          storageKey,
          readPendingForkRequests(storageKey, sessionId).filter((request) => request.requestId !== id),
        );
      const send = <T>(args: unknown[], timeoutMs: number) =>
        runtime.controller.invoke<T>(executorId, 'maker:fork', args, { timeoutMs }).catch((error: unknown) => {
          throw withHostCode(error);
        });
      const resolveMessageClientId = async () =>
        explicitMessageClientId ??
        opts?.fromClientId ??
        saved.at(-1)?.messageClientId ??
        (await resolveLatestForkableAssistantClientId(runtime, executorId, sessionId).catch((error: unknown) => {
          // No fork was sent yet, so this is not a fork without an answer.
          throw isAnswerLost(error) ? forkNotCreated() : error;
        }));

      let caps: { forkRequestVersion?: number; historyHandoff?: boolean } | null = null;
      try {
        caps = await send([{ action: 'capabilities' }], 10_000);
      } catch (error) {
        // An older computer refuses the question. Without any answer nothing was started.
        if (isForkTransportFailure(error)) {
          throw pending[0] || checkOnly
            ? forkUnknown({ requestId: pending[0]?.requestId ?? requestId })
            : forkNotCreated({ canHandOff: Boolean(target) });
        }
      }
      const historyHandoff = caps?.historyHandoff === true;

      let createdSession: Record<string, unknown> | null = null;
      let outcome: ForkOutcome | undefined;
      let settledId = requestId;
      if (caps?.forkRequestVersion === 1) {
        type Receipt = ForkReceipt<Record<string, unknown>>;
        /** The finished receipt of a request, or how a request that made nothing ended. */
        const settle = async (request: ForkRequest): Promise<Receipt> => {
          const { messageClientId } = request;
          const unknown = () => forkUnknown({ requestId: request.requestId, messageClientId, canHandOff: historyHandoff });
          let receipt: Receipt;
          let asked = request.action;
          try {
            receipt = await recoverForkRequest<Record<string, unknown>>(request, (value) => {
              asked = value.action;
              return send<Receipt>([value], 30_000);
            });
          } catch (error) {
            const modelRefused = asked === 'create' && readHostErrorCode(error)?.startsWith('MODEL_SELECTION_');
            if (modelRefused || shouldForgetForkRequest(asked, error)) {
              forget(request.requestId);
            } else if (asked === 'status') {
              // The check failed, not the fork.
              throw unknown();
            }
            const nativeUnavailable = error instanceof Error && remoteAgentErrorCode(error.message) !== null;
            throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
              messageClientId,
              canHandOff: historyHandoff && (nativeUnavailable || Boolean(request.target)),
            } satisfies ForkFailure);
          }
          const failed = receipt.state === 'failed' || receipt.state === 'not-sent';
          if (!failed && !(receipt.state === 'complete' && receipt.session)) {
            throw unknown();
          }
          forget(request.requestId);
          settledId = request.requestId;
          return receipt;
        };
        const notCreated = (receipt: Receipt, request: ForkRequest) =>
          forkNotCreated({
            messageClientId: request.messageClientId,
            canHandOff: historyHandoff && (receipt.state === 'failed' || Boolean(request.target)),
          });

        let receipt: Receipt | null = null;
        let unconfirmed: unknown = null;
        for (const request of pending) {
          try {
            receipt = await settle(request);
          } catch (error) {
            if ((error as { code?: unknown }).code !== 'FORK_OUTCOME_UNKNOWN') throw error;
            unconfirmed = error;
            continue;
          }
          if (receipt.session) break;
          if (checkOnly) throw notCreated(receipt, request);
        }
        if (unconfirmed && !receipt?.session) throw unconfirmed;
        if (checkOnly && !receipt) throw forkUnknown();
        if (!receipt?.session) {
          const request: ForkRequest = {
            version: 1,
            action: 'create',
            requestId: saved.some((other) => other.requestId === requestId) ? createForkRequestId() : requestId,
            sourceSessionId: sessionId,
            messageClientId: await resolveMessageClientId(),
            ...(target ? { target } : {}),
          };
          writePendingForkRequests(storageKey, [...readPendingForkRequests(storageKey, sessionId), request]);
          receipt = await settle(request);
          if (!receipt.session) throw notCreated(receipt, request);
        }
        createdSession = receipt.session ?? null;
        outcome = receipt.outcome;
      } else {
        if (target) throw createRuntimeError('History handoff is not supported', { code: 'UNSUPPORTED_CAPABILITY' });
        if (saved.length > 0 || checkOnly) throw forkUnknown();
        const messageClientId = await resolveMessageClientId();
        createdSession = await send<Record<string, unknown> | null>([sessionId, messageClientId], 30_000).catch(
          (error: unknown) => {
            throw isAnswerLost(error) ? forkUnknown() : error;
          },
        );
      }

      const newSessionId =
        (typeof createdSession?.id === 'string' && createdSession.id) ||
        (typeof createdSession?.sessionId === 'string' && createdSession.sessionId) ||
        '';
      if (!newSessionId) {
        throw new Error('Fork did not return a session id');
      }
      const newThreadId = makeThreadKey(executorId, newSessionId);
      const title =
        typeof createdSession?.title === 'string' && createdSession.title.trim()
          ? createdSession.title.trim()
          : undefined;
      runtime.emit({ type: 'threads-changed', data: { reason: 'fork', threadId: newThreadId } });
      const result: ForkThreadResult = {
        threadId: newThreadId,
        executorId,
        sessionId: newSessionId,
        ...(title ? { title } : {}),
        ...(outcome ? { outcome } : {}),
      };
      rememberFinishedFork(runtime, [finishedKey(requestId), finishedKey(settledId)], result);
      return result;
    },
    { timeoutMs: 70_000 },
  );
}
