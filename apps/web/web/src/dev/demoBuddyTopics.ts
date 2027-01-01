import type { RemoteActionInvokeRequest } from '@cindy/device-link';
import type { RawMessage } from '../types';
import { HOUR, type DemoThreadRecord } from './demoSeed';

const ROOT_SESSION_ID = 'sess-buddy-dash-main';
const TOPICS = [
  {
    sessionId: 'sess-topic-canary',
    rootClientId: 'm-da-h118',
    title: 'Bundle size budget',
    turns: [
      ['Which chunk grew the most this month?', 'The editor chunk: 212 KB to 219 KB, all from the table extension.'],
      ['Load it only when a table is typed.', 'Done on a branch. The first load is back at 211 KB.'],
    ],
  },
  {
    sessionId: 'sess-topic-flaky',
    rootClientId: 'm-da-h112',
    title: 'Flaky upload test',
    hoursAgo: 9,
    turns: [
      ['Why did the upload test fail twice?', 'It raced the clean-up of the temp folder. It waits for it now.'],
    ],
  },
  {
    sessionId: 'sess-topic-release',
    rootClientId: 'm-da-h104',
    title: 'Release checklist',
    hoursAgo: 20,
    pinned: true,
    isRead: true,
    turns: [['Keep the release steps here.', 'Saved: build, canary, smoke test, announce.']],
  },
];

type Refuse = (code: string, message: string) => Error;

/** Topics of the buddy chats of one computer: conversations that branch off from a message. */
export function createDemoBuddyTopics(
  records: Map<string, DemoThreadRecord>,
  now: number,
  refuse: Refuse,
) {
  // By session, which stays the same when the buddy moves to another computer.
  const roots = new Map<string, { rootSessionId: string; rootClientId: string }>();
  const reads = new Map<string, number>();
  const add = (
    deviceId: string,
    topic: { sessionId: string; rootSessionId: string; rootClientId: string; title: string },
    messages: RawMessage[],
    at: number,
  ) => {
    const base = records.get(`${deviceId}::${topic.rootSessionId}`);
    if (!base) return;
    const id = `${deviceId}::${topic.sessionId}`;
    roots.set(topic.sessionId, { rootSessionId: topic.rootSessionId, rootClientId: topic.rootClientId });
    records.set(id, {
      thread: {
        ...base.thread,
        id,
        sessionId: topic.sessionId,
        companionRole: 'thread',
        title: topic.title,
        preview: null,
        createdAt: at,
        updatedAt: at,
      },
      inTurn: false,
      pendingInteractions: [],
      messages,
    });
  };
  for (const topic of TOPICS) {
    const at = now - (topic.hoursAgo ?? 3) * HOUR;
    const messages = topic.turns.flatMap(([ask, answer], index): RawMessage[] => [
      { id: `${topic.sessionId}-${index}-ask`, role: 'user', content: ask, createdAt: at + index * 120_000 },
      { id: `${topic.sessionId}-${index}`, role: 'assistant', content: answer, createdAt: at + index * 120_000 + 45_000 },
    ]);
    add('runner-studio', { ...topic, rootSessionId: ROOT_SESSION_ID }, messages, at);
    if (topic.isRead) reads.set(topic.sessionId, now);
    const record = records.get(`runner-studio::${topic.sessionId}`);
    if (record && topic.pinned) {
      record.thread.pinned = true;
      record.thread.pinnedAt = new Date(at).toISOString();
    }
  }

  const topicsOf = (deviceId: string) =>
    [...records.values()].flatMap((record) => {
      const root = roots.get(record.thread.sessionId);
      return root && record.thread.executorId === deviceId ? [{ record, root }] : [];
    });

  const activityOf = ({ thread, messages }: DemoThreadRecord) => {
    const last = messages.at(-1);
    const seen = reads.get(thread.sessionId) ?? 0;
    return {
      unreadCount: messages.filter(
        (row) => row.role === 'assistant' && Number(row.createdAt) > seen,
      ).length,
      lastMessagePreview: typeof last?.content === 'string' ? last.content : null,
      lastMessageAt: last ? Number(last.createdAt) : null,
    };
  };

  return {
    unreadCount: (deviceId: string, botId: string) =>
      topicsOf(deviceId)
        .filter(({ record }) => record.thread.companionId === botId && record.thread.status === 'active')
        .reduce((total, { record }) => total + activityOf(record).unreadCount, 0),
    /** What `local-db:bots:get` adds to the profile. */
    profile: (deviceId: string, botId: string) => ({
      dmThreadsSupported: true,
      sessions: topicsOf(deviceId)
        .filter(({ record }) => record.thread.companionId === botId)
        .map(({ record, root }) => ({
          id: record.thread.sessionId,
          role: 'thread',
          status: record.thread.status,
          threadRoot: root,
          ...activityOf(record),
        })),
    }),
    list: (deviceId: string, input: unknown) => {
      const { rootSessionId } = input as { rootSessionId?: string };
      return topicsOf(deviceId)
        .filter(({ record, root }) => root.rootSessionId === rootSessionId && record.messages.length > 0)
        .map(({ record, root }) => ({
          ...root,
          sessionId: record.thread.sessionId,
          replyCount: record.messages.length,
          lastReplyAt: record.messages.at(-1)!.createdAt,
          lastAssistantAt: null,
          createdAt: record.thread.createdAt,
        }));
    },
    /** Undefined when the request is about the chat itself. */
    read: (deviceId: string, request: RemoteActionInvokeRequest) => {
      const { threadSessionId, at } = request.input ?? {};
      if (request.actionId !== 'read' || threadSessionId === undefined) return undefined;
      const id = String(threadSessionId);
      const record = records.get(`${deviceId}::${id}`);
      if (!record || !roots.has(id)) throw refuse('NOT_FOUND', 'Topic does not exist');
      const lastReply = record.messages.findLast((row) => row.role === 'assistant');
      const seen = Math.min(Number(at) || 0, Number(lastReply?.createdAt ?? 0));
      const lastReadAt = Math.max(reads.get(id) ?? 0, seen);
      reads.set(id, lastReadAt);
      return { effects: [], lastReadAt };
    },
    ensure: (deviceId: string, input: unknown) => {
      const { rootSessionId, rootClientId } = input as { rootSessionId: string; rootClientId: string };
      const existing = topicsOf(deviceId).find(
        ({ root }) => root.rootSessionId === rootSessionId && root.rootClientId === rootClientId,
      );
      if (existing) return { ok: true, sessionId: existing.record.thread.sessionId, created: false };
      const root = records
        .get(`${deviceId}::${rootSessionId}`)
        ?.messages.find((row) => (row.clientId ?? row.id) === rootClientId);
      if (!root) return { ok: false, errorCode: 'ROOT_UNAVAILABLE', message: 'Original message is gone' };
      if (String(root.content).includes('#refused')) {
        throw refuse('NOT_FOUND', 'Topic does not exist');
      }
      const sessionId = `sess-topic-${roots.size + 1}`;
      const title = String(root.content).slice(0, 60);
      add(deviceId, { sessionId, rootSessionId, rootClientId, title }, [], Date.now());
      return { ok: true, sessionId, created: true };
    },
  };
}
