import { useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessagesSquare } from 'lucide-react';
import { api } from '../../api';
import { useI18n } from '../../i18n';
import { KnownThreadLookupContext } from '../../messageLinks';
import type { BuddyTopic } from '../../net/buddyTopics';
import { makeThreadKey } from '../../threadKey';
import { MessageRelativeTime } from '../MessageActionBar';
import { NaraLink } from '../NaraLink';
import { useAnchoredMenu } from '../useAnchoredMenu';
import { handleMenuKeys } from './HeaderMoreMenu';
import type { BuddyTopics } from './useBuddyTopics';

interface BuddyTopicMenuProps {
  topics: BuddyTopics;
  executorId: string;
  compact?: boolean;
}

/** The topics of a buddy, from the header of its chat. */
export function BuddyTopicMenu(props: BuddyTopicMenuProps) {
  return props.topics.list.length > 0 ? <TopicMenu {...props} /> : null;
}

function TopicMenu({ topics, executorId, compact = false }: BuddyTopicMenuProps) {
  const { t, tp } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const { list } = topics;
  const knownThread = useContext(KnownThreadLookupContext);
  const [readTitles, setReadTitles] = useState<Readonly<Record<string, string>>>({});
  const titleOf = ({ sessionId }: BuddyTopic) =>
    knownThread(makeThreadKey(executorId, sessionId))?.title || readTitles[sessionId];
  const untitled = menuOpen
    ? list.find((topic) => titleOf(topic) === undefined)?.sessionId
    : undefined;
  // One after another, however many topics there are.
  useEffect(() => {
    if (!untitled) return undefined;
    let live = true;
    void api
      .getThreadSession(makeThreadKey(executorId, untitled))
      .then((found) => (found.status === 'found' ? String(found.session.title ?? '').trim() : ''))
      .catch(() => '')
      .then((title) => {
        if (live) setReadTitles((prev) => ({ ...prev, [untitled]: title }));
      });
    return () => {
      live = false;
    };
  }, [executorId, untitled]);
  const newReplies = (count: number) =>
    tp(count, 'botGroup.thread.newReplyOne', 'botGroup.thread.newReplies');
  const unread = list.reduce((sum, topic) => sum + topic.unreadCount, 0);
  const label = [t('buddyTopic.list'), unread > 0 && newReplies(unread)].filter(Boolean).join(', ');
  const close = () => {
    setMenuOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`nara-icon-btn nara-buddy-topics-btn${compact ? ' nara-mobile-icon-btn' : ''}${menuOpen ? ' active' : ''}`}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => {
          // Titles that could not be read are asked for again.
          setReadTitles((prev) => Object.fromEntries(Object.entries(prev).filter(([, title]) => title)));
          setMenuOpen((value) => !value);
        }}
      >
        <MessagesSquare size={compact ? 17 : 14} />
        {unread > 0 && (
          <span className="nara-bg-unread-pill is-mention" aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={t('buddyTopic.list')}
            className="nara-ctx-menu nara-buddy-topics-menu"
            style={menuStyle}
            onKeyDown={(event) => handleMenuKeys(event, close)}
          >
            {list.map((topic) => (
              <TopicRow
                key={topic.sessionId}
                topic={topic}
                title={titleOf(topic)}
                href={topics.hrefOf(topic.sessionId)}
                unreadLabel={topic.unreadCount > 0 ? newReplies(topic.unreadCount) : undefined}
                onOpen={() => setMenuOpen(false)}
              />
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

function TopicRow({
  topic,
  title,
  href,
  unreadLabel,
  onOpen,
}: {
  topic: BuddyTopic;
  title: string | undefined;
  href: string;
  unreadLabel: string | undefined;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  return (
    <NaraLink
      href={href}
      role="menuitem"
      tabIndex={-1}
      className="nara-ctx-item nara-buddy-topics-row"
      onClick={onOpen}
    >
      <span className="nara-buddy-topics-text">
        <strong>{title || t('buddyTopic.title')}</strong>
        {topic.preview && <span>{topic.preview}</span>}
      </span>
      <span className="nara-buddy-topics-side">
        {topic.lastMessageAt !== null && (
          <MessageRelativeTime createdAtMs={topic.lastMessageAt} leading={false} />
        )}
        {unreadLabel && (
          <span className="nara-bg-unread-pill is-mention" role="img" aria-label={unreadLabel}>
            {topic.unreadCount > 99 ? '99+' : topic.unreadCount}
          </span>
        )}
      </span>
    </NaraLink>
  );
}
