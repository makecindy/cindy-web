/** A terminal on a computer, in the home folder. It runs until it is closed here. */
import type { ReactNode } from 'react';
import { Monitor, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { computerPlace, openTerminals } from '../remoteTerminal/openTerminals';
import type { RunnerDevice } from '../types';
import { TerminalPane } from './TerminalPane';
import { canHaveTerminal } from './thread/types';

export function DeviceTerminalView({
  deviceId,
  device,
  loading,
  leadingControl,
  onClosed,
}: {
  deviceId: string;
  device: RunnerDevice | undefined;
  /** Whether the computers are still being read. */
  loading: boolean;
  leadingControl?: ReactNode;
  onClosed: () => void;
}) {
  const { t } = useI18n();
  const title = t('thread.tab.terminal');
  const close = t('thread.closeTab', { title });
  const place = computerPlace(deviceId);
  return (
    <div className="nara-plugin-page-shell">
      <header className="nara-plugin-page-topbar">
        <div className="nara-plugin-page-topbar-left">
          {leadingControl}
          <div className="nara-plugin-page-titles">
            <span className="nara-plugin-page-title">{title}</span>
            {device && (
              <span className="nara-plugin-page-meta">
                <Monitor size={11} aria-hidden="true" />
                <span>{device.name}</span>
              </span>
            )}
          </div>
        </div>
        <div className="nara-plugin-page-topbar-actions">
          <button
            type="button"
            className="nara-icon-btn"
            title={close}
            aria-label={close}
            onClick={() => {
              openTerminals.end(({ threadId }) => threadId === place.threadId);
              onClosed();
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="nara-plugin-page-body">
        {device && canHaveTerminal(device) ? (
          <TerminalPane
            key={deviceId}
            {...place}
            title={device.name}
            deviceId={deviceId}
            online={device.online}
            cwd={null}
          />
        ) : device || !loading ? (
          <div className="nara-plugin-page-fallback">
            {t(device ? 'terminal.failed' : 'buddy.settings.unknownDevice')}
          </div>
        ) : null}
      </div>
    </div>
  );
}
