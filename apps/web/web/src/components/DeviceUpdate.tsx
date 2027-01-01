import { ArrowUp, Settings2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { peerAppUpdateErrorCode } from '@cindy/device-link';
import {
  canSetUpdatePolicy,
  currentDeviceVitals,
  installDeviceUpdate,
  isUpdateInProgress,
  refreshDeviceUpdate,
  type DeviceVitals,
} from '../deviceVitals';
import { useI18n } from '../i18n';
import { DeviceUpdatePolicy } from './DeviceUpdatePolicy';
import type { RunnerDevice } from '../types';
import { ActionModal } from './ActionModal';
import { Spinner } from './Spinner';

/** The version this computer offers to install now, or null when there is nothing to confirm. */
export function installableVersion(vitals: DeviceVitals | undefined): string | null {
  const update = vitals?.update;
  if (!update || isUpdateInProgress(update)) return null;
  if (update.state !== 'available' && update.state !== 'ready') return null;
  return update.targetVersion ?? null;
}

/** Whether restarting the app would interrupt something. */
function isWorking(device: RunnerDevice, vitals: DeviceVitals | undefined): boolean {
  const update = vitals?.update;
  return (
    device.busy ||
    update?.busy === true ||
    update?.hasNonResumableBackgroundWork === true ||
    (update?.activeTaskCount ?? 0) > 0 ||
    (vitals?.status?.runningTasks ?? 0) > 0
  );
}

function useInstallErrorText(name: string) {
  const { t } = useI18n();
  return (error: unknown) => {
    switch (peerAppUpdateErrorCode(error instanceof Error ? error.message : error)) {
      case 'PEER_APP_UPDATE_VERSION_CHANGED':
        return t('deviceUpdate.versionChanged', { name });
      case 'PEER_APP_UPDATE_NO_UPDATE':
        return t('deviceUpdate.noUpdate', { name });
      case 'PEER_APP_UPDATE_BUSY':
        return t('deviceUpdate.inProgress', { name });
      default:
        return t('deviceUpdate.failed', { name });
    }
  };
}

function DeviceUpdateDialog({
  device,
  vitals,
  onClose,
}: {
  device: RunnerDevice;
  vitals: DeviceVitals | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const errorText = useInstallErrorText(device.name);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const deviceRef = useRef(device);
  deviceRef.current = device;
  const checkSeqRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = vitals?.update;
  const target = installableVersion(vitals);
  const working = isWorking(device, vitals);
  const hasPolicy = canSetUpdatePolicy(update);
  // Opened for the update or for its settings alone; the offer can come and go while it is open.
  const settingsOnly = !target && hasPolicy;
  const platformHint =
    update?.platform === 'linux'
      ? t('deviceUpdate.linuxHint')
      : update?.platform === 'win32'
        ? t('deviceUpdate.windowsHint')
        : null;

  // Restarting stops running work, so confirm against what the computer reports now, not a cached reading.
  const check = async () => {
    const seq = ++checkSeqRef.current;
    setChecking(true);
    const answered = await refreshDeviceUpdate(device);
    if (!mountedRef.current || seq !== checkSeqRef.current) return;
    setChecked(answered);
    setChecking(false);
    if (!answered) setError((current) => current ?? t('deviceUpdate.checkFailed'));
  };

  useEffect(() => {
    mountedRef.current = true;
    void check();
    return () => {
      mountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const confirm = async () => {
    if (!target || busy || savingPolicy || checking || !checked) return;
    setBusy(true);
    setError(null);
    // The dialog may have been open for a while; anything it did not say needs another confirmation.
    const answered = await refreshDeviceUpdate(device);
    if (!mountedRef.current) return;
    const latest = currentDeviceVitals(device.deviceId);
    const versionChanged = installableVersion(latest) !== target;
    if (!answered || versionChanged || (isWorking(deviceRef.current, latest) && !working)) {
      setBusy(false);
      setChecked(answered);
      if (!answered) setError(t('deviceUpdate.checkFailed'));
      else if (versionChanged) setError(t('deviceUpdate.versionChanged', { name: device.name }));
      return;
    }
    try {
      await installDeviceUpdate(device, target);
      if (mountedRef.current) onClose();
    } catch (failure) {
      if (!mountedRef.current) return;
      setError(errorText(failure));
      setBusy(false);
      void check();
    }
  };

  return (
    <ActionModal
      variant="confirm"
      title={t(settingsOnly ? 'deviceUpdate.settings' : 'deviceUpdate.title', { name: device.name })}
      titleId="nara-device-update-title"
      closeDisabled={busy || savingPolicy}
      closeOnBackdrop={!busy && !savingPolicy}
      onClose={onClose}
      initialFocusRef={cancelRef}
      footer={
        <>
          <button ref={cancelRef} type="button" className="nara-btn-secondary" disabled={busy || savingPolicy} onClick={onClose}>
            {t(settingsOnly ? 'taskBulk.close' : 'common.cancel')}
          </button>
          {!settingsOnly && (
            <button
              type="button"
              className="nara-btn-primary"
              disabled={busy || savingPolicy || checking || !checked || !target}
              aria-busy={busy || checking}
              onClick={() => void confirm()}
            >
              {(busy || checking) && <Spinner size={12} />}
              {t('deviceUpdate.confirm')}
            </button>
          )}
        </>
      }
    >
      <p className="nara-confirm-dialog-desc">
        {target && update
          ? t('deviceUpdate.description', { from: update.currentVersion, to: target })
          : settingsOnly
            ? t('deviceVitals.version', { version: update?.currentVersion ?? '' })
            : t('deviceUpdate.noUpdate', { name: device.name })}
      </p>
      {target && working && <p className="nara-confirm-dialog-desc">{t('deviceUpdate.busyWarning')}</p>}
      {target && platformHint && <p className="nara-confirm-dialog-desc">{platformHint}</p>}
      {hasPolicy && update && (
        <DeviceUpdatePolicy
          device={device}
          update={update}
          // An edit sends the whole time window, so it must start from what the computer has now.
          disabled={busy || checking || !checked}
          pending={checking || savingPolicy}
          onSaving={setSavingPolicy}
          onFailed={() => void check()}
        />
      )}
      {error && (
        <p className="nara-action-modal-err" role="alert">
          {error}
        </p>
      )}
    </ActionModal>
  );
}

export function DeviceUpdateNote({
  device,
  vitals,
}: {
  device: RunnerDevice;
  vitals: DeviceVitals | undefined;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const update = vitals?.update;
  const current = update?.currentVersion ?? device.appVersion;
  const target = installableVersion(vitals);
  const installing = vitals?.installSeenAt != null || isUpdateInProgress(update);
  useEffect(() => {
    if (installing) setConfirming(false);
  }, [installing]);
  if (!current) return null;
  const version = update?.targetVersion ?? '';

  if (installing) {
    const label = t(
      update?.state === 'relaunching' ? 'deviceUpdate.relaunching' : 'deviceVitals.updateDownloading',
      { version },
    ).trim();
    return (
      <span className="nara-device-version nara-device-build has-update" role="status" title={label} aria-label={label}>
        <span>v{current}</span>
        <Spinner size={11} />
      </span>
    );
  }

  const failed = vitals?.failedOnVersion ? t('deviceUpdate.failed', { name: device.name }) : null;
  return (
    <>
      {target ? (
        <button
          type="button"
          className={`nara-device-version nara-device-build has-update${failed ? ' is-failed' : ''}`}
          title={[failed, t('deviceUpdate.action', { version: target })].filter(Boolean).join('\n')}
          aria-label={[failed, t('deviceUpdate.action', { version: target })].filter(Boolean).join(' ')}
          onClick={() => setConfirming(true)}
        >
          <span>v{current}</span>
          <ArrowUp size={11} aria-hidden="true" />
        </button>
      ) : canSetUpdatePolicy(update) ? (
        <button
          type="button"
          className={`nara-device-version nara-device-build${failed ? ' is-failed' : ''}`}
          title={failed ?? t('deviceUpdate.settings', { name: device.name })}
          aria-label={[t('deviceVitals.version', { version: current }), failed ?? t('deviceUpdate.settings', { name: device.name })].join(' ')}
          onClick={() => setConfirming(true)}
        >
          <span>v{current}</span>
          {failed ? <TriangleAlert size={11} aria-hidden="true" /> : <Settings2 size={11} aria-hidden="true" />}
        </button>
      ) : (
        <span
          className={`nara-device-version nara-device-build${failed ? ' is-failed' : ''}`}
          title={failed ?? t('deviceVitals.version', { version: current })}
          aria-label={failed ?? t('deviceVitals.version', { version: current })}
        >
          <span>v{current}</span>
          {failed && <TriangleAlert size={11} aria-hidden="true" />}
        </span>
      )}
      {confirming &&
        createPortal(
          <DeviceUpdateDialog device={device} vitals={vitals} onClose={() => setConfirming(false)} />,
          document.body,
        )}
    </>
  );
}
