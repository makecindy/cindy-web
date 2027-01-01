import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChatMaskMention } from '@cindy/maker-shared/botGroupChat';
import { GROUP_MENTION_READ_MS, hasReadableGroupMention } from '@cindy/maker-shared/botGroupMentions';
import { useI18n } from './i18n';
import { markBotGroupMentionsRead, readBotGroupMentions } from './net/botGroups';

const MAX_UNREAD_PAGES = 5;
const NONE: ReadonlySet<string> = new Set();

/** What others wrote to the user in a group, kept only while the group is open. */
export function useBotGroupMentions({
  scope,
  deviceId,
  groupId,
  change,
}: {
  scope: string | null;
  /** The computer to ask; null while it cannot or may not answer. */
  deviceId: string | null;
  groupId: string | null;
  /** A new value whenever the group was read again. */
  change: unknown;
}) {
  const { locale } = useI18n();
  const target = deviceId && groupId ? `${scope}:${deviceId}:${groupId}` : null;
  const [loaded, setLoaded] = useState<{ target: string; mentions: ChatMaskMention[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [read, setRead] = useState(NONE);
  const sent = useRef(new Set<string>());
  const waiting = useRef<string[]>([]);
  const reading = useRef<{ target: string; again: boolean } | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;

  const reload = useCallback(async () => {
    if (!target || !deviceId || !groupId) return;
    if (reading.current?.target === target) {
      reading.current.again = true;
      return;
    }
    const mine = { target, again: false };
    reading.current = mine;
    const current = () => reading.current === mine && targetRef.current === target;
    do {
      mine.again = false;
      const mentions: ChatMaskMention[] = [];
      try {
        for (let page = 0, before: string | undefined; page < MAX_UNREAD_PAGES; page += 1) {
          const answer = await readBotGroupMentions(deviceId, groupId, locale, { before });
          if (!current()) return;
          mentions.push(...answer.mentions);
          before = answer.mentions.at(-1)?.sequence;
          if (!answer.hasMore || !before) break;
        }
        setLoaded({ target, mentions });
        setFailed(false);
      } catch {
        if (!current()) return;
        setFailed(true);
      }
    } while (mine.again);
    reading.current = null;
  }, [target, deviceId, groupId, locale]);

  useEffect(() => {
    reading.current = null;
    sent.current = new Set();
    waiting.current = [];
    setRead(NONE);
    setFailed(false);
  }, [target]);
  useEffect(() => void reload(), [reload, change]);
  useEffect(() => () => void (reading.current = null), []);

  const markRead = useCallback(
    (messageId: string) => {
      if (!deviceId || !groupId || sent.current.has(messageId)) return;
      sent.current.add(messageId);
      setRead((present) => new Set(present).add(messageId));
      if (waiting.current.push(messageId) > 1) return;
      // Mentions that came into view together are sent together.
      setTimeout(() => {
        const ids = waiting.current;
        waiting.current = [];
        if (ids.length === 0 || targetRef.current !== target) return;
        markBotGroupMentionsRead(deviceId, groupId, locale, ids).catch(() => {
          if (targetRef.current !== target) return;
          // Sent once: the next reading tells which of them the computer did mark.
          setRead((present) => new Set([...present].filter((id) => !ids.includes(id))));
          void reload();
        });
      }, 50);
    },
    [target, deviceId, groupId, locale, reload],
  );

  const unread = useMemo(
    () =>
      loaded && loaded.target === target
        ? loaded.mentions.filter((mention) => !read.has(mention.messageId))
        : null,
    [loaded, target, read],
  );
  return { unread, failed, reload, markRead };
}

/** Marks a mention read once its message has stayed in view. */
export function useMentionReading(
  scrollRef: RefObject<HTMLElement | null>,
  findRow: (root: HTMLElement, messageId: string) => Element | null,
  unread: readonly ChatMaskMention[] | null,
  /** A new value whenever rows were added or removed. */
  rows: unknown,
  active: boolean,
  markRead: (messageId: string) => void,
): void {
  const unreadIds = unread?.map((mention) => mention.messageId).join('\n') ?? '';
  useEffect(() => {
    const root = scrollRef.current;
    if (!active || !root || !unreadIds || typeof IntersectionObserver === 'undefined') return;
    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const ids = new Map<Element, string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRect, boundingClientRect, rootBounds } of entries) {
          const readable = hasReadableGroupMention(
            intersectionRect.height,
            boundingClientRect.height,
            rootBounds?.height ?? 0,
          );
          if (!readable) {
            clearTimeout(timers.get(target));
            timers.delete(target);
          } else if (!timers.has(target)) {
            timers.set(target, setTimeout(() => markRead(ids.get(target)!), GROUP_MENTION_READ_MS));
          }
        }
      },
      { root, threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] },
    );
    for (const messageId of unreadIds.split('\n')) {
      const row = findRow(root, messageId);
      if (!row) continue;
      ids.set(row, messageId);
      observer.observe(row);
    }
    return () => {
      observer.disconnect();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [scrollRef, findRow, unreadIds, rows, active, markRead]);
}
