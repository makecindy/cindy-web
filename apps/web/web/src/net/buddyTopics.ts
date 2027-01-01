import type { BotDmThreadSummary } from '@cindy/maker-shared';
import { asRecord, isRecord } from '../record';

export type BuddyTopicSummary = Pick<
  BotDmThreadSummary,
  'sessionId' | 'rootClientId' | 'replyCount' | 'lastReplyAt'
>;

export interface BuddyTopicRootRef {
  rootSessionId: string;
  rootClientId: string;
  unreadCount: number;
  lastMessageAt: number | null;
}

/** The chat topics branch off from, and the message each one is about. */
export interface BuddyTopicHome {
  canonicalSessionId: string;
  roots: ReadonlyMap<string, BuddyTopicRootRef>;
}

const positive = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Null when the computer has no topics; a profile of another buddy throws. */
export function parseBuddyTopicHome(raw: unknown, botId: string): BuddyTopicHome | null {
  const profile = asRecord(raw);
  if (profile?.id !== botId) throw new Error('Unexpected buddy profile response');
  const canonicalSessionId = text(profile.canonicalSessionId);
  // Only the profile that computers send to other devices has this field.
  if (profile.dmThreadsSupported !== true || !canonicalSessionId) return null;
  const roots = new Map<string, BuddyTopicRootRef>();
  for (const row of Array.isArray(profile.sessions) ? profile.sessions : []) {
    if (!isRecord(row) || row.role !== 'thread' || !text(row.id)) continue;
    const root = asRecord(row.threadRoot);
    const rootSessionId = text(root?.rootSessionId);
    const rootClientId = text(root?.rootClientId);
    if (!rootSessionId || !rootClientId) continue;
    roots.set(text(row.id), {
      rootSessionId,
      rootClientId,
      unreadCount: positive(row.unreadCount),
      lastMessageAt: positive(row.lastMessageAt) || null,
    });
  }
  return { canonicalSessionId, roots };
}

export function parseBuddyTopics(raw: unknown, rootSessionId: string): BuddyTopicSummary[] {
  if (!Array.isArray(raw)) throw new Error('Unexpected buddy topics response');
  return raw.flatMap((row) => {
    if (!isRecord(row) || row.rootSessionId !== rootSessionId) return [];
    const { sessionId, rootClientId, replyCount, lastReplyAt } = row;
    if (!text(sessionId) || sessionId === rootSessionId || !text(rootClientId)) return [];
    return [
      {
        sessionId: text(sessionId),
        rootClientId: text(rootClientId),
        replyCount: positive(replyCount),
        lastReplyAt: positive(lastReplyAt) || null,
      },
    ];
  });
}

/** The session of the topic that was opened, which is the same one when asked again. */
export function parseOpenedBuddyTopic(raw: unknown): string {
  const result = asRecord(raw);
  const sessionId = text(result?.sessionId);
  if (result?.ok === true && sessionId) return sessionId;
  throw new Error(`[${text(result?.errorCode) || 'UNKNOWN'}] Topic was not opened`);
}
