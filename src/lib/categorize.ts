// Which category a row from the bank, a bank file or a pasted line gets:
// a rule first, then what the same place got last time, then Uncategorized.
// A category that is already set is never changed here.

import { bulkSetCategory, type BulkUndo } from './bulk';
import { applyRules } from './csv';
import { autoLog, type AutoLogged } from './tabCharges';
import { nameWords, similarText } from '../../supabase/functions/_shared/purchases';
import type { AppData, ISODate, Transaction } from './types';
import { UNCATEGORIZED_ID } from './types';

/** The place a description names, as the words that name it. The same words the overlap check reads. */
export const merchantKey = (description: string): string => nameWords(description).join(' ');

/**
 * Whether two descriptions name the same place: the same words, or every word
 * of the shorter one is in the longer. (A bank adds a city or a kind of shop
 * to a name that was typed in short.) Sharing a few words is not enough.
 */
export function samePlace(a: string, b: string): boolean {
  const first = nameWords(a);
  const second = nameWords(b);
  if (!first.length || !second.length) return false;
  const [short, long] = first.length <= second.length ? [first, new Set(second)] : [second, new Set(first)];
  return short.every((w) => long.has(w));
}

/** Whether a row still has no real category: none, Uncategorized, or one that no longer exists. */
export function isUncategorized(data: AppData, t: Pick<Transaction, 'categoryId'>): boolean {
  if (!t.categoryId || t.categoryId === UNCATEGORIZED_ID) return true;
  const cat = data.categories.find((c) => c.id === t.categoryId);
  return !cat || cat.kind === 'uncategorized';
}

/** Rows that came from the bank, a file or a paste and still need a category, newest first. */
export const needsCategory = (data: AppData): Transaction[] =>
  data.transactions
    .filter((t) => t.source === 'import' && isUncategorized(data, t))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

export type CategorySource = 'rule' | 'history' | 'none';
export interface Picked { categoryId: string; from: CategorySource }

const textOf = (t: Transaction): string => t.description || t.note || '';

/**
 * Answers "which category?" for many rows against one set of data.
 * History is the newest kept row for the same place that has a real category
 * and went the same way (money out or money in). Rows that are Uncategorized
 * say nothing, and a deleted row is not in the data at all.
 */
export function categorizer(data: AppData): (description: string, amountCents: number) => Picked {
  const past = data.transactions
    .filter((t) => t.source === 'import' && !isUncategorized(data, t) && textOf(t) !== '')
    .sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.id.localeCompare(b.id))
    .map((t) => ({ key: merchantKey(textOf(t)), text: textOf(t), out: t.amountCents < 0, categoryId: t.categoryId as string }));
  return (description, amountCents) => {
    const ruled = applyRules(data.categoryRules, description);
    if (ruled !== UNCATEGORIZED_ID) return { categoryId: ruled, from: 'rule' };
    const key = merchantKey(description);
    if (key) {
      const out = amountCents < 0;
      const same = past.find((p) => p.out === out && p.key === key) ?? past.find((p) => p.out === out && samePlace(p.text, description));
      if (same) return { categoryId: same.categoryId, from: 'history' };
    }
    return { categoryId: UNCATEGORIZED_ID, from: 'none' };
  };
}

export const pickCategory = (data: AppData, description: string, amountCents: number): Picked => categorizer(data)(description, amountCents);

/** What "Categorize uncategorized" would set: only rows with no real category, and only those a rule or history answers. */
export function categorizePlan(data: AppData): { rowId: string; categoryId: string; from: CategorySource }[] {
  const pick = categorizer(data);
  return needsCategory(data)
    .map((t) => ({ rowId: t.id, ...pick(textOf(t), t.amountCents) }))
    .filter((p) => p.from !== 'none');
}

export interface Categorized { data: AppData; changed: number; left: number; undo: BulkUndo; logged: AutoLogged[] }

/**
 * Gives every Uncategorized row the category a rule or history answers, then
 * runs the tab matcher, so a purchase at a tab's store lands on its week.
 * A row that already has a category is never touched.
 */
export function categorizeUncategorized(data: AppData, today: ISODate): Categorized {
  const plan = categorizePlan(data);
  const undo: BulkUndo = { categories: {}, matches: [] };
  let next = data;
  const byCategory = new Map<string, string[]>();
  for (const p of plan) byCategory.set(p.categoryId, [...(byCategory.get(p.categoryId) ?? []), p.rowId]);
  for (const [categoryId, ids] of byCategory) {
    const done = bulkSetCategory(next, ids, categoryId);
    next = done.data;
    Object.assign(undo.categories, done.undo.categories);
    undo.matches.push(...done.undo.matches);
  }
  const auto = plan.length ? autoLog(next, today) : { data: next, logged: [] };
  const changed = Object.keys(undo.categories).length;
  return { data: auto.data, changed, left: needsCategory(auto.data).length, undo, logged: auto.logged };
}

/** The text a rule for this row's place would look for: the words its description shares with the other rows from the same place. */
export function ruleTextFor(data: AppData, row: Transaction): string {
  const text = textOf(row);
  const key = merchantKey(text);
  const same = needsCategory(data).filter((t) => t.id !== row.id && (merchantKey(textOf(t)) === key || similarText(textOf(t), text)));
  // looser than history on purpose: this only suggests the words of a rule, which can be changed before it is saved
  const words = (list: string[]) => list.map((d) => nameWords(d));
  const all = words([text, ...same.map(textOf)]);
  const shared = all[0].filter((w) => all.every((l) => l.includes(w)));
  // the words in the order they were written, when they sit together in the description
  const phrase = shared.join(' ');
  const plain = text.toLowerCase().replace(/[^a-z]+/g, ' ');
  if (phrase && plain.includes(phrase)) return phrase;
  return shared.sort((a, b) => b.length - a.length)[0] ?? '';
}

/** Uncategorized rows whose description holds the text: the rows a new rule would also set. */
export const uncategorizedWith = (data: AppData, contains: string): Transaction[] => {
  const text = contains.trim().toLowerCase();
  return text ? needsCategory(data).filter((t) => textOf(t).toLowerCase().includes(text)) : [];
};
