import {
  parseSessionPrUrl,
  prStatusKey,
  type PrIdentity,
  type PrStatusResult,
  type SessionPrRef,
  type SessionPrRefAction,
} from '@cindy/maker-shared';
import { makeThreadKey, parseThreadKey } from '../threadKey';
import { MAX_PINNED_PR_LINKS } from '../threadPrLinks';

type DemoPrLinkAction = SessionPrRefAction | { action: 'list' };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The links a demo task ends up with after edits. Numbers 404 and 403 stand for unreadable ones. */
export function createDemoPrLinks(refuse: (code: string, message: string) => Error) {
  const edited = new Map<string, SessionPrRef[]>();
  const all = (key: string, base: readonly SessionPrRef[]) => edited.get(key) ?? [...base];
  const active = (key: string, base: readonly SessionPrRef[]) =>
    all(key, base).filter((ref) => ref.removedAt == null && ref.associationSource !== 'legacy');

  const change = (key: string, base: readonly SessionPrRef[], request: DemoPrLinkAction): void => {
    const refs = all(key, base);
    const patch = (id: string, values: Partial<SessionPrRef>) => {
      if (!refs.some((ref) => ref.id === id)) throw refuse('NOT_FOUND', 'PR association not found');
      edited.set(key, refs.map((ref) => (ref.id === id ? { ...ref, ...values } : ref)));
    };
    switch (request.action) {
      case 'add': {
        const parsed = parseSessionPrUrl(request.url);
        if (!parsed) throw refuse('INVALID_PARAMS', 'Invalid GitHub PR URL');
        if (parsed.prNumber === 404) throw refuse('NOT_FOUND', 'Unable to verify PR or MR');
        if (parsed.prNumber === 403) throw refuse('PRECONDITION_FAILED', 'Unable to verify PR or MR');
        const existing = refs.find((ref) => prStatusKey(ref) === prStatusKey(parsed));
        if (existing?.removedAt != null) throw refuse('ALREADY_EXISTS', 'Restore the removed PR first');
        if (existing) return patch(existing.id, { associationSource: 'explicit' });
        const now = Date.now();
        const sessionId = key.slice(key.indexOf('::') + 2);
        edited.set(key, [
          { ...parsed, id: `${key}-${prStatusKey(parsed)}`, sessionId, firstSeenAt: now, lastSeenAt: now, manuallyAdded: true },
          ...refs,
        ]);
        return;
      }
      case 'remove':
        return patch(request.id, { removedAt: Date.now(), pinned: false });
      case 'restore':
        return patch(request.id, { removedAt: null, associationSource: 'explicit' });
      case 'pin':
        if (active(key, base).filter((ref) => ref.pinned).length >= MAX_PINNED_PR_LINKS) {
          throw refuse('INVALID_PARAMS', 'At most three pinned PRs');
        }
        return patch(request.id, { pinned: true });
      case 'unpin':
        return patch(request.id, { pinned: false });
      case 'reorder': {
        const { ids } = request;
        const pinned = Boolean(refs.find((ref) => ref.id === ids[0])?.pinned);
        const group = active(key, base).filter((ref) => Boolean(ref.pinned) === pinned);
        if (group.length !== ids.length || !group.every((ref) => ids.includes(ref.id))) {
          throw refuse('INVALID_PARAMS', 'Reorder requires every active PR in one pin group');
        }
        edited.set(
          key,
          refs.map((ref) =>
            ids.includes(ref.id) ? { ...ref, priority: ids.length - ids.indexOf(ref.id) } : ref,
          ),
        );
      }
    }
  };

  return {
    active,
    across: (deviceId: string, refs: readonly SessionPrRef[]) => [
      ...refs.filter((ref) => !edited.has(makeThreadKey(deviceId, ref.sessionId))),
      ...[...edited]
        .filter(([key]) => parseThreadKey(key)?.executorId === deviceId)
        .flatMap(([, links]) => links.filter((ref) => ref.removedAt == null && ref.associationSource !== 'legacy')),
    ],
    async manage(
      key: string,
      base: readonly SessionPrRef[],
      request: DemoPrLinkAction,
      changed: () => void,
    ): Promise<SessionPrRef[]> {
      await delay(request.action === 'list' ? 60 : request.action === 'add' ? 1_200 : 400);
      if (request.action !== 'list') {
        change(key, base, request);
        changed();
      }
      return all(key, base);
    },
    addedStatuses(key: string, queries: readonly PrIdentity[] = []): PrStatusResult[] {
      const wanted = new Set(queries.map(prStatusKey));
      return (edited.get(key) ?? [])
        .filter((ref) => ref.manuallyAdded && wanted.has(prStatusKey(ref)))
        .map((ref) => ({
          ok: true,
          provider: ref.provider,
          host: ref.host,
          owner: ref.owner,
          repo: ref.repo,
          prNumber: ref.prNumber,
          status: 'open',
          title: `Linked by hand: ${ref.repo} ${ref.prNumber}`,
          htmlUrl: ref.url,
          branch: 'feat/linked-by-hand',
          baseBranch: 'main',
          unresolvedCount: 0,
          observedAt: Date.now(),
        }));
    },
  };
}
