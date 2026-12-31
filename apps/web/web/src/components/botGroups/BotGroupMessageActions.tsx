import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Lock, LockOpen, PencilLine, Reply } from 'lucide-react';
import {
  botGroupSelectionQuoteDisplayText,
  stripBotGroupAttachmentLinks,
  type BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import { copyTextToClipboard } from '../../threadContextMenuModel';
import { assistantPlainText } from '../assistantText';
import { HeaderMoreMenu, type HeaderMenuItem } from '../thread/HeaderMoreMenu';

const COPIED_MS = 1_800;

export function botGroupMessageCopyText(message: BotGroupMessageView): string {
  if (message.deleted || message.kind !== 'message') return '';
  const source = message.threadShare ?? message;
  if (message.threadShare && message.threadShare.status !== 'available') return '';
  return stripBotGroupAttachmentLinks(
    source.authorKind === 'user'
      ? botGroupSelectionQuoteDisplayText(source.content)
      : assistantPlainText(source.content),
  ).trim();
}

export function BotGroupMessageActions({
  message,
  className = '',
  inert,
  onQuote,
  onCopyFailed,
  onLock,
  onRename,
}: {
  message: BotGroupMessageView;
  className?: string;
  inert?: boolean;
  onQuote?: () => void;
  onCopyFailed: () => void;
  onLock?: (locked: boolean) => void;
  onRename?: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyText = botGroupMessageCopyText(message);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = async () => {
    if (!(await copyTextToClipboard(copyText))) {
      onCopyFailed();
      return;
    }
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const topicItems: HeaderMenuItem[] = [];
  if (onRename) {
    topicItems.push({
      id: 'rename',
      icon: <PencilLine size={14} />,
      label: t('botGroup.topic.rename'),
      onSelect: onRename,
    });
  }
  if (onLock) {
    topicItems.push({
      id: 'lock',
      icon: message.locked ? <LockOpen size={14} /> : <Lock size={14} />,
      label: t(message.locked ? 'botGroup.topic.unlock' : 'botGroup.topic.lock'),
      onSelect: () => onLock(!message.locked),
    });
  }
  if (!onQuote && !copyText && topicItems.length === 0) return null;

  return (
    <div className={`nara-bg-msg-actions ${className}`} inert={inert}>
      {onQuote && (
        <button
          type="button"
          className="nara-icon-btn nara-bg-msg-action-btn"
          onClick={onQuote}
          title={t('botGroup.quote.action')}
          aria-label={t('botGroup.quote.action')}
        >
          <Reply size={13} />
        </button>
      )}
      {copyText && (
        <button
          type="button"
          className="nara-icon-btn nara-bg-msg-action-btn"
          onClick={() => void copy()}
          title={t(copied ? 'messageActionBar.copied' : 'messageActionBar.copy')}
          aria-label={t(copied ? 'messageActionBar.copied' : 'messageActionBar.copy')}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      )}
      {topicItems.length > 0 && (
        <HeaderMoreMenu
          items={topicItems}
          label={t('botGroup.topic.actions')}
          className="nara-bg-msg-action-btn"
        />
      )}
    </div>
  );
}
