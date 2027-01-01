import type { RemoteActionInvokeRequest } from '@cindy/device-link';
import { MAKER_MEMORY_CHANGED, type MakerMemoryRemoteDetail } from '@cindy/maker-shared/maker-memory-remote';

const entry = (filename: string, title: string, body: string): MakerMemoryRemoteDetail => ({
  filename,
  type: filename.slice(0, filename.indexOf('_')) as MakerMemoryRemoteDetail['type'],
  title,
  body,
  updatedAt: '2026-01-05T09:00:00.000Z',
});

/**
 * The memories that tasks saved. A text with `#changed` is changed elsewhere right before it is
 * saved, and one with `#refused` is refused.
 */
export function createDemoMakerMemory(refuse: (code: string, message: string) => Error) {
  const scopes: Record<string, MakerMemoryRemoteDetail[]> = {
    user: [entry('user_quiet_hours.md', 'No pings after 22:00', '22:00 之后不要主动发消息，除非线上出了问题。\n\n第二天早上一起汇总。')],
    '/workspace/cindy': [
      entry(
        'project_worker_cache.md',
        'Worker keeps HTML out of the cache',
        'The Worker proxy answers HTML with `Cache-Control: no-store`.\n\nStatic assets keep their one-year cache, because their names carry a hash.',
      ),
    ],
  };
  let version = 0;
  const touch = (item: MakerMemoryRemoteDetail, title: string, body: string) =>
    Object.assign(item, { title, body, updatedAt: new Date(Date.UTC(2026, 0, 6) + ++version * 1000).toISOString() });

  return async (deviceId: string, request: RemoteActionInvokeRequest) => {
    // The office computer runs an older Cindy.
    if (deviceId === 'runner-office') throw refuse('NOT_FOUND', 'remote resource collection maker-memory not found');
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    const input = (request.input ?? {}) as Record<string, string>;
    const answer = (value: unknown) => ({ effects: [], result: { ok: true, value } });
    const refusal = (code: string, message: string) => ({ effects: [], result: { ok: false, code, message } });
    const scopeKey = input.scopeKey ?? (input.scope === 'user' ? 'user' : '/workspace/cindy');
    const list = scopes[scopeKey] ?? [];
    const item = list.find(({ filename }) => filename === input.filename);
    if (!item) return refusal('NOT_FOUND', 'Memory not found');
    if (request.actionId === 'read') return answer({
        scopeKey,
        scope: { scopeKey, count: list.length, ...(scopeKey === 'user' ? { kind: 'user' } : { kind: 'project', name: 'cindy' }) },
        detail: { ...item },
      });
    if (input.body?.includes('#refused')) return refusal('PERMISSION_DENIED', 'Not allowed');
    if (input.body?.includes('#changed') && !item.body.includes('23:00'))
      touch(item, item.title, `${item.body}\n\nUpdated from another device at 23:00.`);
    if (input.expectedUpdatedAt !== item.updatedAt) return refusal('PRECONDITION_FAILED', MAKER_MEMORY_CHANGED);
    if (request.actionId === 'delete') {
      list.splice(list.indexOf(item), 1);
      return answer({ deleted: true });
    }
    return answer({ ...touch(item, input.title!, input.body!) });
  };
}
