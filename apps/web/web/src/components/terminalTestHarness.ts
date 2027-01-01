import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { api } from '../api';
import type { RemoteTerminalEvent, WebTerminalRequest } from '../net/remoteTerminal';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { openTerminals } from '../remoteTerminal/openTerminals';

export const terminalEmulator = {
  shown: '',
  type: (_data: string) => {},
  key: (_event: KeyboardEvent): boolean => true,
  selection: false,
  scrolled: [] as number[],
  cols: 0,
  resized: () => {},
  modes: { bracketedPasteMode: false, applicationCursorKeysMode: false },
  link: null as null | { activate(event: unknown, url: string): void },
};

export function createFitAddonMock() {
  return {
    FitAddon: class {
      proposeDimensions = () => ({ cols: 500, rows: 30 });
    },
  };
}

export function createXtermMock() {
  return {
    Terminal: class {
      static strings = {};
      cols = 80;
      rows = 24;
      constructor(options: { linkHandler: typeof terminalEmulator.link }) {
        terminalEmulator.link = options.linkHandler;
      }
      loadAddon() {}
      resize(cols: number, rows: number) {
        Object.assign(this, { cols, rows });
        terminalEmulator.cols = cols;
      }
      open() {}
      focus() {}
      dispose() {}
      clearSelection() {}
      scrollToBottom() {}
      modes = terminalEmulator.modes;
      input(data: string) {
        terminalEmulator.type(data);
      }
      buffer = { active: { viewportY: 7, baseY: 0, getLine: () => undefined } };
      scrollLines = (lines: number) => terminalEmulator.scrolled.push(lines);
      hasSelection = () => terminalEmulator.selection;
      attachCustomKeyEventHandler(handler: typeof terminalEmulator.key) {
        terminalEmulator.key = handler;
      }
      write(data: string, parsed?: () => void) {
        terminalEmulator.shown += data;
        // As the real one, it parses later and answers a question about its kind.
        setTimeout(() => {
          if (data.includes('\x1b[c')) terminalEmulator.type('\x1b[?1;2c');
          parsed?.();
        });
      }
      reset() {
        terminalEmulator.shown = '';
      }
      onData(listener: typeof terminalEmulator.type) {
        terminalEmulator.type = listener;
        return { dispose() {} };
      }
      onResize = () => ({ dispose() {} });
    },
  };
}

export interface TerminalTestEnv {
  root: Root;
  container: HTMLDivElement;
  requests: WebTerminalRequest[];
  eventListeners: Set<(event: NaraRuntimeEvent) => void>;
  getRefuse: () => Error | null;
  setRefuse: (error: Error | null) => void;
  setTouch: (next: boolean) => void;
  inputChanged: Set<() => void>;
  setPrinted: (lines: string[]) => void;
  emit: (event: RemoteTerminalEvent['event'], deviceId?: string) => void;
  cleanup: () => Promise<void>;
}

export function setupTerminalTestEnv(): TerminalTestEnv {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(resized: () => void) {
        terminalEmulator.resized = resized;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(4_000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  let touch = false;
  const inputChanged = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: touch && /coarse/.test(query),
    addEventListener: (_type: string, changed: () => void) => inputChanged.add(changed),
    removeEventListener: (_type: string, changed: () => void) => inputChanged.delete(changed),
  }));
  Object.assign(terminalEmulator.modes, {
    bracketedPasteMode: false,
    applicationCursorKeysMode: false,
  });
  Object.assign(terminalEmulator, { shown: '', selection: false, scrolled: [] });

  const requests: WebTerminalRequest[] = [];
  const eventListeners = new Set<(event: NaraRuntimeEvent) => void>();
  let refuse: Error | null = null;
  let printed: string[] = [];
  let sessionId = '';
  sessionStorage.clear();

  vi.spyOn(api, 'subscribeEvents').mockImplementation((next) => {
    eventListeners.add(next);
    return () => {
      eventListeners.delete(next);
    };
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

  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);

  return {
    root,
    container,
    requests,
    eventListeners,
    getRefuse: () => refuse,
    setRefuse: (error) => {
      refuse = error;
    },
    setTouch: (next) => {
      touch = next;
    },
    inputChanged,
    setPrinted: (lines) => {
      printed = lines;
    },
    emit: (event, deviceId = 'dev-1') => {
      const payload: NaraRuntimeEvent = {
        type: 'remote-terminal',
        data: { deviceId, sessionId, generation: 'g-1', event },
      };
      for (const listener of [...eventListeners]) listener(payload);
    },
    cleanup: async () => {
      vi.useRealTimers();
      await act(async () => root.unmount());
      openTerminals.end(() => true);
      openTerminals.leave();
      sessionStorage.clear();
      container.remove();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}
