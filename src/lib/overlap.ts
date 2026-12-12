// The same charge can reach the app two ways: read from the connected bank,
// and in a bank CSV file. This finds those pairs, so a charge is kept once.
// Two rows are one charge when the amount is the same, the days are at most
// three apart and the descriptions share enough words. When it is not clear,
// they are left as two rows.

import { diffDays } from './dates';
import type { ISODate } from './types';

/** How far apart the bank's day and the file's day for one charge may be. */
export const OVERLAP_DAYS = 3;

export interface OverlapItem { id: string; date: ISODate; amountCents: number; description: string }

// words every bank adds, which say nothing about where the money went
const NOISE = new Set([
  'pos', 'debit', 'credit', 'card', 'purchase', 'payment', 'pmt', 'ach', 'web', 'online', 'recurring', 'visa', 'check', 'checkcard',
  'the', 'and', 'inc', 'llc', 'com', 'www', 'pending', 'withdrawal', 'deposit', 'transfer', 'from',
]);

/** The words of a description that name the place: letters only, three or more, the bank's own filler left out. */
export const nameWords = (description: string): string[] =>
  [...new Set(description.toLowerCase().replace(/[^a-z]+/g, ' ').split(' ').filter((w) => w.length >= 3 && !NOISE.has(w)))];

/** Whether two descriptions are for the same place: they share at least half the words of the shorter one. */
export function similarText(a: string, b: string): boolean {
  const first = nameWords(a);
  const second = new Set(nameWords(b));
  if (!first.length || !second.size) return false;
  const shared = first.filter((w) => second.has(w)).length;
  return shared > 0 && shared * 2 >= Math.min(first.length, second.size);
}

export interface Overlap {
  /** Each new row that is already kept, with the id of the row that holds it. */
  pairs: Map<string, string>;
  /** New rows with the same amount near the same day as a kept row, but a description too different to be sure. */
  unsure: string[];
}

/**
 * Pairs new rows with kept rows, one to one: two charges for the same amount
 * at the same place pair with two kept rows, never both with one. The closest
 * day wins.
 */
export function findOverlap(fresh: OverlapItem[], kept: OverlapItem[]): Overlap {
  const pairs = new Map<string, string>();
  const unsure: string[] = [];
  const taken = new Set<string>();
  const byAmount = new Map<number, OverlapItem[]>();
  for (const row of kept) byAmount.set(row.amountCents, [...(byAmount.get(row.amountCents) ?? []), row]);
  for (const row of [...fresh].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    const near = (byAmount.get(row.amountCents) ?? [])
      .filter((k) => !taken.has(k.id) && Math.abs(diffDays(k.date, row.date)) <= OVERLAP_DAYS)
      .sort((a, b) => Math.abs(diffDays(a.date, row.date)) - Math.abs(diffDays(b.date, row.date)) || a.id.localeCompare(b.id));
    const twin = near.find((k) => similarText(k.description, row.description));
    if (twin) {
      taken.add(twin.id);
      pairs.set(row.id, twin.id);
    } else if (near.length) unsure.push(row.id);
  }
  return { pairs, unsure };
}
