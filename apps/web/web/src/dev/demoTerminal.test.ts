// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseRemoteTerminalOpenReply,
  parseRemoteTerminalReadReply,
  parseRemoteTerminalStatusReply,
} from '@cindy/device-link';
import type { RemoteTerminalEvent } from '../net/remoteTerminal';
import { createDemoRuntime, type DemoNaraRuntime } from './demoRuntime';
import { createDemoTerminals } from './demoTerminal';

const sessionId = 'demo-terminal-1';

describe('demo terminal', () => {
  let demo: DemoNaraRuntime;
  let events: RemoteTerminalEvent[];
  const ask = (request: Parameters<DemoNaraRuntime['remoteTerminalRequest']>[1]) =>
    demo.remoteTerminalRequest('runner-studio', request);
  const shown = () =>
    events.flatMap(({ event }) => (event.type === 'data' ? [event.chunk] : [])).join('');

  beforeEach(async () => {
    sessionStorage.clear();
    demo = createDemoRuntime('default');
    await demo.bootstrap();
    events = [];
    demo.onEvent((event) => {
      if (event.type === 'remote-terminal') events.push(event.data);
    });
  });
  afterEach(() => {
    demo.dispose();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('runs commands and pushes their output', async () => {
    expect(parseRemoteTerminalStatusReply(await ask({ op: 'status' }))?.enabled).toBe(true);
    const opened = parseRemoteTerminalOpenReply(
      await ask({ op: 'open', sessionId, cwd: '/work/cindy', cols: 80, rows: 24 }),
    );
    expect(opened).toMatchObject({ sessionId, cwd: '/work/cindy', status: 'running', cursor: 0 });
    await ask({ op: 'resize', sessionId, cols: 100, rows: 30 });
    await ask({ op: 'write', sessionId, data: 'pwd\r' });
    await vi.waitFor(() => expect(shown()).toContain('/work/cindy\r\n'));

    const read = parseRemoteTerminalReadReply(await ask({ op: 'read', sessionId, cursor: 0 }));
    expect(read).toMatchObject({ generation: opened?.generation, hasMore: false, exit: null });
    expect(read?.chunks.map(({ data }) => data).join('')).toContain('/work/cindy\r\n');
    expect(
      parseRemoteTerminalOpenReply(await ask({ op: 'open', sessionId, cols: 90, rows: 20 })),
    ).toMatchObject({ reattached: true, generation: opened?.generation });
  });

  it('restarts a shell that ended and forgets one that was closed', async () => {
    const opened = parseRemoteTerminalOpenReply(await ask({ op: 'open', sessionId }));
    await ask({ op: 'write', sessionId, data: 'exit 3\r' });
    await vi.waitFor(() =>
      expect(events.at(-1)?.event).toMatchObject({ type: 'exit', exit: { code: 3 } }),
    );
    const restarted = parseRemoteTerminalOpenReply(await ask({ op: 'restart', sessionId }));
    expect(restarted).toMatchObject({ status: 'running', cursor: 0 });
    expect(restarted?.generation).not.toBe(opened?.generation);

    await ask({ op: 'close', sessionId });
    await expect(ask({ op: 'ping', sessionId })).rejects.toThrow('REMOTE_TERMINAL_NOT_FOUND');
  });

  it('hands shells across pagehide, clears on persisted pageshow or empty close, and tolerates storage errors', async () => {
    vi.useFakeTimers();
    try {
      const refuse = (code: string, message: string) => Object.assign(new Error(message), { code });
      const run = async <T,>(promise: Promise<T>): Promise<T> => {
        await vi.advanceTimersByTimeAsync(500);
        return promise;
      };
      let host = createDemoTerminals(() => undefined, refuse);
      try {
        const opened = parseRemoteTerminalOpenReply(
          await run(host.handle('runner-studio', { op: 'open', sessionId, cwd: '/work/cindy', cols: 80, rows: 24 })),
        );
        window.dispatchEvent(new Event('pagehide'));
        expect(sessionStorage.getItem('nara_demo_shells')).not.toBeNull();

        // Non-persisted pageshow leaves storage alone; persisted bfcache restore clears it.
        window.dispatchEvent(new Event('pageshow'));
        expect(sessionStorage.getItem('nara_demo_shells')).not.toBeNull();
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        expect(sessionStorage.getItem('nara_demo_shells')).toBeNull();

        // Reloading restores the shell and removes the handoff entry.
        window.dispatchEvent(new Event('pagehide'));
        host.dispose();
        host = createDemoTerminals(() => undefined, refuse);
        expect(sessionStorage.getItem('nara_demo_shells')).toBeNull();
        expect(
          parseRemoteTerminalOpenReply(
            await run(host.handle('runner-studio', { op: 'open', sessionId, cols: 80, rows: 24 })),
          ),
        ).toMatchObject({ reattached: true, generation: opened?.generation });

        // Closing the last shell clears storage on pagehide instead of writing an empty array.
        await run(host.handle('runner-studio', { op: 'close', sessionId }));
        sessionStorage.setItem('nara_demo_shells', 'stale');
        window.dispatchEvent(new Event('pagehide'));
        expect(sessionStorage.getItem('nara_demo_shells')).toBeNull();

        // Storage write failures during pagehide are swallowed cleanly.
        await run(host.handle('runner-studio', { op: 'open', sessionId }));
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
        expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow();

        // Corrupt handoff data is cleared without throwing on startup.
        vi.restoreAllMocks();
        host.dispose();
        sessionStorage.setItem('nara_demo_shells', JSON.stringify([['bad', { broken: true }]]));
        host = createDemoTerminals(() => undefined, refuse);
        expect(sessionStorage.getItem('nara_demo_shells')).toBeNull();
      } finally {
        host.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
