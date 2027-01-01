import {
  parseSessionPrUrl,
  prStatusKey,
  type PrStatusResult,
  type SessionPrRef,
  type SessionPrRefAction,
} from '@cindy/maker-shared';
import type { MessageKey } from './i18n';
import { readHostErrorCode } from './net/channelErrors';
import { sortPrEntries, type ThreadPrEntry } from './prStatus';

/** One link moved past another. `shown` is the order on screen, for links nobody has put in order. */
export interface PrLinkMove {
  action: 'reorder';
  id: string;
  target: string;
  place: 'before' | 'after';
  shown: readonly string[];
}

export type PrLinkEdit = Exclude<SessionPrRefAction, { action: 'reorder' }> | PrLinkMove;

export const MAX_PINNED_PR_LINKS = 3;

/**
 * The order a move leads to, for all links the computer wants named: those pinned alike. Made from
 * the move and not from what was on screen, it keeps an order set elsewhere. Null when either link
 * is gone or was pinned or unpinned meanwhile.
 */
export function movedPrLinkIds(links: readonly SessionPrRef[], move: PrLinkMove): string[] | null {
  const active = links.filter((link) => link.removedAt == null && link.associationSource !== 'legacy');
  const [moved, target] = [move.id, move.target].map((id) => active.find((link) => link.id === id));
  if (!moved || !target || Boolean(moved.pinned) !== Boolean(target.pinned)) return null;
  const onScreen = (id: string) => (move.shown.includes(id) ? move.shown.indexOf(id) : move.shown.length);
  const ids = active
    .filter((link) => link !== moved && Boolean(link.pinned) === Boolean(moved.pinned))
    .sort(
      (a, b) =>
        (b.priority ?? 0) - (a.priority ?? 0) ||
        onScreen(a.id) - onScreen(b.id) ||
        (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0),
    )
    .map((link) => link.id);
  ids.splice(ids.indexOf(move.target) + (move.place === 'after' ? 1 : 0), 0, move.id);
  return ids;
}

function removedPrLinks(links: readonly SessionPrRef[]): SessionPrRef[] {
  return links
    .filter((link) => link.removedAt != null)
    .sort((a, b) => (b.removedAt ?? 0) - (a.removedAt ?? 0));
}

/** What the task will show once its computer accepts the edit. Nothing here is stored. */
export function previewPrLinkEdit(
  entries: readonly ThreadPrEntry[],
  links: readonly SessionPrRef[],
  edit: PrLinkEdit | null,
  statusOf: (link: SessionPrRef) => PrStatusResult | null = () => null,
): { entries: readonly ThreadPrEntry[]; removed: SessionPrRef[]; unconfirmed: SessionPrRef[] } {
  const shown = new Set(entries.map((entry) => prStatusKey(entry.ref)));
  const removed = removedPrLinks(links).filter((link) => !shown.has(prStatusKey(link)));
  const unconfirmed = links.filter(
    (link) => link.removedAt == null && link.associationSource === 'legacy' && !shown.has(prStatusKey(link)),
  );
  if (!edit || edit.action === 'add') return { entries, removed, unconfirmed };
  if (edit.action === 'reorder') {
    const ids = movedPrLinkIds(links, edit);
    if (!ids) return { entries, removed, unconfirmed };
    const ranks = new Map(ids.map((id, index) => [id, ids.length - index]));
    return {
      entries: sortPrEntries(
        entries.map((entry) => {
          const priority = ranks.get(entry.ref.id);
          return priority === undefined ? entry : { ...entry, ref: { ...entry.ref, priority } };
        }),
      ),
      removed,
      unconfirmed,
    };
  }
  if (edit.action === 'restore') {
    const link = [...removed, ...unconfirmed].find((item) => item.id === edit.id);
    if (!link) return { entries, removed, unconfirmed };
    return {
      entries: sortPrEntries([
        ...entries.filter((entry) => prStatusKey(entry.ref) !== prStatusKey(link)),
        { ref: { ...link, removedAt: null }, status: statusOf(link) },
      ]),
      removed: removed.filter((item) => item !== link),
      unconfirmed: unconfirmed.filter((item) => item !== link),
    };
  }
  const target = entries.find((entry) => entry.ref.id === edit.id);
  if (!target) return { entries, removed, unconfirmed };
  if (edit.action === 'remove') {
    return {
      entries: entries.filter((entry) => entry !== target),
      removed: [target.ref, ...removed.filter((item) => item.id !== edit.id)],
      unconfirmed,
    };
  }
  return {
    entries: sortPrEntries(
      entries.map((entry) =>
        entry === target ? { ...entry, ref: { ...entry.ref, pinned: edit.action === 'pin' } } : entry,
      ),
    ),
    removed,
    unconfirmed,
  };
}

/** Whether the links already are what the edit asked for, as when only its answer was lost. */
export function prLinkEditApplied(links: readonly SessionPrRef[], edit: PrLinkEdit): boolean {
  if (edit.action === 'add') {
    const ref = parseSessionPrUrl(edit.url);
    return links.some(
      (link) =>
        ref &&
        link.removedAt == null &&
        link.associationSource !== 'legacy' &&
        prStatusKey(link) === prStatusKey(ref),
    );
  }
  const link = links.find((item) => item.id === edit.id);
  if (!link) return false;
  if (edit.action === 'remove') return link.removedAt != null;
  if (link.removedAt != null || link.associationSource === 'legacy') return false;
  if (edit.action === 'reorder') {
    // Made if making it once more would change nothing.
    const rank = new Map(links.map((item) => [item.id, item.priority ?? 0]));
    const ids = movedPrLinkIds(links, edit);
    return ids !== null && ids.every((id, index) => index === 0 || rank.get(ids[index - 1]!)! > rank.get(id)!);
  }
  return edit.action === 'restore' || Boolean(link.pinned) === (edit.action === 'pin');
}

export function prLinkErrorKey(action: PrLinkEdit['action'], error: unknown): MessageKey {
  if (action === 'reorder') return 'pr.link.reorderFailed';
  const code = readHostErrorCode(error);
  if (code === 'INVALID_PARAMS' && action === 'add') return 'pr.link.invalidUrl';
  if (code === 'INVALID_PARAMS' && action === 'pin') return 'pr.link.pinLimit';
  if (code === 'ALREADY_EXISTS') return 'pr.link.duplicate';
  if (code === 'NOT_FOUND' && action === 'add') return 'pr.link.notFound';
  if (code === 'PRECONDITION_FAILED') return 'pr.link.verifyFailed';
  return 'pr.link.failed';
}
