import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_AUTO_UPDATE_WINDOW_DURATION_HOURS,
  type AutoUpdateWindow,
  type PeerAppUpdateStatus,
} from '@cindy/device-link';
import {
  canSetUpdatePolicy,
  currentDeviceVitals,
  refreshDeviceUpdate,
  setDeviceUpdatePolicy,
} from '../deviceVitals';
import { useI18n } from '../i18n';
import type { DesktopUpdatePolicyPatch, RunnerDevice } from '../types';
import { Spinner } from './Spinner';

const ANY_TIME = 'any';
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** When the app on this computer may install updates by itself. */
export function DeviceUpdatePolicy({
  device,
  update,
  disabled,
  pending,
  onSaving,
  onFailed,
}: {
  device: RunnerDevice;
  update: PeerAppUpdateStatus;
  disabled: boolean;
  /** Reading or saving; nothing can be changed until it ends. */
  pending: boolean;
  onSaving: (saving: boolean) => void;
  onFailed: () => void;
}) {
  const { t, tp } = useI18n();
  const mountedRef = useRef(true);
  const [failed, setFailed] = useState(false);
  const on = update.autoRelaunchOnIdle === true;
  const window: AutoUpdateWindow | null = update.autoUpdateWindow ?? null;
  const locked = disabled || pending;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async (compose: () => Promise<DesktopUpdatePolicyPatch | null>) => {
    onSaving(true);
    setFailed(false);
    const policy = await compose();
    const saved = policy !== null && (await setDeviceUpdatePolicy(device, policy));
    // The answer itself can take these settings away, and the dialog must not stay locked then.
    onSaving(false);
    if (!mountedRef.current) return;
    setFailed(!saved);
    if (!saved) onFailed();
  };

  // The window is saved whole, so the part left alone must be what the computer has now, not what was
  // read when the dialog opened.
  const saveWindow = (change: Partial<AutoUpdateWindow> | null) =>
    save(async () => {
      if (!change) return { autoUpdateWindow: null };
      if (!(await refreshDeviceUpdate(device))) return null;
      const reported = currentDeviceVitals(device.deviceId)?.update;
      if (!canSetUpdatePolicy(reported)) return null;
      const latest = reported?.autoUpdateWindow;
      const startHour = change.startHour ?? latest?.startHour;
      if (startHour === undefined) return null;
      const durationHours =
        change.durationHours ?? latest?.durationHours ?? DEFAULT_AUTO_UPDATE_WINDOW_DURATION_HOURS;
      return { autoUpdateWindow: { startHour, durationHours } };
    });

  return (
    <div className="nara-update-policy" aria-busy={pending}>
      <label className="nara-action-modal-check">
        <input
          type="checkbox"
          checked={on}
          disabled={locked}
          onChange={({ target: { checked } }) => void save(async () => ({ autoRelaunchOnIdle: checked }))}
        />
        <span className={`nara-checkbox-box ${on ? 'checked' : ''}`} aria-hidden="true">
          {on && <Check size={12} strokeWidth={2.75} />}
        </span>
        <span>{t('deviceUpdate.idleInstall')}</span>
        {pending && <Spinner size={12} />}
      </label>
      {/* Shown before the switch is on too, so the first idle install already keeps to the window. */}
      {update.timeZone && (
        <div className="nara-update-window" title={t('deviceUpdate.timeZone', { zone: update.timeZone })}>
          <select
            className="nara-settings-select"
            aria-label={t('deviceUpdate.windowStart')}
            disabled={locked}
            value={window ? String(window.startHour) : ANY_TIME}
            onChange={({ target: { value } }) =>
              void saveWindow(value === ANY_TIME ? null : { startHour: Number(value) })
            }
          >
            <option value={ANY_TIME}>{t('deviceUpdate.anyTime')}</option>
            {HOURS.map((hour) => (
              <option key={hour} value={hour}>
                {`${String(hour).padStart(2, '0')}:00`}
              </option>
            ))}
          </select>
          {window && (
            <select
              className="nara-settings-select"
              aria-label={t('deviceUpdate.windowDuration')}
              disabled={locked}
              value={window.durationHours}
              onChange={({ target: { value } }) => void saveWindow({ durationHours: Number(value) })}
            >
              {HOURS.map((hour) => (
                <option key={hour} value={hour + 1}>
                  {tp(hour + 1, 'deviceUpdate.windowHour', 'deviceUpdate.windowHours', { count: hour + 1 })}
                </option>
              ))}
            </select>
          )}
          {window && <span className="nara-update-zone">{update.timeZone}</span>}
        </div>
      )}
      {failed && (
        <p className="nara-action-modal-err" role="alert">
          {t('deviceUpdate.policyFailed')}
        </p>
      )}
    </div>
  );
}
