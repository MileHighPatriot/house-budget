// The entries list: filters, bulk recategorize with undo, and applying a rule to past rows.

import { familyIds, transferIds } from './categories';
import type { AppData, ISODate, Match, Transaction } from './types';
import { UNCATEGORIZED_ID } from './types';

export interface EntryFilter {
  from?: ISODate;
  to?: ISODate;
  /** An account nickname, or "hand" for entries typed in by hand. */
  account?: string;
  /** A category id (its sub-categories count too). */
  categoryId?: string;
  batch?: string;
  /** Words to find in the description or note, any case. */
  text?: string;
  /** Only rows from the bank, a file or a paste that have no real category yet. */
  needsCategory?: boolean;
}

// The filter the entries list opens with next, set by a link from another screen.
let opening: EntryFilter | null = null;
export const openEntriesWith = (filter: EntryFilter): void => { opening = filter; };
export const openingFilter = (): EntryFilter | null => opening;
export const clearOpeningFilter = (): void => { opening = null; };

const HAND = 'hand';
export const HAND_ENTRIES = HAND;

export function filterEntries(data: AppData, f: EntryFilter): Transaction[] {
  const family = f.categoryId ? new Set(familyIds(data, f.categoryId)) : null;
  const words = (f.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const real = new Set(data.categories.filter((c) => c.kind !== 'uncategorized').map((c) => c.id));
  return data.transactions
    .filter((t) => {
      if (f.needsCategory && (t.source !== 'import' || (!!t.categoryId && real.has(t.categoryId)))) return false;
      if (f.from && t.date < f.from) return false;
      if (f.to && t.date > f.to) return false;
      if (f.account === HAND ? t.source === 'import' : f.account && t.accountNickname !== f.account) return false;
      if (family && !family.has(t.categoryId ?? UNCATEGORIZED_ID)) return false;
      if (f.batch && t.batch !== f.batch) return false;
      const text = `${t.description ?? ''} ${t.note}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** The import batches present, newest first. */
export const batches = (data: AppData): string[] =>
  [...new Set(data.transactions.map((t) => t.batch).filter((b): b is string => !!b))].sort().reverse();
export const accountNames = (data: AppData): string[] =>
  [...new Set(data.transactions.map((t) => t.accountNickname).filter((a): a is string => !!a))].sort();

/** What a bulk action changed, so one tap can put it back. */
export interface BulkUndo {
  /** Each changed row's previous category (undefined = it had none). */
  categories: Record<string, string | undefined>;
  /** Matches that were removed because their rows became transfers. */
  matches: Match[];
}

/** How many of these rows are matched to a bill or paycheck. */
export const matchedAmong = (data: AppData, ids: string[]): number => {
  const set = new Set(ids);
  return data.matches.filter((m) => set.has(m.rowId)).length;
};

/**
 * Sets the category on the given rows. Matched rows keep their matches,
 * except when they become transfers: a transfer is not spending, so it cannot
 * also be a paid bill. Callers ask before doing that.
 */
export function bulkSetCategory(data: AppData, ids: string[], categoryId: string): { data: AppData; undo: BulkUndo; changed: number } {
  const set = new Set(ids);
  const undo: BulkUndo = { categories: {}, matches: [] };
  const transactions = data.transactions.map((t) => {
    if (!set.has(t.id) || t.categoryId === categoryId) return t;
    undo.categories[t.id] = t.categoryId;
    return { ...t, categoryId };
  });
  const changedIds = new Set(Object.keys(undo.categories));
  let matches = data.matches;
  if (transferIds(data).has(categoryId)) {
    undo.matches = data.matches.filter((m) => changedIds.has(m.rowId));
    matches = data.matches.filter((m) => !changedIds.has(m.rowId));
  }
  return { data: changedIds.size ? { ...data, transactions, matches } : data, undo, changed: changedIds.size };
}

/** Puts every row's previous category back, and any matches the action removed. */
export function undoBulk(data: AppData, undo: BulkUndo): AppData {
  const restored = new Set(undo.matches.map((m) => m.rowId));
  return {
    ...data,
    transactions: data.transactions.map((t) => {
      if (!(t.id in undo.categories)) return t;
      const { categoryId: _c, ...rest } = t;
      const was = undo.categories[t.id];
      return was === undefined ? rest : { ...rest, categoryId: was };
    }),
    matches: [...data.matches.filter((m) => !restored.has(m.rowId)), ...undo.matches],
  };
}

/** A word the descriptions share, to start a rule from: the longest word found in all of them. */
export function sharedWord(descriptions: string[]): string {
  const lists = descriptions.map((d) => [...new Set(d.toLowerCase().split(/[^a-z&'-]+/).filter((w) => w.length >= 3))]);
  if (lists.length === 0) return '';
  const common = lists[0].filter((w) => lists.every((l) => l.includes(w)));
  if (common.length === 0) return '';
  // keep words that sit next to each other in the first description together ("peak coffee")
  const first = descriptions[0].toLowerCase();
  const phrase = common.join(' ');
  if (first.includes(phrase)) return phrase;
  return common.sort((a, b) => b.length - a.length)[0];
}

/** Imported rows a rule would recategorize: the description contains the text and the category differs. */
export function rulePreview(data: AppData, contains: string, categoryId: string): Transaction[] {
  const text = contains.trim().toLowerCase();
  if (!text) return [];
  return data.transactions.filter(
    (t) => t.source === 'import' && (t.description ?? '').toLowerCase().includes(text) && t.categoryId !== categoryId,
  );
}

/** Applies a rule to the rows already imported. */
export const applyRuleToPast = (data: AppData, contains: string, categoryId: string) =>
  bulkSetCategory(data, rulePreview(data, contains, categoryId).map((t) => t.id), categoryId);
