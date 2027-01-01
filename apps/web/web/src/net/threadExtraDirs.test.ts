import { describe, expect, it, vi } from 'vitest';
import type { EndpointHost } from './endpoints';
import { removeThreadExtraDir } from './threadExtraDirs';

const THREAD = 'dev-1::s1';

/** A computer that keeps whole lists, the way the real one does. */
function makeHost(initial: unknown, answer?: (dirs: string[]) => unknown) {
  const computer = { dirs: initial };
  const invoke = vi.fn(async (_deviceId: string, channel: string, args: unknown[]): Promise<unknown> => {
    if (channel === 'local-db:sessions:get') return { id: 's1', status: 'active', extraDirs: computer.dirs };
    const next = args[1] as string[];
    if (answer) return answer(next);
    computer.dirs = next;
    return next;
  });
  const host = {
    scopeGeneration: 1,
    controller: { invoke },
    aggregator: { applyRemotePush: vi.fn(() => true) },
    emit: vi.fn(),
  };
  const written = () =>
    invoke.mock.calls.filter(([, channel]) => channel === 'maker:set-extra-dirs').map(([, , args]) => args);
  return { host, asHost: host as unknown as EndpointHost, computer, invoke, written };
}

describe('removeThreadExtraDir', () => {
  it('keeps both of two removals made at once, and a folder added on another device', async () => {
    const { asHost, computer, written } = makeHost(['/a', '/b', '/c']);
    const first = removeThreadExtraDir(asHost, THREAD, '/a');
    const second = removeThreadExtraDir(asHost, THREAD, '/b');
    await expect(first).resolves.toEqual(['/b', '/c']);
    await expect(second).resolves.toEqual(['/c']);

    computer.dirs = ['/c', '/from-phone'];
    await expect(removeThreadExtraDir(asHost, THREAD, '/c')).resolves.toEqual(['/from-phone']);
    expect(written()).toHaveLength(3);
  });

  it('publishes the folders the computer kept, not the ones asked for', async () => {
    // It also drops a folder that is gone from its disk.
    const { host, asHost } = makeHost(['/a', '/b', '/gone'], () => ['/b', 'cindy-library:/lib']);
    await expect(removeThreadExtraDir(asHost, THREAD, '/a')).resolves.toEqual(['/b']);
    expect(host.aggregator.applyRemotePush).toHaveBeenCalledWith('dev-1', 'local-db:sessions:patched', {
      sessionId: 's1',
      patch: { extraDirs: ['/b'] },
    });
    expect(host.emit).toHaveBeenCalledWith({
      type: 'threads-changed',
      data: { reason: 'extra-dirs', threadId: THREAD },
    });
  });

  it('leaves the other paths exactly as the computer spells them', async () => {
    const { asHost, written } = makeHost(['/a ', '/a', '/b']);
    await removeThreadExtraDir(asHost, THREAD, '/b');
    expect(written()).toEqual([['s1', ['/a ', '/a']]]);
  });

  it('writes nothing when another device already removed the folder', async () => {
    const { asHost, written } = makeHost(['/a']);
    await expect(removeThreadExtraDir(asHost, THREAD, '/b')).resolves.toEqual(['/a']);
    expect(written()).toEqual([]);
  });

  it('passes a refusal on without a second try, and still runs the next removal', async () => {
    const refusal = Object.assign(new Error('[IPC_ERROR] [UNSUPPORTED_CAPABILITY] review task'), {
      code: 'IPC_ERROR',
    });
    let refuse = true;
    const { host, asHost, written } = makeHost(['/a', '/b'], (dirs) => {
      if (refuse) throw refusal;
      return dirs;
    });
    await expect(removeThreadExtraDir(asHost, THREAD, '/b')).rejects.toBe(refusal);
    expect(written()).toHaveLength(1);
    expect(host.aggregator.applyRemotePush).not.toHaveBeenCalled();
    refuse = false;
    await expect(removeThreadExtraDir(asHost, THREAD, '/b')).resolves.toEqual(['/a']);
  });

  it('treats a computer or agent without extra folders as unsupported', async () => {
    const unsupported = { code: 'UNSUPPORTED_CAPABILITY' };
    const older = makeHost(undefined);
    await expect(removeThreadExtraDir(older.asHost, THREAD, '/a')).rejects.toMatchObject(unsupported);
    expect(older.written()).toEqual([]);
    const agentWithout = makeHost(['/a'], () => undefined);
    await expect(removeThreadExtraDir(agentWithout.asHost, THREAD, '/a')).rejects.toMatchObject(unsupported);
  });

  it('stops when the account changes between reading and writing', async () => {
    const { host, asHost, invoke, written } = makeHost(['/a']);
    invoke.mockImplementationOnce(async () => {
      host.scopeGeneration = 2;
      return { id: 's1', status: 'active', extraDirs: ['/a'] };
    });
    await expect(removeThreadExtraDir(asHost, THREAD, '/a')).rejects.toThrow('account changed');
    expect(written()).toEqual([]);
    expect(host.aggregator.applyRemotePush).not.toHaveBeenCalled();
  });
});
