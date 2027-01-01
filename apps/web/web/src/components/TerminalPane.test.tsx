// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { api } from '../api';
import { hasUnsentFormOrModal } from '../app/useAppLifecycle';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  type RemoteTerminalEvent,
  type WebTerminalRequest,
} from '../net/remoteTerminal';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { loadKeptTerminal } from '../remoteTerminal/keptSession';
import { TerminalPane } from './TerminalPane';
import { canOpenTerminal } from './thread/types';

const emulator = vi.hoisted(() => ({
  shown: '',
  type: (_data: string) => {},
  key: (_event: KeyboardEvent): boolean => true,
  selection: false,
  cols: 0,
  link: null as null | { activate(event: unknown, url: string): void },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    proposeDimensions = () => ({ cols: 500, rows: 30 });
  },
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = {};
    cols = 80;
    rows = 24;
    constructor(options: { linkHandler: typeof emulator.link }) {
      emulator.link = options.linkHandler;
    }
    loadAddon() {}
    resize(cols: number, rows: number) {
      Object.assign(this, { cols, rows });
      emulator.cols = cols;
    }
    open() {}
    focus() {}
    dispose() {}
    clearSelection() {}
    hasSelection = () => emulator.selection;
    attachCustomKeyEventHandler(handler: typeof emulator.key) {
      emulator.key = handler;
    }
    write(data: string, parsed?: () => void) {
      emulator.shown += data;
      // As the real one, it parses later and answers a question about its kind.
      setTimeout(() => {
        if (data.includes('\x1b[c')) emulator.type('\x1b[?1;2c');
        parsed?.();
      });
    }
    reset() {
      emulator.shown = '';
    }
    onData(listener: typeof emulator.type) {
      emulator.type = listener;
      return { dispose() {} };
    }
    onResize = () => ({ dispose() {} });
  },
}));

describe('TerminalPane', () => {
  let root: Root;
  let container: HTMLDivElement;
  let requests: WebTerminalRequest[];
  let refuse: Error | null;
  /** What the shell has printed before it is opened. */
  let printed: string[];
  let emit: (event: RemoteTerminalEvent['event']) => void;

  const render = async (place = 't1:terminal') => {
    await act(async () => {
      root.render(<TerminalPane deviceId="dev-1" online cwd="/work/cindy" place={place} />);
    });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  };
  const again = () => container.querySelector<HTMLButtonElement>('.nara-terminal-notice button');

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(4_000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    Object.assign(emulator, { shown: '', selection: false });
    requests = [];
    refuse = null;
    printed = [];
    sessionStorage.clear();
    loadKeptTerminal();
    let sessionId = '';
    let listener: (event: NaraRuntimeEvent) => void = () => undefined;
    emit = (event) =>
      listener({
        type: 'remote-terminal',
        data: { deviceId: 'dev-1', sessionId, generation: 'g-1', event },
      });
    vi.spyOn(api, 'subscribeEvents').mockImplementation((next) => {
      listener = next;
      return () => undefined;
    });
    vi.spyOn(api, 'remoteTerminalRequest').mockImplementation(async (_deviceId, request) => {
      requests.push(request);
      if (refuse && request.op !== 'close') throw refuse;
      if (request.op === 'read') {
        return {
          version: 1,
          sessionId,
          generation: 'g-1',
          chunks: printed.map((data, index) => ({ seq: index + 1, data })),
          cursor: printed.length,
          hasMore: false,
          resetRequired: false,
          truncated: false,
          droppedBytes: 0,
          exit: null,
        };
      }
      if (request.op !== 'open') return { ok: true };
      sessionId = request.sessionId;
      return {
        version: 1,
        sessionId,
        generation: 'g-1',
        shellId: 'zsh',
        shellDisplayName: 'zsh',
        pid: 1,
        cwd: '/work/cindy',
        cols: 80,
        rows: 24,
        cursor: printed.length,
        status: 'running',
        exit: null,
        reattached: printed.length > 0,
      };
    });
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens a shell in the folder of the task and closes it when the tab is left', async () => {
    await render();
    expect(requests[0]).toMatchObject({ op: 'open', cwd: '/work/cindy', cols: 400, rows: 30 });
    expect(emulator.cols).toBe(400);
    expect(container.textContent).toContain('End-to-end encrypted');
    await act(async () => emit({ type: 'data', seq: 1, chunk: '$ ' }));
    expect(emulator.shown).toBe('$ ');
    await act(async () => emulator.type('ls\r'));
    expect(requests.at(-1)).toMatchObject({ op: 'write', data: 'ls\r' });

    await act(async () => root.render(<div />));
    expect(requests.at(-1)?.op).toBe('close');
  });

  it('holds back automatic updates while a shell is running', async () => {
    await render();
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => emit({ type: 'exit', exit: { code: 0, signal: null }, cursor: 0 }));
    expect(container.textContent).toContain('Process exited (0)');
    expect(hasUnsentFormOrModal()).toBe(false);
  });

  it('keeps the shell when the task moves to another folder', async () => {
    await render();
    await act(async () => root.render(<TerminalPane deviceId="dev-1" online cwd="/elsewhere" place="t1:terminal" />));
    expect(requests.map(({ op }) => op)).toEqual(['open']);
  });

  it('finds its shell again after a reload, without answering old output again', async () => {
    await render();
    const opened = requests[0] as { sessionId: string };
    expect(sessionStorage).toHaveLength(0);
    window.dispatchEvent(new Event('pagehide'));

    // The next page; this one never gets to close the shell.
    const next = document.body.appendChild(document.createElement('div'));
    const nextRoot = createRoot(next);
    requests = [];
    printed = ['$ \x1b[c'];
    loadKeptTerminal();
    expect(sessionStorage).toHaveLength(0);
    await act(async () => {
      nextRoot.render(<TerminalPane deviceId="dev-1" online cwd="/work/cindy" place="t1:terminal" />);
    });
    window.dispatchEvent(new Event('pageshow'));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(requests[0]).toMatchObject({ op: 'open', sessionId: opened.sessionId });
    expect(emulator.shown).toContain('$ ');
    expect(requests.some(({ op }) => op === 'write')).toBe(false);
    expect(sessionStorage).toHaveLength(0);

    await act(async () => {
      emit({ type: 'data', seq: 2, chunk: '\x1b[c' });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(requests.at(-1)).toMatchObject({ op: 'write', data: '\x1b[?1;2c' });
    await act(async () => nextRoot.unmount());
    next.remove();
  });

  it('gives the shell of one task to no other task', async () => {
    await render();
    const opened = requests[0] as { sessionId: string };
    window.dispatchEvent(new Event('pagehide'));
    loadKeptTerminal();
    expect(sessionStorage).toHaveLength(0);
    requests = [];
    await render('t2:terminal');
    const other = requests.find(({ op }) => op === 'open') as { sessionId: string };
    expect(other.sessionId).not.toBe(opened.sessionId);
  });

  it('warns when encryption is lost and then tells what to turn on', async () => {
    await render();
    await act(async () => emit({ type: 'encryption-lost' }));
    expect(container.querySelector('[role=alert]')?.textContent).toContain(
      'no longer end-to-end encrypted',
    );
    expect(container.textContent).not.toContain('End-to-end encrypted');

    refuse = Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED });
    await act(async () => again()!.click());
    expect(container.textContent).toContain('Turn on Agent-Net on that computer');
    expect(container.textContent).not.toContain('End-to-end encrypted');
  });

  it('opens web links only', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await render();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'cindy://x']) {
      emulator.link!.activate(null, url);
    }
    expect(open).not.toHaveBeenCalled();
    emulator.link!.activate(null, 'https://example.com/');
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer');
  });

  it('leaves Ctrl+C to the shell unless something is selected', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    await render();
    const press = () => emulator.key(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }));
    expect(press()).toBe(true);
    emulator.selection = true;
    expect(press()).toBe(false);
  });
});

describe('canOpenTerminal', () => {
  it('excludes shared tasks and folders on an SSH host', () => {
    expect(canOpenTerminal({ executorId: 'dev-1' })).toBe(true);
    expect(canOpenTerminal({ executorId: 'dev-1', remoteHostId: 'box' })).toBe(false);
    expect(canOpenTerminal({ executorId: sharedTaskHostPeer('share-1', 'dev-1') })).toBe(false);
  });
});
