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

export type PrLinkEdit = Exclude<SessionPrRefAction, { action: 'reorder' }>;

export const MAX_PINNED_PR_LINKS = 3;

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
): { entries: readonly ThreadPrEntry[]; removed: SessionPrRef[] } {
  const shown = new Set(entries.map((entry) => prStatusKey(entry.ref)));
  const removed = removedPrLinks(links).filter((link) => !shown.has(prStatusKey(link)));
  if (!edit || edit.action === 'add') return { entries, removed };
  if (edit.action === 'restore') {
    const link = removed.find((item) => item.id === edit.id);
    if (!link) return { entries, removed };
    return {
      entries: sortPrEntries([
        ...entries.filter((entry) => prStatusKey(entry.ref) !== prStatusKey(link)),
        { ref: { ...link, removedAt: null }, status: statusOf(link) },
      ]),
      removed: removed.filter((item) => item !== link),
    };
  }
  const target = entries.find((entry) => entry.ref.id === edit.id);
  if (!target) return { entries, removed };
  if (edit.action === 'remove') {
    return {
      entries: entries.filter((entry) => entry !== target),
      removed: [target.ref, ...removed.filter((item) => item.id !== edit.id)],
    };
  }
  return {
    entries: sortPrEntries(
      entries.map((entry) =>
        entry === target ? { ...entry, ref: { ...entry.ref, pinned: edit.action === 'pin' } } : entry,
      ),
    ),
    removed,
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
  if (link.removedAt != null) return false;
  return edit.action === 'restore' || Boolean(link.pinned) === (edit.action === 'pin');
}

export function prLinkErrorKey(action: PrLinkEdit['action'], error: unknown): MessageKey {
  const code = readHostErrorCode(error);
  if (code === 'INVALID_PARAMS' && action === 'add') return 'pr.link.invalidUrl';
  if (code === 'INVALID_PARAMS' && action === 'pin') return 'pr.link.pinLimit';
  if (code === 'ALREADY_EXISTS') return 'pr.link.duplicate';
  if (code === 'NOT_FOUND' && action === 'add') return 'pr.link.notFound';
  if (code === 'PRECONDITION_FAILED') return 'pr.link.verifyFailed';
  return 'pr.link.failed';
}
