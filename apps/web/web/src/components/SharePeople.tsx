import { useState } from 'react';
import { ChevronRight, CirclePause, CirclePlay, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ShareChange, ShareMember, ShareRequest } from '../providerShare';
import { Spinner } from './Spinner';

interface ChangeProps {
  provider: string;
  /** The id of what is being changed; only one thing changes at a time. */
  changing: string | null;
  onChange: (change: ShareChange) => void;
}

/** Someone who opened a link and waits. The code tells whether it is the person the link was sent to. */
export function ShareRequestRow({
  request,
  device,
  provider,
  changing,
  onChange,
}: ChangeProps & { request: ShareRequest; device: string }) {
  const { t } = useI18n();
  const [decision, setDecision] = useState<'approve' | 'reject' | null>(null);
  const { requestId } = request;
  const name = request.name ?? '?';
  const busy = changing === requestId ? decision : null;
  const decide = (action: 'approve' | 'reject') => {
    setDecision(action);
    onChange({ action, requestId });
  };
  return (
    <div className="nara-share-request" role="group" aria-label={name}>
      <p className="nara-share-title">{t('providerShare.requestTitle', { name, provider })}</p>
      <p>{t('providerShare.approveBody', { name, provider, device })}</p>
      <p>
        {t('providerShare.pairingCode')} <strong className="nara-share-code">{request.code}</strong>
      </p>
      <p>
        {t('providerShare.pairingHint')} {t('providerShare.unknownPerson')}
      </p>
      <div className="nara-share-actions">
        <button
          type="button"
          className="nara-btn-secondary"
          disabled={changing !== null}
          onClick={() => decide('reject')}
        >
          {busy === 'reject' && <Spinner size={12} />}
          {t('providerShare.reject')}
        </button>
        <button
          type="button"
          className="nara-btn-primary"
          disabled={changing !== null || request.name === null}
          onClick={() => decide('approve')}
        >
          {busy === 'approve' && <Spinner size={12} />}
          {t('providerShare.approve')}
        </button>
      </div>
    </div>
  );
}

function ShareMemberRow({ member, provider, changing, onChange }: ChangeProps & { member: ShareMember }) {
  const { t, tp } = useI18n();
  const [removing, setRemoving] = useState(false);
  const { name, memberId, paused, running } = member;
  const busy = changing === memberId;
  const status = [
    member.waiting && t('providerShare.memberWaiting'),
    paused && t('providerShare.memberPaused'),
    !member.waiting &&
      !paused &&
      (running > 0
        ? tp(running, 'providerShare.memberRunningOne', 'providerShare.memberRunning')
        : t('providerShare.memberActive')),
  ].filter(Boolean);
  const toggleLabel = t(paused ? 'providerShare.resume' : 'providerShare.pause');

  if (removing) {
    return (
      <div className="nara-share-request" role="group" aria-label={name}>
        <p className="nara-share-title">{t('providerShare.removeTitle', { name })}</p>
        <p>{t('providerShare.removeBody', { name, provider })}</p>
        <div className="nara-share-actions">
          <button
            type="button"
            className="nara-btn-secondary"
            autoFocus
            disabled={busy}
            onClick={() => setRemoving(false)}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="nara-btn-danger"
            disabled={changing !== null}
            onClick={() => {
              setRemoving(false);
              onChange({ action: 'set-member', memberId, status: 'remove' });
            }}
          >
            {t('providerShare.remove')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="nara-share-line" role="group" aria-label={name}>
      <p>
        <span className="nara-share-person">{name}</span> {status.join(' · ')}
      </p>
      {busy ? (
        <span className="nara-share-busy">
          <Spinner size={13} />
        </span>
      ) : (
        <>
          <button
            type="button"
            className="nara-icon-btn"
            title={toggleLabel}
            aria-label={toggleLabel}
            disabled={changing !== null}
            onClick={() => onChange({ action: 'set-member', memberId, status: paused ? 'resume' : 'pause' })}
          >
            {paused ? <CirclePlay size={15} /> : <CirclePause size={15} />}
          </button>
          <button
            type="button"
            className="nara-icon-btn"
            title={t('providerShare.remove')}
            aria-label={t('providerShare.remove')}
            disabled={changing !== null}
            onClick={() => setRemoving(true)}
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  );
}

export function ShareMembers({ members, ...rest }: ChangeProps & { members: readonly ShareMember[] }) {
  const { tp } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        type="button"
        className="nara-share-people"
        aria-expanded={expanded}
        onClick={() => setExpanded((shown) => !shown)}
      >
        <span>{tp(members.length, 'providerShare.peopleOne', 'providerShare.people')}</span>
        <ChevronRight size={13} aria-hidden="true" />
      </button>
      {expanded && members.map((member) => <ShareMemberRow key={member.memberId} member={member} {...rest} />)}
    </>
  );
}
