import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChatMaskMention } from '@cindy/maker-shared/botGroupChat';
import { GROUP_MENTION_READ_MS, GROUP_MENTION_VISIBLE_FRACTION } from '@cindy/maker-shared/botGroupMentions';
import { useI18n } from './i18n';
import { markBotGroupMentionsRead, readBotGroupMentions } from './net/botGroups';

const UNREAD_PAGES = 5;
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
  const [loaded, setLoaded] = useState<{
    target: string;
    mentions: ChatMaskMention[];
    /** Where reading stopped although there are older ones. */
    olderThan: string | null;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [read, setRead] = useState(NONE);
  const sent = useRef(new Set<string>());
  const waiting = useRef<string[]>([]);
  const reading = useRef<{ target: string; again: boolean; done: Promise<void> } | null>(null);
  const pages = useRef(UNREAD_PAGES);
  const leftRef = useRef({ onlyOlder: false });
  const targetRef = useRef(target);
  targetRef.current = target;

  const reload = useCallback((): Promise<void> => {
    if (!target || !deviceId || !groupId) return Promise.resolve();
    if (reading.current?.target === target) {
      reading.current.again = true;
      return reading.current.done;
    }
    const mine = { target, again: false, done: Promise.resolve() };
    reading.current = mine;
    const current = () => reading.current === mine && targetRef.current === target;
    const read = async () => {
      do {
        mine.again = false;
        const mentions: ChatMaskMention[] = [];
        let olderThan: string | null = null;
        try {
          for (let page = 0; page < pages.current; page += 1) {
            const answer = await readBotGroupMentions(deviceId, groupId, locale, {
              before: olderThan ?? undefined,
            });
            if (!current()) return;
            mentions.push(...answer.mentions);
            olderThan = (answer.hasMore && answer.mentions.at(-1)?.sequence) || null;
            if (!olderThan) break;
          }
          setLoaded({ target, mentions, olderThan });
          setFailed(false);
        } catch {
          if (!current()) return;
          setFailed(true);
        }
      } while (mine.again);
      reading.current = null;
    };
    mine.done = read();
    return mine.done;
  }, [target, deviceId, groupId, locale]);

  /** Reads further back, and keeps doing so until `readLess`. */
  const readOlder = useCallback(() => {
    pages.current += UNREAD_PAGES;
    return reload();
  }, [reload]);
  const readLess = useCallback(() => {
    pages.current = UNREAD_PAGES;
  }, []);

  useEffect(() => {
    reading.current = null;
    sent.current = new Set();
    waiting.current = [];
    pages.current = UNREAD_PAGES;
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
        const marked = () => {
          // Nothing left of what was read, but there are older ones.
          if (targetRef.current === target && leftRef.current.onlyOlder) void reload();
        };
        markBotGroupMentionsRead(deviceId, groupId, locale, ids).then(marked, () => {
          if (targetRef.current !== target) return;
          // Sent once: the next reading tells which of them the computer did mark.
          setRead((present) => new Set([...present].filter((id) => !ids.includes(id))));
          void reload();
        });
      }, 50);
    },
    [target, deviceId, groupId, locale, reload],
  );

  const own = loaded?.target === target ? loaded : null;
  const unread = useMemo(
    () => own?.mentions.filter((mention) => !read.has(mention.messageId)) ?? null,
    [own, read],
  );
  const olderThan = own?.olderThan ?? null;
  leftRef.current.onlyOlder = unread?.length === 0 && olderThan !== null;
  return { unread, olderThan, failed, reload, readOlder, readLess, markRead };
}

/**
 * Calls back once enough of a row stayed in view: 60% of the row, or of the view where the row is
 * taller. The observer only speaks up at its thresholds, so that share is one of them.
 */
function watchReading(root: HTMLElement, row: Element, onRead: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: IntersectionObserver | undefined;
  const observe = () => {
    observer?.disconnect();
    const height = row.getBoundingClientRect().height;
    const tallest = root.clientHeight;
    const share =
      GROUP_MENTION_VISIBLE_FRACTION * (height > tallest && tallest > 0 ? tallest / height : 1);
    observer = new IntersectionObserver(
      (entries) => {
        // The browser rounds thresholds.
        if (entries.at(-1)!.intersectionRatio < share - 1e-6) {
          clearTimeout(timer);
          timer = undefined;
        } else timer ??= setTimeout(onRead, GROUP_MENTION_READ_MS);
      },
      { root, threshold: [0, share] },
    );
    observer.observe(row);
  };
  observe();
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(observe);
  sizes?.observe(row);
  sizes?.observe(root);
  return () => {
    sizes?.disconnect();
    observer?.disconnect();
    clearTimeout(timer);
  };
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
    const stops = unreadIds.split('\n').flatMap((messageId) => {
      const row = findRow(root, messageId);
      return row ? [watchReading(root, row, () => markRead(messageId))] : [];
    });
    return () => stops.forEach((stop) => stop());
  }, [scrollRef, findRow, unreadIds, rows, active, markRead]);
}
