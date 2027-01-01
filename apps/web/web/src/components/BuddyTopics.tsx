import { useContext } from 'react';
import { ChevronRight, CornerUpLeft, MessagesSquare } from 'lucide-react';
import { useI18n } from '../i18n';
import { BuddyTopicsContext } from './buddyTopicsContext';
import { MessageRelativeTime } from './MessageActionBar';
import { NaraLink } from './NaraLink';
import { Spinner } from './Spinner';
import type { BuddyTopics } from './thread/useBuddyTopics';

/** Leads from a message to the topic about it. */
export function BuddyTopicLine({
  clientId,
  itemKey,
}: {
  clientId: string | undefined;
  itemKey: string;
}) {
  const { t, tp } = useI18n();
  const topics = useContext(BuddyTopicsContext);
  if (!clientId || !topics?.rowKeys.has(itemKey)) return null;
  if (topics.startingId === clientId) {
    return (
      <span className="nara-buddy-topic-line" role="status" aria-label={t('botGroup.thread.loading')}>
        <Spinner size={13} />
      </span>
    );
  }
  const topic = topics.byMessage.get(clientId);
  if (!topic) return null;
  return (
    <NaraLink href={topics.hrefOf(topic.sessionId)} className="nara-buddy-topic-line">
      <MessagesSquare size={13} aria-hidden="true" />
      <span className="nara-buddy-topic-count">
        {topic.replyCount > 0
          ? tp(topic.replyCount, 'botGroup.thread.replyOne', 'botGroup.thread.replies')
          : t('buddyTopic.open')}
      </span>
      {topic.lastReplyAt !== null && (
        <MessageRelativeTime createdAtMs={topic.lastReplyAt} leading={false} />
      )}
      <ChevronRight size={12} aria-hidden="true" />
    </NaraLink>
  );
}

/** Above a topic: the message it is about, which leads back to the chat. */
export function BuddyTopicRoot({ root }: { root: NonNullable<BuddyTopics['root']> }) {
  const { t } = useI18n();
  const { message, buddyName } = root;
  return (
    <NaraLink href={root.href} className="nara-buddy-topic-root" title={t('buddyTopic.root')}>
      <CornerUpLeft size={13} aria-hidden="true" />
      {!message ? (
        <span>{t(message === null ? 'buddyTopic.rootUnavailable' : 'buddyTopic.root')}</span>
      ) : (
        <>
          <strong>{message.own ? t('systemCard.voiceCall.you') : buddyName}</strong>
          <span>{message.text || '…'}</span>
        </>
      )}
    </NaraLink>
  );
}
