import { useCallback, useSyncExternalStore } from 'react';
import { api } from './api';
import { isMaintenanceRetryError, toMaintenanceRetryWireMessage } from './codedError';
import type { StashedDraftAttachment } from './composerState';
import { matchesAccountScopePrefix } from './draftStorage';
import { extractErrorCode } from './net/channelErrors';
import { isTransientAgentNetMediaError } from './net/browserMedia';
import { isUncertainDeliveryError } from './net/tabSyncHub';
import {
  ATTACHMENT_LOST,
  abortLocalAttachmentUpload,
  backUpWithdrawal,
  dropLocalAttachment,
  holdOutboxAfter,
  isOutboxEntrySaved,
  isLocalAttachment,
  listOutbox,
  onOutboxEntriesRemoved,
  outboxCounts,
  readOutboxFiles,
  removeOutboxEntries,
  updateOutboxEntry,
  uploadLocalAttachment,
  type OutboxEntry,
} from './outbox';
import { isLostInClosedApp, isPeerAppUnavailableError } from './peerApp';
import { INPUT_RETAINED_UNSENT_ERROR_CODE } from './runtimeErrorCodes';
import {
  extractCacheScope,
  isGenerationStale,
  readInvalidationGenerations,
  registerAccountStoreInvalidator,
  type CacheInvalidationGenerations,
} from './scopedStorage';

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;
const UNANSWERED_LIMIT = 5;

const LINK_ERROR_CODES = new Set([
  'NOT_CONNECTED',
  'DEVICE_OFFLINE',
  'DEVICE_LINK_UNAVAILABLE',
  'AGENT_NET_UNAVAILABLE',
  'AGENT_NET_MEDIA_PEER_UNAVAILABLE',
  'LINK_NOT_OPEN',
  'PEER_RESET',
  'CONTROLLER_NOT_STARTED',
  'LEADER_CHANGED_BEFORE_DISPATCH',
  'LEADER_TIMEOUT',
  'PROMOTED_TO_LEADER',
  'NO_CHANNEL',
  'INVOKE_TIMEOUT',
  'OUTBOX_NOT_READY',
]);

export interface OutboxRoute {
  ready: (entry: OutboxEntry) => boolean;
  send: (entry: OutboxEntry, stillWanted: () => boolean) => Promise<void>;
  asksBeforeRetry?: (entry: OutboxEntry) => boolean;
  target?: (entry: OutboxEntry) => string | null;
  withdraw?: (entry: OutboxEntry) => Promise<boolean | 'unconfirmed'>;
  describeError?: (error: unknown) => string;
  onStopped?: (entry: OutboxEntry) => void;
}

export interface TooLateWithdrawal {
  scope: string;
  id: string;
  entry: OutboxEntry;
}

type FallbackRoute = (scope: string, id: string) => OutboxRoute | null;

const conversationKey = (scope: string, id: string): string => `${scope}\u0000${id}`;
const attemptKey = (scope: string, id: string, clientId: string): string =>
  `${conversationKey(scope, id)}\u0000${clientId}`;

function matchesScope(targetScope: string | null, candidateScope: string): boolean {
  if (targetScope === null) return true;
  const targetOwner = extractCacheScope(targetScope);
  const candidateOwner = extractCacheScope(candidateScope);
  if (targetOwner !== null && candidateOwner !== null) return candidateOwner === targetOwner;
  return matchesAccountScopePrefix(targetScope, candidateScope);
}

interface ActiveAttempt {
  scope: string;
  clientId: string;
  route: OutboxRoute;
  goal: boolean;
  generations: CacheInvalidationGenerations;
  stopped: boolean;
  uploadAbort: AbortController | null;
}

const routes = new Map<string, OutboxRoute[]>();
let fallbackRoute: FallbackRoute | null = null;
const draining = new Map<string, { again: boolean }>();
const sending = new Set<string>();
const sendingListeners = new Set<() => void>();
const paused = new Map<string, number>();
const activeAttempts = new Map<string, ActiveAttempt>();
const tooLateListeners = new Set<(event: TooLateWithdrawal) => void>();
const attempts = new Map<
  string,
  {
    scope: string;
    id: string;
    generations: CacheInvalidationGenerations;
    failures: number;
    unanswered: number;
    retryAt: number;
  }
>();
const timers = new Map<
  string,
  {
    scope: string;
    id: string;
    generations: CacheInvalidationGenerations;
    timer: ReturnType<typeof setTimeout>;
  }
>();

export const outboxNotReady = (): Error =>
  Object.assign(new Error('The conversation is not ready to send yet'), {
    code: 'OUTBOX_NOT_READY',
    uncertainDelivery: false,
  });

export function stopOutboxSend(scope: string, id: string): void {
  const key = conversationKey(scope, id);
  const active = activeAttempts.get(key);
  if (!active || active.goal) return;
  active.stopped = true;
  if (!active.uploadAbort) return;
  const entry = find(scope, id, active.clientId);
  if (entry?.state !== 'waiting' || entry.goal) return;
  active.uploadAbort.abort();
  for (const attachment of entry.attachments) abortLocalAttachmentUpload(attachment);
  failStopped(scope, id, active.route, entry);
}

function failStopped(scope: string, id: string, route: OutboxRoute, entry: OutboxEntry): boolean {
  const transitioned = fail(scope, id, entry.clientId, { uncertain: entry.uncertain, reason: '' });
  (route.onStopped ?? routeOf(scope, id)?.onStopped)?.({ ...entry, state: 'failed' });
  return transitioned;
}

function setSending(clientId: string, active: boolean): void {
  if (active === sending.has(clientId)) return;
  if (active) sending.add(clientId);
  else sending.delete(clientId);
  for (const listener of [...sendingListeners]) listener();
}

export function useOutboxSending(entries: readonly OutboxEntry[]): string {
  const subscribe = useCallback((listener: () => void) => {
    sendingListeners.add(listener);
    return () => void sendingListeners.delete(listener);
  }, []);
  const read = useCallback(
    () =>
      entries
        .filter((entry) => sending.has(entry.clientId))
        .map((entry) => entry.clientId)
        .join('\u0000'),
    [entries],
  );
  return useSyncExternalStore(subscribe, read, read);
}

export function onTooLateWithdrawal(listener: (event: TooLateWithdrawal) => void): () => void {
  tooLateListeners.add(listener);
  return () => void tooLateListeners.delete(listener);
}

const rawRouteOf = (scope: string, id: string): OutboxRoute | null =>
  routes.get(conversationKey(scope, id))?.at(-1) ?? fallbackRoute?.(scope, id) ?? null;

const routeOf = (scope: string, id: string): OutboxRoute | null =>
  paused.has(conversationKey(scope, id)) ? null : rawRouteOf(scope, id);

export function pauseOutbox(scope: string, id: string): () => void {
  const key = conversationKey(scope, id);
  paused.set(key, (paused.get(key) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const left = (paused.get(key) ?? 1) - 1;
    if (left > 0) paused.set(key, left);
    else paused.delete(key);
    kickOutbox(scope, id);
  };
}

export function registerOutboxRoute(scope: string, id: string, route: OutboxRoute): () => void {
  const key = conversationKey(scope, id);
  routes.set(key, [...(routes.get(key) ?? []), route]);
  kickOutbox(scope, id);
  return () => {
    const rest = (routes.get(key) ?? []).filter((entry) => entry !== route);
    if (rest.length > 0) routes.set(key, rest);
    else routes.delete(key);
    kickOutbox(scope, id);
  };
}

export function setFallbackOutboxRoute(resolve: FallbackRoute): () => void {
  fallbackRoute = resolve;
  return () => {
    if (fallbackRoute === resolve) {
      fallbackRoute = null;
      for (const key of [...timers.keys()]) {
        if (!routes.has(key)) clearDrainTimerByKey(key);
      }
      for (const [key, state] of draining) {
        if (!routes.has(key)) state.again = true;
      }
    }
  };
}

export function isLinkError(error: unknown): boolean {
  if (isMaintenanceRetryError(error) || isPeerAppUnavailableError(error)) return true;
  const code = extractErrorCode(error);
  if (code && LINK_ERROR_CODES.has(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /^not connected\b|failed to fetch|networkerror|load failed/i.test(message);
}

const describe = (error: unknown): string =>
  isMaintenanceRetryError(error)
    ? toMaintenanceRetryWireMessage(error)
    : error instanceof Error
      ? error.message
      : String(error);

function discardUploads(scope: string, entry: OutboxEntry): void {
  for (const attachment of entry.attachments) {
    if (isLocalAttachment(attachment)) dropLocalAttachment(scope, attachment);
    else if (entry.group || attachment.pathOrigin !== 'desktop-host') {
      void Promise.resolve(api.discardUploadedAttachment(attachment)).catch(() => undefined);
    }
  }
}

function clearDrainTimerByKey(key: string): void {
  const existing = timers.get(key);
  if (!existing) return;
  clearTimeout(existing.timer);
  timers.delete(key);
}

function clearDrainTimer(scope: string, id: string): void {
  clearDrainTimerByKey(conversationKey(scope, id));
}

function clearDrainTimerIfIdle(scope: string, id: string): void {
  const key = conversationKey(scope, id);
  if (!timers.has(key)) return;
  if (!listOutbox(scope, id).some((entry) => entry.state !== 'failed')) {
    clearDrainTimerByKey(key);
  }
}

onOutboxEntriesRemoved((scope, id, clientIds) => {
  for (const clientId of clientIds) attempts.delete(attemptKey(scope, id, clientId));
  clearDrainTimerIfIdle(scope, id);
});

registerAccountStoreInvalidator('memory:nara.outboxRunner', (scope, onlyIfStale) => {
  const isStale = (entryScope: string, generations: CacheInvalidationGenerations) =>
    !onlyIfStale ||
    isGenerationStale(generations, readInvalidationGenerations(extractCacheScope(entryScope)));
  for (const [key, pending] of [...timers]) {
    if (matchesScope(scope, pending.scope) && isStale(pending.scope, pending.generations)) {
      clearDrainTimerByKey(key);
    }
  }
  for (const [key, state] of [...attempts]) {
    if (matchesScope(scope, state.scope) && isStale(state.scope, state.generations)) {
      attempts.delete(key);
    }
  }
  for (const active of [...activeAttempts.values()]) {
    if (matchesScope(scope, active.scope) && isStale(active.scope, active.generations)) {
      active.uploadAbort?.abort();
    }
  }
});

function readFreshAttempt(scope: string, id: string, clientId: string) {
  const key = attemptKey(scope, id, clientId);
  const existing = attempts.get(key);
  if (!existing) return undefined;
  if (isGenerationStale(existing.generations, readInvalidationGenerations(extractCacheScope(scope)))) {
    attempts.delete(key);
    return undefined;
  }
  return existing;
}

function retryLater(scope: string, id: string, clientId: string, unanswered: boolean): boolean {
  const key = attemptKey(scope, id, clientId);
  const generations = readInvalidationGenerations(extractCacheScope(scope));
  const previous = readFreshAttempt(scope, id, clientId) ?? {
    scope,
    id,
    generations,
    failures: 0,
    unanswered: 0,
    retryAt: 0,
  };
  const nextUnanswered = previous.unanswered + (unanswered ? 1 : 0);
  if (unanswered && nextUnanswered >= UNANSWERED_LIMIT) {
    attempts.delete(key);
    return false;
  }
  const delay = RETRY_DELAYS_MS[Math.min(previous.failures, RETRY_DELAYS_MS.length - 1)]!;
  attempts.set(key, {
    scope,
    id,
    generations,
    failures: previous.failures + 1,
    unanswered: nextUnanswered,
    retryAt: Date.now() + delay,
  });
  scheduleDrain(scope, id, delay, generations);
  return true;
}

function scheduleDrain(
  scope: string,
  id: string,
  delay: number,
  generations: CacheInvalidationGenerations = readInvalidationGenerations(extractCacheScope(scope)),
): void {
  const key = conversationKey(scope, id);
  clearDrainTimerByKey(key);
  if (!rawRouteOf(scope, id)) return;
  const timer = setTimeout(() => {
    if (timers.get(key)?.timer === timer) timers.delete(key);
    kickOutbox(scope, id);
  }, delay);
  timers.set(key, { scope, id, generations, timer });
}

const find = (scope: string, id: string, clientId: string): OutboxEntry | undefined =>
  listOutbox(scope, id).find((entry) => entry.clientId === clientId);

const drop = (scope: string, id: string, clientId: string): void => {
  attempts.delete(attemptKey(scope, id, clientId));
  removeOutboxEntries(scope, id, new Set([clientId]));
};

function fail(scope: string, id: string, clientId: string, patch: Partial<OutboxEntry>): boolean {
  attempts.delete(attemptKey(scope, id, clientId));
  updateOutboxEntry(scope, id, clientId, { state: 'failed', ...patch });
  holdOutboxAfter(scope, id, clientId);
  clearDrainTimerIfIdle(scope, id);
  return find(scope, id, clientId)?.state === 'failed';
}

export async function readFilesToRestore(
  scope: string,
  id: string,
  entry: OutboxEntry,
): Promise<StashedDraftAttachment[] | null> {
  const read = await readOutboxFiles(scope, entry);
  const found = read.filter(({ file }) => file !== null);
  if (found.length === read.length || entry.reason === ATTACHMENT_LOST) return found;
  const latest = find(scope, id, entry.clientId);
  const missing = read.some(
    ({ file, uploaded }) =>
      !file && latest?.attachments.some((attachment) => attachment.path === uploaded.path),
  );
  if (missing && latest?.state !== 'withdrawn') {
    fail(scope, id, entry.clientId, { reason: ATTACHMENT_LOST });
  }
  return null;
}

async function settleWithdrawal(
  scope: string,
  id: string,
  route: OutboxRoute,
  entry: OutboxEntry,
): Promise<boolean> {
  let removed: boolean | 'unconfirmed';
  let checkedStillWithdrawn = false;
  try {
    removed = (await route.withdraw?.(entry)) ?? false;
  } catch (error) {
    const latest = find(scope, id, entry.clientId);
    if (!latest || latest.state !== 'withdrawn') return true;
    checkedStillWithdrawn = true;
    if (isLinkError(error) || extractErrorCode(error) !== 'WITHDRAWAL_UNCONFIRMED') {
      if (retryLater(scope, id, entry.clientId, !isLinkError(error))) return false;
    }
    removed = false;
  }
  if (!checkedStillWithdrawn) {
    const latest = find(scope, id, entry.clientId);
    if (!latest || latest.state !== 'withdrawn') return true;
  }
  if (removed !== true) {
    if (!removed) holdOutboxAfter(scope, id, entry.clientId);
    for (const listener of [...tooLateListeners]) listener({ scope, id, entry });
  }
  drop(scope, id, entry.clientId);
  return true;
}

async function uploadPending(
  scope: string,
  id: string,
  entry: OutboxEntry,
  signal: AbortSignal,
): Promise<OutboxEntry | null> {
  let current: OutboxEntry | null = entry;
  for (const attachment of entry.attachments) {
    if (!isLocalAttachment(attachment)) continue;
    signal.throwIfAborted();
    const uploaded = await uploadLocalAttachment(scope, entry.deviceId, attachment, signal);
    const latest = find(scope, id, entry.clientId);
    if (signal.aborted || latest?.state !== 'waiting') {
      void Promise.resolve(api.discardUploadedAttachment(uploaded)).catch(() => undefined);
      return null;
    }
    current = updateOutboxEntry(scope, id, entry.clientId, {
      attachments: latest.attachments.map((item) =>
        item.path === attachment.path ? uploaded : item,
      ),
    });
    if (isOutboxEntrySaved(scope, id, entry.clientId)) dropLocalAttachment(scope, attachment);
  }
  return current;
}

async function attempt(
  scope: string,
  id: string,
  route: OutboxRoute,
  entry: OutboxEntry,
): Promise<boolean> {
  const { clientId } = entry;
  if (entry.state === 'withdrawn') return settleWithdrawal(scope, id, route, entry);
  const uncertainBefore = entry.uncertain === true;
  if (uncertainBefore && !entry.approved && route.asksBeforeRetry?.(entry)) {
    return fail(scope, id, clientId, { reason: '' });
  }
  let dispatched = false;
  const key = conversationKey(scope, id);
  const active: ActiveAttempt = {
    scope,
    clientId,
    route,
    goal: Boolean(entry.goal),
    generations: readInvalidationGenerations(extractCacheScope(scope)),
    stopped: false,
    uploadAbort: null,
  };
  let uploadAbort: AbortController | null = null;
  const stopped = () => !entry.goal && active.stopped;
  activeAttempts.set(key, active);
  try {
    let uploaded: OutboxEntry | null = entry;
    if (entry.attachments.some(isLocalAttachment)) {
      uploadAbort = new AbortController();
      active.uploadAbort = uploadAbort;
      try {
        uploaded = await uploadPending(scope, id, entry, uploadAbort.signal);
      } finally {
        active.uploadAbort = null;
      }
    }
    if (!uploaded) return true;
    const postUpload = find(scope, id, clientId);
    if (postUpload?.state !== 'waiting') return true;
    if (stopped()) return failStopped(scope, id, route, postUpload);
    if (!routeOf(scope, id)?.ready(uploaded) || !route.ready(uploaded)) throw outboxNotReady();
    const ready = updateOutboxEntry(scope, id, clientId, {
      uncertain: true,
      approved: undefined,
      deviceId: route.target?.(uploaded) ?? uploaded.deviceId,
    });
    if (!ready) return true;
    dispatched = true;
    await route.send(
      ready,
      () => !stopped() && !paused.has(key) && find(scope, id, clientId)?.state === 'waiting',
    );
  } catch (error) {
    if (!dispatched && uploadAbort?.signal.aborted) {
      return find(scope, id, clientId)?.state !== 'waiting';
    }
    const latest = find(scope, id, clientId);
    if (!latest) return true;
    const errorCode = extractErrorCode(error);
    const code =
      dispatched && errorCode === 'OUTBOX_NOT_READY' && stopped() ? 'CANCELLED_BY_STOP' : errorCode;
    const unanswered = dispatched && isUncertainDeliveryError(error);
    const lostInApp = dispatched && isLostInClosedApp(error);
    const uncertain = uncertainBefore || unanswered || lostInApp;
    if (latest.state === 'withdrawn') {
      if (!uncertain) {
        drop(scope, id, clientId);
        return true;
      }
      retryLater(scope, id, clientId, false);
      return false;
    }
    if (latest.state !== 'waiting') return true;
    if (code === 'CANCELLED_BY_STOP') {
      return failStopped(scope, id, route, { ...latest, uncertain });
    }
    if (code === INPUT_RETAINED_UNSENT_ERROR_CODE) {
      return fail(scope, id, clientId, { uncertain, hostKept: true, reason: '' });
    }
    if (lostInApp && route.asksBeforeRetry?.(latest)) {
      return fail(scope, id, clientId, { uncertain, reason: describe(error) });
    }
    const uploadInterrupted = !dispatched && isTransientAgentNetMediaError(error);
    if (unanswered || uploadInterrupted || isLinkError(error)) {
      if (retryLater(scope, id, clientId, unanswered || uploadInterrupted)) {
        updateOutboxEntry(scope, id, clientId, {
          uncertain,
          approved: unanswered ? undefined : entry.approved,
        });
        return false;
      }
      return fail(scope, id, clientId, { uncertain, reason: '' });
    }
    return fail(scope, id, clientId, {
      uncertain,
      reason: code === ATTACHMENT_LOST ? ATTACHMENT_LOST : (route.describeError ?? describe)(error),
    });
  } finally {
    if (activeAttempts.get(key) === active) activeAttempts.delete(key);
  }
  if (find(scope, id, clientId)?.state !== 'withdrawn') drop(scope, id, clientId);
  for (const attachment of entry.attachments) dropLocalAttachment(scope, attachment);
  return true;
}

async function drain(scope: string, id: string): Promise<void> {
  const key = conversationKey(scope, id);
  for (;;) {
    const route = rawRouteOf(scope, id);
    if (!route) {
      clearDrainTimer(scope, id);
      return;
    }
    const entries = listOutbox(scope, id);
    const next = entries.findIndex((entry) => entry.state !== 'failed');
    const head = entries[next];
    if (!head) {
      clearDrainTimer(scope, id);
      return;
    }
    if (paused.has(key)) return;
    if (!route.ready(head)) return;
    clearDrainTimer(scope, id);
    const unanswered = entries.slice(0, next).findLast((entry) => entry.uncertain);
    if (head.state !== 'withdrawn' && unanswered && route.asksBeforeRetry?.(head)) {
      holdOutboxAfter(scope, id, unanswered.clientId);
      if (find(scope, id, head.clientId)?.state !== 'failed') return;
      for (const entry of entries.slice(next)) {
        if (entry.state === 'waiting') attempts.delete(attemptKey(scope, id, entry.clientId));
      }
      continue;
    }
    const pendingAttempt = readFreshAttempt(scope, id, head.clientId);
    const wait = (pendingAttempt?.retryAt ?? 0) - Date.now();
    if (wait > 0) {
      scheduleDrain(scope, id, wait, pendingAttempt?.generations);
      return;
    }
    setSending(head.clientId, true);
    let settled: boolean;
    try {
      settled = await attempt(scope, id, route, head);
    } finally {
      setSending(head.clientId, false);
    }
    if (!settled) return;
  }
}

const conversationLock = (scope: string, id: string): string =>
  `nara-outbox:${conversationKey(scope, id)}`;

const lockManager = (): LockManager | undefined =>
  typeof navigator === 'undefined' ? undefined : navigator.locks;

export function withConversationLock<T>(
  scope: string,
  id: string,
  run: () => Promise<T>,
): Promise<T> {
  const locks = lockManager();
  return locks ? locks.request(conversationLock(scope, id), run) : run();
}

export function ifConversationIdle(scope: string, id: string, run: () => void): void {
  const locks = lockManager();
  if (!locks) {
    run();
    return;
  }
  void locks
    .request(conversationLock(scope, id), { ifAvailable: true }, (lock) => {
      if (lock) run();
    })
    .catch(() => undefined);
}

export function kickOutbox(scope: string, id: string): void {
  if (!scope || !id) return;
  const key = conversationKey(scope, id);
  const running = draining.get(key);
  if (running) {
    running.again = true;
    return;
  }
  const route = rawRouteOf(scope, id);
  if (!route) {
    clearDrainTimer(scope, id);
    return;
  }
  if (paused.has(key)) return;
  const head = listOutbox(scope, id).find((entry) => entry.state !== 'failed');
  if (!head) {
    clearDrainTimer(scope, id);
    return;
  }
  if (!route.ready(head)) return;
  const state = { again: false };
  draining.set(key, state);
  void withConversationLock(scope, id, () => drain(scope, id))
    .catch(() => undefined)
    .finally(() => {
      draining.delete(key);
      if (state.again) kickOutbox(scope, id);
    });
}

export interface HeldMessage {
  send: () => boolean;
  drop: () => void;
  /** Leaves it unsent for the user to decide. */
  keep: (reason: string) => void;
}

export function holdMessage(
  scope: string,
  id: string,
  message: Pick<OutboxEntry, 'clientId' | 'text' | 'deviceId' | 'replyQuote'>,
  files: readonly StashedDraftAttachment[],
): HeldMessage | null {
  const { clientId } = message;
  const attachments = files.map(({ uploaded }) => uploaded);
  const release = backUpWithdrawal(
    scope,
    id,
    { ...message, attachments, state: 'failed', createdAt: Date.now(), reason: '', rewinding: true },
    { files },
  );
  const forget = () => {
    drop(scope, id, clientId);
    release();
  };
  if (!isOutboxEntrySaved(scope, id, clientId)) {
    forget();
    return null;
  }
  return {
    send: () => {
      const waiting = updateOutboxEntry(scope, id, clientId, {
        state: 'waiting',
        createdAt: Date.now(),
        rewinding: undefined,
      });
      release();
      kickOutbox(scope, id);
      return waiting !== null;
    },
    keep: (reason) => {
      updateOutboxEntry(scope, id, clientId, { reason, rewinding: undefined });
      release();
    },
    drop: forget,
  };
}

export function kickAllOutboxes(scope: string): void {
  for (const [id, count] of outboxCounts(scope)) kickOutbox(count.scope, id);
}

export function resumeOutbox(scope: string): void {
  for (const state of attempts.values()) {
    if (matchesScope(scope, state.scope)) state.retryAt = 0;
  }
  for (const pending of [...timers.values()]) {
    if (matchesScope(scope, pending.scope)) clearDrainTimerIfIdle(pending.scope, pending.id);
  }
  kickAllOutboxes(scope);
}

export function withdrawOutboxEntry(
  scope: string,
  id: string,
  clientId: string,
  { discard = false }: { discard?: boolean } = {},
): OutboxEntry | null {
  const entry = find(scope, id, clientId);
  if (!entry || entry.state === 'withdrawn') return null;
  const mayHaveArrived = !entry.hostKept && entry.uncertain === true;
  if (mayHaveArrived) {
    attempts.delete(attemptKey(scope, id, clientId));
    updateOutboxEntry(scope, id, clientId, { state: 'withdrawn' });
    for (const attachment of entry.attachments) abortLocalAttachmentUpload(attachment);
  } else {
    drop(scope, id, clientId);
    if (discard && !entry.hostKept) discardUploads(scope, entry);
    else for (const attachment of entry.attachments) abortLocalAttachmentUpload(attachment);
  }
  const active = activeAttempts.get(conversationKey(scope, id));
  if (active?.clientId === clientId) active.uploadAbort?.abort();
  kickOutbox(scope, id);
  return entry;
}
