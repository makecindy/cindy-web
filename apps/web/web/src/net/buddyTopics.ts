import type { BotDmThreadSummary } from '@cindy/maker-shared';
import { asRecord, isRecord } from '../record';

export type BuddyTopicSummary = Pick<
  BotDmThreadSummary,
  'sessionId' | 'rootClientId' | 'replyCount' | 'lastReplyAt'
>;

/** A topic and the message it is about. */
export interface BuddyTopic {
  sessionId: string;
  rootSessionId: string;
  rootClientId: string;
  active: boolean;
  unreadCount: number;
  preview: string;
  lastMessageAt: number | null;
}

export interface BuddyTopicTask {
  title: string;
  pinnedAt: string | null;
}

/** The chat topics branch off from, and all of its buddy's topics. */
export interface BuddyTopicHome {
  canonicalSessionId: string;
  topics: readonly BuddyTopic[];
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
  const topics: BuddyTopic[] = [];
  for (const row of Array.isArray(profile.sessions) ? profile.sessions : []) {
    if (!isRecord(row) || row.role !== 'thread' || !text(row.id)) continue;
    const root = asRecord(row.threadRoot);
    const rootSessionId = text(root?.rootSessionId);
    const rootClientId = text(root?.rootClientId);
    if (!rootSessionId || !rootClientId) continue;
    topics.push({
      sessionId: text(row.id),
      rootSessionId,
      rootClientId,
      active: row.status === 'active',
      unreadCount: positive(row.unreadCount),
      preview: text(row.lastMessagePreview),
      lastMessageAt: positive(row.lastMessageAt) || null,
    });
  }
  return { canonicalSessionId, topics };
}

export const readBuddyTopicTask = (row: Record<string, unknown>): BuddyTopicTask => ({
  title: text(row.title).trim(),
  pinnedAt: text(row.pinnedAt).trim() || null,
});

export function parseBuddyTopicTasks(raw: unknown): Record<string, BuddyTopicTask> {
  if (!Array.isArray(raw)) throw new Error('Unexpected task batch response');
  return Object.fromEntries(
    raw.flatMap((row) => (isRecord(row) && text(row.id) ? [[text(row.id), readBuddyTopicTask(row)]] : [])),
  );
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
