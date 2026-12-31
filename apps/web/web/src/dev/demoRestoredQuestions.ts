import { parseAskUserFollowUpClientId } from '@cindy/maker-shared/interaction';
import type { RawMessage } from '../types';

export const DEMO_RESTORED_QUESTIONS = {
  restoredQuestionClientIds: ['m-long-ask', 'm-long-ask-notify'],
  restoredQuestionBatch: 'demo-restart-1',
};

/** An answer settles its own question; any other message from the user ends the reminder. */
export function settleDemoRestoredQuestions(
  projection: Record<string, unknown> | undefined,
  messages: readonly RawMessage[],
  clientId?: string,
): Record<string, unknown> | null {
  const left = projection?.restoredQuestionClientIds as string[] | undefined;
  if (!left?.length) return null;
  const requestId = clientId ? parseAskUserFollowUpClientId(clientId) : null;
  const row = messages.find(
    (message) => requestId && message.role === 'ask_user' && String(message.content).includes(`"${requestId}"`),
  );
  const restoredQuestionClientIds = requestId ? left.filter((id) => id !== row?.clientId) : [];
  return {
    ...projection,
    restoredQuestionClientIds,
    ...(restoredQuestionClientIds.length ? {} : { restoredQuestionBatch: undefined }),
  };
}
