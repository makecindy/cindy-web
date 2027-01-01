/** A shell on a device inside a thread tab. The emulator is the one Cindy Desktop uses. */
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { Lock, RotateCw, ShieldAlert } from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { REMOTE_TERMINAL_MAX_COLS, REMOTE_TERMINAL_MAX_ROWS } from '@cindy/device-link';
import { api } from '../api';
import { isDocumentVisible } from '../browserUtils';
import { useI18n, type MessageKey } from '../i18n';
import { keepTerminalSession, takeTerminalSession } from '../remoteTerminal/keptSession';
import {
  RemoteTerminalSession,
  type TerminalEnd,
  type TerminalFailure,
  type TerminalScreenNote,
  type TerminalState,
} from '../remoteTerminal/session';
import { detectIsMac } from '../shortcuts';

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

const NOTE_KEYS: Record<TerminalScreenNote, MessageKey> = {
  truncated: 'terminal.truncated',
  'new-shell': 'terminal.closedIdle',
};

/** The canvas of Cindy Desktop, which is dark in every theme: shells pick colors for it. */
const CANVAS = {
  background: '#1c1c1c',
  foreground: '#e6e6e6',
  cursor: '#e6e6e6',
  cursorAccent: '#1c1c1c',
  selectionBackground: '#3a4a5a',
};

export function TerminalPane({
  deviceId,
  online,
  cwd,
  place,
}: {
  deviceId: string;
  online: boolean;
  cwd: string | null;
  /** The thread tab this is, by which a reloaded page finds its shell again. */
  place: string;
}) {
  const { t } = useI18n();
  const slotRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<RemoteTerminalSession | null>(null);
  const [state, setState] = useState<TerminalState>({ phase: 'connecting' });
  const [shell, setShell] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const textRef = useRef(t);
  textRef.current = t;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  // Only where the shell starts: a task that moves to another folder keeps its terminal.
  const cwdRef = useRef(cwd);

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    Terminal.strings.promptLabel = textRef.current('thread.tab.terminal');
    const terminal = new Terminal({
      fontFamily: getComputedStyle(slot).fontFamily,
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollback: 5000,
      theme: CANVAS,
      // The text of a link says nothing about where it leads, so its address shows while hovering.
      linkHandler: {
        activate: (_event, url) => {
          if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
        },
        hover: (_event, url) => setLink(url),
        leave: () => setLink(null),
      },
    });
    terminal.attachCustomKeyEventHandler((event) => {
      // As in Cindy Desktop, Ctrl+C copies while something is selected, and interrupts otherwise.
      const copies =
        !detectIsMac() &&
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'c' &&
        terminal.hasSelection();
      if (copies && event.type === 'keydown') setTimeout(() => terminal.clearSelection());
      return !copies;
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(slot);
    const fit = () => {
      if (slot.clientWidth <= 0 || slot.clientHeight <= 0) return;
      const fitting = fitAddon.proposeDimensions();
      if (!fitting?.cols || !fitting.rows) return;
      // The shell has limits, and both must wrap at the same column.
      terminal.resize(
        Math.min(fitting.cols, REMOTE_TERMINAL_MAX_COLS),
        Math.min(fitting.rows, REMOTE_TERMINAL_MAX_ROWS),
      );
    };
    fit();

    let repeating = 0;
    const session = new RemoteTerminalSession({
      deviceId,
      ...(cwdRef.current ? { cwd: cwdRef.current } : {}),
      takeKeptSession: () => takeTerminalSession(place),
      screen: {
        size: () => ({ cols: terminal.cols, rows: terminal.rows }),
        write: (data, repeated) => {
          if (!repeated) return terminal.write(data);
          repeating += 1;
          terminal.write(data, () => (repeating -= 1));
        },
        reset: (note) => {
          terminal.reset();
          if (note) terminal.write(`\x1b[2m${textRef.current(NOTE_KEYS[note])}\x1b[0m\r\n`);
        },
      },
      request: (request) => api.remoteTerminalRequest(deviceId, request),
      onEvent: (listener) =>
        api.subscribeEvents((event) => {
          if (event.type === 'remote-terminal') listener(event.data);
        }),
      onState: (next, shellName) => {
        setState(next);
        setShell(shellName);
      },
      isVisible: isDocumentVisible,
    });
    sessionRef.current = session;
    session.setOnline(onlineRef.current);

    // The emulator answers questions in the output, and an answer given twice would be typed in.
    const input = terminal.onData((data) => {
      if (repeating === 0) session.write(data);
    });
    const resized = terminal.onResize(() => session.resize());
    const observer = new ResizeObserver(fit);
    observer.observe(slot);
    const onVisible = () => void session.ping();
    document.addEventListener('visibilitychange', onVisible);
    const onLeave = () => {
      if (session.id) keepTerminalSession(place, session.id);
    };
    // The browser brought this very page back, so its shell is no longer up for another one.
    const onReturn = (event: PageTransitionEvent) => {
      if (event.persisted) takeTerminalSession(place);
    };
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onReturn);
    terminal.focus();
    // Not at once: React mounts twice in development, and leaving the tab ends the shell.
    const start = setTimeout(() => void session.connect());
    return () => {
      clearTimeout(start);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onReturn);
      observer.disconnect();
      input.dispose();
      resized.dispose();
      session.dispose();
      sessionRef.current = null;
      // A new terminal measures itself in a timer, which fails once it is disposed.
      setTimeout(() => terminal.dispose());
    };
  }, [deviceId, place]);

  useEffect(() => sessionRef.current?.setOnline(online), [online]);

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
  const again = t(phase === 'failed' ? 'remoteDesktop.retry' : 'terminal.restart');

  return (
    <div className="nara-terminal" data-terminal-active={phase === 'running' || waiting}>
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
        <div ref={slotRef} className="nara-terminal-screen" />
        {notice && (
          <div
            className={`nara-terminal-notice${encryptionLost ? ' is-warn' : ''}`}
            role={encryptionLost ? 'alert' : 'status'}
          >
            {encryptionLost && <ShieldAlert size={16} aria-hidden="true" />}
            <span>{notice}</span>
            <button
              type="button"
              className="nara-icon-btn"
              title={again}
              aria-label={again}
              onClick={() => {
                void sessionRef.current?.restart();
                slotRef.current?.querySelector('textarea')?.focus();
              }}
            >
              <RotateCw size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
