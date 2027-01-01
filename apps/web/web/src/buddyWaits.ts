import { awaitsAnswer } from './interruptedQuestion';
import { isWebActionableInteraction, unwrapInteractionRequest } from './interactionQuestionModel';
import { hasBlockingPendingInteraction } from './threadMarkRead';
import type { BuddyDispatchedTaskItem } from './net/buddyTasks';
import type { PendingInteractionEntry, UnifiedThread } from './types';

export const EMPTY_CONFIRM_MS = 5_000;

const APPROVAL_KINDS: ReadonlySet<string> = new Set([
  'permission',
  'ask_user_question',
  'plan_review',
  'issue_confirm',
  'ghost_grant_confirm',
]);

export interface BuddyWaitRead {
  entries: readonly PendingInteractionEntry[];
  emptySince: number | null;
  confirmedEmpty: boolean;
}

export interface BuddyWait {
  key: string;
  thread: UnifiedThread;
  requestId: string;
  entry: PendingInteractionEntry;
}

export interface BuddyWaits {
  cards: readonly BuddyWait[];
  links: readonly UnifiedThread[];
  count: number;
}

export const waitsForAnswer = (thread: UnifiedThread): boolean =>
  hasBlockingPendingInteraction(thread) || awaitsAnswer(thread);

export function buddyWaitSources(
  tasks: readonly BuddyDispatchedTaskItem[],
  topics: readonly UnifiedThread[],
): UnifiedThread[] {
  const sources = new Map<string, UnifiedThread>();
  for (const { thread, status } of tasks) {
    if (status !== 'awaiting') continue;
    const workers = (thread.orcaWorkers ?? []).filter(
      (worker) => worker.hasError !== true && waitsForAnswer(worker),
    );
    if (workers.length === 0 || waitsForAnswer(thread)) sources.set(thread.id, thread);
    for (const worker of workers) sources.set(worker.id, worker);
  }
  for (const topic of topics) {
    if (topic.status === 'active' && waitsForAnswer(topic)) sources.set(topic.id, topic);
  }
  return [...sources.values()];
}

export function nextBuddyWaitRead(
  previous: BuddyWaitRead | undefined,
  entries: readonly PendingInteractionEntry[],
  now: number,
): BuddyWaitRead {
  if (entries.length > 0) return { entries, emptySince: null, confirmedEmpty: false };
  const emptySince = previous?.emptySince ?? now;
  return { entries, emptySince, confirmedEmpty: now - emptySince >= EMPTY_CONFIRM_MS };
}

function answerableHere(entry: PendingInteractionEntry): boolean {
  const request = unwrapInteractionRequest(entry);
  if (!request || typeof request.withdrawalReason === 'string' || !APPROVAL_KINDS.has(request.kind ?? '')) {
    return false;
  }
  if (request.kind === 'issue_confirm') return request.remoteConfirmSupported === true;
  return request.kind === 'ghost_grant_confirm' || isWebActionableInteraction(entry);
}

export function projectBuddyWaits(
  sources: readonly UnifiedThread[],
  readOf: (threadId: string) => BuddyWaitRead | undefined,
): BuddyWaits {
  const cards: BuddyWait[] = [];
  const links: UnifiedThread[] = [];
  let count = 0;
  for (const thread of sources) {
    const { id, executorOnline } = thread;
    const read = readOf(id);
    if (!executorOnline || !read || read.confirmedEmpty) {
      links.push(thread);
      count += Math.max(1, read?.entries.length ?? 0);
      continue;
    }
    count += read.entries.length;
    const answerable = read.entries.filter(answerableHere);
    for (const entry of answerable) {
      const { requestId } = unwrapInteractionRequest(entry)!;
      cards.push({ key: JSON.stringify([id, requestId]), thread, requestId, entry });
    }
    if (answerable.length < read.entries.length) links.push(thread);
  }
  return { cards, links, count };
}
