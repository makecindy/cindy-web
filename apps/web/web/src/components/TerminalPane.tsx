/** A shell on a device inside a thread tab. The emulator is the one Cindy Desktop uses. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Lock, RotateCw, ShieldAlert } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n';
import { LiveTerminal, STARTING } from '../remoteTerminal/liveTerminal';
import { openTerminals } from '../remoteTerminal/openTerminals';
import type { TerminalEnd, TerminalFailure } from '../remoteTerminal/session';
import { COARSE_TOUCH_MEDIA_QUERY } from '../responsive';
import { ActionModal } from './ActionModal';
import { TerminalKeys } from './TerminalKeys';

const FAILURE_KEYS: Record<TerminalFailure, MessageKey> = {
  encryption: 'terminal.encryptionRequired',
  storage: 'terminal.storageRequired',
  upgrade: 'remoteDesktop.error.upgrade',
  disabled: 'terminal.disabled',
  remoteControlDisabled: 'remoteDesktop.error.remoteDisabled',
  revoked: 'remoteDesktop.error.accessRevoked',
  limit: 'terminal.limit',
  offline: 'remoteDesktop.error.connectionTimeout',
  generic: 'terminal.failed',
};

const END_KEYS: Record<TerminalEnd, MessageKey> = {
  'encryption-lost': 'terminal.encryptionLost',
  'idle-timeout': 'terminal.closedIdle',
  closed: 'terminal.closed',
};

export function TerminalPane({
  threadId,
  tabId,
  title,
  deviceId,
  online,
  cwd,
}: {
  threadId: string;
  tabId: string;
  /** Of the task. */
  title: string;
  deviceId: string;
  online: boolean;
  cwd: string | null;
}) {
  const { t } = useI18n();
  const slotRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<LiveTerminal | null>(null);
  const [touch] = useState(() => window.matchMedia(COARSE_TOUCH_MEDIA_QUERY).matches);
  const { state, shell, link, ctrl, lines } = useSyncExternalStore(
    live?.subscribe ?? (() => () => undefined),
    () => live?.view ?? STARTING,
  );
  // Only what a new shell starts with: a task that moves to another folder keeps its terminal.
  const startRef = useRef({ cwd, online, t });
  startRef.current = { cwd, online, t };

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const place = { threadId, tabId };
    const known = openTerminals.find(place);
    if (known && known.deviceId !== deviceId) {
      openTerminals.end((other) => other === known);
    }
    const start = startRef.current;
    let terminal = openTerminals.find(place);
    if (terminal) {
      terminal.attach(slot);
    } else {
      terminal = new LiveTerminal(place, deviceId, start.cwd, slot, start.t);
      terminal.attach(slot);
      terminal.setOnline(start.online);
      terminal.connect();
    }
    const shown = terminal;
    setLive(shown);
    return () => shown.detach();
  }, [deviceId, threadId, tabId]);

  useEffect(() => live?.setOnline(online), [live, online]);
  useEffect(() => {
    if (live) Object.assign(live, { t, title });
  }, [live, t, title]);

  const { phase } = state;
  const waiting = phase === 'connecting' || phase === 'reconnecting';
  const encryptionLost = phase === 'ended' && state.reason === 'encryption-lost';
  const notice =
    phase === 'exited'
      ? t('terminal.exited', { code: state.exit.code ?? state.exit.signal ?? '–' })
      : phase === 'ended'
        ? t(END_KEYS[state.reason])
        : phase === 'failed'
          ? t(FAILURE_KEYS[state.failure])
          : null;
  const others =
    phase === 'failed' && state.failure === 'limit'
      ? openTerminals.titlesOn(deviceId)
      : [];
  const again = t(phase === 'failed' ? 'remoteDesktop.retry' : 'terminal.restart');

  return (
    <div className="nara-terminal">
      <div className="nara-terminal-bar" role="status">
        {waiting ? (
          <>
            {online && <span className="nara-working-light" aria-hidden="true" />}
            <span>
              {t(
                !online
                  ? 'remoteDesktop.offline'
                  : phase === 'connecting'
                    ? 'remoteDesktop.connecting'
                    : 'remoteDesktop.reconnecting',
              )}
            </span>
          </>
        ) : phase === 'running' || phase === 'exited' ? (
          <>
            <Lock size={12} className="nara-terminal-lock" aria-hidden="true" />
            <span>{t('terminal.encrypted')}</span>
          </>
        ) : null}
        <span className="nara-terminal-shell">{link ?? (phase === 'failed' ? null : shell)}</span>
      </div>
      <div className={`nara-terminal-body${phase === 'running' ? '' : ' is-idle'}`}>
        <div ref={slotRef} className="nara-terminal-slot" />
        {notice && (
          <div
            className={`nara-terminal-notice${encryptionLost ? ' is-warn' : ''}`}
            role={encryptionLost ? 'alert' : 'status'}
          >
            {encryptionLost && <ShieldAlert size={16} aria-hidden="true" />}
            <span className="nara-terminal-notice-text">
              {notice}
              {others.map((other) => (
                <span key={other} className="nara-terminal-other">
                  {other}
                </span>
              ))}
            </span>
            <button
              type="button"
              className="nara-icon-btn"
              title={again}
              aria-label={again}
              onClick={() => live?.restart()}
            >
              <RotateCw size={14} />
            </button>
          </div>
        )}
      </div>
      {touch && <TerminalKeys terminal={live} ready={phase === 'running'} ctrl={ctrl} />}
      {lines !== null && (
        <ActionModal
          variant="confirm"
          title={t('terminal.pasteLines')}
          titleId="nara-terminal-paste-title"
          onClose={() => live?.decideLines(false)}
          footer={
            <>
              <button
                type="button"
                className="nara-confirm-pill-cancel"
                onClick={() => live?.decideLines(false)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="nara-confirm-pill-primary"
                onClick={() => live?.decideLines(true)}
              >
                {t('thread.send')}
              </button>
            </>
          }
        >
          <pre className="nara-terminal-lines">{lines.replaceAll('\r', '\n')}</pre>
        </ActionModal>
      )}
    </div>
  );
}
