import {
  parseAskUserFollowUpClientId,
  queuedAsyncQuestionReplyRequestId,
  type AskQuestion,
  type AskUserCardClassification,
} from '@cindy/maker-shared/interaction';
import type { TranscriptItem } from './transcript/types';
import type { RawMessage, ThreadInputProjection } from './types';

export interface QuestionReply {
  clientId: string;
  status: 'sent' | 'sending' | 'unsent';
}

function repliedRequestId(clientId: string): string | null {
  return parseAskUserFollowUpClientId(clientId) ?? queuedAsyncQuestionReplyRequestId(clientId) ?? null;
}

/** Answers that went to the task as a message of their own, by the question they answer. */
export function collectQuestionReplies(
  messages: readonly Pick<RawMessage, 'clientId' | 'role'>[],
  projection: ThreadInputProjection | null | undefined,
): Map<string, QuestionReply> {
  const replies = new Map<string, QuestionReply>();
  const add = (clientId: string | null | undefined, status: QuestionReply['status']) => {
    const requestId = clientId ? repliedRequestId(clientId) : null;
    if (clientId && requestId) replies.set(requestId, { clientId, status });
  };
  for (const entry of projection?.unsentInputs ?? []) add(entry.item.clientId, 'unsent');
  for (const entry of projection?.pendingQueue ?? []) add(entry.clientId, 'sending');
  for (const clientId of projection?.steeringQueueClientIds ?? []) add(clientId, 'sending');
  for (const clientId of projection?.deliveringClientIds ?? []) add(clientId, 'sending');
  add(projection?.queueSnapshot?.dispatchClientId, 'sending');
  add(projection?.recoveryClientId, 'sending');
  for (const message of messages) {
    if (message.role === 'user') add(message.clientId, 'sent');
  }
  return replies;
}

/** Questions the computer still reminds of after a restart, without those whose answer is on its way. */
export function findRestoredQuestions(
  projection: ThreadInputProjection | null | undefined,
  items: readonly TranscriptItem[],
  replies: ReadonlyMap<string, QuestionReply>,
): string[] {
  const clientIds = projection?.restoredQuestions?.clientIds ?? [];
  if (clientIds.length === 0) return [];
  const replied = new Set(
    items.flatMap((item) =>
      item.kind === 'ask_user' && item.persistId && item.requestId && replies.has(item.requestId)
        ? [item.persistId]
        : [],
    ),
  );
  return clientIds.filter((clientId) => !replied.has(clientId));
}

/** The questions of a finished card that nobody answered, skipped or withdrew. */
export function findOpenQuestions(
  classification: AskUserCardClassification,
  answers: Record<string, string> | undefined,
  answeredWithImages: boolean,
): AskQuestion[] {
  if (!classification.canFollowUp) return [];
  const { items, unansweredQuestions } = classification;
  const given = Object.keys(answers ?? {}).filter((key) => answers?.[key]?.trim());
  const keysOf = ({ id, question, header }: AskQuestion) => [id, question, header];
  const known = new Set(items.flatMap((item) => keysOf(item.question)));
  // An answer that fits no question leaves open which one it was for.
  if (given.some((key) => !known.has(key))) return [];
  // An image-only answer belongs to the last question, which then has no text of its own.
  const last = items[items.length - 1];
  const imageAnswered = answeredWithImages && last?.status === 'unanswered' ? last.question : null;
  return unansweredQuestions.filter(
    (question) =>
      question !== imageAnswered && !(question.header && given.includes(question.header)),
  );
}
