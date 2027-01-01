import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import type { BotDirectMessageThreadView } from '@cindy/maker-shared/botDirectMessage';
import { formatBotMessageGroupTime } from '@cindy/maker-shared/botTimeline';
import { forwardedRequestDisplayText } from '@cindy/maker-shared/message-source';
import { api } from '../api';
import { useExecutorPresence } from '../executorPresence';
import { useI18n } from '../i18n';
import { findBuddyMember } from '../net/buddyDirect';
import type { BuddyProfile, RunnerDevice } from '../types';
import { AssistantBody } from './AssistantBody';
import { BotIdentityAvatar } from './BuddyAvatar';
import { OverlayPanelModal } from './OverlayPanelModal';

const REFRESH_MS = 15_000;

/** What two buddies of one computer wrote each other. Read only; the caller keys it by address. */
export function BuddyDirectModal({
  deviceId,
  botId,
  directId,
  buddies,
  runners,
  onClose,
}: {
  deviceId: string;
  botId: string;
  directId: string;
  buddies: readonly BuddyProfile[];
  runners: readonly RunnerDevice[];
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const runner = runners.find((entry) => entry.deviceId === deviceId);
  const presence = useExecutorPresence()(
    deviceId,
    Boolean(runner?.online && runner.remoteControlEnabled),
  );
  const online = presence === 'online';
  // Images, files and links in the messages are on that computer.
  const mediaContext = useMemo(
    () => ({ executorId: deviceId, executorOnline: online }),
    [deviceId, online],
  );
  const [thread, setThread] = useState<BotDirectMessageThreadView | null | undefined>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Newer computers no longer start such conversations; on an older one it may still be going on.
  const goingOnRef = useRef(false);
  goingOnRef.current = thread?.status === 'active';

  useEffect(() => {
    if (!online) return undefined;
    let current = true;
    let timer = 0;
    const read = async () => {
      if (!goingOnRef.current) setFailed(false);
      try {
        const next = await api.readBuddyDirectThread(deviceId, directId, botId);
        if (!current) return;
        setThread(next);
        setFailed(false);
        if (next?.status !== 'active') return;
      } catch {
        if (!current) return;
        setFailed(true);
        if (!goingOnRef.current) return;
      }
      timer = window.setTimeout(() => void read(), REFRESH_MS);
    };
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [online, deviceId, directId, botId, attempt]);

  const identity = (id: string, recordedName: string) => {
    const buddy = findBuddyMember(buddies, deviceId, id);
    return {
      name: buddy?.name.trim() || recordedName || id,
      avatar: buddy?.avatar,
      avatarColor: buddy?.avatarColor,
      executorId: buddy?.executorId ?? deviceId,
      executorOnline: buddy?.executorOnline ?? online,
    };
  };
  const pair = thread
    ? [
        { id: thread.botAId, name: thread.botAName },
        { id: thread.botBId, name: thread.botBName },
      ]
    : [];
  if (pair[1]?.id === botId) pair.reverse();
  const title =
    pair.map((side) => identity(side.id, side.name).name).join(' ⇄ ') || t('buddyDirect.title');

  const offlineText = t('sessionImport.offline', { device: runner?.name || deviceId });
  const notice = (text: string, retry?: () => void) => (
    <div className="nara-buddy-settings-state">
      <AlertCircle size={18} aria-hidden="true" />
      <div className="nara-buddy-settings-state-title">{text}</div>
      {retry && (
        <button type="button" className="nara-btn-secondary nara-buddy-settings-btn" onClick={retry}>
          {t('buddy.settings.retry')}
        </button>
      )}
    </div>
  );

  return (
    <OverlayPanelModal
      title={title}
      navAriaLabel={title}
      items={[]}
      activeId=""
      activeTitle={title}
      closeLabel={t('overlay.close')}
      testId="nara-buddy-direct"
      onSelect={() => {}}
      onClose={onClose}
    >
      {thread ? (
        <div className="nara-buddy-direct">
          {thread.messages.map((message) => {
            const sender = identity(message.senderBotId, message.senderBotName);
            const at = new Date(message.createdAt);
            return (
              <article key={message.id} className="nara-bg-msg is-other">
                <div className="nara-bg-avatar-gutter">
                  <BotIdentityAvatar identity={sender} size={28} />
                </div>
                <div className="nara-bg-other-col">
                  <div className="nara-bg-author-head">
                    <span className="nara-buddy-direct-author">{sender.name}</span>
                    <time className="nara-bg-msg-time" dateTime={at.toISOString()} title={at.toLocaleString(locale)}>
                      {formatBotMessageGroupTime(message.createdAt, locale)}
                    </time>
                  </div>
                  <div className="nara-bg-bot-text">
                    <AssistantBody
                      text={forwardedRequestDisplayText(message.content)}
                      streaming={false}
                      messageKey={`direct:${deviceId}:${directId}:${message.id}`}
                      mediaContext={mediaContext}
                    />
                  </div>
                </div>
              </article>
            );
          })}
          {thread.messages.length === 0 && (
            <p className="nara-buddy-direct-note">{t('buddyDirect.empty')}</p>
          )}
          {thread.status === 'active' && (presence === 'offline' || failed) && (
            <p className="nara-buddy-direct-note is-problem" role="status">
              <AlertCircle size={13} aria-hidden="true" />
              {presence === 'offline' ? offlineText : t('buddyDirect.loadFailed')}
            </p>
          )}
          {thread.closeReason === 'message-limit' && (
            <p className="nara-buddy-direct-note">{t('buddyDirect.limit')}</p>
          )}
        </div>
      ) : thread === null ? (
        notice(t('buddyDirect.unavailable'))
      ) : presence === 'offline' ? (
        notice(offlineText)
      ) : failed ? (
        notice(t('buddyDirect.loadFailed'), () => setAttempt((n) => n + 1))
      ) : (
        <div className="nara-buddy-settings-state" role="status" aria-label={t('botGroup.thread.loading')}>
          <span className="nara-working-light" aria-hidden="true" />
        </div>
      )}
    </OverlayPanelModal>
  );
}
