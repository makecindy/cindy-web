import { Power } from 'lucide-react';
import type { DeviceWake } from '../deviceWake';
import { useI18n } from '../i18n';
import { Spinner } from './Spinner';

export function DeviceWakeButton({ name, state }: { name: string; state: DeviceWake }) {
  const { t } = useI18n();
  const label = state.phase
    ? t(state.phase === 'waking' ? 'deviceWake.waking' : 'deviceWake.waiting')
    : t('deviceWake.action', { name });
  return (
    <button
      type="button"
      className="nara-icon-btn nara-device-action-btn"
      // Not `disabled`, which would drop the keyboard focus from the button just pressed.
      aria-disabled={state.phase !== null || undefined}
      aria-busy={state.phase !== null || undefined}
      title={label}
      aria-label={label}
      onClick={state.phase ? undefined : state.wake}
    >
      {state.phase ? <Spinner size={12} /> : <Power size={12} />}
    </button>
  );
}

export function DeviceWakeNotice({ name, state }: { name: string; state: DeviceWake | undefined }) {
  const { t } = useI18n();
  if (!state?.notice) return null;
  return (
    <p
      className="nara-device-wake-note"
      role="alert"
      title={state.notice === 'timeout' ? t('deviceWake.timeoutHint') : undefined}
    >
      {t(`deviceWake.${state.notice}`, { name })}
    </p>
  );
}
