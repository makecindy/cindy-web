import {
  REMOTE_TERMINAL_PROTOCOL_VERSION,
  type RemoteTerminalExitInfo,
  type RemoteTerminalOutputChunk,
  type RemoteTerminalPushEvent,
  type RemoteTerminalRequest,
} from '@cindy/device-link';
import type { RemoteTerminalEvent } from '../net/remoteTerminal';
import { isRecord } from '../record';
import { clearPageHandoff, savePageHandoff, takePageHandoff } from '../remoteTerminal/pageHandoff';

interface DemoShell {
  deviceId: string;
  sessionId: string;
  generation: string;
  cwd: string;
  cols: number;
  rows: number;
  line: string;
  output: RemoteTerminalOutputChunk[];
  exit: RemoteTerminalExitInfo | null;
}

const FILES = ['README.md', 'apps', 'package.json', 'packages', 'scripts'];
const MAX_KEPT_CHUNKS = 200;
const KEY = 'nara_demo_shells';

/** The demo computers live in the page, so their shells are handed on when it reloads. */
function isDemoShell(value: unknown): value is DemoShell {
  return (
    isRecord(value) &&
    typeof value.deviceId === 'string' &&
    typeof value.sessionId === 'string' &&
    typeof value.generation === 'string' &&
    typeof value.cwd === 'string' &&
    typeof value.cols === 'number' &&
    typeof value.rows === 'number' &&
    typeof value.line === 'string' &&
    Array.isArray(value.output) &&
    value.output.every(
      (chunk) => isRecord(chunk) && typeof chunk.seq === 'number' && typeof chunk.data === 'string',
    ) &&
    (value.exit === null || isRecord(value.exit))
  );
}

function parseDemoShells(raw: unknown): Array<[string, DemoShell]> {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is [string, DemoShell] =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isDemoShell(entry[1]) &&
      entry[0] === entry[1].sessionId,
  );
}

/** A pretend shell with `ls`, `pwd`, `echo`, `colors`, `seq`, `clear`, `exit` and `idle`, which ends it as the idle limit does. */
export function createDemoTerminals(
  emit: (data: RemoteTerminalEvent) => void,
  refuse: (code: string, message: string) => Error,
) {
  const shells = new Map<string, DemoShell>(takePageHandoff(KEY, parseDemoShells));
  const keepShells = () => savePageHandoff(KEY, [...shells]);
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) clearPageHandoff(KEY);
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', keepShells);
    window.addEventListener('pageshow', onPageShow);
  }

  const newest = (shell: DemoShell) => shell.output.at(-1)?.seq ?? 0;
  const push = (shell: DemoShell, event: RemoteTerminalPushEvent) => {
    const { deviceId, sessionId, generation } = shell;
    setTimeout(() => emit({ deviceId, sessionId, generation, event }), 30);
  };
  const print = (shell: DemoShell, data: string) => {
    const seq = newest(shell) + 1;
    shell.output.push({ seq, data });
    if (shell.output.length > MAX_KEPT_CHUNKS) shell.output.shift();
    push(shell, { type: 'data', seq, chunk: data });
  };
  const prompt = (shell: DemoShell) => {
    const folder = shell.cwd.split('/').pop() || '/';
    print(shell, `\x1b[1;32m➜\x1b[0m  \x1b[1;36m${folder}\x1b[0m `);
  };

  const run = (shell: DemoShell, line: string) => {
    const [command = '', ...args] = line.trim().split(/\s+/);
    switch (command) {
      case '':
        break;
      case 'exit':
        shell.exit = { code: Number(args[0]) || 0, signal: null };
        push(shell, { type: 'exit', exit: shell.exit, cursor: newest(shell) });
        return;
      case 'idle':
        push(shell, { type: 'closed', reason: 'idle-timeout' });
        shells.delete(shell.sessionId);
        return;
      case 'ls':
        print(
          shell,
          `${FILES.map((name) => (name.includes('.') ? name : `\x1b[1;34m${name}\x1b[0m`)).join('  ')}\r\n`,
        );
        break;
      case 'pwd':
        print(shell, `${shell.cwd}\r\n`);
        break;
      case 'echo':
        print(shell, `${args.join(' ')}\r\n`);
        break;
      case 'clear':
        print(shell, '\x1b[H\x1b[2J');
        break;
      case 'colors':
        print(
          shell,
          `${Array.from({ length: 16 }, (_, color) => `\x1b[48;5;${color}m  `).join('')}\x1b[0m\r\n`,
        );
        break;
      case 'seq':
        for (let n = 1; n <= Math.min(Number(args[0]) || 1, 5000); n += 1) print(shell, `${n}\r\n`);
        break;
      default:
        print(shell, `zsh: command not found: ${command}\r\n`);
    }
    prompt(shell);
  };
  const type = (shell: DemoShell, data: string) => {
    for (const key of data) {
      if (shell.exit) return;
      if (key === '\r') {
        const { line } = shell;
        shell.line = '';
        print(shell, '\r\n');
        run(shell, line);
      } else if (key === '\x7f') {
        if (shell.line) print(shell, '\b \b');
        shell.line = shell.line.slice(0, -1);
      } else if (key === '\x03') {
        shell.line = '';
        print(shell, '^C\r\n');
        prompt(shell);
      } else if (key >= ' ') {
        shell.line += key;
        print(shell, key);
      }
    }
  };

  const start = (shell: DemoShell) => {
    shell.generation = crypto.randomUUID();
    shell.line = '';
    shell.output = [];
    shell.exit = null;
    setTimeout(() => prompt(shell), 120);
  };
  const opened = (shell: DemoShell, reattached: boolean) => ({
    version: REMOTE_TERMINAL_PROTOCOL_VERSION,
    sessionId: shell.sessionId,
    generation: shell.generation,
    shellId: 'zsh',
    shellDisplayName: 'zsh',
    pid: 4242,
    cwd: shell.cwd,
    cols: shell.cols,
    rows: shell.rows,
    cursor: newest(shell),
    status: shell.exit ? 'exited' : 'running',
    exit: shell.exit,
    reattached,
  });

  const handle = async (deviceId: string, request: RemoteTerminalRequest): Promise<unknown> => {
    await new Promise((resolve) => setTimeout(resolve, request.op === 'open' ? 400 : 20));
    if (request.op === 'status') {
      return { version: REMOTE_TERMINAL_PROTOCOL_VERSION, enabled: true };
    }
    if (request.op === 'open') {
      const sessionId = request.sessionId ?? crypto.randomUUID();
      const running = shells.get(sessionId);
      if (running) return opened(running, true);
      if ([...shells.values()].filter((shell) => shell.deviceId === deviceId).length >= 4) {
        throw refuse('REMOTE_TERMINAL_LIMIT', 'too many remote terminals');
      }
      const shell: DemoShell = {
        deviceId,
        sessionId,
        generation: '',
        cwd: request.cwd ?? '/Users/demo',
        cols: request.cols ?? 80,
        rows: request.rows ?? 24,
        line: '',
        output: [],
        exit: null,
      };
      shells.set(sessionId, shell);
      start(shell);
      return opened(shell, false);
    }
    if (request.op === 'close') {
      shells.delete(request.sessionId);
      return { ok: true };
    }
    const shell = shells.get(request.sessionId);
    if (!shell) throw refuse('REMOTE_TERMINAL_NOT_FOUND', 'remote terminal request failed');
    switch (request.op) {
      case 'write':
        type(shell, request.data);
        return { ok: true };
      case 'resize':
        shell.cols = request.cols;
        shell.rows = request.rows;
        return { ok: true };
      case 'restart':
        start(shell);
        return opened(shell, false);
      case 'ping':
        return {
          ok: true,
          status: shell.exit ? 'exited' : 'running',
          exit: shell.exit,
          cursor: newest(shell),
        };
      case 'read': {
        const oldest = shell.output[0]?.seq ?? newest(shell) + 1;
        return {
          version: REMOTE_TERMINAL_PROTOCOL_VERSION,
          sessionId: shell.sessionId,
          generation: shell.generation,
          chunks: shell.output.filter(({ seq }) => seq > request.cursor),
          cursor: newest(shell),
          hasMore: false,
          resetRequired: request.cursor < oldest - 1,
          truncated: oldest > 1,
          droppedBytes: 0,
          exit: shell.exit,
        };
      }
    }
  };

  return {
    handle,
    dispose: () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', keepShells);
        window.removeEventListener('pageshow', onPageShow);
      }
    },
    loseEncryption: () => {
      for (const { deviceId, sessionId } of shells.values()) {
        emit({ deviceId, sessionId, event: { type: 'encryption-lost' } });
      }
      shells.clear();
    },
  };
}
