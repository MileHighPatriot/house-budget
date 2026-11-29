// Category edits. Everything refers to a category by id, so renaming,
// recoloring and reordering never touch history.

import { randomId } from './actions';
import type { AppData, Category } from './types';

const byOrder = (a: Category, b: Category) => a.order - b.order || a.name.localeCompare(b.name);

export const topCategories = (data: AppData): Category[] => data.categories.filter((c) => !c.parentId).sort(byOrder);
export const childrenOf = (data: AppData, id: string): Category[] =>
  data.categories.filter((c) => c.parentId === id).sort(byOrder);
/** A category's own id plus its sub-categories'. */
export const familyIds = (data: AppData, id: string): string[] => [id, ...childrenOf(data, id).map((c) => c.id)];
/** The categories that make up the typical month (not the built-ins). */
export const typicalCategories = (data: AppData): Category[] => topCategories(data).filter((c) => !c.kind);
export const typicalTotal = (data: AppData): number => typicalCategories(data).reduce((s, c) => s + c.plannedCents, 0);
export const isEdited = (c: Category): boolean => c.originalCents !== undefined && c.originalCents !== c.plannedCents;
/** Ids whose entries are left out of spending totals (transfers). */
export const transferIds = (data: AppData): Set<string> =>
  new Set(data.categories.filter((c) => c.kind === 'transfer').flatMap((c) => familyIds(data, c.id)));

/**
 * A parent with a priced breakdown always totals its children. The typical
 * month (snapshot out, net and category list) follows the categories.
 */
export function recompute(data: AppData): AppData {
  const categories = data.categories.map((cat) => {
    if (cat.parentId) return cat;
    const kids = data.categories.filter((k) => k.parentId === cat.id);
    if (!kids.some((k) => k.plannedCents > 0)) return cat;
    const sum = kids.reduce((s, k) => s + k.plannedCents, 0);
    return sum === cat.plannedCents ? cat : { ...cat, plannedCents: sum };
  });
  const next = { ...data, categories };
  const tops = typicalCategories(next);
  const outgoCents = tops.reduce((s, c) => s + c.plannedCents, 0);
  const snap = data.snapshot;
  const same =
    outgoCents === snap.outgoCents && tops.length === snap.categories.length &&
    tops.every((c, i) => snap.categories[i].categoryId === c.id && snap.categories[i].cents === c.plannedCents);
  if (same) return next;
  const netCents = snap.incomeCents - outgoCents;
  return {
    ...next,
    snapshot: {
      ...snap,
      categories: tops.map((c) => ({ categoryId: c.id, cents: c.plannedCents })),
      outgoCents,
      netCents,
      altNetCents: netCents - (snap.netCents - snap.altNetCents),
    },
  };
}

const patch = (data: AppData, id: string, change: Partial<Category>): AppData =>
  recompute({ ...data, categories: data.categories.map((c) => (c.id === id ? { ...c, ...change } : c)) });

export interface NewCategory { name: string; color: string; parentId?: string; plannedCents?: number }

export function addCategory(data: AppData, input: NewCategory, makeId: () => string = randomId): AppData {
  const siblings = data.categories.filter((c) => (c.parentId ?? '') === (input.parentId ?? ''));
  const parent = data.categories.find((c) => c.id === input.parentId);
  const cat: Category = {
    id: makeId(),
    name: input.name,
    color: input.color,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    plannedCents: input.plannedCents ?? 0,
    everyday: parent?.everyday ?? false,
    order: siblings.reduce((m, c) => Math.max(m, c.order), -1) + 1,
  };
  return recompute({ ...data, categories: [...data.categories, cat] });
}

export const renameCategory = (data: AppData, id: string, name: string): AppData => patch(data, id, { name });
export const recolorCategory = (data: AppData, id: string, color: string): AppData => patch(data, id, { color });
export const setArchived = (data: AppData, id: string, archived: boolean): AppData => patch(data, id, { archived });
/** Sets a typical monthly amount (used for the breakdown under a parent). */
export const setCategoryAmount = (data: AppData, id: string, cents: number): AppData =>
  patch(data, id, { plannedCents: Math.max(0, cents) });

/** Moves a category up (-1) or down (+1) among its siblings. */
export function moveCategory(data: AppData, id: string, dir: -1 | 1): AppData {
  const me = data.categories.find((c) => c.id === id);
  if (!me) return data;
  const siblings = data.categories.filter((c) => (c.parentId ?? '') === (me.parentId ?? '')).sort(byOrder);
  const i = siblings.findIndex((c) => c.id === id);
  const j = i + dir;
  if (j < 0 || j >= siblings.length) return data;
  [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
  const order = new Map(siblings.map((c, n) => [c.id, n]));
  return recompute({
    ...data,
    categories: data.categories.map((c) => (order.has(c.id) && order.get(c.id) !== c.order ? { ...c, order: order.get(c.id)! } : c)),
  });
}

export interface Usage { entries: number; rules: number; bills: number; children: number }

export function categoryUsage(data: AppData, id: string): Usage {
  const rules = data.categoryRules;
  return {
    entries: data.transactions.filter((t) => t.categoryId === id).length,
    rules: rules.filter((r) => r.categoryId === id).length,
    bills: data.obligations.filter((o) => o.categoryId === id).length,
    children: data.categories.filter((c) => c.parentId === id).length,
  };
}
export const isUnused = (u: Usage): boolean => u.entries + u.rules + u.bills + u.children === 0;

/**
 * Deletes a category. If entries, rules or bills use it, they must be moved
 * to another category first (moveToId). A category with sub-categories or a
 * built-in cannot be deleted. Returns an error message instead of data when refused.
 */
export function deleteCategory(data: AppData, id: string, moveToId?: string): AppData | string {
  const cat = data.categories.find((c) => c.id === id);
  if (!cat) return data;
  if (cat.kind) return 'Built-in categories cannot be deleted.';
  const usage = categoryUsage(data, id);
  if (usage.children > 0) return 'Remove or move its sub-categories first.';
  const inUse = usage.entries + usage.rules + usage.bills > 0;
  if (inUse && (!moveToId || moveToId === id || !data.categories.some((c) => c.id === moveToId))) {
    return 'Entries use this category. Pick a category to move them to.';
  }
  const move = <T extends { categoryId?: string }>(x: T): T => (x.categoryId === id ? { ...x, categoryId: moveToId } : x);
  return recompute({
    ...data,
    categories: data.categories.filter((c) => c.id !== id),
    transactions: data.transactions.map(move),
    obligations: data.obligations.map(move),
    categoryRules: data.categoryRules.map((r) => (r.categoryId === id ? { ...r, categoryId: moveToId! } : r)),
  });
}
