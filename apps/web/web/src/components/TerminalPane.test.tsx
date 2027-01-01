// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_TERMINAL_PING_INTERVAL_MS, sharedTaskHostPeer } from '@cindy/device-link';
import { api } from '../api';
import { hasUnsentFormOrModal } from '../app/useAppLifecycle';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  type RemoteTerminalEvent,
  type WebTerminalRequest,
} from '../net/remoteTerminal';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { OpenTerminals, openTerminals } from '../remoteTerminal/openTerminals';
import { TerminalPane } from './TerminalPane';
import { canOpenTerminal } from './thread/types';

const emulator = vi.hoisted(() => ({
  shown: '',
  type: (_data: string) => {},
  key: (_event: KeyboardEvent): boolean => true,
  selection: false,
  scrolled: [] as number[],
  cols: 0,
  resized: () => {},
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
    buffer = { active: { viewportY: 7 } };
    scrollLines = (lines: number) => emulator.scrolled.push(lines);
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

  const pane = (props: Partial<ComponentProps<typeof TerminalPane>> = {}) => (
    <TerminalPane
      key={props.threadId}
      threadId="t1"
      tabId="terminal"
      title="Fix the build"
      deviceId="dev-1"
      online
      cwd="/work/cindy"
      {...props}
    />
  );
  const render = async (props?: Parameters<typeof pane>[0]) => {
    await act(async () => {
      root.render(pane(props));
    });
  };
  const again = () => container.querySelector<HTMLButtonElement>('.nara-terminal-notice button');

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(resized: () => void) {
          emulator.resized = resized;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(4_000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    Object.assign(emulator, { shown: '', selection: false, scrolled: [] });
    requests = [];
    refuse = null;
    printed = [];
    sessionStorage.clear();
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
    vi.useRealTimers();
    await act(async () => root.unmount());
    openTerminals.end(() => true);
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens a shell in the folder of the task', async () => {
    await render();
    expect(requests[0]).toMatchObject({ op: 'open', cwd: '/work/cindy', cols: 400, rows: 30 });
    expect(emulator.cols).toBe(400);
    expect(container.textContent).toContain('End-to-end encrypted');
    await act(async () => emit({ type: 'data', seq: 1, chunk: '$ ' }));
    expect(emulator.shown).toBe('$ ');
    await act(async () => emulator.type('ls\r'));
    expect(requests.at(-1)).toMatchObject({ op: 'write', data: 'ls\r' });
  });

  it('keeps the shell while another tab is shown, until its own tab is closed', async () => {
    await render();
    await act(async () => root.render(<div />));
    await act(async () => emit({ type: 'data', seq: 1, chunk: 'meanwhile' }));
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
    emulator.cols = -1;
    emulator.resized();
    expect(emulator.cols).toBe(-1);
    width.mockReturnValue(4_000);
    await render({ cwd: '/elsewhere' });
    expect(emulator.shown).toBe('meanwhile');
    expect(emulator.scrolled).toEqual([-1, 1]);
    expect(requests.map(({ op }) => op)).toEqual(['open']);

    openTerminals.end(({ tabId }) => tabId === 'terminal');
    await act(async () => root.render(<div />));
    expect(requests.at(-1)?.op).toBe('close');
    await render();
    expect(requests.at(-1)?.op).toBe('open');
  });

  it('holds back automatic updates while a shell is running, also out of sight', async () => {
    expect(hasUnsentFormOrModal()).toBe(false);
    await render();
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => root.render(<div />));
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => emit({ type: 'exit', exit: { code: 0, signal: null }, cursor: 0 }));
    expect(hasUnsentFormOrModal()).toBe(false);
    await render();
    expect(container.textContent).toContain('Process exited (0)');
  });

  it('ends a shell that is out of sight at once', async () => {
    await render();
    await act(async () => root.render(<div />));
    openTerminals.end(({ threadId }) => threadId === 't2');
    expect(requests.at(-1)?.op).toBe('open');
    openTerminals.end(({ threadId }) => threadId === 't1');
    expect(requests.at(-1)?.op).toBe('close');
  });

  it('ends a shell on screen at once, and can start another one there', async () => {
    await render();
    await act(async () => openTerminals.end(() => true));
    expect(requests.map(({ op }) => op)).toEqual(['open', 'close']);
    expect(container.textContent).toContain('Terminal closed');
    await act(async () => emulator.type('ls\r'));
    expect(requests).toHaveLength(2);
    expect(hasUnsentFormOrModal()).toBe(false);

    await act(async () => again()!.click());
    expect(requests.at(-1)?.op).toBe('open');
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => root.render(<div />));
    expect(requests.at(-1)?.op).toBe('open');
    openTerminals.end(() => true);
    expect(requests.at(-1)?.op).toBe('close');
  });

  it('tells about lost encryption also when it happened out of sight', async () => {
    await render();
    await act(async () => root.render(<div />));
    emit({ type: 'encryption-lost' });
    await render();
    expect(container.querySelector('[role=alert]')?.textContent).toContain(
      'no longer end-to-end encrypted',
    );
    expect(requests.filter(({ op }) => op === 'open')).toHaveLength(1);
  });

  it('names the tasks with a terminal when there are too many, and tries again later', async () => {
    await render();
    refuse = Object.assign(new Error('[IPC_ERROR] [REMOTE_TERMINAL_LIMIT] no'), {
      code: 'IPC_ERROR',
      deviceAnswered: true,
    });
    await render({ threadId: 't2', title: 'Write the docs' });
    const notice = container.querySelector('.nara-terminal-notice')!;
    expect(notice.textContent).toContain('Too many terminals');
    expect(notice.textContent).toContain('Fix the build');
    expect(notice.textContent).not.toContain('Write the docs');

    refuse = null;
    await act(async () => root.render(<div />));
    await render({ threadId: 't2' });
    expect(container.textContent).toContain('End-to-end encrypted');
  });

  describe('after a reload', () => {
    /** What the next page finds. */
    const reload = (page = openTerminals) => {
      page.onPageHide();
      const next = new OpenTerminals();
      next.start();
      return next;
    };

    it('finds the shells of all tabs again, each once', async () => {
      await render();
      await act(async () => root.render(<div />));
      await render({ threadId: 't2' });
      const [first, second] = requests
        .filter(({ op }) => op === 'open')
        .map((request) => (request as { sessionId: string }).sessionId);
      expect(sessionStorage).toHaveLength(0);

      const next = reload();
      expect(sessionStorage).toHaveLength(0);
      // One that is not looked at is handed on once more.
      const last = reload(next);
      expect(last.titlesOn('dev-1')).toEqual(['Fix the build']);
      const at = (threadId: string) => ({ threadId, tabId: 'terminal' });
      expect(last.takeKept(at('t3'), 'dev-1')).toBeNull();
      expect(last.takeKept(at('t2'), 'dev-1')).toBe(second);
      expect(last.takeKept(at('t2'), 'dev-1')).toBeNull();
      last.end(({ threadId }) => threadId === 't1');
      expect(requests.at(-1)).toEqual({ op: 'close', sessionId: first });
      expect(last.takeKept(at('t1'), 'dev-1')).toBeNull();
    });

    it('keeps a shell alive whose tab is not shown yet, as long as the computer has it', async () => {
      await render();
      vi.useFakeTimers();
      const next = reload();
      const pings = () => requests.filter(({ op }) => op === 'ping').length;
      refuse = Object.assign(new Error('timeout'), { code: 'INVOKE_TIMEOUT' });
      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
      expect(pings()).toBeGreaterThan(0);
      expect(next.busy).toBe(true);

      refuse = Object.assign(new Error('[REMOTE_TERMINAL_NOT_FOUND] gone'), { deviceAnswered: true });
      await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
      expect(next.busy).toBe(false);
      expect(next.titlesOn('dev-1')).toEqual([]);
      const before = pings();
      openTerminals.end(() => true);
      await act(async () => root.render(<div />));
      await vi.advanceTimersByTimeAsync(5 * REMOTE_TERMINAL_PING_INTERVAL_MS);
      expect(pings()).toBe(before);
      // Its tab still learns that there was one, and says that it was closed.
      expect(next.takeKept({ threadId: 't1', tabId: 'terminal' }, 'dev-1')).not.toBeNull();
    });

    it('hands the shell over when only the interface is replaced', async () => {
      await render();
      const opened = requests[0] as { sessionId: string };
      await act(async () => root.render(<div />));
      openTerminals.leave();
      expect(requests.map(({ op }) => op)).toEqual(['open']);
      openTerminals.start();
      expect(sessionStorage).toHaveLength(0);
      await render();
      expect(requests[1]).toMatchObject({ op: 'open', sessionId: opened.sessionId });
    });

    it('hands over a shell that the computer is still starting', async () => {
      let answer: () => void = () => undefined;
      const request = vi.mocked(api.remoteTerminalRequest).getMockImplementation()!;
      vi.mocked(api.remoteTerminalRequest).mockImplementation(async (deviceId, body) => {
        const reply = await request(deviceId, body);
        if (body.op === 'open') await new Promise<void>((resolve) => (answer = resolve));
        return reply;
      });
      await render();
      await act(async () => root.render(<div />));
      openTerminals.leave();
      await act(async () => answer());
      expect(requests.map(({ op }) => op)).toEqual(['open']);
      openTerminals.start();
      openTerminals.end(() => true);
    });

    it.each(['the connection tells so', 'a ping is refused', 'it was before the reload'])(
      'tells about lost encryption in a tab not shown since, when %s',
      async (how) => {
        await render();
        await act(async () => root.render(<div />));
        if (how === 'it was before the reload') emit({ type: 'encryption-lost' });
        openTerminals.leave();
        vi.useFakeTimers();
        openTerminals.start();
        if (how === 'a ping is refused') {
          refuse = Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED });
          await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
          refuse = null;
        } else if (how === 'the connection tells so') emit({ type: 'encryption-lost' });
        vi.useRealTimers();
        expect(openTerminals.busy).toBe(false);
        // Also when the page is reloaded once more.
        openTerminals.leave();
        openTerminals.start();

        await render();
        expect(container.querySelector('[role=alert]')?.textContent).toContain(
          'no longer end-to-end encrypted',
        );
        expect(requests.filter(({ op }) => op === 'open')).toHaveLength(1);
        await act(async () => again()!.click());
        expect(requests.filter(({ op }) => op === 'open')).toHaveLength(2);
      },
    );

    it('forgets lost encryption with its tab, and asks the computer nothing', async () => {
      await render();
      await act(async () => root.render(<div />));
      emit({ type: 'encryption-lost' });
      const next = reload();
      expect(next.titlesOn('dev-1')).toEqual([]);
      const sent = requests.length;
      next.end(() => true);
      expect(requests).toHaveLength(sent);
      expect(next.takeUnencrypted({ threadId: 't1', tabId: 'terminal' })).toBe(false);
    });

    it('keeps nothing when the browser brings the same page back', async () => {
      await render();
      openTerminals.onPageHide();
      openTerminals.onPageShow(new Event('pageshow') as PageTransitionEvent);
      expect(sessionStorage).toHaveLength(1);
      openTerminals.onPageShow(Object.assign(new Event('pageshow'), { persisted: true }));
      expect(sessionStorage).toHaveLength(0);
    });

    it('returns to the shell without answering old output again', async () => {
      printed = ['$ \x1b[c'];
      vi.spyOn(openTerminals, 'takeKept').mockReturnValueOnce('kept-session-1');
      await render();
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
      expect(requests[0]).toMatchObject({ op: 'open', sessionId: 'kept-session-1' });
      expect(emulator.shown).toContain('$ ');
      expect(requests.some(({ op }) => op === 'write')).toBe(false);

      await act(async () => {
        emit({ type: 'data', seq: 2, chunk: '\x1b[c' });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(requests.at(-1)).toMatchObject({ op: 'write', data: '\x1b[?1;2c' });
    });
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
