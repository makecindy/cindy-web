import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REMOTE_TERMINAL_MAX_INPUT_BYTES,
  REMOTE_TERMINAL_PING_INTERVAL_MS,
  type RemoteTerminalPushEvent,
  type RemoteTerminalRequest,
} from '@cindy/device-link';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  type RemoteTerminalEvent,
} from '../net/remoteTerminal';
import { RemoteTerminalSession, takeInput, type TerminalState } from './session';

const refusal = (code: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${code}] refused`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });
const noAnswer = () => Object.assign(new Error('timeout'), { code: 'INVOKE_TIMEOUT' });

/** A computer with one shell, which keeps its last output as Cindy Desktop does. */
function setup(kept: string | null = null) {
  const requests: RemoteTerminalRequest[] = [];
  const states: TerminalState[] = [];
  let listener: (event: RemoteTerminalEvent) => void = () => undefined;
  let sessionId = kept ?? '';
  const host = {
    shell: 0,
    output: [] as string[],
    oldest: 1,
    exit: null as { code: number; signal: null } | null,
    /** Runs before the answer: throw to refuse, or wait to delay it. */
    before: null as ((request: RemoteTerminalRequest) => unknown) | null,
    /** Runs when the answer is on its way. */
    after: null as ((request: RemoteTerminalRequest) => unknown) | null,
    push(event: RemoteTerminalPushEvent) {
      listener({ deviceId: 'dev-1', sessionId, generation: `g-${host.shell}`, event });
    },
    /** What the shell prints; `lost` leaves out the push. */
    print(text: string, lost = false) {
      host.output.push(text);
      if (!lost) host.push({ type: 'data', seq: host.output.length, chunk: text });
    },
    lose(event: RemoteTerminalEvent['event']) {
      listener({ deviceId: 'dev-1', sessionId, generation: `g-${host.shell}`, event });
    },
  };
  const opened = (reattached: boolean) => ({
    version: 1,
    sessionId,
    generation: `g-${host.shell}`,
    shellId: 'zsh',
    shellDisplayName: 'zsh',
    pid: 1,
    cwd: '/work',
    cols: 80,
    rows: 24,
    cursor: host.output.length,
    status: host.exit ? 'exited' : 'running',
    exit: host.exit,
    reattached,
  });
  const newShell = () => {
    host.shell += 1;
    host.output = [];
    host.oldest = 1;
    host.exit = null;
  };
  let shown = '';
  const reading: (() => void)[] = [];
  const answerTo = (request: RemoteTerminalRequest): unknown => {
    switch (request.op) {
      case 'open': {
        const reattached = request.sessionId === sessionId;
        sessionId = request.sessionId!;
        if (!reattached) newShell();
        return opened(reattached);
      }
      case 'restart':
        newShell();
        return opened(false);
      case 'read':
        return {
          version: 1,
          sessionId,
          generation: `g-${host.shell}`,
          chunks: host.output
            .map((data, index) => ({ seq: index + 1, data }))
            .filter(({ seq }) => seq >= host.oldest && seq > request.cursor),
          cursor: host.output.length,
          hasMore: false,
          resetRequired: request.cursor < host.oldest - 1,
          truncated: host.oldest > 1,
          droppedBytes: 0,
          exit: host.exit,
        };
      case 'ping':
        return {
          ok: true,
          status: host.exit ? 'exited' : 'running',
          exit: host.exit,
          cursor: host.output.length,
        };
      default:
        return { ok: true };
    }
  };
  const session = new RemoteTerminalSession({
    deviceId: 'dev-1',
    cwd: '/work',
    screen: {
      size: () => ({ cols: 80, rows: 24 }),
      write: (data) => {
        shown += data;
        return new Promise((resolve) => reading.push(resolve));
      },
      reset: (note) => {
        shown = `${note === 'new-shell' ? shown : ''}${note ? `<${note}>` : ''}`;
      },
    },
    request: async (request) => {
      requests.push(request);
      await host.before?.(request);
      const reply = answerTo(request);
      await host.after?.(request);
      return reply;
    },
    onEvent: (next) => {
      listener = next;
      return () => (listener = () => undefined);
    },
    onState: (state) => states.push(state),
    isVisible: () => true,
    takeKeptSession: () => kept,
  });
  return {
    session,
    host,
    requests,
    states,
    shown: () => shown,
    /** The emulator has read everything so far. */
    hasRead: () => reading.splice(0).forEach((done) => done()),
    state: () => states.at(-1),
    sent: (op: RemoteTerminalRequest['op']) => requests.filter((request) => request.op === op),
    /** The computer no longer knows the shell, as after its idle limit. */
    forget: () => (sessionId = ''),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('remote terminal session', () => {
  let terminal: ReturnType<typeof setup>;
  beforeEach(() => {
    vi.useFakeTimers();
    terminal = setup();
  });
  afterEach(() => {
    terminal.session.dispose();
    vi.useRealTimers();
  });

  it('keeps output that arrives before the answer to open', async () => {
    const { session, host } = terminal;
    let answer = () => {};
    host.after = () => new Promise<void>((resolve) => (answer = resolve));
    void session.connect();
    await settle();
    host.print('prompt ');
    expect(terminal.state()).toEqual({ phase: 'connecting' });
    host.after = null;
    answer();
    await settle();
    expect(terminal.state()).toEqual({ phase: 'running' });
    expect(terminal.shown()).toBe('prompt ');
  });

  it('shows everything once and in order while lost output is being fetched', async () => {
    const { session, host } = terminal;
    await session.connect();
    let answer = () => {};
    host.after = (request) =>
      request.op === 'read' ? new Promise<void>((resolve) => (answer = resolve)) : undefined;
    host.print('a', true);
    host.print('b');
    await settle();
    host.print('c');
    host.after = null;
    answer();
    await settle();
    host.print('d');
    expect(terminal.shown()).toBe('abcd');
  });

  it('fetches lost output and says when some is gone for good', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('1');
    host.print('2', true);
    host.print('3');
    await settle();
    expect(terminal.shown()).toBe('123');

    host.print('4', true);
    host.print('5', true);
    host.oldest = 6;
    host.print('6');
    await settle();
    expect(terminal.shown()).toBe('<truncated>6');
  });

  it('finds out about a lost last line with the next ping', async () => {
    await terminal.session.connect();
    terminal.host.print('$ ', true);
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(terminal.shown()).toBe('$ ');
  });

  it('shows the last output before the exit, and restarts with an empty screen', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('bye', true);
    host.exit = { code: 3, signal: null };
    host.push({ type: 'exit', exit: host.exit, cursor: 1 });
    await settle();
    expect(terminal.shown()).toBe('bye');
    expect(terminal.state()).toEqual({ phase: 'exited', exit: { code: 3, signal: null } });

    await session.restart();
    expect(terminal.sent('restart')).toHaveLength(1);
    expect(terminal.shown()).toBe('');
    expect(terminal.state()).toEqual({ phase: 'running' });
  });

  it('sends keys one request at a time and never twice', async () => {
    const { session, host } = terminal;
    await session.connect();
    let answer = () => {};
    host.before = (request) =>
      request.op === 'write' ? new Promise<void>((resolve) => (answer = resolve)) : undefined;
    for (const key of 'rm x') session.write(key);
    await settle();
    expect(terminal.sent('write').map((request) => 'data' in request && request.data)).toEqual(['r']);
    answer();
    await settle();
    expect(terminal.sent('write').map((request) => 'data' in request && request.data)).toEqual([
      'r',
      'm x',
    ]);
    answer();
    await settle();

    host.before = (request) => {
      if (request.op === 'write') throw noAnswer();
    };
    session.write('\r');
    session.write('more');
    await settle();
    expect(terminal.state()).toEqual({ phase: 'reconnecting' });
    session.write('typed while away');
    host.before = null;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(terminal.state()).toEqual({ phase: 'running' });
    expect(terminal.sent('write')).toHaveLength(3);
  });

  it('keeps what is typed after a reconnection when an older request fails only then', async () => {
    const { session, host } = terminal;
    await session.connect();
    let refuse = () => {};
    host.before = (request) =>
      request.op === 'write'
        ? new Promise<void>((_, reject) => (refuse = () => reject(noAnswer())))
        : undefined;
    session.write('old');
    session.setOnline(false);
    session.setOnline(true);
    await settle();
    expect(terminal.state()).toEqual({ phase: 'running' });
    session.write('new');
    host.before = null;
    refuse();
    await settle();
    expect(terminal.state()).toEqual({ phase: 'running' });
    expect(terminal.sent('write').map((request) => 'data' in request && request.data)).toEqual([
      'old',
      'new',
    ]);
  });

  it('returns to the running shell with what it printed meanwhile', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('before ');
    session.setOnline(false);
    host.print('meanwhile ', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(terminal.sent('open')).toHaveLength(1);
    session.setOnline(true);
    await settle();
    expect(terminal.state()).toEqual({ phase: 'running' });
    expect(terminal.shown()).toBe('before meanwhile ');
    const [first, second] = terminal.sent('open') as Array<{ sessionId?: string }>;
    expect(second?.sessionId).toBe(first?.sessionId);
  });

  it('shows the exit of a shell that ends while the terminal returns to it', async () => {
    const { session, host } = terminal;
    await session.connect();
    session.setOnline(false);
    let answer = () => {};
    host.after = (request) =>
      request.op === 'open' ? new Promise<void>((resolve) => (answer = resolve)) : undefined;
    session.setOnline(true);
    await settle();
    host.exit = { code: 3, signal: null };
    host.print('bye');
    host.push({ type: 'exit', exit: host.exit, cursor: 1 });
    answer();
    await settle();
    expect(terminal.state()).toEqual({ phase: 'exited', exit: { code: 3, signal: null } });
    expect(terminal.shown()).toBe('bye');
  });

  describe('after a reload', () => {
    beforeEach(() => {
      terminal.session.dispose();
      terminal = setup('kept-session-1');
      terminal.host.shell = 1;
    });

    it('returns to the shell and takes input once old output has been read', async () => {
      const { session, host } = terminal;
      host.print('before ', true);
      const connecting = session.connect();
      await settle();
      expect(terminal.shown()).toBe('before ');
      session.write('second answer');
      expect(terminal.state()).toEqual({ phase: 'reconnecting' });
      terminal.hasRead();
      await connecting;
      session.write('typed');
      await settle();
      expect(terminal.sent('write')).toMatchObject([{ data: 'typed' }]);
      host.print('after');
      expect(terminal.sent('open')).toMatchObject([{ sessionId: 'kept-session-1' }]);
      expect(terminal.state()).toEqual({ phase: 'running' });
      expect(terminal.shown()).toBe('before after');
    });

    it('misses nothing that is printed while old output is read', async () => {
      const { session, host } = terminal;
      host.print('1', true);
      const connecting = session.connect();
      await settle();
      host.print('2', true);
      host.print('3');
      host.print('4');
      terminal.hasRead();
      await connecting;
      expect(terminal.shown()).toBe('1234');
      expect(terminal.state()).toEqual({ phase: 'running' });
    });

    it('says that a new shell was started when the old one is gone', async () => {
      terminal.forget();
      await terminal.session.connect();
      terminal.host.print('$ ');
      expect(terminal.shown()).toBe('<new-shell>$ ');
    });

    it('waits for a computer that does not answer yet', async () => {
      const { session, host } = terminal;
      host.before = () => {
        throw noAnswer();
      };
      await session.connect();
      expect(terminal.state()).toEqual({ phase: 'reconnecting' });
      host.before = null;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(terminal.state()).toEqual({ phase: 'running' });
      expect(terminal.sent('open')).toMatchObject([
        { sessionId: 'kept-session-1' },
        { sessionId: 'kept-session-1' },
      ]);
    });
  });

  it('starts over when the computer has closed the shell in the meantime', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('old');
    terminal.forget();
    host.before = (request) => {
      if (request.op === 'ping') throw refusal('REMOTE_TERMINAL_NOT_FOUND');
    };
    await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
    expect(terminal.state()).toEqual({ phase: 'running' });
    expect(terminal.shown()).toBe('old<new-shell>');
  });

  it('keeps the output of an idle shell above the new one, even after a failed try', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('old');
    host.lose({ type: 'closed', reason: 'idle-timeout' });
    terminal.forget();
    expect(terminal.state()).toEqual({ phase: 'ended', reason: 'idle-timeout' });
    host.before = () => {
      throw refusal('REMOTE_TERMINAL_LIMIT');
    };
    await session.restart();
    expect(terminal.state()).toEqual({ phase: 'failed', failure: 'limit' });
    host.before = null;
    await session.restart();
    host.print('new');
    expect(terminal.shown()).toBe('old<new-shell>new');
  });

  it('starts with an empty screen after the user closed the shell', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('old');
    host.lose({ type: 'closed', reason: 'closed' });
    terminal.forget();
    await session.restart();
    host.print('new');
    expect(terminal.shown()).toBe('new');
  });

  it('ends for good when the connection is no longer encrypted', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.print('secret');
    host.lose({ type: 'encryption-lost' });
    expect(terminal.state()).toEqual({ phase: 'ended', reason: 'encryption-lost' });
    const before = terminal.requests.length;
    session.write('x');
    session.setOnline(false);
    session.setOnline(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(terminal.requests).toHaveLength(before);

    await session.restart();
    const ids = terminal.sent('open').map((request) => 'sessionId' in request && request.sessionId);
    expect(new Set(ids).size).toBe(2);
  });

  it('closes the shell when a request is refused for the lack of encryption', async () => {
    const { session, host } = terminal;
    await session.connect();
    host.before = (request) => {
      if (request.op !== 'close') {
        throw Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED });
      }
    };
    session.write('x');
    await settle();
    expect(terminal.state()).toEqual({ phase: 'ended', reason: 'encryption-lost' });
    expect(terminal.sent('close')).toHaveLength(1);
  });

  it('closes the shell when the tab is left, also while it is still opening', async () => {
    const { session, host } = terminal;
    let answer = () => {};
    host.before = (request) =>
      request.op === 'open' ? new Promise<void>((resolve) => (answer = resolve)) : undefined;
    void session.connect();
    await settle();
    session.dispose();
    expect(terminal.sent('close')).toHaveLength(1);
    answer();
    await settle();
    expect(terminal.sent('close')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(terminal.sent('ping')).toHaveLength(0);
  });

  it.each([
    ['encryption', Object.assign(new Error('no'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED })],
    ['storage', Object.assign(new Error('no'), { code: 'REMOTE_TERMINAL_STORAGE_REQUIRED' })],
    ['upgrade', Object.assign(new Error('[CHANNEL_NOT_ALLOWED] no'), { code: 'CHANNEL_NOT_ALLOWED' })],
    ['disabled', refusal('REMOTE_TERMINAL_DISABLED')],
    ['remoteControlDisabled', refusal('REMOTE_DISABLED')],
    ['revoked', refusal('ACCESS_REVOKED')],
    ['limit', refusal('REMOTE_TERMINAL_LIMIT')],
    ['generic', refusal('REMOTE_TERMINAL_SPAWN_FAILED')],
    ['generic', refusal('REMOTE_TERMINAL_NOT_FOUND')],
    ['offline', noAnswer()],
  ])('tells why no shell was opened: %s', async (failure, error) => {
    terminal.host.before = (request) => {
      if (request.op === 'open') throw error;
    };
    await terminal.session.connect();
    expect(terminal.state()).toEqual({ phase: 'failed', failure });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(terminal.sent('open')).toHaveLength(1);
  });

  it('splits long input without breaking a character', () => {
    const text = '😀é'.repeat(REMOTE_TERMINAL_MAX_INPUT_BYTES / 4);
    let rest = text;
    const parts: string[] = [];
    while (rest) {
      const part = takeInput(rest);
      parts.push(part);
      rest = rest.slice(part.length);
    }
    expect(parts.join('')).toBe(text);
    for (const part of parts) {
      const bytes = new TextEncoder().encode(part);
      expect(bytes.byteLength).toBeLessThanOrEqual(REMOTE_TERMINAL_MAX_INPUT_BYTES);
      expect(new TextDecoder().decode(bytes)).toBe(part);
    }
  });
});
