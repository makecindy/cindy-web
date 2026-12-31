import { isCloudDeviceId, type CompanionOversizedSkill } from '@cindy/device-link';
import { ArrowRightLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n, type MessageKey } from '../i18n';
import {
  loadBuddyHomeTargets,
  startBuddyMove,
  type BuddyBusyChoice,
  type BuddyHomeTarget,
  type BuddyHomeTargets,
  type BuddyMove,
} from '../net/buddyHome';

type Step =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'targets' }
  | { kind: 'confirm'; target: BuddyHomeTarget }
  | { kind: 'busy'; target: BuddyHomeTarget };

const NOTE_KEYS: Record<Exclude<BuddyHomeTargets['kind'], 'ready'>, MessageKey> = {
  'home-outdated': 'buddy.home.homeOutdated',
  'home-unreachable': 'buddy.home.homeUnreachable',
  'devices-failed': 'buddy.home.devicesFailed',
};

const MOVE_KEYS: Record<BuddyMove['phase'], MessageKey> = {
  moving: 'buddy.home.moving',
  waiting: 'buddy.home.waiting',
  unconfirmed: 'buddy.home.unconfirmed',
  arriving: 'buddy.home.preparing',
  late: 'buddy.home.notReady',
};

function failureKey(
  code: string,
  cloudTarget: boolean,
  skill: CompanionOversizedSkill | undefined,
): MessageKey {
  switch (code) {
    case 'BUSY':
      return 'buddy.home.err.busy';
    case 'HOME_CONFLICT':
      return 'buddy.home.err.conflict';
    case 'PAUSED':
      return 'buddy.home.resumeFirst';
    case 'OFFLINE':
      return 'buddy.home.err.offline';
    case 'NOT_ENABLED':
      return 'buddy.home.err.syncOff';
    case 'TARGET_UNAVAILABLE':
      return 'buddy.home.err.targetUnavailable';
    case 'TARGET_OUTDATED':
      return cloudTarget ? 'buddy.home.err.targetRefused' : 'buddy.home.err.targetOutdated';
    case 'SKILL_TARGET_OUTDATED':
      if (cloudTarget) {
        return skill ? 'buddy.home.err.skillRefusedNamed' : 'buddy.home.err.skillRefused';
      }
      return skill ? 'buddy.home.err.skillOutdatedNamed' : 'buddy.home.err.skillOutdated';
    default:
      return 'buddy.home.err.failed';
  }
}

export function BuddyMoveProgress({ move }: { move: BuddyMove }) {
  const { t } = useI18n();
  return (
    <div className="nara-buddy-home-progress" role="status">
      {move.phase !== 'late' && <span className="nara-working-light" aria-hidden="true" />}
      <span>{t(MOVE_KEYS[move.phase], { name: move.name, device: move.target.name })}</span>
    </div>
  );
}

export function BuddyHomeRow({
  move,
  homeDeviceId,
  homeName,
  botId,
  name,
  paused,
  disabled,
  deviceName,
  builtin,
  hasOtherCindy,
  isListedOn,
  onMoved,
  onToast,
}: {
  move: BuddyMove | null;
  homeDeviceId: string;
  homeName: string;
  botId: string;
  name: string;
  /** Has to be resumed before it can move. */
  paused: boolean;
  /** Unreachable, not active, or being restarted or deleted. */
  disabled: boolean;
  deviceName: (deviceId: string, reportedName: string) => string;
  builtin: boolean;
  /** The built-in Cindy cannot settle on a computer that already runs a different one. */
  hasOtherCindy: (deviceId: string) => boolean;
  /** Whether a computer lists this same buddy right now. */
  isListedOn: (deviceId: string) => boolean;
  onMoved: (targetDeviceId: string) => void;
  onToast: (message: string, kind?: 'info' | 'error') => void;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState<Step>({ kind: 'closed' });
  const [listed, setListed] = useState<BuddyHomeTargets | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(0);
  const mountedRef = useRef(true);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Each step replaces the button that was just pressed, so keep keyboard focus in the row.
  useEffect(() => {
    if (step.kind !== 'closed') panelRef.current?.focus({ preventScroll: true });
  }, [step.kind]);

  const nameOf = (target: BuddyHomeTarget) => deviceName(target.deviceId, target.name);

  const close = () => {
    loadRef.current += 1;
    setStep({ kind: 'closed' });
  };

  const open = () => {
    const run = ++loadRef.current;
    setError(null);
    setListed(null);
    setStep({ kind: 'loading' });
    void loadBuddyHomeTargets(homeDeviceId, botId).then((next) => {
      if (!mountedRef.current || run !== loadRef.current) return;
      setListed(next);
      setStep({ kind: 'targets' });
    });
  };

  const run = async (target: BuddyHomeTarget, whenBusy?: BuddyBusyChoice) => {
    const device = nameOf(target);
    setError(null);
    close();
    const outcome = await startBuddyMove(
      {
        homeDeviceId,
        botId,
        name,
        target: { deviceId: target.deviceId, name: device },
        alreadyOnTarget: isListedOn(target.deviceId),
        builtin,
      },
      whenBusy,
    );
    if (!outcome) return;
    if (outcome.kind === 'moved' || outcome.kind === 'unconfirmed') {
      if (outcome.kind === 'moved') onToast(t('buddy.home.moved', { name, device }));
      onMoved(target.deviceId);
      return;
    }
    if (outcome.kind === 'busy') {
      if (mountedRef.current) setStep({ kind: 'busy', target });
      else onToast(t('buddy.home.err.busy', { name, device }), 'error');
      return;
    }
    const skill = outcome.oversizedSkill;
    const message = t(failureKey(outcome.code, isCloudDeviceId(target.deviceId), skill), {
      name,
      device,
      ...(skill ? { slug: skill.slug, bodyBytes: skill.bodyBytes } : {}),
    });
    if (mountedRef.current) setError(message);
    else onToast(message, 'error');
  };

  const renderTargets = () => {
    if (!listed) return null;
    if (listed.kind !== 'ready') {
      return <p className="nara-buddy-home-note">{t(NOTE_KEYS[listed.kind], { device: homeName })}</p>;
    }
    if (listed.targets.length === 0) {
      return <p className="nara-buddy-home-note">{t('buddy.home.noTargets')}</p>;
    }
    return (
      <ul className="nara-buddy-home-targets">
        {listed.targets.map((target) => {
          const conflict = hasOtherCindy(target.deviceId);
          const meta = conflict
            ? t('buddy.home.cindyConflict')
            : target.outdated
              ? t(isCloudDeviceId(target.deviceId) ? 'buddy.home.limited' : 'buddy.home.older')
              : null;
          return (
            <li key={target.deviceId}>
              <button
                type="button"
                className="nara-buddy-home-target"
                disabled={conflict}
                onClick={() => setStep({ kind: 'confirm', target })}
              >
                <span className="nara-buddy-home-target-name">{nameOf(target)}</span>
                {meta && <span className="nara-buddy-home-target-meta">{meta}</span>}
                {!conflict && <ChevronRight size={14} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  const cancelButton = (onClick: () => void) => (
    <button
      type="button"
      className="nara-btn-secondary nara-buddy-settings-inline-btn"
      onClick={onClick}
    >
      {t('buddy.settings.cancel')}
    </button>
  );

  // The list can learn about another Cindy on the chosen computer while this is open.
  const view: Step =
    (step.kind === 'confirm' || step.kind === 'busy') && hasOtherCindy(step.target.deviceId)
      ? { kind: 'targets' }
      : step;

  const renderStep = () => {
    if (view.kind === 'loading') {
      return (
        <div className="nara-buddy-home-progress" role="status">
          <span className="nara-working-light" aria-hidden="true" />
          <span>{t('buddy.home.loading')}</span>
        </div>
      );
    }
    if (view.kind === 'targets') return renderTargets();
    if (view.kind === 'confirm') {
      const { target } = view;
      const device = nameOf(target);
      const cloudTarget = isCloudDeviceId(target.deviceId);
      const note = target.outdated
        ? t(cloudTarget ? 'buddy.home.limitedNote' : 'buddy.home.olderNote', { device })
        : cloudTarget && target.projectAutomationNotice
          ? t('buddy.home.notifyNote')
          : null;
      return (
        <>
          <strong>{t('buddy.home.moveTitle', { name, device })}</strong>
          <p className="nara-buddy-home-note">{t('buddy.home.moveDesc', { name, device })}</p>
          {note && <p className="nara-buddy-home-note">{note}</p>}
          <div className="nara-buddy-inline-confirm">
            <button
              type="button"
              className="nara-btn-primary nara-buddy-settings-inline-btn"
              disabled={disabled}
              onClick={() => void run(target)}
            >
              {t('buddy.home.move', { device })}
            </button>
            {cancelButton(() => setStep({ kind: 'targets' }))}
          </div>
        </>
      );
    }
    if (view.kind === 'busy') {
      const { target } = view;
      return (
        <>
          <strong>{t('buddy.home.busyTitle', { name })}</strong>
          <p className="nara-buddy-home-note">
            {t('buddy.home.busyDesc', { name, device: nameOf(target) })}
          </p>
          <div className="nara-buddy-inline-confirm">
            <button
              type="button"
              className="nara-btn-primary nara-buddy-settings-inline-btn"
              disabled={disabled}
              onClick={() => void run(target, 'wait')}
            >
              {t('buddy.home.busyWait')}
            </button>
            <button
              type="button"
              className="nara-btn-danger nara-buddy-settings-inline-btn"
              disabled={disabled}
              onClick={() => void run(target, 'stop')}
            >
              {t('buddy.home.busyStop')}
            </button>
            {cancelButton(close)}
          </div>
        </>
      );
    }
    return null;
  };

  const panel = move ? (
    <div className="nara-buddy-home-panel">
      <BuddyMoveProgress move={move} />
    </div>
  ) : view.kind !== 'closed' ? (
    <div
      className="nara-buddy-home-panel"
      ref={panelRef}
      tabIndex={-1}
      role="group"
      aria-label={t('buddy.home.label')}
    >
      {renderStep()}
    </div>
  ) : null;

  return (
    <div className="nara-settings-row nara-buddy-lifecycle-row nara-buddy-home-row">
      <div className="nara-shortcut-info">
        <span className="nara-shortcut-label">{t('buddy.home.label')}</span>
        <span className="nara-shortcut-desc">
          {paused ? t('buddy.home.resumeFirst', { name }) : homeName}
        </span>
      </div>
      {!move && view.kind !== 'confirm' && view.kind !== 'busy' && (
        <button
          type="button"
          className="nara-btn-secondary nara-buddy-settings-btn"
          disabled={disabled}
          aria-expanded={view.kind !== 'closed'}
          onClick={view.kind === 'closed' ? open : close}
        >
          {view.kind === 'closed' && <ArrowRightLeft size={13} aria-hidden="true" />}
          <span>{t(view.kind === 'closed' ? 'buddy.home.change' : 'buddy.settings.cancel')}</span>
        </button>
      )}
      {panel}
      {error && !move && (
        <p className="nara-buddy-home-note is-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
