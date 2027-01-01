/**
 * The terminals of this page. One runs until its thread tab is closed, also while another tab or
 * task is shown, and is handed to the next page when the browser tab reloads.
 */
import {
  REMOTE_TERMINAL_PING_INTERVAL_MS,
  parseRemoteTerminalPingReply,
} from '@cindy/device-link';
import { api } from '../api';
import { isDocumentVisible } from '../browserUtils';
import { REMOTE_TERMINAL_ENCRYPTION_REQUIRED } from '../net/remoteTerminal';
import { isRecord } from '../record';
import type { LiveTerminal } from './liveTerminal';

/** The thread tab a terminal belongs to. */
export interface TerminalPlace {
  threadId: string;
  tabId: string;
}

/** Where the terminal of a computer's own page is. */
export const computerPlace = (deviceId: string): TerminalPlace => ({
  threadId: `computer:${deviceId}`,
  tabId: 'terminal',
});

interface KeptShell extends TerminalPlace {
  deviceId: string;
  /** Empty when it had ended with the encryption before the last page went away. */
  sessionId: string;
  title: string;
  /** What was heard about it; it is taken for running until then. */
  state?: 'exited' | 'gone' | 'unencrypted';
}

/** Stored only while no page is there, so a duplicated browser tab opens its own shells. */
const KEY = 'nara_kept_terminals_v1';

function shellsOfLastPage(): KeptShell[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    sessionStorage.removeItem(KEY);
    if (!Array.isArray(stored)) return [];
    return stored.filter(
      (shell): shell is KeptShell =>
        isRecord(shell) &&
        [shell.threadId, shell.tabId, shell.deviceId, shell.sessionId, shell.title].every(
          (value) => typeof value === 'string',
        ),
    );
  } catch {
    return [];
  }
}

const isAt = (place: TerminalPlace) => (other: TerminalPlace) =>
  other.threadId === place.threadId && other.tabId === place.tabId;

export class OpenTerminals {
  private live: LiveTerminal[] = [];
  /** Shells of the last page whose tab has not been shown yet. */
  private kept: KeptShell[] = [];
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private unsubscribe: (() => void) | undefined;

  /** When the page starts, also if no terminal is shown, or when its interface was replaced. */
  start(): void {
    this.kept = shellsOfLastPage();
    if (this.kept.length > 0) {
      this.pingTimer = setInterval(() => this.pingKept(), REMOTE_TERMINAL_PING_INTERVAL_MS);
      this.unsubscribe = api.subscribeEvents((event) => {
        if (event.type !== 'remote-terminal' || event.data.event.type !== 'encryption-lost') return;
        const { deviceId, sessionId } = event.data;
        const lost = this.kept.find(
          (shell) => shell.deviceId === deviceId && shell.sessionId === sessionId,
        );
        if (lost) lost.state = 'unencrypted';
      });
    }
  }

  /** Hands the shells to the interface that replaces this one in the same page. */
  leave(): void {
    clearInterval(this.pingTimer);
    this.unsubscribe?.();
    this.onPageHide();
    for (const terminal of this.live) terminal.leave();
    this.live = [];
    this.kept = [];
  }

  /** Whether something runs that a reload could end. */
  get busy(): boolean {
    return this.live.some(({ busy }) => busy) || this.kept.some(({ state }) => !state);
  }

  find(place: TerminalPlace): LiveTerminal | undefined {
    return this.live.find(isAt(place));
  }

  add(terminal: LiveTerminal): void {
    this.live.push(terminal);
  }

  takeKept(place: TerminalPlace, deviceId: string): string | null {
    const kept = this.kept.find(isAt(place));
    this.kept = this.kept.filter((shell) => shell !== kept);
    return kept?.deviceId === deviceId ? kept.sessionId : null;
  }

  /** Whether this tab had a shell that ended with the encryption, which it then tells once. */
  takeUnencrypted(place: TerminalPlace): boolean {
    const lost = this.kept.find((shell) => shell.state === 'unencrypted' && isAt(place)(shell));
    this.kept = this.kept.filter((shell) => shell !== lost);
    return lost !== undefined;
  }

  end(where: (shell: TerminalPlace & { deviceId: string }) => boolean): void {
    const live = this.live.filter(where);
    const kept = this.kept.filter(where);
    this.live = this.live.filter((terminal) => !live.includes(terminal));
    this.kept = this.kept.filter((shell) => !kept.includes(shell));
    for (const terminal of live) terminal.end();
    for (const { deviceId, sessionId } of kept) {
      if (!sessionId) continue;
      void api.remoteTerminalRequest(deviceId, { op: 'close', sessionId }).catch(() => undefined);
    }
  }

  /** The tasks that have a shell on this computer. */
  titlesOn(deviceId: string): string[] {
    const shells = [...this.live, ...this.kept].filter(
      (shell) =>
        shell.deviceId === deviceId &&
        shell.sessionId &&
        !('state' in shell && shell.state && shell.state !== 'exited'),
    );
    return [...new Set(shells.map(({ title }) => title))];
  }

  onPageHide(): void {
    const shells = [...this.live, ...this.kept].flatMap((shell) => {
      const { threadId, tabId, deviceId, sessionId, title } = shell;
      const place = { threadId, tabId, deviceId, title };
      if ('unencrypted' in shell ? shell.unencrypted : shell.state === 'unencrypted') {
        return [{ ...place, sessionId: sessionId ?? '', state: 'unencrypted' }];
      }
      return sessionId ? [{ ...place, sessionId }] : [];
    });
    try {
      if (shells.length > 0) sessionStorage.setItem(KEY, JSON.stringify(shells));
    } catch {
      // The next page opens new shells.
    }
  }

  /** The browser brought this very page back, so its shells are no longer up for another one. */
  onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) sessionStorage.removeItem(KEY);
  }

  /** A computer ends a shell that nobody asks for, after one minute in older versions. */
  private pingKept(): void {
    if (!isDocumentVisible()) return;
    for (const shell of this.kept) {
      if (shell.state && shell.state !== 'exited') continue;
      api.remoteTerminalRequest(shell.deviceId, { op: 'ping', sessionId: shell.sessionId }).then(
        (reply) => {
          if (parseRemoteTerminalPingReply(reply)?.status === 'exited') shell.state ??= 'exited';
        },
        (error: { deviceAnswered?: unknown; code?: unknown }) => {
          // Without encryption the computer was told to end it.
          if (error.code === REMOTE_TERMINAL_ENCRYPTION_REQUIRED) shell.state = 'unencrypted';
          else if (error.deviceAnswered === true && shell.state !== 'unencrypted') shell.state = 'gone';
        },
      );
    }
  }
}

export const openTerminals = new OpenTerminals();

/** Ends the terminal on a computer's own page. */
export function endComputerTerminal(deviceId: string): void {
  const { threadId } = computerPlace(deviceId);
  openTerminals.end((place) => place.threadId === threadId);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => openTerminals.onPageHide());
  window.addEventListener('pageshow', (event) => openTerminals.onPageShow(event));
}
