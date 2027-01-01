/** An emulator with its shell. It outlives the pane that shows it. */
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { REMOTE_TERMINAL_MAX_COLS, REMOTE_TERMINAL_MAX_ROWS } from '@cindy/device-link';
import { api } from '../api';
import { isDocumentVisible } from '../browserUtils';
import type { useI18n } from '../i18n';
import { detectIsMac } from '../shortcuts';
import { controlKey, pastedText } from './input';
import { renewScreen } from './renewScreen';
import { openTerminals, type TerminalPlace } from './openTerminals';
import { RemoteTerminalSession, type TerminalState } from './session';

type Translate = ReturnType<typeof useI18n>['t'];

export interface TerminalView {
  state: TerminalState;
  shell: string | null;
  /** The address of the link under the pointer. */
  link: string | null;
  /** Ctrl was tapped and holds for the next key. */
  ctrl: boolean;
  /** Pasted lines that would run at once, until the user agrees. */
  lines: string | null;
}

export const STARTING: TerminalView = {
  state: { phase: 'connecting' },
  shell: null,
  link: null,
  ctrl: false,
  lines: null,
};

/** The canvas of Cindy Desktop, which is dark in every theme: shells pick colors for it. */
const CANVAS = {
  background: '#1c1c1c',
  foreground: '#e6e6e6',
  cursor: '#e6e6e6',
  cursorAccent: '#1c1c1c',
  selectionBackground: '#3a4a5a',
};

export class LiveTerminal implements TerminalPlace {
  readonly threadId: string;
  readonly tabId: string;
  readonly deviceId: string;
  /** The task, as the message about too many terminals names it. */
  title = '';
  view = STARTING;

  private readonly element = document.createElement('div');
  private readonly terminal: Terminal;
  private readonly session: RemoteTerminalSession;
  private readonly observer: ResizeObserver;
  private readonly listeners = new Set<() => void>();
  private ended = false;
  /** Changes when the tab is left or the shell stops running. */
  private stay = 0;

  constructor(
    { threadId, tabId }: TerminalPlace,
    deviceId: string,
    cwd: string | null,
    slot: HTMLElement,
    public t: Translate,
  ) {
    this.threadId = threadId;
    this.tabId = tabId;
    this.deviceId = deviceId;
    this.element.className = 'nara-terminal-screen';
    slot.append(this.element);

    Terminal.strings.promptLabel = t('thread.tab.terminal');
    const terminal = new Terminal({
      fontFamily: getComputedStyle(this.element).fontFamily,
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
        hover: (_event, url) => this.show({ link: url }),
        leave: () => this.show({ link: null }),
      },
    });
    this.terminal = terminal;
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
    terminal.open(this.element);
    const fit = () => {
      // Out of sight it has no size, and keeps the one it had.
      if (this.element.clientWidth <= 0 || this.element.clientHeight <= 0) return;
      const fitting = fitAddon.proposeDimensions();
      if (!fitting?.cols || !fitting.rows) return;
      // The shell has limits, and both must wrap at the same column.
      terminal.resize(
        Math.min(fitting.cols, REMOTE_TERMINAL_MAX_COLS),
        Math.min(fitting.rows, REMOTE_TERMINAL_MAX_ROWS),
      );
    };
    fit();

    let renewal = Promise.resolve();
    this.session = new RemoteTerminalSession({
      deviceId,
      ...(cwd ? { cwd } : {}),
      takeKeptSession: () => openTerminals.takeKept(this, deviceId),
      screen: {
        size: () => ({ cols: terminal.cols, rows: terminal.rows }),
        write: (data) =>
          renewal.then(() => new Promise((resolve) => terminal.write(data, resolve))),
        reset: (note) => {
          if (note === 'new-shell') {
            renewal = renewal.then(() => renewScreen(terminal, this.t('terminal.closedIdle')));
            return;
          }
          void renewal.then(() => {
            terminal.reset();
            if (note) terminal.write(`\x1b[2m${this.t('terminal.truncated')}\x1b[0m\r\n`);
          });
        },
      },
      request: (request) => api.remoteTerminalRequest(deviceId, request),
      onEvent: (listener) =>
        api.subscribeEvents((event) => {
          if (event.type === 'remote-terminal') listener(event.data);
        }),
      onState: (state, shell) => {
        const running = state.phase === 'running';
        if (!running) this.stay += 1;
        this.show({ state, shell, ...(running ? {} : { ctrl: false, lines: null }) });
      },
      isVisible: isDocumentVisible,
    });
    terminal.onData((data) => this.type(data));
    this.element.addEventListener(
      'paste',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.paste(event.clipboardData?.getData('text/plain') ?? '');
      },
      true,
    );
    terminal.onResize(() => this.session.resize());
    this.observer = new ResizeObserver(fit);
    this.observer.observe(this.element);
    document.addEventListener('visibilitychange', this.onVisible);
    openTerminals.add(this);
  }

  get sessionId(): string | null {
    return this.session.id;
  }

  /** A shell runs, or is about to. */
  get busy(): boolean {
    return ['connecting', 'running', 'reconnecting'].includes(this.view.state.phase);
  }

  /** State carried across a reload or UI swap when not actively running. */
  get keptState(): 'exited' | 'unencrypted' | undefined {
    const { state } = this.view;
    if (state.phase === 'exited') return 'exited';
    if (state.phase === 'ended' && state.reason === 'encryption-lost') return 'unencrypted';
    return undefined;
  }

  connect(): void {
    if (openTerminals.takeUnencrypted(this, this.deviceId)) this.session.finish('encryption-lost');
    else void this.session.connect();
  }

  restart(): void {
    if (this.ended) {
      this.ended = false;
      openTerminals.add(this);
    }
    void this.session.restart();
    this.terminal.focus();
  }

  paste(raw: string): void {
    if (this.view.state.phase !== 'running') return;
    const text = pastedText(raw);
    if (text.includes('\r') && !this.terminal.modes.bracketedPasteMode) {
      this.show({ lines: text, ctrl: false });
    } else if (text) {
      this.sendPasted(text);
    }
  }

  /** Pastes what arrives later, unless another tab was shown or the shell stopped meanwhile. */
  async pasteFrom(text: Promise<string>): Promise<void> {
    const { stay } = this;
    const arrived = await text;
    if (stay === this.stay) this.paste(arrived);
  }

  /** The answer to whether the pasted lines may run. */
  decideLines(send: boolean): void {
    const { lines } = this.view;
    this.show({ lines: null });
    if (send && lines) this.sendPasted(lines);
  }

  toggleCtrl(): void {
    this.show({ ctrl: !this.view.ctrl });
    this.terminal.focus();
  }

  press(data: string): void {
    this.show({ ctrl: false });
    this.terminal.input(data);
  }

  /** `letter` ends the sequence of the key; the running program chooses how it starts. */
  pressArrow(letter: string): void {
    this.press(`\x1b${this.terminal.modes.applicationCursorKeysMode ? 'O' : '['}${letter}`);
  }

  setOnline(online: boolean): void {
    this.session.setOnline(online);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  attach(slot: HTMLElement): void {
    if (this.element.parentElement !== slot) {
      slot.append(this.element);
      // Leaving the page moved the scroll bar to the top. The emulator only puts it back after
      // a change of its own position, and without that the output cannot be scrolled.
      const line = this.terminal.buffer.active.viewportY > 0 ? -1 : 1;
      this.terminal.scrollLines(line);
      this.terminal.scrollLines(-line);
    }
    this.terminal.focus();
  }

  detach(): void {
    this.stay += 1;
    this.element.remove();
    if (this.ended) {
      this.dispose();
      return;
    }
    // Without a shell there is nothing to keep, and the next look at the tab tries again.
    if (this.view.state.phase === 'failed') {
      openTerminals.end((place) => place === this);
      return;
    }
    this.show({ link: null, ctrl: false, lines: null });
    // Nobody tells it about the computer while it is out of sight, so it tries by itself.
    this.session.setOnline(true);
  }

  /** Ends the shell. The emulator stays for as long as a pane shows it. */
  end(): void {
    this.ended = true;
    if (this.element.parentElement) this.session.finish();
    else this.dispose();
  }

  /** Lets go of the shell, which another page or interface returns to. */
  leave(): void {
    this.session.release();
    this.dispose();
  }

  private type(data: string): void {
    // Some touch keyboards insert their clipboard as if it was typed.
    if (data.length > 1 && !data.startsWith('\x1b') && /[\r\n]/.test(data)) {
      this.paste(data);
      return;
    }
    const held = this.view.ctrl && data.length === 1;
    if (held) this.show({ ctrl: false });
    this.session.write((held && controlKey(data)) || data);
  }

  private sendPasted(text: string): void {
    // A program that can tell pasted lines from typed ones does not run them.
    const marked = this.terminal.modes.bracketedPasteMode;
    this.terminal.scrollToBottom();
    this.show({ ctrl: false });
    this.session.write(marked ? `\x1b[200~${text}\x1b[201~` : text);
  }

  private show(change: Partial<TerminalView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  private readonly onVisible = () => void this.session.ping();

  private dispose(): void {
    document.removeEventListener('visibilitychange', this.onVisible);
    this.observer.disconnect();
    this.session.dispose();
    this.element.remove();
    // A new terminal measures itself in a timer, which fails once it is disposed.
    setTimeout(() => this.terminal.dispose());
  }
}
