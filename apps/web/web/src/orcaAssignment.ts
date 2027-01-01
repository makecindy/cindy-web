import { api } from './api';
import { unwrapMessages } from './messageOrder';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { isAnswerLost } from './net/uncertainDelivery';
import type { NaraOrcaTeamWorker } from './orca';
import { resolveOrcaDispatchSnapshotBeforeMs } from './orcaDispatchSnapshot';
import type { QueuedInputItem, RawMessage, UnifiedThread } from './types';

export type OrcaAssignmentFailure =
  | { kind: 'gone' | 'unsupported' | 'unconfirmed' }
  /** `reason` is what the computer said, or null when the request never reached it. */
  | { kind: 'failed'; reason: string | null };

export interface OrcaAssignmentTarget {
  accountScope: string;
  leadThread: UnifiedThread;
  worker: NaraOrcaTeamWorker;
  /** The Worker's own conversation, which may be on another computer than the Lead. */
  workerThreadId: string;
}

interface WorkerPage {
  messages: readonly RawMessage[];
  hasMoreOlder: boolean;
  /** Null when only the history could be read. */
  queue: readonly QueuedInputItem[] | null;
  /** Ids of inputs on their way from the queue to the history. */
  delivering: readonly string[];
}

interface SentRequest {
  snapshotBeforeMs: number;
  /** Earlier inputs that look like the same task; null when they could not be read. */
  knownInputIds: ReadonlySet<string> | null;
  /** The Worker's latest message at that time. */
  lastMessageId: string | null;
}

interface UnsettledAssignment {
  task: string;
  /** Set once the request was sent and for as long as nobody knows whether it arrived. */
  sent: SentRequest | null;
}

/** The computer knows of a request that may or may not have been carried out by another computer. */
const UNKNOWN_OUTCOME_CODES = new Set(['DELIVERY_UNKNOWN', 'REMOTE_RESULT_UNKNOWN']);

const unsettled = new Map<string, UnsettledAssignment>();
/** Never forgotten: the computer would take a task under a used snapshot for the earlier one. */
const usedSnapshots = new Map<string, Set<number>>();

const targetKey = ({ accountScope, leadThread, worker }: OrcaAssignmentTarget) =>
  JSON.stringify([accountScope, leadThread.id, worker.sessionId]);

/** The text of a task that this Worker did not take, or may not have taken. */
export function readUnsettledOrcaAssignment(
  target: OrcaAssignmentTarget,
): { task: string; unconfirmed: boolean } | null {
  const attempt = unsettled.get(targetKey(target));
  return attempt ? { task: attempt.task, unconfirmed: attempt.sent !== null } : null;
}

function claimSnapshot(
  key: string,
  leadThread: UnifiedThread,
  lead: { messages: readonly RawMessage[]; hasMoreOlder: boolean },
): number {
  const used = usedSnapshots.get(key) ?? new Set<number>();
  usedSnapshots.set(key, used);
  const snapshotBeforeMs = resolveOrcaDispatchSnapshotBeforeMs({
    messages: lead.messages,
    session: leadThread,
    hasOlderMessages: lead.hasMoreOlder,
    usedSnapshotMs: used,
    nowMs: Date.now(),
    salt: Math.floor(Math.random() * 0x7fffffff),
  });
  used.add(snapshotBeforeMs);
  return snapshotBeforeMs;
}

const messageId = ({ clientId, id }: RawMessage) => clientId ?? id ?? '';

async function readWorker(workerThreadId: string): Promise<WorkerPage> {
  // The queue first: a message that leaves it in between is then in the history.
  const projection = await api.getThreadInputProjection(workerThreadId);
  const history = await api.getThreadMessages(workerThreadId);
  return {
    queue: projection?.pendingQueue ?? null,
    messages: unwrapMessages(history.messages),
    hasMoreOlder: Boolean(history.hasMoreOlder),
    delivering: projection?.deliveringClientIds ?? [],
  };
}

interface SeenInput {
  id: string;
  /** Null when the input may or may not be the assignment. */
  isAssignment: boolean | null;
}

/** A Worker's conversation keeps what the Lead wrote in an envelope that names the Lead. */
function readBody(content: unknown): { body: string; fromLead: boolean } {
  const body = typeof content === 'string' ? content : (JSON.stringify(content) ?? '');
  if (!body.startsWith('{')) return { body, fromLead: false };
  try {
    const envelope = JSON.parse(body) as { orcaSource?: unknown; content?: unknown };
    return envelope.orcaSource === 'lead' && typeof envelope.content === 'string'
      ? { body: envelope.content, fromLead: true }
      : { body, fromLead: false };
  } catch {
    return { body, fromLead: false };
  }
}

/** The Worker's inputs that are, or could be, this assignment. */
function findAssignment(
  { worker }: OrcaAssignmentTarget,
  task: string,
  snapshotBeforeMs: number,
  { messages, queue }: WorkerPage,
): SeenInput[] {
  const compare = (body: string, fromLead: boolean): boolean | null => {
    // Only a Worker on the Lead's own computer is told the snapshot. Elsewhere there is just the text.
    if (!worker.executionDevice) return body.includes(`snapshot_before_ms: ${snapshotBeforeMs}`);
    if (fromLead && body.trim() === task) return true;
    return body.includes(task) ? null : false;
  };
  return [
    ...messages
      .filter((message) => message.role === 'user')
      .map((message) => ({ id: messageId(message), ...readBody(message.content) })),
    ...(queue ?? []).map(({ clientId, text, sender }) => ({
      id: clientId,
      body: text,
      fromLead: sender?.kind === 'lead',
    })),
  ]
    .map(({ id, body, fromLead }) => ({ id, isAssignment: compare(body, fromLead) }))
    .filter(({ isAssignment }) => isAssignment !== false);
}

/** Null when the Worker's conversation cannot tell. */
async function hasArrived(
  target: OrcaAssignmentTarget,
  task: string,
  sent: SentRequest,
): Promise<boolean | null> {
  const known = target.worker.executionDevice ? sent.knownInputIds : new Set<string>();
  if (!known) return null;
  try {
    const page = await readWorker(target.workerThreadId);
    const found = findAssignment(target, task, sent.snapshotBeforeMs, page).filter(
      ({ id }) => !known.has(id),
    );
    if (found.some(({ isAssignment }) => isAssignment)) return true;
    const reachesBack =
      !page.hasMoreOlder || page.messages.some((message) => messageId(message) === sent.lastMessageId);
    const nothingHidden = page.queue && page.delivering.length === 0 && reachesBack;
    return found.length === 0 && nothingHidden ? false : null;
  } catch {
    return null;
  }
}

/**
 * Gives a Worker a new task as its Lead; a busy Worker gets it queued. Null once it arrived.
 *
 * While the outcome is unknown, sending the same text again repeats the same request, which the
 * computer carries out only once. It forgets that when it restarts, so the Worker's conversation is
 * checked first.
 */
export async function assignOrcaTask(
  target: OrcaAssignmentTarget,
  task: string,
  context: {
    lead: { messages: readonly RawMessage[]; hasMoreOlder: boolean };
    isCurrent: () => boolean;
  },
): Promise<OrcaAssignmentFailure | null> {
  const key = targetKey(target);
  const previous = unsettled.get(key);
  const retried = previous?.task === task ? previous.sent : null;
  const sent: SentRequest = retried ?? {
    snapshotBeforeMs: claimSnapshot(key, target.leadThread, context.lead),
    knownInputIds: null,
    lastMessageId: null,
  };
  // Another task may have been sent meanwhile, from the same dialog opened again.
  const settle = (rest: UnsettledAssignment | null) => {
    if (unsettled.get(key)?.sent !== sent) return;
    if (rest) unsettled.set(key, rest);
    else unsettled.delete(key);
  };
  const arrived = async () => {
    const result = await hasArrived(target, task, sent);
    if (result) settle(null);
    return result;
  };
  if (retried) {
    const result = await arrived();
    if (result) return null;
    if (result === null || !context.isCurrent()) return { kind: 'unconfirmed' };
  } else {
    // Kept before anything is awaited, so that the same task sent again meanwhile is the same request.
    unsettled.set(key, { task, sent });
    const page = await readWorker(target.workerThreadId).catch(() => null);
    if (!context.isCurrent()) {
      settle({ task, sent: null });
      return null;
    }
    const last = page?.messages.at(-1);
    sent.lastMessageId = last ? messageId(last) : null;
    if (page?.queue) {
      const similar = findAssignment(target, task, sent.snapshotBeforeMs, page).map(({ id }) => id);
      sent.knownInputIds = new Set([...similar, ...page.delivering]);
    }
  }
  try {
    await api.dispatchOrcaTask(
      target.leadThread.id,
      target.worker.sessionId,
      task,
      sent.snapshotBeforeMs,
    );
    settle(null);
    return null;
  } catch (error) {
    const code = readHostErrorCode(error);
    if (isAnswerLost(error) || (code && UNKNOWN_OUTCOME_CODES.has(code))) {
      return (await arrived()) ? null : { kind: 'unconfirmed' };
    }
    const answered = (error as { deviceAnswered?: unknown }).deviceAnswered === true;
    // A repeat that never left says nothing about the first request.
    if (retried && !answered) return { kind: 'unconfirmed' };
    // The computer keeps its refusal for this snapshot, so another try needs a new one.
    settle({ task, sent: null });
    if (isDeviceMissingChannelError(error)) return { kind: 'unsupported' };
    if (code === 'NOT_FOUND') return { kind: 'gone' };
    return { kind: 'failed', reason: answered ? (error as Error).message : null };
  }
}
