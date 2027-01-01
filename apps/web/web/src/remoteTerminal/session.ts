/**
 * One shell on a computer, as `apps/mobile/src/remote-terminal/RemoteTerminalScreen.tsx` runs it.
 *
 * Output arrives as numbered pushes. Whenever some are missing, `read` fetches everything after the
 * last number shown, so a push that does not fit is dropped instead of kept.
 */
import {
  REMOTE_TERMINAL_MAX_INPUT_BYTES,
  REMOTE_TERMINAL_PING_INTERVAL_MS,
  parseRemoteTerminalOpenReply,
  parseRemoteTerminalPingReply,
  parseRemoteTerminalReadReply,
  remoteTerminalPushDataChunks,
  type RemoteTerminalExitInfo,
  type RemoteTerminalOpenReply,
  type RemoteTerminalOutputChunk,
} from '@cindy/device-link';
import { randomUuid } from '../net/browserCrypto';
import { isDeviceMissingChannelError, readHostErrorCode } from '../net/channelErrors';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  REMOTE_TERMINAL_STORAGE_REQUIRED,
  type RemoteTerminalEvent,
  type WebTerminalRequest,
} from '../net/remoteTerminal';

export type TerminalFailure =
  | 'encryption'
  | 'storage'
  | 'upgrade'
  | 'disabled'
  | 'remoteControlDisabled'
  | 'revoked'
  | 'limit'
  | 'offline'
  | 'generic';

export type TerminalEnd = 'encryption-lost' | 'idle-timeout' | 'closed';

export type TerminalState =
  | { phase: 'connecting' | 'running' | 'reconnecting' }
  | { phase: 'exited'; exit: RemoteTerminalExitInfo }
  | { phase: 'ended'; reason: TerminalEnd }
  | { phase: 'failed'; failure: TerminalFailure };

/** Why the screen changes: output was skipped, or a new shell follows the output of an idle one. */
export type TerminalScreenNote = 'truncated' | 'new-shell';

export interface TerminalScreen {
  size(): { cols: number; rows: number };
  /** Settles once the emulator has read it, and given its answers to what it asks. */
  write(data: string): Promise<void>;
  reset(note?: TerminalScreenNote): void;
}

export interface TerminalSessionPorts {
  deviceId: string;
  cwd?: string;
  /** The shell an earlier page left running, if any. */
  takeKeptSession?(): string | null;
  screen: TerminalScreen;
  request(request: WebTerminalRequest): Promise<unknown>;
  onEvent(listener: (event: RemoteTerminalEvent) => void): () => void;
  onState(state: TerminalState, shell: string | null): void;
  /** As in Cindy Mobile, a terminal nobody looks at is left to the computer's idle limit. */
  isVisible(): boolean;
}

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const RESIZE_DEBOUNCE_MS = 150;
const MAX_EARLY_EVENTS = 64;
const UNKNOWN_EXIT: RemoteTerminalExitInfo = { code: null, signal: null };

const encoder = new TextEncoder();

/** The longest start of `text` that fits one request, never splitting a character. */
export function takeInput(text: string): string {
  let end = Math.min(text.length, REMOTE_TERMINAL_MAX_INPUT_BYTES);
  while (encoder.encode(text.slice(0, end)).byteLength > REMOTE_TERMINAL_MAX_INPUT_BYTES) {
    end = Math.floor(end * 0.75);
  }
  const last = text.charCodeAt(end - 1);
  const splits = end < text.length && last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splits ? end - 1 : end);
}

function failureOf(error: unknown): TerminalFailure | 'gone' {
  if (isDeviceMissingChannelError(error)) return 'upgrade';
  switch (readHostErrorCode(error)) {
    case REMOTE_TERMINAL_ENCRYPTION_REQUIRED:
      return 'encryption';
    case REMOTE_TERMINAL_STORAGE_REQUIRED:
      return 'storage';
    case 'REMOTE_TERMINAL_DISABLED':
      return 'disabled';
    case 'REMOTE_DISABLED':
      return 'remoteControlDisabled';
    case 'ACCESS_REVOKED':
      return 'revoked';
    case 'REMOTE_TERMINAL_LIMIT':
      return 'limit';
    case 'REMOTE_TERMINAL_NOT_FOUND':
      return 'gone';
    default:
      return (error as { deviceAnswered?: unknown } | null)?.deviceAnswered === true
        ? 'generic'
        : 'offline';
  }
}

function readable<T>(reply: T | null): T {
  if (reply) return reply;
  throw Object.assign(new Error('Unreadable terminal answer'), { deviceAnswered: true });
}

export class RemoteTerminalSession {
  private state: TerminalState = { phase: 'connecting' };
  private shell: string | null = null;
  private sessionId: string | null = null;
  private generation: string | null = null;
  /** The shell was running before, in this page or an earlier one. */
  private returning = false;
  /** The last shell ended by the idle limit, and its output is still on the screen. */
  private idled = false;
  /** Number of the last output shown, and of the last one known to exist. */
  private shown = 0;
  private known = 0;
  /**
   * Number of the last output an earlier page may have shown. That page has answered what it asked
   * the emulator, so input is taken only after it, or a second answer would be typed in.
   */
  private repeatedUntil = 0;
  private exit: RemoteTerminalExitInfo | null = null;
  private used = false;
  /** Pushes that overtook the answer to `open`. */
  private early: RemoteTerminalEvent[] = [];
  /** Answers that belong to an older attempt are ignored. */
  private attempt = 0;
  private reading = false;
  private sending = false;
  private input = '';
  private online = true;
  /** Somebody else goes on with the shell. */
  private released = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly pingTimer: ReturnType<typeof setInterval>;
  private readonly unsubscribe: () => void;

  constructor(private readonly ports: TerminalSessionPorts) {
    this.unsubscribe = ports.onEvent((event) => this.receive(event));
    this.pingTimer = setInterval(() => void this.ping(), REMOTE_TERMINAL_PING_INTERVAL_MS);
  }

  get id(): string | null {
    return this.sessionId;
  }

  /** Opens a shell, or returns to the one that is still running. */
  async connect(): Promise<void> {
    const attempt = this.nextAttempt();
    if (!this.sessionId) {
      this.sessionId = this.ports.takeKeptSession?.() ?? null;
      this.returning = this.sessionId !== null;
    }
    const sessionId = (this.sessionId ??= randomUuid());
    this.setState({ phase: this.returning ? 'reconnecting' : 'connecting' });
    try {
      const { cwd, screen } = this.ports;
      const reply = await this.ports.request({
        op: 'open',
        sessionId,
        ...(cwd ? { cwd } : {}),
        ...screen.size(),
      });
      if (attempt !== this.attempt) {
        // Given up while the computer was still starting it.
        if (sessionId !== this.sessionId && !this.released) this.close(sessionId);
        return;
      }
      const opened = readable(parseRemoteTerminalOpenReply(reply));
      if (!opened.reattached && (this.returning || this.idled)) screen.reset('new-shell');
      else if (this.used && opened.generation !== this.generation) screen.reset();
      this.idled = false;
      await this.adopt(opened, attempt);
      if (attempt === this.attempt) this.retries = 0;
    } catch (error) {
      this.fail(error, attempt);
    }
  }

  /** A new shell after the last one ended, or another try. */
  async restart(): Promise<void> {
    const sessionId = this.sessionId;
    if (this.state.phase !== 'exited' || !sessionId) return this.connect();
    const attempt = this.nextAttempt();
    this.setState({ phase: 'connecting' });
    try {
      const { screen } = this.ports;
      const reply = await this.ports.request({ op: 'restart', sessionId, ...screen.size() });
      if (attempt !== this.attempt) return;
      const opened = readable(parseRemoteTerminalOpenReply(reply));
      screen.reset();
      await this.adopt(opened, attempt);
    } catch (error) {
      this.fail(error, attempt);
    }
  }

  write(data: string): void {
    if (this.state.phase !== 'running') return;
    this.input += data;
    void this.sendInput();
  }

  resize(): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      if (this.state.phase !== 'running' || !this.sessionId) return;
      const attempt = this.attempt;
      this.ports
        .request({ op: 'resize', sessionId: this.sessionId, ...this.ports.screen.size() })
        .catch((error: unknown) => this.fail(error, attempt));
    }, RESIZE_DEBOUNCE_MS);
  }

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    const { state } = this;
    if (!online) {
      if (state.phase === 'running') this.waitToReconnect();
    } else if (
      state.phase === 'reconnecting' ||
      (state.phase === 'failed' && state.failure === 'offline')
    ) {
      void this.connect();
    }
  }

  /** Also asks for output that was missed, so call it when the page is looked at again. */
  async ping(): Promise<void> {
    if (this.state.phase !== 'running' || !this.sessionId || !this.ports.isVisible()) return;
    const attempt = this.attempt;
    try {
      const reply = parseRemoteTerminalPingReply(
        await this.ports.request({ op: 'ping', sessionId: this.sessionId }),
      );
      if (!reply || attempt !== this.attempt) return;
      if (reply.status === 'exited') this.exit = reply.exit ?? UNKNOWN_EXIT;
      this.known = Math.max(this.known, reply.cursor ?? 0);
      if (this.shown < this.known || this.exit) this.catchUp();
    } catch (error) {
      this.fail(error, attempt);
    }
  }

  dispose(): void {
    const sessionId = this.sessionId;
    this.stop();
    if (sessionId) this.close(sessionId);
  }

  /** Ends the shell, and says so. */
  finish(reason: TerminalEnd = 'closed'): void {
    const { sessionId } = this;
    this.end(reason);
    if (sessionId) this.close(sessionId);
  }

  /** Stops, and leaves the shell running. */
  release(): void {
    this.released = true;
    this.stop();
  }

  private stop(): void {
    this.forget();
    this.unsubscribe();
    clearInterval(this.pingTimer);
    clearTimeout(this.resizeTimer);
  }

  private nextAttempt(): number {
    clearTimeout(this.retryTimer);
    this.reading = false;
    this.early = [];
    return ++this.attempt;
  }

  private forget(): void {
    this.nextAttempt();
    this.sessionId = null;
    this.generation = null;
    this.returning = false;
  }

  private setState(state: TerminalState): void {
    this.state = state;
    if (state.phase !== 'running') this.input = '';
    this.ports.onState(state, this.shell);
  }

  private close(sessionId: string): void {
    void this.ports.request({ op: 'close', sessionId }).catch(() => undefined);
  }

  private async adopt(opened: RemoteTerminalOpenReply, attempt: number): Promise<void> {
    // Of the same shell, pushes may already have told more than this answer knows.
    if (opened.generation !== this.generation) {
      this.shown = 0;
      this.known = 0;
      this.exit = null;
      this.repeatedUntil = opened.reattached ? opened.cursor : 0;
    }
    this.generation = opened.generation;
    this.returning = true;
    this.known = Math.max(this.known, opened.cursor);
    if (opened.status === 'exited') this.exit = opened.exit ?? UNKNOWN_EXIT;
    this.shell = opened.shellDisplayName;
    const { early } = this;
    this.early = [];
    if (this.shown < this.known) await this.read(attempt);
    else this.settle();
    for (const event of early) this.receive(event);
  }

  private settle(): void {
    if (this.exit) {
      this.setState({ phase: 'exited', exit: this.exit });
    } else if (this.state.phase !== 'running') {
      this.setState({ phase: 'running' });
      this.resize();
    }
  }

  private async show(chunks: readonly RemoteTerminalOutputChunk[]): Promise<void> {
    const unseen = chunks.filter(({ seq }) => seq > this.shown);
    if (unseen.length === 0) return;
    this.used = true;
    this.shown = unseen[unseen.length - 1]!.seq;
    await this.ports.screen.write(unseen.map(({ data }) => data).join(''));
  }

  /** Fetches what follows the last output shown, until nothing is missing. */
  private async read(attempt: number): Promise<void> {
    if (this.reading || !this.sessionId || !this.generation) return;
    this.reading = true;
    let incomplete = true;
    while (incomplete) {
      const before = this.shown;
      const raw = await this.ports.request({
        op: 'read',
        sessionId: this.sessionId,
        cursor: before,
        generation: this.generation,
      });
      if (attempt !== this.attempt) return;
      const reply = readable(parseRemoteTerminalReadReply(raw));
      if (reply.resetRequired) {
        this.ports.screen.reset(reply.truncated ? 'truncated' : undefined);
        this.shown = 0;
      }
      const { repeatedUntil } = this;
      const repeated = this.show(reply.chunks.filter(({ seq }) => seq <= repeatedUntil));
      if (before < repeatedUntil) {
        await repeated;
        if (attempt !== this.attempt) return;
      }
      void this.show(reply.chunks);
      this.shown = Math.max(this.shown, reply.cursor);
      if (reply.exit) this.exit = reply.exit;
      incomplete = (reply.hasMore || this.shown < this.known) && this.shown !== before;
    }
    this.known = this.shown;
    this.reading = false;
    this.settle();
  }

  private catchUp(): void {
    const { attempt } = this;
    void this.read(attempt).catch((error: unknown) => this.fail(error, attempt));
  }

  private receive(push: RemoteTerminalEvent): void {
    if (push.deviceId !== this.ports.deviceId || push.sessionId !== this.sessionId) return;
    const { event } = push;
    if (event.type === 'encryption-lost') {
      this.end('encryption-lost');
      return;
    }
    if (push.generation !== this.generation) {
      this.early.push(push);
      if (this.early.length > MAX_EARLY_EVENTS) this.early.shift();
      return;
    }
    switch (event.type) {
      case 'closed':
        if (event.reason === 'disabled' || event.reason === 'revoked') {
          this.forget();
          this.setState({ phase: 'failed', failure: event.reason });
        } else {
          this.end(event.reason === 'idle-timeout' ? 'idle-timeout' : 'closed');
        }
        return;
      case 'data': {
        const chunks = remoteTerminalPushDataChunks(event);
        if (chunks.length > 0 && chunks[0]!.seq <= this.shown + 1) void this.show(chunks);
        this.known = Math.max(this.known, event.seq);
        if (this.shown < this.known) this.catchUp();
        return;
      }
      case 'exit':
        this.exit = event.exit;
        this.known = Math.max(this.known, event.cursor ?? 0);
        if (event.cursor !== undefined && event.cursor <= this.shown) this.settle();
        else this.catchUp();
    }
  }

  /** One request at a time, so that keys reach the shell in the order they were typed. */
  private async sendInput(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    while (this.input && this.sessionId) {
      const data = takeInput(this.input);
      this.input = this.input.slice(data.length);
      const { attempt } = this;
      try {
        await this.ports.request({ op: 'write', sessionId: this.sessionId, data });
      } catch (error) {
        // It may have arrived, so it is not sent again. Leaving `running` drops what was typed after
        // it; an answer from before a reconnection must not drop what was typed since.
        this.fail(error, attempt);
      }
    }
    this.sending = false;
  }

  private end(reason: TerminalEnd): void {
    this.forget();
    this.idled = reason === 'idle-timeout';
    this.setState({ phase: 'ended', reason });
  }

  private fail(error: unknown, attempt: number): void {
    const { sessionId, returning } = this;
    if (attempt !== this.attempt || !sessionId) return;
    const failure = failureOf(error);
    if (this.state.phase === 'running' && failure === 'gone') {
      void this.connect();
      return;
    }
    if (returning && failure === 'offline') {
      this.waitToReconnect();
      return;
    }
    this.close(sessionId);
    if (this.generation && failure === 'encryption') {
      this.end('encryption-lost');
      return;
    }
    this.forget();
    this.setState({ phase: 'failed', failure: failure === 'gone' ? 'generic' : failure });
  }

  private waitToReconnect(): void {
    this.nextAttempt();
    this.setState({ phase: 'reconnecting' });
    if (!this.online) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.retries, RECONNECT_DELAYS_MS.length - 1)];
    this.retries += 1;
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }
}
