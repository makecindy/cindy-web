import { useEffect, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { desktopPermissionReady, type RemoteDesktopPermissions as Permissions } from '@cindy/device-link';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import { useDocumentVisible } from '../useDocumentVisible';

const CHECK_MS = 2000;

/** Only a computer whose system asks for these permissions has a guide for them. */
export function hasPermissionGuide(permissions: Permissions | undefined): permissions is Permissions {
  return (
    permissions !== undefined &&
    (permissions.screenRecording !== 'notRequired' || permissions.accessibility !== 'notRequired')
  );
}

const allReady = (status: Permissions) =>
  desktopPermissionReady(status.screenRecording) && desktopPermissionReady(status.accessibility);

export function RemoteDesktopPermissions({
  deviceId,
  initial,
  active,
  failureKey,
}: {
  deviceId: string;
  initial: Permissions;
  active: boolean;
  /** Wording for a refusal that is about more than the permissions, such as remote desktop turned off. */
  failureKey: (error: unknown) => MessageKey | null;
}) {
  const { t } = useI18n();
  const visible = useDocumentVisible();
  const [status, setStatus] = useState(initial);
  const [opening, setOpening] = useState(false);
  const [guide, setGuide] = useState<'opened' | 'failed' | null>(null);
  /** Why the computer did not answer the last request; `null` stands for no particular reason. */
  const [refusal, setRefusal] = useState<{ key: MessageKey | null } | null>(null);

  // Pauses while the guide opens, so an older answer cannot replace that one.
  useEffect(() => {
    if (!active || !visible || opening) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const next = (await api.remoteDesktopRequest(deviceId, { op: 'permissions', action: 'check' })) as Permissions;
        if (stopped) return;
        setStatus(next);
        setRefusal(null);
        if (allReady(next)) return;
      } catch (error) {
        if (stopped) return;
        setRefusal({ key: failureKey(error) });
      }
      timer = setTimeout(() => void check(), CHECK_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, deviceId, failureKey, opening, visible]);

  const openGuide = async () => {
    if (opening) return;
    setOpening(true);
    setGuide(null);
    setRefusal(null);
    try {
      setStatus((await api.remoteDesktopRequest(deviceId, { op: 'permissions', action: 'guide' })) as Permissions);
      setGuide('opened');
    } catch (error) {
      const key = failureKey(error);
      setGuide('failed');
      if (key) setRefusal({ key });
    } finally {
      setOpening(false);
    }
  };

  const ready = allReady(status);
  const note: MessageKey | null =
    refusal?.key ??
    (ready && !refusal
      ? 'remoteDesktop.permission.ready'
      : guide
        ? guide === 'opened'
          ? 'remoteDesktop.permission.guideOpened'
          : 'remoteDesktop.permission.guideFailed'
        : refusal
          ? 'remoteDesktop.permission.checkFailed'
          : null);
  return (
    <div className="nara-rd-permissions">
      <ul>
        {(['screenRecording', 'accessibility'] as const).map((permission) => {
          if (status[permission] === 'notRequired') return null;
          const granted = desktopPermissionReady(status[permission]);
          return (
            <li key={permission}>
              {granted ? <Check size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />}
              <span>{t(`remoteDesktop.permission.${permission}`)}</span>
              <span className="nara-rd-permission-state">
                {t(
                  granted
                    ? 'remoteDesktop.permission.granted'
                    : status[permission] === 'unknown'
                      ? 'remoteDesktop.permission.unknown'
                      : 'remoteDesktop.permission.missing',
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {!ready && (
        <button
          type="button"
          className={`nara-btn-secondary${opening ? ' is-busy' : ''}`}
          disabled={opening}
          aria-busy={opening}
          onClick={() => void openGuide()}
        >
          {t('remoteDesktop.permission.openGuide')}
        </button>
      )}
      {note && <span>{t(note)}</span>}
    </div>
  );
}
