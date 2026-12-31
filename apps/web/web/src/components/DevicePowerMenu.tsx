import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Lock,
  MonitorOff,
  Moon,
  Power,
  PowerOff,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import {
  extractWolErrorCode,
  parseRemoteDesktopForceStopReply,
  parseRemoteDesktopSessionsReply,
  parseRemoteDesktopStandaloneLockReply,
  resolveSupportedWolPowerActions,
  type WolPowerAction,
} from '@cindy/device-link';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { RunnerDevice } from '../types';
import { ActionModal } from './ActionModal';
import { handleMenuKeyDown } from './menuNavigation';
import { Spinner } from './Spinner';
import { useAnchoredMenu } from './useAnchoredMenu';

const POWER_ICONS: Record<WolPowerAction, LucideIcon> = {
  sleep: Moon,
  restart: RotateCcw,
  shutdown: PowerOff,
};

interface PowerState {
  actions: WolPowerAction[];
  hint: 'devicePower.disabledHint' | 'devicePower.updateHint' | null;
}

type Pending = WolPowerAction | 'disconnect';

async function readPowerState(deviceId: string): Promise<PowerState> {
  try {
    const reply = await api.readDevicePower(deviceId);
    if (!reply) return { actions: [], hint: null };
    return {
      actions: resolveSupportedWolPowerActions(reply.remotePowerEnabled, reply.supportedPowerActions),
      hint: reply.remotePowerEnabled ? null : 'devicePower.disabledHint',
    };
  } catch (error) {
    const outdated = extractWolErrorCode(error) === 'WOL_PROXY_UPDATE_REQUIRED';
    return { actions: [], hint: outdated ? 'devicePower.updateHint' : null };
  }
}

async function countViewers(deviceId: string): Promise<number> {
  try {
    const raw = await api.remoteDesktopRequest(deviceId, { op: 'sessions' });
    return parseRemoteDesktopSessionsReply(raw)?.sessions.length ?? 0;
  } catch {
    return 0;
  }
}

async function lockScreen(deviceId: string): Promise<void> {
  const raw = await api.remoteDesktopRequest(deviceId, { op: 'lockScreen' });
  if (!parseRemoteDesktopStandaloneLockReply(raw)) throw new Error('DESKTOP_LOCK_FAILED');
}

/** Resolves to whether the screen was locked as well. */
async function disconnectViewers(deviceId: string, lock: boolean): Promise<boolean> {
  const raw = await api.remoteDesktopRequest(deviceId, {
    op: 'forceStop',
    ...(lock ? { lockScreen: true } : {}),
  });
  const reply = parseRemoteDesktopForceStopReply(raw);
  if (!reply) throw new Error('DESKTOP_STOP_FAILED');
  return reply.locked === true;
}

function ConfirmDialog({
  device,
  action,
  onClose,
}: {
  device: RunnerDevice;
  action: Pending;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [running, setRunning] = useState<'main' | 'other' | null>(null);
  const [failed, setFailed] = useState(false);
  // The viewers are gone but the screen stayed open, so only the lock is left to try again.
  const [lockLeft, setLockLeft] = useState(false);
  const busy = running !== null;
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const name = device.name;
  const run = async (work: () => Promise<unknown>, button: 'main' | 'other' = 'main') => {
    setRunning(button);
    setFailed(false);
    try {
      await work();
      onClose();
    } catch {
      setFailed(true);
      setRunning(null);
    }
  };
  const disconnectAndLock = async () => {
    if (!lockLeft && (await disconnectViewers(device.deviceId, true))) return;
    if (!lockLeft) {
      setLockLeft(true);
      throw new Error('DESKTOP_LOCK_FAILED');
    }
    await lockScreen(device.deviceId);
  };
  return (
    <ActionModal
      variant="confirm"
      title={t(`devicePower.${action}Title`, { name })}
      titleId="nara-device-power-title"
      closeDisabled={busy}
      closeOnBackdrop={!busy}
      onClose={onClose}
      initialFocusRef={cancelRef}
      footerClassName="nara-confirm-dialog-footer-wrap"
      footer={
        <>
          <button ref={cancelRef} type="button" className="nara-btn-secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          {action === 'disconnect' ? (
            <>
              {!lockLeft && (
                <button
                  type="button"
                  className="nara-btn-secondary"
                  disabled={busy}
                  aria-busy={running === 'other'}
                  onClick={() => void run(() => disconnectViewers(device.deviceId, false), 'other')}
                >
                  {running === 'other' && <Spinner size={12} />}
                  {t('devicePower.disconnectOnly')}
                </button>
              )}
              <button
                type="button"
                className="nara-btn-primary"
                disabled={busy}
                aria-busy={running === 'main'}
                onClick={() => void run(disconnectAndLock)}
              >
                {running === 'main' && <Spinner size={12} />}
                {t(lockLeft ? 'devicePower.lock' : 'devicePower.disconnectAndLock')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="nara-btn-primary"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void run(() => api.requestDevicePower(device.deviceId, action))}
            >
              {busy && <Spinner size={12} />}
              {t(`devicePower.${action}`)}
            </button>
          )}
        </>
      }
    >
      <p className="nara-confirm-dialog-desc">{t(`devicePower.${action}Description`, { name })}</p>
      {failed && (
        <p className="nara-action-modal-err" role="alert">
          {t(lockLeft ? 'devicePower.lockFailed' : `devicePower.${action}Failed`, { name })}
        </p>
      )}
    </ActionModal>
  );
}

/** Lock, sleep, restart or shut down a computer, or end the remote desktop sessions on it. */
export function DevicePowerMenu({ device }: { device: RunnerDevice }) {
  const { t } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const [state, setState] = useState<PowerState | null>(null);
  const [viewers, setViewers] = useState(0);
  const openingRef = useRef(0);
  const [lock, setLock] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [pending, setPending] = useState<Pending | null>(null);
  const { deviceId, name } = device;

  // Read again on every open: the setting, the viewers and the app version change on the computer.
  useEffect(() => {
    if (!menuOpen) return;
    let current = true;
    setState(null);
    setViewers(0);
    setLock('idle');
    void readPowerState(deviceId).then((next) => {
      if (current) setState(next);
    });
    // Asked separately: a slow remote desktop must not hold back the power actions.
    void countViewers(deviceId).then((next) => {
      if (current) setViewers(next);
    });
    return () => {
      current = false;
      openingRef.current += 1;
    };
  }, [menuOpen, deviceId]);

  const ask = (action: Pending) => {
    // The dialog gives the focus back to where it was.
    triggerRef.current?.focus();
    setMenuOpen(false);
    setPending(action);
  };
  const lockNow = async () => {
    const opening = openingRef.current;
    setLock('busy');
    try {
      await lockScreen(deviceId);
      if (opening !== openingRef.current) return;
      setMenuOpen(false);
      triggerRef.current?.focus();
    } catch {
      if (opening === openingRef.current) setLock('failed');
    }
  };
  const item = (key: string, icon: ReactNode, label: string, onClick: () => void, busy = false) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      className="nara-ctx-item"
      aria-busy={busy || undefined}
      onClick={busy ? undefined : onClick}
    >
      <span className="nara-ctx-icon">{busy ? <Spinner size={12} /> : icon}</span>
      <span className="nara-ctx-label">{label}</span>
    </button>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="nara-icon-btn nara-device-action-btn"
        title={t('devicePower.menu')}
        aria-label={`${t('devicePower.menu')} · ${name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <Power size={12} />
      </button>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={`${t('devicePower.menu')} · ${name}`}
            className="nara-ctx-menu nara-device-power-menu"
            style={menuStyle}
            onKeyDown={handleMenuKeyDown}
          >
            {item('lock', <Lock size={14} />, t('devicePower.lock'), () => void lockNow(), lock === 'busy')}
            {lock === 'failed' && (
              <p className="nara-device-power-note is-error" role="alert">
                {t('devicePower.lockFailed', { name })}
              </p>
            )}
            {viewers > 0 &&
              item('disconnect', <MonitorOff size={14} />, t('devicePower.disconnect'), () => ask('disconnect'))}
            {state ? (
              <>
                {(state.actions.length > 0 || state.hint) && <div className="nara-ctx-divider" />}
                {state.actions.map((action) => {
                  const Icon = POWER_ICONS[action];
                  return item(action, <Icon size={14} />, t(`devicePower.${action}`), () => ask(action));
                })}
                {state.hint && <p className="nara-device-power-note">{t(state.hint)}</p>}
              </>
            ) : (
              <div className="nara-device-power-loading">
                <Spinner size={13} />
              </div>
            )}
          </div>,
          document.body,
        )}
      {pending &&
        createPortal(
          <ConfirmDialog device={device} action={pending} onClose={() => setPending(null)} />,
          document.body,
        )}
    </>
  );
}
