import { useEffect, useRef, useState } from 'react';
import { Ban, Check, X } from 'lucide-react';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import type { BotGroupJoinRequest } from '../../net/botGroups';
import { BotIdentityAvatar } from '../BuddyAvatar';
import { Card, type BotGroupSettingsStep } from './BotGroupSettingRows';

export function BotGroupJoinRequests({
  group,
  list,
  version,
  locked,
  step,
}: {
  list: () => Promise<BotGroupJoinRequest[]>;
  /** Read anew with every change of the group, which may be one of its requests. */
  group: BotGroupRemoteChatData;
  /** Changes with every answer given here. */
  version: number;
  locked: boolean;
  step: BotGroupSettingsStep;
}) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<{ requests: BotGroupJoinRequest[]; version: number }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const failuresRef = useRef(0);

  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    list().then(
      (requests) => {
        if (!live) return;
        setLoaded({ requests, version });
        setFailed(false);
        failuresRef.current = 0;
      },
      () => {
        if (!live) return;
        setFailed(true);
        const delay = Math.min(30_000, 3_000 * 2 ** Math.min(failuresRef.current, 4));
        failuresRef.current += 1;
        retry = setTimeout(() => setAttempt((count) => count + 1), delay);
      },
    );
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [group, list, version, attempt]);

  const requests = loaded?.requests ?? [];
  // A request must not be answered twice, so its buttons wait for the list to be read again.
  const waiting = locked || loaded?.version !== version;

  if (requests.length === 0) {
    return (
      <div className="nara-buddy-settings-state">
        {loaded ? (
          <span>{t('botGroup.requests.empty')}</span>
        ) : failed ? (
          <span>{t('botGroup.error.loadFailed')}</span>
        ) : (
          <span className="nara-working-light" aria-hidden="true" />
        )}
      </div>
    );
  }

  return (
    <Card>
      {failed && (
        <p className="nara-bg-settings-empty" role="alert">
          {t('botGroup.error.loadFailed')}
        </p>
      )}
      <div className="nara-bg-members-page">
        {requests.map((request) => {
          const name = request.displayName;
          const details = [
            request.orgName,
            request.department,
            request.sourceKind === 'public_address'
              ? t('botGroup.requests.publicLink')
              : request.inviterName &&
                t('botGroup.requests.invitedBy', { name: request.inviterName }),
          ].filter(Boolean);
          const decide = (decision: 'approve' | 'reject') =>
            step({ kind: 'decide', requestId: request.id, decision });
          return (
            <div key={request.id} className="nara-bg-member-row nara-bg-request-row">
              <BotIdentityAvatar
                identity={{ name, avatarUrl: request.avatarUrl, avatarColor: 'violet' }}
                size={30}
              />
              <span className="nara-bg-request-text">
                <span className="nara-bg-request-name">{name}</span>
                {details.length > 0 && (
                  <span className="nara-bg-request-details">{details.join(' · ')}</span>
                )}
                {request.note && <span className="nara-bg-request-note">{request.note}</span>}
              </span>
              <span className="nara-bg-request-actions" role="group" aria-label={name}>
                <button
                  type="button"
                  className="nara-icon-btn"
                  title={t('botGroup.requests.ban')}
                  aria-label={t('botGroup.requests.ban')}
                  disabled={waiting}
                  onClick={() =>
                    step(
                      { kind: 'decide', requestId: request.id, decision: 'reject_and_ban' },
                      {
                        title: t('botGroup.requests.banTitle', { name }),
                        body: t('botGroup.requests.banBody', { name }),
                        confirmText: t('botGroup.requests.ban'),
                      },
                    )
                  }
                >
                  <Ban size={15} />
                </button>
                <button
                  type="button"
                  className="nara-icon-btn"
                  title={t('botGroup.requests.reject')}
                  aria-label={t('botGroup.requests.reject')}
                  disabled={waiting}
                  onClick={() => decide('reject')}
                >
                  <X size={16} />
                </button>
                <button
                  type="button"
                  className="nara-icon-btn nara-bg-request-approve"
                  title={t('botGroup.requests.approve')}
                  aria-label={t('botGroup.requests.approve')}
                  disabled={waiting}
                  onClick={() => decide('approve')}
                >
                  <Check size={16} />
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
