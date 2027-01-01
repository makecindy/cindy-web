import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { compareDmTopics } from '@cindy/maker-shared';
import { MessagesSquare, PencilLine, Pin, PinOff } from 'lucide-react';
import { useI18n } from '../../i18n';
import { isImeComposing } from '../../ime';
import type { BuddyTopic, BuddyTopicTask } from '../../net/buddyTopics';
import { ActionModal } from '../ActionModal';
import { MessageRelativeTime } from '../MessageActionBar';
import { NaraLink } from '../NaraLink';
import { Spinner } from '../Spinner';
import { useAnchoredMenu } from '../useAnchoredMenu';
import { handleMenuKeys } from './HeaderMoreMenu';
import { topicOrder, type BuddyTopics } from './useBuddyTopics';
import { useBuddyTopicTasks } from './useBuddyTopicTasks';

const TOPIC_TITLE_MAX = 128;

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
  const { taskOf, change } = useBuddyTopicTasks(executorId, topics.list, menuOpen);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const pinOf = (topic: BuddyTopic) => taskOf(topic.sessionId)?.pinnedAt;
  const list = menuOpen
    ? [...topics.list].sort((a, b) =>
        compareDmTopics(topicOrder(a, pinOf(a)), topicOrder(b, pinOf(b))),
      )
    : [];
  const newReplies = (count: number) =>
    tp(count, 'botGroup.thread.newReplyOne', 'botGroup.thread.newReplies');
  const unread = topics.list.reduce((sum, topic) => sum + topic.unreadCount, 0);
  const label = [t('buddyTopic.list'), unread > 0 && newReplies(unread)].filter(Boolean).join(', ');
  const close = () => {
    setMenuOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  const pinningRef = useRef(new Set<string>());
  const togglePin = async (sessionId: string, pinned: boolean) => {
    if (pinningRef.current.has(sessionId)) return;
    pinningRef.current.add(sessionId);
    const saved = await change(sessionId, { pinnedAt: pinned ? new Date().toISOString() : null });
    pinningRef.current.delete(sessionId);
    if (!saved) topics.onToast?.(t('threadMenu.toast.pinFailed'), 'error');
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
        onClick={() => setMenuOpen((value) => !value)}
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
                task={taskOf(topic.sessionId)}
                href={topics.hrefOf(topic.sessionId)}
                unreadLabel={topic.unreadCount > 0 ? newReplies(topic.unreadCount) : undefined}
                disabled={!topics.online}
                onOpen={() => setMenuOpen(false)}
                onPin={(pinned) => void togglePin(topic.sessionId, pinned)}
                onRename={() => {
                  close();
                  setRenamingId(topic.sessionId);
                }}
              />
            ))}
          </div>,
          document.body,
        )}
      {renamingId !== null && (
        <RenameTopicDialog
          title={taskOf(renamingId)?.title ?? ''}
          online={topics.online}
          onRename={(title) => change(renamingId, { title })}
          onClose={() => setRenamingId(null)}
        />
      )}
    </>
  );
}

function TopicRow({
  topic,
  task,
  href,
  unreadLabel,
  disabled,
  onOpen,
  onPin,
  onRename,
}: {
  topic: BuddyTopic;
  task: BuddyTopicTask | undefined;
  href: string;
  unreadLabel: string | undefined;
  disabled: boolean;
  onOpen: () => void;
  onPin: (pinned: boolean) => void;
  onRename: () => void;
}) {
  const { t } = useI18n();
  const title = task?.title || t('buddyTopic.title');
  const pinned = Boolean(task?.pinnedAt);
  const pinLabel = t(pinned ? 'threadMenu.unpin' : 'threadMenu.pin');
  const renameLabel = t('threadMenu.rename.action');
  return (
    <div role="none" className={`nara-buddy-topics-item${pinned ? ' is-pinned' : ''}`}>
      <NaraLink
        href={href}
        role="menuitem"
        tabIndex={-1}
        className="nara-ctx-item nara-buddy-topics-row"
        onClick={onOpen}
      >
        <span className="nara-buddy-topics-text">
          <strong>{title}</strong>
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
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="nara-icon-btn nara-buddy-topics-pin"
        disabled={disabled}
        title={pinLabel}
        aria-label={`${pinLabel}: ${title}`}
        onClick={() => onPin(!pinned)}
      >
        {pinned ? <PinOff size={13} /> : <Pin size={13} />}
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="nara-icon-btn"
        disabled={disabled}
        title={renameLabel}
        aria-label={`${renameLabel}: ${title}`}
        onClick={onRename}
      >
        <PencilLine size={13} />
      </button>
    </div>
  );
}

function RenameTopicDialog({
  title,
  online,
  onRename,
  onClose,
}: {
  title: string;
  online: boolean;
  onRename: (title: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(title);
  const [original] = useState(title);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const next = value.trim();
  const submit = async () => {
    if (!next || saving || !online) return;
    if (next === original) {
      onClose();
      return;
    }
    setSaving(true);
    setFailed(false);
    const saved = await onRename(next);
    setSaving(false);
    if (saved) onClose();
    else setFailed(true);
  };
  return createPortal(
    <ActionModal
      variant="confirm"
      title={t('threadMenu.rename.action')}
      titleId="nara-buddy-topic-rename-title"
      closeDisabled={saving}
      initialFocusRef={inputRef}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nara-btn-secondary" disabled={saving} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="nara-btn-primary"
            disabled={saving || !next || !online}
            aria-busy={saving}
            onClick={() => void submit()}
          >
            {saving && <Spinner size={12} />}
            {t('common.save')}
          </button>
        </>
      }
    >
      <input
        ref={inputRef}
        type="text"
        className="nara-input"
        value={value}
        maxLength={TOPIC_TITLE_MAX}
        readOnly={saving}
        aria-label={t('botGroup.topic.name')}
        placeholder={t('botGroup.topic.name')}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || isImeComposing(event)) return;
          event.preventDefault();
          void submit();
        }}
      />
      {failed && (
        <p className="nara-action-modal-err" role="alert">
          {t('botGroup.error.actionFailed')}
        </p>
      )}
    </ActionModal>,
    document.body,
  );
}
