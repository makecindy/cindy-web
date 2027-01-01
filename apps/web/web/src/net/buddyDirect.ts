import type {
  BotDirectMessageItem,
  BotDirectMessageThreadView,
} from '@cindy/maker-shared/botDirectMessage';
import { asRecord, isRecord } from '../record';
import type { BuddyProfile } from '../types';

function isItem(value: unknown): value is BotDirectMessageItem {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.senderBotId === 'string' &&
    typeof value.senderBotName === 'string' &&
    typeof value.content === 'string' &&
    typeof value.createdAt === 'number' &&
    !Number.isNaN(new Date(value.createdAt).getTime())
  );
}

/** Null when the computer no longer has the conversation; an answer about another one throws. */
export function parseBuddyDirectThread(
  raw: unknown,
  directId: string,
  viewerBotId: string,
): BotDirectMessageThreadView | null {
  const reply = asRecord(raw);
  if (reply?.ok === false && reply.errorCode === 'NOT_FOUND') return null;
  const thread = reply?.ok === true ? asRecord(reply.thread) : null;
  if (
    !thread ||
    thread.id !== directId ||
    (thread.botAId !== viewerBotId && thread.botBId !== viewerBotId) ||
    typeof thread.botAName !== 'string' ||
    typeof thread.botBName !== 'string' ||
    !Array.isArray(thread.messages)
  ) {
    throw new Error('Unexpected buddy conversation response');
  }
  return {
    ...(thread as unknown as BotDirectMessageThreadView),
    messages: thread.messages.filter(isItem),
  };
}

/** The listed buddy that `botId` is on that computer, also when it is merged with other computers. */
export function findBuddyMember(
  buddies: readonly BuddyProfile[],
  deviceId: string,
  botId: string,
): BuddyProfile | undefined {
  return buddies.find((buddy) =>
    (buddy.memberKeys?.length ? buddy.memberKeys : [buddy]).some(
      (member) => member.executorId === deviceId && member.botId === botId,
    ),
  );
}
