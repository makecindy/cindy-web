import { readExtraDirs } from '../threadExtraDirs';
import { parseThreadKey } from '../threadKey';
import { isUnavailableSessionRecord } from './channelErrors';
import type { EndpointHost } from './endpoints';

const runningRemovals = new Map<string, Promise<unknown>>();

function refusal(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * Takes one extra folder away from a task and resolves to the folders its computer then keeps.
 * The computer only takes whole lists, so removals run one after another and each starts from the list
 * the computer has at that moment, never from the one on screen.
 */
export function removeThreadExtraDir(
  host: EndpointHost,
  threadId: string,
  dir: string,
): Promise<string[]> {
  const parsed = parseThreadKey(threadId);
  if (!parsed) return Promise.reject(new Error('Invalid thread ID'));
  const { executorId, sessionId } = parsed;
  const scopeGeneration = host.scopeGeneration;
  const assertSameAccount = () => {
    if (host.scopeGeneration !== scopeGeneration) {
      throw refusal('PRECONDITION_FAILED', 'The account changed');
    }
  };
  const invoke = (channel: string, args: unknown[]) => {
    assertSameAccount();
    return host.controller.invoke(executorId, channel, args, { noResultCache: true });
  };
  const store = (dirs: string[]): string[] => {
    assertSameAccount();
    const changed = host.aggregator.applyRemotePush(executorId, 'local-db:sessions:patched', {
      sessionId,
      patch: { extraDirs: dirs },
    });
    if (changed) host.emit({ type: 'threads-changed', data: { reason: 'extra-dirs', threadId } });
    return dirs;
  };
  const run = async (): Promise<string[]> => {
    const row = (await invoke('local-db:sessions:get', [sessionId])) as Record<string, unknown> | null;
    if (!row || isUnavailableSessionRecord(row)) throw refusal('NOT_FOUND', 'Task not found');
    const current = readExtraDirs(row.extraDirs);
    if (!current) throw refusal('UNSUPPORTED_CAPABILITY', 'Extra folders are not supported');
    if (!current.includes(dir)) return store(current);
    const next = current.filter((other) => other !== dir);
    const applied = readExtraDirs(await invoke('maker:set-extra-dirs', [sessionId, next]));
    if (!applied) throw refusal('UNSUPPORTED_CAPABILITY', 'Extra folders are not supported');
    return store(applied);
  };
  const removed = (runningRemovals.get(threadId) ?? Promise.resolve()).then(run, run);
  runningRemovals.set(threadId, removed);
  const forget = () => {
    if (runningRemovals.get(threadId) === removed) runningRemovals.delete(threadId);
  };
  removed.then(forget, forget);
  return removed;
}
