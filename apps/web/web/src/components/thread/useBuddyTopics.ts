import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isScopedPeer } from '@cindy/device-link';
import type { DmTopicOrder } from '@cindy/maker-shared';
import { chatReplyQuoteExcerpt } from '@cindy/maker-shared/chat-reply-quote';
import { api } from '../../api';
import { buddyReadReports } from '../../buddyReadReports';
import { useI18n } from '../../i18n';
import { BuddyLookupContext } from '../../messageLinks';
import { makeBuddyKey } from '../../net/buddies';
import { isBuddyPersonalThread } from '../../net/buddyTasks';
import type {
  BuddyTopic,
  BuddyTopicHome,
  BuddyTopicSummary,
} from '../../net/buddyTopics';
import { isUnsupportedChannelError } from '../../net/channelErrors';
import { formatNaraUrl, resolveInternalNaraLink } from '../../router';
import { makeThreadKey } from '../../threadKey';
import type { BuddyProfile, BuddyReadMark, UnifiedThread } from '../../types';
import { buildTranscriptItems, type TranscriptItem } from '../../transcriptModel';
import { useDocumentVisible } from '../../useDocumentVisible';
import { useInternalLinkNavigator } from '../NaraLink';
import { assistantPlainText } from '../assistantText';
import type { ThreadViewProps } from './types';

const REFRESH_MS = 10_000;

interface BuddyTopicMessage {
  own: boolean;
  text: string;
}

/** The message with this id, or null when the computer no longer has it. */
async function readTopicMessage(
  executorId: string,
  { rootSessionId, rootClientId }: Pick<BuddyTopic, 'rootSessionId' | 'rootClientId'>,
): Promise<BuddyTopicMessage | null> {
  const rows = await api.getMessagesAroundClientId(
    makeThreadKey(executorId, rootSessionId),
    rootClientId,
    0,
  );
  const root = rows.filter((row) => row.clientId === rootClientId);
  if (root.length === 0) return null;
  const parts = buildTranscriptItems(root).flatMap((item) => {
    if (item.kind === 'user') return [item.text];
    return item.kind === 'assistant' ? [assistantPlainText(item.text)] : [];
  });
  return { own: root[0]!.role === 'user', text: chatReplyQuoteExcerpt(parts.join(' ')) };
}

/** A message can take several rows; its topic goes below the last one. */
export function useTopicRowKeys(
  { byMessage, startingId }: Pick<BuddyTopics, 'byMessage' | 'startingId'>,
  items: readonly TranscriptItem[],
): ReadonlySet<string> {
  const last = new Map<string, string>();
  if (byMessage.size > 0 || startingId) {
    for (const item of items) {
      if ((item.kind !== 'user' && item.kind !== 'assistant') || !item.clientId) continue;
      if (byMessage.has(item.clientId) || item.clientId === startingId) {
        last.set(item.clientId, item.key);
      }
    }
  }
  const keys = JSON.stringify([...last.values()]);
  return useMemo(() => new Set(JSON.parse(keys) as string[]), [keys]);
}

export interface BuddyTopics {
  /** The topics of this chat by the message they are about. */
  byMessage: ReadonlyMap<string, BuddyTopicSummary>;
  /** The topics of the buddy whose chat this is. */
  list: readonly BuddyTopic[];
  online: boolean;
  onToast?: ThreadViewProps['onToast'];
  hrefOf: (sessionId: string) => string;
  /** Opens a topic about a message that has none yet. */
  start?: (clientId: string) => void;
  /** The message a topic is being opened about. */
  startingId?: string;
  /**
   * Set while this conversation is a topic itself. Its message is null once it is gone, and the
   * computer takes no more replies then.
   */
  root: { href: string; buddyName: string; message?: BuddyTopicMessage | null } | null;
  readMark?: BuddyReadMark;
}

interface KnownTopics {
  address: string;
  home?: BuddyTopicHome | null;
  topics?: readonly BuddyTopicSummary[];
  message?: BuddyTopicMessage | null;
}

/**
 * Reads now and then again, one read at a time, until it is done or the computer cannot answer it.
 * Off without a key.
 */
function useRefresh(
  key: string | false | undefined,
  read: (isCurrent: () => boolean) => Promise<'done' | void>,
): void {
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    let timer = 0;
    const run = async () => {
      const outcome = await readRef.current(() => live).catch((error: unknown) =>
        isUnsupportedChannelError(error) ? 'done' : undefined,
      );
      if (live && outcome !== 'done') timer = window.setTimeout(() => void run(), REFRESH_MS);
    };
    void run();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key]);
}

const pageAddress = (): string => {
  const { pathname, search, hash } = window.location;
  return pathname + search + hash;
};

/** Read here just now, which the computer has not told yet. */
const isSeen = (executorId: string, botId: string, topic: BuddyTopic): boolean =>
  topic.lastMessageAt !== null &&
  buddyReadReports.position({ executorId, botId, topicSessionId: topic.sessionId }) >=
    topic.lastMessageAt;

export const topicOrder = (topic: BuddyTopic, pinnedAt?: string | null): DmTopicOrder => ({
  pinnedAt,
  unread: topic.unreadCount > 0,
  at: topic.lastMessageAt ?? 0,
});

const NO_TOPICS: ReadonlyMap<string, BuddyTopicSummary> = new Map();

/** Topics are conversations of their own that branch off from a message of a buddy chat. */
export function useBuddyTopics({
  activeThread,
  accountScope,
  embedded,
  buddyId,
  online,
  acceptsInput,
  onToast,
}: {
  activeThread: UnifiedThread;
  accountScope: string;
  embedded: boolean;
  buddyId: string | null;
  online: boolean;
  acceptsInput: boolean;
  onToast?: ThreadViewProps['onToast'];
}): BuddyTopics {
  const { t } = useI18n();
  const navigate = useInternalLinkNavigator();
  const visible = useDocumentVisible();
  const { id: threadId, executorId, sessionId, companionId: botId, companionRole } = activeThread;
  const enabled = Boolean(
    !embedded && botId && isBuddyPersonalThread(activeThread) && !isScopedPeer(executorId),
  );
  // A chat can also be opened outside the pages of its buddy.
  const buddyKey = makeBuddyKey(executorId, botId ?? '');
  const marked = ({ readMarks }: BuddyProfile) =>
    readMarks?.some((mark) => mark.executorId === executorId && mark.botId === botId) === true;
  const buddies = useContext(BuddyLookupContext);
  const buddy = buddies.find((entry) => entry.id === buddyKey || marked(entry));
  const keepsReads = Boolean(buddy && marked(buddy));
  const ownerId = buddyId ?? buddy?.id ?? buddyKey;
  const buddyName = buddy?.name ?? t('app.title');
  const address = enabled ? JSON.stringify([accountScope, executorId, botId, sessionId]) : '';
  const [known, setKnown] = useState<KnownTopics>();
  const current = known?.address === address ? known : undefined;
  const home = current?.home;
  const isMainChat = home?.canonicalSessionId === sessionId && companionRole !== 'history';
  const ref = home?.topics.find((topic) => topic.sessionId === sessionId);
  const learn = (next: Partial<KnownTopics>) =>
    setKnown((prev) => {
      const base = prev?.address === address ? prev : { address };
      const merged = { ...base, ...next };
      return JSON.stringify(merged) === JSON.stringify(base) ? prev : merged;
    });

  // Without an answer the chat works as before.
  useRefresh(online && visible && address, async (isCurrent) => {
    const next = await api.readBuddyTopicHome(executorId, botId!);
    if (isCurrent()) learn({ home: next });
    return next?.canonicalSessionId === sessionId ? undefined : 'done';
  });
  useRefresh(online && visible && isMainChat && address, async (isCurrent) => {
    const topics = await api.listBuddyTopics(executorId, botId!, sessionId);
    if (isCurrent()) learn({ topics });
  });
  useRefresh(online && visible && ref && address, async (isCurrent) => {
    const message = await readTopicMessage(executorId, ref!);
    if (isCurrent()) learn({ message });
  });

  const hrefOf = useCallback(
    (target: string) =>
      formatNaraUrl(
        { kind: 'buddy', buddyId: ownerId, threadId: makeThreadKey(executorId, target) },
        window.location.search,
      ),
    [ownerId, executorId],
  );
  const addressRef = useRef(address);
  addressRef.current = address;
  useEffect(() => () => void (addressRef.current = ''), []);
  const [starting, setStarting] = useState<{ address: string; clientId: string }>();
  const start = useCallback(
    async (clientId: string) => {
      const attempt = { address, clientId };
      const page = pageAddress();
      setStarting(attempt);
      try {
        // Asked again after a lost answer, the computer returns the topic it already has.
        const opened = await api.openBuddyTopic(executorId, botId!, sessionId, clientId);
        const target = resolveInternalNaraLink(hrefOf(opened));
        // Whoever went somewhere else meanwhile stays there; the message leads to the topic later.
        if (target && addressRef.current === address && pageAddress() === page) navigate?.(target);
      } catch {
        if (addressRef.current === address) onToast?.(t('buddyTopic.openFailed'), 'error');
      } finally {
        setStarting((now) => (now === attempt ? undefined : now));
      }
    },
    [address, botId, executorId, hrefOf, navigate, onToast, sessionId, t],
  );

  const startingId = starting?.address === address ? starting.clientId : undefined;
  const message = current?.message;
  const topics = isMainChat ? current?.topics : undefined;
  const all = isMainChat ? home?.topics : undefined;
  return useMemo(
    () => ({
      byMessage: topics
        ? new Map(topics.map((topic) => [topic.rootClientId, topic]))
        : NO_TOPICS,
      list: all
        ? all
            .filter((topic) => topic.active)
            .map((topic) => (isSeen(executorId, botId!, topic) ? { ...topic, unreadCount: 0 } : topic))
        : [],
      online,
      onToast,
      hrefOf,
      startingId,
      ...(topics && online && acceptsInput && !startingId
        ? { start: (clientId: string) => void start(clientId) }
        : {}),
      root: ref
        ? { message, buddyName, href: `${hrefOf(ref.rootSessionId)}#msg=${encodeURIComponent(ref.rootClientId)}` }
        : null,
      ...(ref && keepsReads
        ? {
            readMark: {
              executorId,
              botId: botId!,
              threadId,
              topicSessionId: sessionId,
              lastReadAt: 0,
              unread: { count: ref.unreadCount, upTo: ref.lastMessageAt },
            },
          }
        : {}),
    }),
    [topics, all, hrefOf, startingId, online, onToast, acceptsInput, start, ref, keepsReads, message, buddyName, executorId, botId, threadId, sessionId],
  );
}
