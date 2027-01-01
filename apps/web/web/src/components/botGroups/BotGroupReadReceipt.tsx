import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CheckCheck } from 'lucide-react';
import type {
  BotGroupMemberView,
  BotGroupMessageReader,
  BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import {
  readBotGroupMessageReaders,
  type BotGroupReaders,
  type BotGroupReadersFailure,
} from '../../net/botGroups';
import { BotIdentityAvatar } from '../BuddyAvatar';
import { useAnchoredMenu } from '../useAnchoredMenu';

function ReaderRows({
  title,
  readers,
  members,
  executorId,
}: {
  title: string;
  readers: readonly BotGroupMessageReader[];
  members: readonly BotGroupMemberView[];
  executorId: string;
}) {
  const { t } = useI18n();
  if (readers.length === 0) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul>
        {readers.map((reader) => {
          const member = members.find((item) => item.actorId === reader.actorId);
          const name = member?.name ?? reader.name ?? t('botGroup.readers.unknown');
          return (
            <li key={reader.actorId}>
              <BotIdentityAvatar
                identity={{
                  name,
                  avatar: member?.avatar,
                  avatarUrl: member?.avatarUrl,
                  avatarColor: member?.avatarColor,
                  executorId,
                  executorOnline: true,
                }}
                size={20}
              />
              <span>{reader.formerMember ? t('botGroup.readers.former', { name }) : name}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function BotGroupReadReceipt({
  groupId,
  message,
  members,
  executorId,
}: {
  groupId: string;
  message: BotGroupMessageView;
  members: readonly BotGroupMemberView[];
  /** The computer to ask who has read the message; null shows the mark alone. */
  executorId: string | null;
}) {
  const { t, locale } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const [answer, setAnswer] = useState<BotGroupReaders | BotGroupReadersFailure | null>(null);
  const read = message.readByOthers === true;

  useEffect(() => {
    if (!menuOpen || !executorId) return;
    let current = true;
    void readBotGroupMessageReaders(executorId, groupId, message.id, locale).then((next) => {
      if (current) setAnswer(next);
    });
    return () => {
      current = false;
    };
  }, [menuOpen, executorId, groupId, message.id, locale, read]);

  const icon = read ? <CheckCheck size={14} /> : <Check size={14} />;
  const state = t(read ? 'botGroup.readers.read' : 'botGroup.readers.sent');
  if (!executorId || answer === 'forbidden') {
    return (
      <span className="nara-bg-receipt" role="img" aria-label={state} title={state}>
        {icon}
      </span>
    );
  }
  const label = `${state} · ${t('botGroup.readers.view')}`;
  const rows = { members, executorId };
  const readers = typeof answer === 'object' ? answer : null;
  const relevant = readers?.relevant;
  const note = !answer
    ? 'botGroup.readers.loading'
    : !readers
      ? answer === 'too-large'
        ? 'botGroup.readers.tooLarge'
        : 'botGroup.readers.failed'
      : readers.listed
        ? readers.readers.length === 0 && 'botGroup.readers.none'
        : relevant
          ? 'botGroup.readers.relevantNote'
          : 'botGroup.readers.tooLarge';
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="nara-icon-btn nara-bg-msg-action-btn nara-bg-receipt"
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        onClick={() => {
          if (!menuOpen) setAnswer(null);
          setMenuOpen(!menuOpen);
        }}
      >
        {icon}
      </button>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label={t('botGroup.readers.view')}
            className="nara-ctx-menu nara-bg-readers"
            style={menuStyle}
          >
            {readers && !readers.listed && (
              <strong>
                {t('botGroup.readers.ofTotal', {
                  read: readers.readCount,
                  total: readers.eligibleCount,
                })}
              </strong>
            )}
            {note && (
              <p role="status">
                {!answer && <span className="nara-bg-live-dot" aria-hidden="true" />}
                {t(note)}
              </p>
            )}
            {readers && (
              <>
                <ReaderRows
                  title={t('botGroup.readers.read')}
                  readers={relevant?.readers ?? readers.readers}
                  {...rows}
                />
                <ReaderRows
                  title={t('botGroup.readers.unread')}
                  readers={relevant?.unread ?? []}
                  {...rows}
                />
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
