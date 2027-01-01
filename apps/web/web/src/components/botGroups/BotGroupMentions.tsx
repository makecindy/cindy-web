import { useCallback, useEffect, useRef, useState } from 'react';
import { AtSign, ChevronLeft } from 'lucide-react';
import type { ChatMaskMention, ChatMaskOriginal } from '@cindy/maker-shared/botGroupChat';
import { formatBotGroupMentionPreview } from '@cindy/maker-shared/botGroupMentions';
import { useI18n } from '../../i18n';
import { readBotGroupMentionOriginal, readBotGroupMentions } from '../../net/botGroups';
import { useDismissableLayer } from '../useDismissableLayer';

function MentionRows({
  mentions,
  canOpen,
  onOpen,
}: {
  mentions: readonly ChatMaskMention[];
  canOpen: (mention: ChatMaskMention) => boolean;
  onOpen: (mention: ChatMaskMention) => void;
}) {
  const { t } = useI18n();
  return mentions.map((mention) => (
    <div key={mention.messageId} className="nara-bg-mention">
      <button type="button" disabled={!canOpen(mention)} onClick={() => onOpen(mention)}>
        <strong>{mention.authorName}</strong>
        <span>{formatBotGroupMentionPreview(mention.text)}</span>
      </button>
      {mention.reply && (
        <details>
          <summary>{t('botGroup.mentions.answered')}</summary>
          <p>
            {mention.reply.companion.name}: {formatBotGroupMentionPreview(mention.reply.text)}
          </p>
        </details>
      )}
    </div>
  ));
}

export function BotGroupMentions({
  deviceId,
  groupId,
  unread,
  failed,
  supportsHistory,
  isMobile,
  isOnPage,
  onReload,
  onLocate,
  onRead,
}: {
  deviceId: string;
  groupId: string;
  /** Null until the first answer. */
  unread: readonly ChatMaskMention[] | null;
  failed: boolean;
  supportsHistory: boolean;
  isMobile: boolean;
  isOnPage: (messageId: string) => boolean;
  onReload: () => void;
  onLocate: (messageId: string) => void;
  onRead: (messageId: string) => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [history, setHistory] = useState<{ mentions: ChatMaskMention[]; before?: string } | null>(
    null,
  );
  const [status, setStatus] = useState<'loading' | 'failed' | 'unavailable' | null>(null);
  const [original, setOriginal] = useState<ChatMaskOriginal | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const turn = useRef(0);

  const close = useCallback(() => {
    turn.current += 1;
    setOpen(false);
    setAll(false);
    setHistory(null);
    setOriginal(null);
    setStatus(null);
  }, []);
  useDismissableLayer({ enabled: open, refs: [triggerRef, popoverRef], onDismiss: close });
  useEffect(() => () => void (turn.current += 1), []);

  const load = async <T,>(read: Promise<T>, failure: 'failed' | 'unavailable', show: (value: T) => void) => {
    const mine = ++turn.current;
    setStatus('loading');
    try {
      const value = await read;
      if (turn.current !== mine) return;
      setStatus(null);
      show(value);
    } catch {
      if (turn.current === mine) setStatus(failure);
    }
  };
  const loadHistory = (before?: string) =>
    load(
      readBotGroupMentions(deviceId, groupId, locale, { history: true, before }),
      'failed',
      (page) =>
        setHistory((present) => ({
          mentions: [...(before ? (present?.mentions ?? []) : []), ...page.mentions],
          before: page.hasMore ? page.mentions.at(-1)?.sequence : undefined,
        })),
    );
  const show = (next: boolean) => {
    turn.current += 1;
    setStatus(null);
    setAll(next);
    if (next) void loadHistory();
  };

  const title = t('botGroup.mentions.title');
  const count = unread?.length ?? 0;
  const label = count > 0 ? `${title} (${count})` : title;
  const mentions = (all ? history?.mentions : unread) ?? [];
  const shown = status ?? (all || original ? null : failed ? 'failed' : unread ? null : 'loading');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${isMobile ? 'nara-mobile-icon-btn' : 'nara-icon-btn'} nara-bg-mentions-trigger ${open ? 'active' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          setOpen(true);
          onReload();
        }}
      >
        <AtSign size={isMobile ? 16 : 15} />
        {count > 0 && <span className="nara-bg-mentions-trigger-count">{count}</span>}
      </button>
      {open && (
        <div
          ref={popoverRef}
          className="nara-bg-members-popover nara-bg-mentions"
          role="dialog"
          aria-label={title}
        >
          <div className="nara-bg-members-popover-head">
            {original && (
              <button
                type="button"
                className="nara-icon-btn"
                aria-label={t('projects.back')}
                title={t('projects.back')}
                onClick={() => setOriginal(null)}
              >
                <ChevronLeft size={14} />
              </button>
            )}
            <span>{original?.authorName ?? title}</span>
            {supportsHistory && !original && (
              <div className="nara-seg">
                {[false, true].map((value) => (
                  <button
                    key={String(value)}
                    type="button"
                    className={`nara-seg-item ${all === value ? 'is-on' : ''}`}
                    aria-pressed={all === value}
                    onClick={() => show(value)}
                  >
                    {t(value ? 'plugins.market.filter.all' : 'botGroup.mentions.unread')}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="nara-bg-members-list">
            {original ? (
              <p className="nara-bg-mention-original">
                {original.deleted ? t('botGroup.timeline.deleted') : original.text}
              </p>
            ) : (
              <MentionRows
                mentions={mentions}
                canOpen={(mention) => supportsHistory || isOnPage(mention.messageId)}
                onOpen={(mention) => {
                  if (isOnPage(mention.messageId)) {
                    close();
                    onLocate(mention.messageId);
                    return;
                  }
                  void load(
                    readBotGroupMentionOriginal(deviceId, groupId, locale, mention.messageId),
                    'unavailable',
                    (message) => {
                      setOriginal(message);
                      if (!all) onRead(mention.messageId);
                    },
                  );
                }}
              />
            )}
            {shown === 'failed' ? (
              <button
                type="button"
                className="nara-bg-btn-quiet"
                onClick={() => (all ? void loadHistory(history?.before) : onReload())}
              >
                {t('botGroup.mentions.retry')}
              </button>
            ) : shown ? (
              <p role="status">
                {shown === 'loading' ? (
                  <span className="nara-working-light" aria-hidden="true" />
                ) : (
                  t('botGroup.mentions.unavailable')
                )}
              </p>
            ) : (
              !original &&
              mentions.length === 0 && (
                <p role="status">{t(all ? 'botGroup.preview.empty' : 'botGroup.mentions.empty')}</p>
              )
            )}
            {!original && all && history?.before && !shown && (
              <button
                type="button"
                className="nara-bg-btn-quiet"
                onClick={() => void loadHistory(history.before)}
              >
                {t('botGroup.mentions.older')}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
