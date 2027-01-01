// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_TERMINAL_MAX_INPUT_BYTES } from '@cindy/device-link';
import { diagnosticsReporter } from '../diagnosticsReporter';
import { BrowserNaraRuntime } from './browserRuntime';
import { NaraLocalCache } from './localCache';
import type { OutboundCarrierKind } from './controller/types';
import {
  REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
  REMOTE_TERMINAL_STORAGE_REQUIRED,
  noteTerminalOpening,
  openTerminalsOn,
} from './remoteTerminal';
import type { NaraRuntimeEvent } from './runtimeContract';
import { TabConnectionLeader } from './tabLeader';

const SECRET = 'hunter2-secret';
const SESSION = 'terminal-session-1';

class FakeBroadcastChannel {
  static peers = new Set<FakeBroadcastChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeBroadcastChannel.peers.add(this);
  }
  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.peers) {
      if (peer === this || peer.name !== this.name) continue;
      queueMicrotask(() => peer.onmessage?.({ data: structuredClone(data) } as MessageEvent));
    }
  }
  close() {
    FakeBroadcastChannel.peers.delete(this);
  }
}

describe('remote terminal requests', () => {
  let leader: BrowserNaraRuntime;
  let follower: BrowserNaraRuntime;
  let carrier: OutboundCarrierKind;
  let written: unknown[];

  function openTab() {
    const runtime = new BrowserNaraRuntime({
      tabLeader: new TabConnectionLeader({ useWebLocks: false }),
    });
    runtime.tabLeader.start();
    runtime.tabHub.start();
    return runtime;
  }

  beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    leader = openTab();
    await vi.waitFor(() => expect(leader.getTabLeadership()).toBe('leader'));
    follower = openTab();
    await vi.waitFor(() => expect(follower.getTabLeadership()).toBe('standby'));
    carrier = 'primary';
    written = [];
    leader.controller.state.primaryEncrypted = true;
    leader.controller.state.agentNetSocket = { supports: () => true, close: () => undefined } as never;
    vi.spyOn(leader.controller, 'invoke').mockImplementation(async (_device, _channel, args, opts) => {
      opts?.checkCarrier?.(carrier);
      written.push(args?.[0]);
      return { ok: true } as never;
    });
    vi.spyOn(follower.controller, 'invoke').mockRejectedValue(new Error('a follower never connects'));
  });
  afterEach(() => {
    follower.dispose();
    leader.dispose();
    FakeBroadcastChannel.peers.clear();
    vi.unstubAllGlobals();
  });

  const write = { op: 'write', sessionId: SESSION, data: SECRET } as const;

  it.each(['legacy', 'other', 'primary'] as const)(
    'refuses a request of another tab over an unencrypted carrier (%s)',
    async (kind) => {
      carrier = kind;
      leader.controller.state.primaryEncrypted = false;
      for (const request of [write, { op: 'open', sessionId: SESSION }, { op: 'status' }] as const) {
        await expect(follower.remoteTerminalRequest('dev-1', request)).rejects.toMatchObject({
          code: REMOTE_TERMINAL_ENCRYPTION_REQUIRED,
        });
      }
      expect(written).toEqual([]);
      expect(openTerminalsOn('dev-1')).toEqual([]);

      const close = { op: 'close', sessionId: SESSION } as const;
      await follower.remoteTerminalRequest('dev-1', close);
      expect(written).toEqual([close]);
    },
  );

  it('remembers a terminal from before it opens until the computer confirmed its end', async () => {
    await follower.remoteTerminalRequest('dev-1', { op: 'open', sessionId: SESSION });
    expect(openTerminalsOn('dev-1')).toEqual([SESSION]);

    vi.mocked(leader.controller.invoke).mockRejectedValueOnce(
      Object.assign(new Error('timeout'), { code: 'INVOKE_TIMEOUT' }),
    );
    await expect(
      follower.remoteTerminalRequest('dev-1', { op: 'close', sessionId: SESSION }),
    ).rejects.toThrow();
    expect(openTerminalsOn('dev-1')).toEqual([SESSION]);
    await follower.remoteTerminalRequest('dev-1', { op: 'close', sessionId: SESSION });
    expect(openTerminalsOn('dev-1')).toEqual([]);

    noteTerminalOpening('dev-1', SESSION);
    vi.mocked(leader.controller.invoke).mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [REMOTE_TERMINAL_NOT_FOUND] remote terminal request failed'), {
        code: 'IPC_ERROR',
        deviceAnswered: true,
      }),
    );
    await expect(
      follower.remoteTerminalRequest('dev-1', { op: 'ping', sessionId: SESSION }),
    ).rejects.toThrow();
    expect(openTerminalsOn('dev-1')).toEqual([]);
  });

  it.each([
    ['refuses to store', () => { throw new DOMException('full', 'QuotaExceededError'); }],
    ['stores nothing', () => undefined],
  ])('opens no terminal that another page could not end: the browser %s', async (_name, setItem) => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(setItem);
    await expect(
      follower.remoteTerminalRequest('dev-1', { op: 'open', sessionId: SESSION }),
    ).rejects.toMatchObject({ code: REMOTE_TERMINAL_STORAGE_REQUIRED });
    expect(written).toEqual([]);
  });

  it('refuses input that would not fit one frame', async () => {
    await expect(
      leader.remoteTerminalRequest('dev-1', {
        ...write,
        data: 'é'.repeat(REMOTE_TERMINAL_MAX_INPUT_BYTES / 2 + 1),
      }),
    ).rejects.toMatchObject({ code: 'REMOTE_TERMINAL_INPUT_TOO_LARGE' });
    expect(written).toEqual([]);
  });

  it('delivers output to the tab that shows it and stores none of it', async () => {
    const received: NaraRuntimeEvent[] = [];
    follower.onEvent((event) => received.push(event));
    const diagnostics = vi.spyOn(diagnosticsReporter, 'record');
    const stored = vi.spyOn(localStorage, 'setItem');
    const storedForTab = vi.spyOn(Storage.prototype, 'setItem');
    const cacheCalls = [leader, follower].flatMap(({ localCache }) =>
      Object.getOwnPropertyNames(NaraLocalCache.prototype)
        .filter((name) => name !== 'constructor')
        .map((name) => vi.spyOn(localCache as never, name as never)),
    );
    const data = {
      deviceId: 'dev-1',
      sessionId: SESSION,
      generation: 'g-1',
      event: { type: 'data', seq: 1, chunk: SECRET },
    } as const;
    await follower.remoteTerminalRequest('dev-1', { op: 'open', sessionId: SESSION });
    await follower.remoteTerminalRequest('dev-1', write);
    leader.controller.state.emit({ type: 'remote-terminal', data });
    await vi.waitFor(() => expect(received).toContainEqual({ type: 'remote-terminal', data }));

    const fullSync = await leader.state.dispatchHubRpc('getFullSyncState', [], {} as never);
    expect(JSON.stringify(fullSync)).not.toContain(SECRET);
    expect(JSON.stringify(stored.mock.calls)).toContain(SESSION);
    expect(JSON.stringify(stored.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(storedForTab.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(leader.controller.state.recentLogs)).not.toContain(SECRET);
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(cacheCalls.map((call) => call.mock.calls))).not.toContain(SECRET);
  });
});
