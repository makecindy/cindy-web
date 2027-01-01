// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseRemoteTerminalOpenReply,
  parseRemoteTerminalReadReply,
  parseRemoteTerminalStatusReply,
} from '@cindy/device-link';
import type { RemoteTerminalEvent } from '../net/remoteTerminal';
import { createDemoRuntime, type DemoNaraRuntime } from './demoRuntime';

const sessionId = 'demo-terminal-1';

describe('demo terminal', () => {
  let demo: DemoNaraRuntime;
  let events: RemoteTerminalEvent[];
  const ask = (request: Parameters<DemoNaraRuntime['remoteTerminalRequest']>[1]) =>
    demo.remoteTerminalRequest('runner-studio', request);
  const shown = () =>
    events.flatMap(({ event }) => (event.type === 'data' ? [event.chunk] : [])).join('');

  beforeEach(async () => {
    demo = createDemoRuntime('default');
    await demo.bootstrap();
    events = [];
    demo.onEvent((event) => {
      if (event.type === 'remote-terminal') events.push(event.data);
    });
  });
  afterEach(() => demo.dispose());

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
});
