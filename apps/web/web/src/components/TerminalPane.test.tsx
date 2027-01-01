// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_TERMINAL_PING_INTERVAL_MS } from '@cindy/device-link';
import { api } from '../api';
import { hasUnsentFormOrModal } from '../app/useAppLifecycle';
import { REMOTE_TERMINAL_ENCRYPTION_REQUIRED } from '../net/remoteTerminal';
import { openTerminals } from '../remoteTerminal/openTerminals';
import { TerminalPane } from './TerminalPane';
import {
  setupTerminalTestEnv,
  terminalEmulator as emulator,
  type TerminalTestEnv,
} from './terminalTestHarness';

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/addon-fit', async () => (await import('./terminalTestHarness')).createFitAddonMock());
vi.mock('@xterm/xterm', async () => (await import('./terminalTestHarness')).createXtermMock());

describe('TerminalPane', () => {
  let env: TerminalTestEnv;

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
      env.root.render(pane(props));
    });
  };
  const again = () => env.container.querySelector<HTMLButtonElement>('.nara-terminal-notice button');

  beforeEach(() => {
    env = setupTerminalTestEnv();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('opens a shell in the folder of the task', async () => {
    await render();
    expect(env.requests[0]).toMatchObject({ op: 'open', cwd: '/work/cindy', cols: 400, rows: 30 });
    expect(emulator.cols).toBe(400);
    expect(env.container.textContent).toContain('End-to-end encrypted');
    await act(async () => env.emit({ type: 'data', seq: 1, chunk: '$ ' }));
    expect(emulator.shown).toBe('$ ');
    await act(async () => emulator.type('\r'));
    expect(env.requests.at(-1)).toMatchObject({ op: 'write', data: '\r' });
  });

  it('keeps the shell while another tab is shown, until its own tab is closed', async () => {
    await render();
    await act(async () => env.root.render(<div />));
    await act(async () => env.emit({ type: 'data', seq: 1, chunk: 'meanwhile' }));
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
    emulator.cols = -1;
    emulator.resized();
    expect(emulator.cols).toBe(-1);
    width.mockReturnValue(4_000);
    await render({ cwd: '/elsewhere' });
    expect(emulator.shown).toBe('meanwhile');
    expect(emulator.scrolled).toEqual([-1, 1]);
    expect(env.requests.map(({ op }) => op)).toEqual(['open']);

    await act(async () => openTerminals.end(({ tabId }) => tabId === 'terminal'));
    await act(async () => env.root.render(<div />));
    expect(env.requests.at(-1)?.op).toBe('close');
    await render();
    expect(env.requests.at(-1)?.op).toBe('open');
  });

  it('holds back automatic updates while a shell is running, also out of sight', async () => {
    expect(hasUnsentFormOrModal()).toBe(false);
    await render();
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => env.root.render(<div />));
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => env.emit({ type: 'exit', exit: { code: 0, signal: null }, cursor: 0 }));
    expect(hasUnsentFormOrModal()).toBe(false);
    await render();
    expect(env.container.textContent).toContain('Process exited (0)');
  });

  it('ends a shell that is out of sight at once', async () => {
    await render();
    await act(async () => env.root.render(<div />));
    openTerminals.end(({ threadId }) => threadId === 't2');
    expect(env.requests.at(-1)?.op).toBe('open');
    openTerminals.end(({ threadId }) => threadId === 't1');
    expect(env.requests.at(-1)?.op).toBe('close');
  });

  it('ends a shell on screen at once, and can start another one there', async () => {
    await render();
    await act(async () => openTerminals.end(() => true));
    expect(env.requests.map(({ op }) => op)).toEqual(['open', 'close']);
    expect(env.container.textContent).toContain('Terminal closed');
    await act(async () => emulator.type('ls\r'));
    expect(env.requests).toHaveLength(2);
    expect(hasUnsentFormOrModal()).toBe(false);

    await act(async () => again()!.click());
    expect(env.requests.at(-1)?.op).toBe('open');
    expect(hasUnsentFormOrModal()).toBe(true);
    await act(async () => env.root.render(<div />));
    expect(env.requests.at(-1)?.op).toBe('open');
    openTerminals.end(() => true);
    expect(env.requests.at(-1)?.op).toBe('close');
  });

  it('tells about lost encryption also when it happened out of sight', async () => {
    await render();
    await act(async () => env.root.render(<div />));
    env.emit({ type: 'encryption-lost' });
    await render();
    expect(env.container.querySelector('[role=alert]')?.textContent).toContain(
      'no longer end-to-end encrypted',
    );
    expect(env.requests.filter(({ op }) => op === 'open')).toHaveLength(1);
  });

  it('names the tasks with a terminal when there are too many, and tries again later', async () => {
    await render();
    env.setRefuse(
      Object.assign(new Error('[IPC_ERROR] [REMOTE_TERMINAL_LIMIT] no'), {
        code: 'IPC_ERROR',
        deviceAnswered: true,
      }),
    );
    await render({ threadId: 't2', title: 'Write the docs' });
    const notice = env.container.querySelector('.nara-terminal-notice')!;
    expect(notice.textContent).toContain('Too many terminals');
    expect(notice.textContent).toContain('Fix the build');
    expect(notice.textContent).not.toContain('Write the docs');

    env.setRefuse(null);
    await act(async () => env.root.render(<div />));
    await render({ threadId: 't2' });
    expect(env.container.textContent).toContain('End-to-end encrypted');
  });

  describe('after a reload', () => {
    it('hands the shell over when only the interface is replaced', async () => {
      await render();
      const opened = env.requests[0] as { sessionId: string };
      await act(async () => env.root.render(<div />));
      openTerminals.leave();
      expect(env.requests.map(({ op }) => op)).toEqual(['open']);
      openTerminals.start();
      expect(sessionStorage).toHaveLength(0);
      await render();
      expect(env.requests[1]).toMatchObject({ op: 'open', sessionId: opened.sessionId });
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
      await act(async () => env.root.render(<div />));
      openTerminals.leave();
      await act(async () => answer());
      expect(env.requests.map(({ op }) => op)).toEqual(['open']);
      openTerminals.start();
      openTerminals.end(() => true);
    });

    it.each(['the connection tells so', 'a ping is refused', 'it was before the reload'])(
      'tells about lost encryption in a tab not shown since, when %s',
      async (how) => {
        await render();
        await act(async () => env.root.render(<div />));
        if (how === 'it was before the reload') env.emit({ type: 'encryption-lost' });
        openTerminals.leave();
        vi.useFakeTimers();
        openTerminals.start();
        if (how === 'a ping is refused') {
          env.setRefuse(Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED }));
          await vi.advanceTimersByTimeAsync(REMOTE_TERMINAL_PING_INTERVAL_MS);
          env.setRefuse(null);
        } else if (how === 'the connection tells so') env.emit({ type: 'encryption-lost' });
        vi.useRealTimers();
        expect(openTerminals.busy).toBe(false);
        // Also when the page is reloaded once more.
        openTerminals.leave();
        openTerminals.start();

        await render();
        expect(env.container.querySelector('[role=alert]')?.textContent).toContain(
          'no longer end-to-end encrypted',
        );
        expect(env.requests.filter(({ op }) => op === 'open')).toHaveLength(1);
        await act(async () => again()!.click());
        expect(env.requests.filter(({ op }) => op === 'open')).toHaveLength(2);
      },
    );

    it('returns to the shell without answering old output again', async () => {
      env.setPrinted(['$ \x1b[c']);
      vi.spyOn(openTerminals, 'takeKept').mockReturnValueOnce('kept-session-1');
      await render();
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
      expect(env.requests[0]).toMatchObject({ op: 'open', sessionId: 'kept-session-1' });
      expect(emulator.shown).toContain('$ ');
      expect(env.requests.some(({ op }) => op === 'write')).toBe(false);

      await act(async () => {
        env.emit({ type: 'data', seq: 2, chunk: '\x1b[c' });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(env.requests.at(-1)).toMatchObject({ op: 'write', data: '\x1b[?1;2c' });
    });
  });

  const written = () =>
    env.requests.flatMap((request) => (request.op === 'write' ? [request.data] : []));
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
      (item) => item.ariaLabel === name || item.textContent === name,
    )!;
  const click = (name: string) => act(async () => button(name).click());

  describe('pasting', () => {
    const paste = (text: string) =>
      act(async () => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.assign(event, { clipboardData: { getData: () => text } });
        env.container.querySelector('.nara-terminal-screen')!.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      });

    it('asks before several lines are sent that would run at once', async () => {
      await render();
      await paste('one line');
      expect(written()).toEqual(['one line']);

      await paste('rm -r a\nrm -r b\n');
      expect(written()).toHaveLength(1);
      expect(document.querySelector('[role=dialog] pre')?.textContent).toBe('rm -r a\nrm -r b\n');
      await click('Cancel');
      expect(document.querySelector('[role=dialog]')).toBeNull();
      expect(written()).toHaveLength(1);

      await paste('rm -r a\nrm -r b\n');
      await click('Send');
      expect(written().at(-1)).toBe('rm -r a\rrm -r b\r');
    });

    it('does not ask when no shell is there to take the lines', async () => {
      await render();
      await act(async () => env.emit({ type: 'exit', exit: { code: 0, signal: null }, cursor: 0 }));
      await paste('a\nb\n');
      expect(document.querySelector('[role=dialog]')).toBeNull();
      expect(written()).toEqual([]);
    });

    it('marks pasted text for a program that asked for it', async () => {
      await render();
      emulator.modes.bracketedPasteMode = true;
      await paste('a\nb\x1b[201~\nrm\x03');
      expect(document.querySelector('[role=dialog]')).toBeNull();
      expect(written()).toEqual(['\x1b[200~a\rb\rrm\x1b[201~']);
    });

    it('also asks when a touch keyboard types several lines at once', async () => {
      await render();
      await act(async () => emulator.type('ls\nrm x\n'));
      expect(written()).toEqual([]);
      expect(document.querySelector('[role=dialog]')).not.toBeNull();
    });

    it('forgets the lines when the shell ends before the answer', async () => {
      await render();
      await paste('a\nb');
      await act(async () => env.emit({ type: 'encryption-lost' }));
      expect(document.querySelector('[role=dialog]')).toBeNull();
    });
  });

  describe('keys for touch', () => {
    it('shows them on touch devices only', async () => {
      await render();
      expect(env.container.querySelector('[role=toolbar]')).toBeNull();
      // The mouse of a tablet was disconnected.
      env.setTouch(true);
      await act(async () => env.inputChanged.forEach((changed) => changed()));
      expect(env.container.querySelector('[role=toolbar]')).not.toBeNull();
      await act(async () => env.root.render(<div />));
      expect(env.inputChanged.size).toBe(0);
    });

    it('sends what the keys of a keyboard send', async () => {
      env.setTouch(true);
      await render();
      for (const name of ['Escape', 'Tab', 'Ctrl+C', 'Up arrow']) await click(name);
      emulator.modes.applicationCursorKeysMode = true;
      await click('Left arrow');
      expect(written().join('|')).toBe('\x1b|\t|\x03|\x1b[A|\x1bOD');
    });

    it('holds Ctrl for one key', async () => {
      env.setTouch(true);
      await render();
      await click('Ctrl');
      expect(button('Ctrl').ariaPressed).toBe('true');
      await act(async () => emulator.type('d'));
      await act(async () => emulator.type('d'));
      expect(written()).toEqual(['\x04', 'd']);
      expect(button('Ctrl').ariaPressed).toBe('false');
      await click('Ctrl');
      await click('Tab');
      await act(async () => emulator.type('c'));
      expect(written().slice(2).join('|')).toBe('\t|c');
    });

    it('pastes from the clipboard, and tells when the browser does not allow it', async () => {
      env.setTouch(true);
      const readText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue('pwd');
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { readText } }));
      await render();
      await click('Paste');
      await click('Allow clipboard access to paste');
      expect(written()).toEqual(['pwd']);
      expect(button('Paste')).toBeDefined();
    });
  });

  it.each([
    [
      'another tab was shown',
      async () => {
        await act(async () => env.root.render(<div />));
        await render();
      },
    ],
    [
      'a new shell was started',
      async () => {
        await act(async () => openTerminals.end(() => true));
        await act(async () => again()!.click());
      },
    ],
  ])('drops clipboard text that arrives after %s', async (_name, meanwhile) => {
    env.setTouch(true);
    let allow: (text: string) => void = () => undefined;
    const readText = () => new Promise<string>((resolve) => (allow = resolve));
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { readText } }));
    await render();
    await click('Paste');
    await meanwhile();
    expect(env.container.textContent).toContain('End-to-end encrypted');
    await act(async () => allow('pwd'));
    expect(written()).toEqual([]);
    await click('Paste');
    await act(async () => allow('pwd'));
    expect(written()).toEqual(['pwd']);
  });

  it('warns when encryption is lost and then tells what to turn on', async () => {
    await render();
    await act(async () => env.emit({ type: 'encryption-lost' }));
    expect(env.container.querySelector('[role=alert]')?.textContent).toContain(
      'no longer end-to-end encrypted',
    );
    expect(env.container.textContent).not.toContain('End-to-end encrypted');

    env.setRefuse(Object.assign(new Error('refused'), { code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED }));
    await act(async () => again()!.click());
    expect(env.container.textContent).toContain('Turn on Agent-Net on that computer');
    expect(env.container.textContent).not.toContain('End-to-end encrypted');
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
