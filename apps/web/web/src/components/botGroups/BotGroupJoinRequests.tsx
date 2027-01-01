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
  /** In a row. */
  const [failures, setFailures] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const failed = failures > 0;

  const wantedRef = useRef<{ list: typeof list; version: number } | null>(null);
  const staleRef = useRef(false);
  const readingRef = useRef(false);

  useEffect(
    () => () => {
      wantedRef.current = null;
    },
    [],
  );

  useEffect(() => {
    wantedRef.current = { list, version };
    staleRef.current = true;
    // A busy group changes faster than a long list can be read: one read at a time, then one more.
    const read = async () => {
      if (readingRef.current) return;
      readingRef.current = true;
      while (staleRef.current && wantedRef.current) {
        staleRef.current = false;
        const wanted = wantedRef.current;
        const requests = await wanted.list().catch(() => null);
        if (wantedRef.current?.list !== wanted.list) continue;
        setFailures((count) => (requests ? 0 : count + 1));
        if (requests) setLoaded({ requests, version: wanted.version });
      }
      readingRef.current = false;
    };
    void read();
  }, [group, list, version, attempt]);

  useEffect(() => {
    if (failures === 0) return;
    const delay = Math.min(30_000, 3_000 * 2 ** Math.min(failures - 1, 4));
    const retry = setTimeout(() => setAttempt((count) => count + 1), delay);
    return () => clearTimeout(retry);
  }, [failures]);

  const requests = loaded?.requests ?? [];
  // A request must not be answered twice, so its buttons wait for the list to be read again.
  const waiting = locked || loaded?.version !== version;

  if (requests.length === 0) {
    return (
      <div className="nara-buddy-settings-state">
        {failed ? (
          <span>{t('botGroup.error.loadFailed')}</span>
        ) : loaded ? (
          <span>{t('botGroup.requests.empty')}</span>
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
