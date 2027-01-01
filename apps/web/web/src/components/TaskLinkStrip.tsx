import { MessageSquare, TextQuote, Unlink } from 'lucide-react';
import { useI18n } from '../i18n';
import type { TaskLinkItem } from '../useTaskLinks';
import { Spinner } from './Spinner';

function TaskLinkIcon({ item }: { item: TaskLinkItem }) {
  if (item.state === 'checking') return <Spinner size={14} />;
  if (item.state !== 'ready') return <Unlink size={14} />;
  return item.messageClientId ? <TextQuote size={14} /> : <MessageSquare size={14} />;
}

/** Names the tasks linked in the composer, and says what of each goes along with the message. */
export function TaskLinkStrip({ items }: { items: readonly TaskLinkItem[] }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <div className="nara-attach-tray" role="list" aria-label={t('taskLinks.label')}>
      {items.map((item) => {
        const title = item.title ?? (item.state === 'ready' ? t('thread.untitled') : item.sessionId);
        const detail =
          item.state === 'ready' && item.messageClientId
            ? t('taskLinks.message')
            : t(`taskLinks.${item.state}`);
        return (
          <div
            key={item.key}
            className="nara-attach-chip is-task-link"
            role="listitem"
            title={`${title} · ${detail}`}
          >
            <span className="nara-attach-chip-icon" aria-hidden="true">
              <TaskLinkIcon item={item} />
            </span>
            <span className="nara-attach-chip-meta">
              <span className="nara-attach-chip-name">{title}</span>
              <span className="nara-attach-chip-sub">{detail}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
