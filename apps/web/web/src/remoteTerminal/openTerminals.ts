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
import { isDeviceMissingChannelError, readHostErrorCode } from '../net/channelErrors';
import { REMOTE_TERMINAL_ENCRYPTION_REQUIRED } from '../net/remoteTerminal';
import { isRecord } from '../record';
import type { LiveTerminal } from './liveTerminal';
import { clearPageHandoff, savePageHandoff, takePageHandoff } from './pageHandoff';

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

type KeptState = 'exited' | 'gone' | 'unencrypted';

interface KeptShell extends TerminalPlace {
  deviceId: string;
  /** Empty when it had ended with the encryption before the last page went away. */
  sessionId: string;
  title: string;
  /** What was heard about it; it is taken for running until then. */
  state?: KeptState;
}

/** Stored only while no page is there, so a duplicated browser tab opens its own shells. */
const KEY = 'nara_kept_terminals_v1';
const KEPT_STATES: ReadonlySet<string> = new Set<KeptState>(['exited', 'gone', 'unencrypted']);
/** Host refusals proving a kept shell is no longer accessible or present on the computer. */
const TERMINAL_GONE_CODES: ReadonlySet<string> = new Set([
  'REMOTE_TERMINAL_NOT_FOUND',
  'REMOTE_TERMINAL_DISABLED',
  'REMOTE_DISABLED',
  'ACCESS_REVOKED',
]);

function parseKeptShell(value: unknown): KeptShell | null {
  if (!isRecord(value)) return null;
  const { threadId, tabId, deviceId, sessionId, title, state } = value;
  if (
    typeof threadId !== 'string' ||
    typeof tabId !== 'string' ||
    typeof deviceId !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof title !== 'string'
  ) {
    return null;
  }
  if (state !== undefined && (typeof state !== 'string' || !KEPT_STATES.has(state))) return null;
  const validState = state as KeptState | undefined;
  if (validState === 'unencrypted') {
    return { threadId, tabId, deviceId, sessionId: '', title, state: 'unencrypted' };
  }
  if (!sessionId) return null;
  return { threadId, tabId, deviceId, sessionId, title, ...(validState ? { state: validState } : {}) };
}

function parseKeptShells(raw: unknown): KeptShell[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = parseKeptShell(item);
    return parsed ? [parsed] : [];
  });
}

const isAt = (place: TerminalPlace) => (other: TerminalPlace) =>
  other.threadId === place.threadId && other.tabId === place.tabId;

const isActiveKept = (shell: KeptShell): boolean => !shell.state || shell.state === 'exited';

export class OpenTerminals {
  private live: LiveTerminal[] = [];
  /** Shells of the last page whose tab has not been shown yet. */
  private kept: KeptShell[] = [];
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private unsubscribe: (() => void) | undefined;

  private readonly handlePageHide = () => this.onPageHide();
  private readonly handlePageShow = (event: PageTransitionEvent) => this.onPageShow(event);

  /** When the page starts, also if no terminal is shown, or when its interface was replaced. */
  start(): void {
    this.stopWatching();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handlePageHide);
      window.addEventListener('pageshow', this.handlePageShow);
    }
    for (const shell of takePageHandoff(KEY, parseKeptShells)) {
      this.kept = [...this.kept.filter((existing) => !isAt(shell)(existing)), shell];
    }
    this.syncWatching();
  }

  /** Hands the shells to the interface that replaces this one in the same page. */
  leave(): void {
    this.stopWatching();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageHide);
      window.removeEventListener('pageshow', this.handlePageShow);
    }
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
    if (!this.live.includes(terminal)) this.live.push(terminal);
  }

  takeKept(place: TerminalPlace, deviceId: string): string | null {
    const kept = this.kept.find(isAt(place));
    if (!kept) return null;
    this.kept = this.kept.filter((shell) => shell !== kept);
    this.syncWatching();
    if (kept.deviceId !== deviceId) {
      this.closeKept(kept);
      return null;
    }
    return kept.state === 'unencrypted' || !kept.sessionId ? null : kept.sessionId;
  }

  /** Whether this tab had a shell that ended with the encryption, which it then tells once. */
  takeUnencrypted(place: TerminalPlace, deviceId: string): boolean {
    const lost = this.kept.find((shell) => shell.state === 'unencrypted' && isAt(place)(shell));
    if (!lost) return false;
    this.kept = this.kept.filter((shell) => shell !== lost);
    this.syncWatching();
    return lost.deviceId === deviceId;
  }

  end(where: (shell: TerminalPlace & { deviceId: string }) => boolean): void {
    const live = this.live.filter(where);
    const kept = this.kept.filter(where);
    this.live = this.live.filter((terminal) => !live.includes(terminal));
    this.kept = this.kept.filter((shell) => !kept.includes(shell));
    this.syncWatching();
    for (const terminal of live) terminal.end();
    for (const shell of kept) this.closeKept(shell);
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
    const shells: KeptShell[] = [...this.live, ...this.kept].flatMap((shell): KeptShell[] => {
      const { threadId, tabId, deviceId, sessionId, title } = shell;
      const state = 'keptState' in shell ? shell.keptState : 'state' in shell ? shell.state : undefined;
      if (state === 'unencrypted') {
        return [{ threadId, tabId, deviceId, sessionId: '', title, state: 'unencrypted' }];
      }
      if (!sessionId) return [];
      return [{ threadId, tabId, deviceId, sessionId, title, ...(state ? { state } : {}) }];
    });
    savePageHandoff(KEY, shells);
  }

  /** The browser brought this very page back, so its shells are no longer up for another one. */
  onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) clearPageHandoff(KEY);
  }

  private closeKept(shell: KeptShell): void {
    if (!shell.sessionId || shell.state === 'gone' || shell.state === 'unencrypted') return;
    void api
      .remoteTerminalRequest(shell.deviceId, { op: 'close', sessionId: shell.sessionId })
      .catch(() => undefined);
  }

  private stopWatching(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private syncWatching(): void {
    if (!this.kept.some(isActiveKept)) {
      this.stopWatching();
      return;
    }
    if (this.pingTimer === undefined) {
      this.pingTimer = setInterval(() => this.pingKept(), REMOTE_TERMINAL_PING_INTERVAL_MS);
    }
    if (!this.unsubscribe) {
      this.unsubscribe = api.subscribeEvents((event) => {
        if (event.type !== 'remote-terminal' || event.data.event.type !== 'encryption-lost') return;
        const { deviceId, sessionId } = event.data;
        let changed = false;
        for (const shell of this.kept) {
          if (shell.deviceId === deviceId && shell.sessionId === sessionId && shell.state !== 'gone') {
            shell.state = 'unencrypted';
            shell.sessionId = '';
            changed = true;
          }
        }
        if (changed) this.syncWatching();
      });
    }
  }

  /** A computer ends a shell that nobody asks for, after one minute in older versions. */
  private pingKept(): void {
    if (!isDocumentVisible()) return;
    for (const shell of this.kept) {
      if (!isActiveKept(shell)) continue;
      const { deviceId, sessionId } = shell;
      api.remoteTerminalRequest(deviceId, { op: 'ping', sessionId }).then(
        (reply) => {
          if (!this.kept.includes(shell)) return;
          if (parseRemoteTerminalPingReply(reply)?.status === 'exited') shell.state ??= 'exited';
        },
        (error: unknown) => {
          if (!this.kept.includes(shell)) return;
          const code = readHostErrorCode(error);
          // Without encryption the computer was told to end it.
          if (code === REMOTE_TERMINAL_ENCRYPTION_REQUIRED) {
            shell.state = 'unencrypted';
            shell.sessionId = '';
            this.syncWatching();
          } else if (
            shell.state !== 'unencrypted' &&
            ((code !== undefined && TERMINAL_GONE_CODES.has(code)) || isDeviceMissingChannelError(error))
          ) {
            shell.state = 'gone';
            this.syncWatching();
          }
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
