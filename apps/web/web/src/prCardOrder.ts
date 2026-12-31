import { prStatusKey } from '@cindy/maker-shared';
import { mostUrgentPrEntry, resolvePrSignal, splitSettledPrEntries } from './prSignal';
import type { ThreadPrEntry } from './prStatus';

export const PR_LEAD_SHOWN_ABOVE = 3;

export interface PrCardLayout {
  order: readonly string[];
  /** The place each card was given by hand. */
  ranks: ReadonlyMap<string, number>;
  folded: ReadonlySet<string>;
  showsLead: boolean;
}

const ranksOf = (entries: readonly ThreadPrEntry[]) =>
  new Map(entries.map(({ ref }) => [prStatusKey(ref), ref.priority ?? 0] as const));

export function layOutPrCards(entries: readonly ThreadPrEntry[]): PrCardLayout {
  const lead = mostUrgentPrEntry(entries);
  const tone = lead ? resolvePrSignal(lead.status).tone : 'neutral';
  return {
    order: entries.map((entry) => prStatusKey(entry.ref)),
    ranks: ranksOf(entries),
    folded: new Set(splitSettledPrEntries(entries).folded.map((entry) => prStatusKey(entry.ref))),
    showsLead:
      entries.length > PR_LEAD_SHOWN_ABOVE &&
      lead !== entries[0] &&
      tone !== 'neutral' &&
      tone !== 'done',
  };
}

/** As many settled cards as were folded, from the end of the new order. */
const lastSettled = (entries: readonly ThreadPrEntry[], count: number): string[] => {
  const { folded } = splitSettledPrEntries(entries);
  return folded.slice(Math.max(0, folded.length - count)).map((entry) => prStatusKey(entry.ref));
};

export function keepPrCardLayout(
  held: PrCardLayout,
  entries: readonly ThreadPrEntry[],
): PrCardLayout {
  const present = new Set(entries.map((entry) => prStatusKey(entry.ref)));
  const known = new Set(held.order);
  const pinned = new Set(
    entries.filter((entry) => entry.ref.pinned).map((entry) => prStatusKey(entry.ref)),
  );
  const ranks = ranksOf(entries);
  const folded = [...held.folded].filter((key) => present.has(key) && !pinned.has(key));
  const wasMoved = [...ranks].some(([key, rank]) => (held.ranks.get(key) ?? rank) !== rank);
  return {
    order: wasMoved
      ? [...present]
      : [
          ...held.order.filter((key) => present.has(key)),
          ...[...present].filter((key) => !known.has(key)),
        ],
    ranks,
    folded: new Set(wasMoved ? lastSettled(entries, folded.length) : folded),
    showsLead: wasMoved ? layOutPrCards(entries).showsLead : held.showsLead && entries.length > 1,
  };
}

export function arrangePrEntries(
  entries: readonly ThreadPrEntry[],
  layout: PrCardLayout,
): ThreadPrEntry[] {
  const byKey = new Map(entries.map((entry) => [prStatusKey(entry.ref), entry] as const));
  return layout.order.flatMap((key) => byKey.get(key) ?? []);
}
