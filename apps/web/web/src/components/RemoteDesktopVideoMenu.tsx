import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, SlidersHorizontal } from 'lucide-react';
import {
  REMOTE_DESKTOP_VIDEO_QUALITIES,
  type RemoteDesktopVideoSettings,
} from '@cindy/device-link';
import { useI18n } from '../i18n';
import { handleMenuKeyDown } from './menuNavigation';
import { useAnchoredMenu } from './useAnchoredMenu';

const FRAME_RATES = [30, 60] as const;

/** Sound, picture quality and frame rate of a remote desktop. It stays open: people often change more than one. */
export function RemoteDesktopVideoMenu({
  video,
  canHear,
  onChange,
}: {
  video: RemoteDesktopVideoSettings;
  canHear: boolean;
  onChange: (patch: Partial<RemoteDesktopVideoSettings>) => void;
}) {
  const { t } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const item = (role: 'menuitemradio' | 'menuitemcheckbox', label: string, checked: boolean, choose: () => void) => (
    <button key={label} type="button" role={role} aria-checked={checked} className="nara-ctx-item" onClick={choose}>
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
        title={t('remoteDesktop.videoSettings')}
        aria-label={t('remoteDesktop.videoSettings')}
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
            aria-label={t('remoteDesktop.videoSettings')}
            className="nara-ctx-menu"
            style={menuStyle}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                event.preventDefault();
                setMenuOpen(false);
                triggerRef.current?.focus();
              } else handleMenuKeyDown(event);
            }}
          >
            {canHear && (
              <>
                {item('menuitemcheckbox', t('remoteDesktop.sound'), video.audio, () =>
                  onChange({ audio: !video.audio }),
                )}
                <div className="nara-ctx-divider" />
              </>
            )}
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
          </div>,
          // Only what is inside the full-screen element is visible.
          document.fullscreenElement ?? document.body,
        )}
    </>
  );
}
