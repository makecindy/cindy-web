import { asRecord } from './record';
import type { UnifiedThread } from './types';

type InterruptedQuestionThread = Pick<
  UnifiedThread,
  'status' | 'running' | 'autoContinuePending' | 'interruptedTurnStartedAt' | 'interruptedAwaitingAnswerAt'
>;

export function awaitsAnswer(thread: InterruptedQuestionThread): boolean {
  return (
    thread.status === 'active' &&
    !thread.running &&
    thread.autoContinuePending !== true &&
    thread.interruptedAwaitingAnswerAt != null &&
    thread.interruptedAwaitingAnswerAt === thread.interruptedTurnStartedAt
  );
}

export function threadNeedsYou(thread: InterruptedQuestionThread & Pick<UnifiedThread, 'needsYou'>): boolean {
  return thread.needsYou || awaitsAnswer(thread);
}

export function patchEndsInterruptedQuestion(
  thread: Pick<UnifiedThread, 'interruptedAwaitingAnswerAt'>,
  value: unknown,
): boolean {
  const startedAt = thread.interruptedAwaitingAnswerAt;
  const patch = asRecord(value);
  if (startedAt == null || !patch) return false;
  return (
    ('interruptedTurnStartedAt' in patch && patch.interruptedTurnStartedAt !== startedAt) ||
    ('activeTurnStartedAt' in patch && patch.activeTurnStartedAt !== startedAt) ||
    (typeof patch.lastTurnEndedAt === 'number' && patch.lastTurnEndedAt >= startedAt) ||
    (typeof patch.clearedAt === 'string' && Date.parse(patch.clearedAt) >= startedAt)
  );
}
