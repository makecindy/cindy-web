import { useEffect, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, CheckCheck } from 'lucide-react';
import type {
  BotGroupMemberView,
  BotGroupMessageReader,
  BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';
import { chatGroupHumanDisplayName } from '@cindy/maker-shared/botGroupPresentation';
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
          const name =
            (member && chatGroupHumanDisplayName(member)) ||
            reader.name ||
            t('botGroup.readers.unknown');
          return (
            <li key={reader.actorId}>
              <BotIdentityAvatar
                identity={{
                  name,
                  avatar: member?.avatar,
                  avatarUrl: member?.avatarUrl,
                  avatarColor: member?.avatarColor,
                  executorId: member?.homeDeviceId || executorId,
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

/** Holds the names, so they are gone as soon as the list closes. */
function ReadersDialog({
  groupId,
  message,
  members,
  executorId,
  triggerRef,
  menuRef,
  style,
  onClose,
  onForbidden,
}: {
  groupId: string;
  message: BotGroupMessageView;
  members: readonly BotGroupMemberView[];
  executorId: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  onClose: () => void;
  onForbidden: () => void;
}) {
  const { t, locale } = useI18n();
  const [answer, setAnswer] = useState<BotGroupReaders | BotGroupReadersFailure | null>(null);
  const read = message.readByOthers === true;

  useEffect(() => {
    let current = true;
    void readBotGroupMessageReaders(executorId, groupId, message.id, locale).then((next) => {
      if (!current) return;
      if (next === 'forbidden') onForbidden();
      else setAnswer(next);
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executorId, groupId, message.id, locale, read]);

  // A hidden element takes no focus, so wait until the list has its place.
  const placed = style.visibility === 'visible';
  useLayoutEffect(() => {
    const dialog = menuRef.current;
    if (!placed || !dialog) return;
    dialog.focus({ preventScroll: true });
    return () => {
      if (dialog.contains(document.activeElement)) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
  }, [placed, menuRef, triggerRef]);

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
  return createPortal(
    <div
      ref={menuRef}
      role="dialog"
      tabIndex={-1}
      aria-label={t('botGroup.readers.view')}
      className="nara-ctx-menu nara-bg-readers"
      style={style}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        event.preventDefault();
        onClose();
      }}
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
  const { t } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const [forbidden, setForbidden] = useState(false);
  const read = message.readByOthers === true;
  const canAsk = Boolean(executorId) && !forbidden;

  useEffect(() => {
    if (!canAsk) setMenuOpen(false);
  }, [canAsk, setMenuOpen]);

  const icon = read ? <CheckCheck size={14} /> : <Check size={14} />;
  const state = t(read ? 'botGroup.readers.read' : 'botGroup.readers.sent');
  if (!executorId || forbidden) {
    return (
      <span className="nara-bg-receipt" role="img" aria-label={state} title={state}>
        {icon}
      </span>
    );
  }
  const label = `${state} · ${t('botGroup.readers.view')}`;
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
        onClick={() => setMenuOpen(!menuOpen)}
      >
        {icon}
      </button>
      {menuOpen && (
        <ReadersDialog
          groupId={groupId}
          message={message}
          members={members}
          executorId={executorId}
          triggerRef={triggerRef}
          menuRef={menuRef}
          style={menuStyle}
          onClose={() => setMenuOpen(false)}
          onForbidden={() => setForbidden(true)}
        />
      )}
    </>
  );
}
