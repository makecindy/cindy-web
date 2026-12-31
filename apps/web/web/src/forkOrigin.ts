import { parseMessageTimestamp } from './messageOrder';
import { precedesBoundary } from './sideChatHistory';
import type { RawMessage, ThreadForkOrigin } from './types';

/**
 * Reviews, workers and history recovery also record a parent task. Only a fork the person made
 * records the message it was made from, and a side chat is shown as part of its parent instead.
 */
export function forkOriginOf(
  session: Record<string, unknown> | null | undefined,
): ThreadForkOrigin | undefined {
  const { parentSessionId, forkedAtMessageId, source } = session ?? {};
  if (typeof parentSessionId !== 'string' || !parentSessionId) return undefined;
  if (typeof forkedAtMessageId !== 'string' || !forkedAtMessageId || source === 'side-chat') return undefined;
  const createdAt = parseMessageTimestamp(session?.createdAt);
  return createdAt === null ? undefined : { sessionId: parentSessionId, messageClientId: forkedAtMessageId, createdAt };
}

/** Separates the loaded messages a fork copied from its own. Null while no copied one is loaded. */
export function splitAtFork(
  messages: readonly RawMessage[],
  forkedAt: number,
): { copied: RawMessage[]; own: RawMessage[] } | null {
  let end = messages.length;
  while (end > 0 && !precedesBoundary(messages[end - 1]!, forkedAt)) end -= 1;
  return end > 0 ? { copied: messages.slice(0, end), own: messages.slice(end) } : null;
}
