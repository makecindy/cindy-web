import { findAskQuestionContextTarget, normalizeAskQuestions, type AskQuestionContextMessage } from '@cindy/maker-shared/interaction';
import { unwrapInteractionRequest } from './interactionQuestionModel';
import { parseContent } from './transcript/contentParsing';
import type { TranscriptItem } from './transcript/types';
import type { PendingInteractionEntry, RawMessage } from './types';

function questionContext(
  entry: PendingInteractionEntry | null,
  messages: readonly RawMessage[],
  items: readonly TranscriptItem[],
) {
  const request = unwrapInteractionRequest(entry);
  if (request?.kind !== 'ask_user_question' || request.withdrawalReason !== undefined) return null;
  const shown = new Map<string, AskQuestionContextMessage>();
  for (const item of items) {
    if ((item.kind !== 'assistant' && item.kind !== 'user') || !item.clientId) continue;
    // A user message can be attachments alone.
    if (item.kind === 'assistant' && !item.text.trim()) continue;
    const text = [shown.get(item.clientId)?.text, item.text].filter(Boolean).join('\n');
    shown.set(item.clientId, { clientId: item.clientId, role: item.kind, text });
  }
  const context = messages.flatMap((message): AskQuestionContextMessage[] => {
    const clientId = message.clientId;
    if (message.role === 'ask_user') {
      const { requestId } = (parseContent(message.content) ?? {}) as { requestId?: string };
      return [{ clientId, id: message.id, role: 'ask_user', askUserRequestId: requestId }];
    }
    const visible = clientId ? shown.get(clientId) : undefined;
    return visible ? [visible] : [];
  });
  const { requestId } = request;
  const persistId = entry?.persistId ?? request.persistId;
  const askedAt = context.findLastIndex(
    (message) =>
      message.role === 'ask_user' &&
      (message.askUserRequestId === requestId || (persistId && [message.id, message.clientId].includes(persistId))),
  );
  return { request, shown, context, requestId, persistId, askedAt };
}

/**
 * The message a waiting question follows, or shows a picture from. Only messages the conversation
 * shows count, so there is always a place to go to. Null when the question is the latest thing said.
 */
export function findQuestionSource(
  entry: PendingInteractionEntry | null,
  messages: readonly RawMessage[],
  items: readonly TranscriptItem[],
  options: { assumeNewerMessages?: boolean } = {},
): string | null {
  const question = questionContext(entry, messages, items);
  if (!question || question.askedAt < 0) return null;
  const { request, shown, context, requestId, persistId } = question;
  const target = findAskQuestionContextTarget(context, {
    persistId,
    requestId,
    questions: normalizeAskQuestions(request.questions),
    isPending: true,
    assumeNewerMessages: options.assumeNewerMessages,
  });
  if (!target) return null;
  if (shown.has(target.clientId)) return target.clientId;
  // Nothing was said before it in this turn, so it goes back to what the user asked for.
  const asked = context.findIndex((message) => message.clientId === target.clientId);
  return context.slice(0, asked).findLast((message) => message.role === 'user')?.clientId ?? null;
}

export function findUnloadedQuestion(
  entry: PendingInteractionEntry | null,
  messages: readonly RawMessage[],
  items: readonly TranscriptItem[],
): string | null {
  const question = questionContext(entry, messages, items);
  if (!question?.persistId) return null;
  return question.context.slice(question.askedAt + 1).some((message) => message.role !== 'ask_user')
    ? question.persistId
    : null;
}
