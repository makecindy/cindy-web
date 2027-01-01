import { useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, SlidersHorizontal } from 'lucide-react';
import {
  REMOTE_DESKTOP_IDLE_MINUTES,
  REMOTE_DESKTOP_VIDEO_QUALITIES,
  type RemoteDesktopCapabilities,
  type RemoteDesktopVideoSettings,
} from '@cindy/device-link';
import { useI18n } from '../i18n';
import type { ViewerSnapshot } from '../remoteDesktop/viewerController';
import { handleMenuKeyDown } from './menuNavigation';
import { useAnchoredMenu } from './useAnchoredMenu';

const FRAME_RATES = [30, 60] as const;

/** What the viewer shows and plays, and what the computer does with its speakers and its lock.
 *  It stays open: people often change more than one. */
export function RemoteDesktopVideoMenu({
  video,
  state,
  caps,
  onChange,
  onHostMute,
  onLockOnExit,
  onIdleMinutes,
}: {
  video: RemoteDesktopVideoSettings;
  state: Pick<ViewerSnapshot, 'hostMute' | 'hostMuteFailed' | 'lockOnExit' | 'idleMinutes'>;
  caps: RemoteDesktopCapabilities;
  onChange: (patch: Partial<RemoteDesktopVideoSettings>) => void;
  onHostMute: () => void;
  onLockOnExit: () => void;
  onIdleMinutes: (minutes: number) => void;
}) {
  const { t, tp } = useI18n();
  const lockNoteId = useId();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const canShow = caps.videoSettings === true;
  const canHear = canShow && caps.systemAudio === true;
  const canMute = caps.hostMute === true;
  const canLock = caps.lockOnExit === true;
  // Such a computer goes by its own idle time.
  const canIdle = caps.idleLock === true && caps.hostIdle !== true;
  if (!canShow && !canMute && !canLock && !canIdle) return null;
  const covers = caps.exitProtection === 'privacy-screen';

  const item = (
    role: 'menuitemradio' | 'menuitemcheckbox',
    label: string,
    checked: boolean,
    choose: () => void,
    noteId?: string,
  ) => (
    <button
      key={label}
      type="button"
      role={role}
      aria-checked={checked}
      aria-describedby={noteId}
      className="nara-ctx-item"
      onClick={choose}
    >
      <span className="nara-ctx-icon">{checked && <Check size={13} aria-hidden="true" />}</span>
      <span className="nara-ctx-label">{label}</span>
    </button>
  );
  const group = (label: string, items: ReactNode) => (
    <div role="group" aria-label={label}>
      <div className="nara-ctx-section-label" aria-hidden="true">
        {label}
      </div>
      {items}
    </div>
  );
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="nara-icon-btn nara-rd-display"
        title={t('remoteDesktop.settings')}
        aria-label={t('remoteDesktop.settings')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <SlidersHorizontal size={14} />
      </button>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={t('remoteDesktop.settings')}
            className="nara-ctx-menu nara-rd-menu"
            style={menuStyle}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                event.preventDefault();
                setMenuOpen(false);
                triggerRef.current?.focus();
              } else handleMenuKeyDown(event);
            }}
          >
            {canHear &&
              item('menuitemcheckbox', t('remoteDesktop.sound'), video.audio, () => onChange({ audio: !video.audio }))}
            {canMute && item('menuitemcheckbox', t('remoteDesktop.hostMute'), state.hostMute, onHostMute)}
            {canMute && state.hostMuteFailed && (
              <div className="nara-rd-menu-note is-warn" role="alert">
                <AlertTriangle size={12} aria-hidden="true" />
                {t('remoteDesktop.hostMuteFailed')}
              </div>
            )}
            {canShow && (
              <>
                {(canHear || canMute) && <div className="nara-ctx-divider" />}
                {group(
                  t('remoteDesktop.quality'),
                  REMOTE_DESKTOP_VIDEO_QUALITIES.map((quality) =>
                    item('menuitemradio', t(`remoteDesktop.quality.${quality}`), video.quality === quality, () => {
                      if (video.quality !== quality) onChange({ quality });
                    }),
                  ),
                )}
                <div className="nara-ctx-divider" />
                {group(
                  t('remoteDesktop.frameRate'),
                  FRAME_RATES.map((fps) =>
                    item('menuitemradio', t('remoteDesktop.fps', { count: fps }), video.fps === fps, () => {
                      if (video.fps !== fps) onChange({ fps });
                    }),
                  ),
                )}
              </>
            )}
            {canLock && (
              <>
                {(canShow || canMute) && <div className="nara-ctx-divider" />}
                {item(
                  'menuitemcheckbox',
                  t(covers ? 'remoteDesktop.coverOnExit' : 'remoteDesktop.lockOnExit'),
                  state.lockOnExit,
                  onLockOnExit,
                  lockNoteId,
                )}
                <div id={lockNoteId} className="nara-rd-menu-note">
                  {t(covers ? 'remoteDesktop.coverOnExitHint' : 'remoteDesktop.lockOnExitHint')}
                </div>
              </>
            )}
            {canIdle && (
              <>
                {(canShow || canMute || canLock) && <div className="nara-ctx-divider" />}
                {group(
                  t('remoteDesktop.idleLock'),
                  <div className="nara-rd-idle">
                    {REMOTE_DESKTOP_IDLE_MINUTES.map((minutes) => (
                      <button
                        key={minutes}
                        type="button"
                        role="menuitemradio"
                        aria-checked={state.idleMinutes === minutes}
                        onClick={() => {
                          if (state.idleMinutes !== minutes) onIdleMinutes(minutes);
                        }}
                      >
                        {minutes === 0
                          ? t('remoteDesktop.idleNever')
                          : tp(minutes, 'remoteDesktop.idleMinutesOne', 'remoteDesktop.idleMinutesOther')}
                      </button>
                    ))}
                  </div>,
                )}
              </>
            )}
          </div>,
          // Only what is inside the full-screen element is visible.
          document.fullscreenElement ?? document.body,
        )}
    </>
  );
}
