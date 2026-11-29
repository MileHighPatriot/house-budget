// Reordering. One pure move, used by drag and drop, the arrow buttons and the keyboard.

import { sortedRules } from './csv';
import { recompute } from './categories';
import { sortedGoals } from './goals';
import type { AppData, Category } from './types';

/**
 * Moves the item at `from` to position `to`. Positions past either end are
 * clamped; a move to the same spot, or from a position that does not exist,
 * returns the same list untouched.
 */
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return list;
  const target = Math.max(0, Math.min(list.length - 1, Math.round(to)));
  if (target === from) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

/** Writes new order numbers, touching only the records whose number changed. */
function renumber<T extends { id: string; order: number }>(all: T[], ordered: T[], first = 0): T[] {
  const order = new Map(ordered.map((r, i) => [r.id, i + first]));
  return all.map((r) => (order.has(r.id) && order.get(r.id) !== r.order ? { ...r, order: order.get(r.id)! } : r));
}

const byOrder = (a: Category, b: Category) => a.order - b.order || a.name.localeCompare(b.name);

/** Moves a category to a position among its siblings. */
export function moveCategoryTo(data: AppData, id: string, index: number): AppData {
  const me = data.categories.find((c) => c.id === id);
  if (!me) return data;
  const siblings = data.categories.filter((c) => (c.parentId ?? '') === (me.parentId ?? '')).sort(byOrder);
  const moved = moveTo(siblings, siblings.findIndex((c) => c.id === id), index);
  if (moved === siblings) return data;
  return recompute({ ...data, categories: renumber(data.categories, moved) });
}

/** Moves a goal to a position among the active goals. Saved amounts stay with their goal. */
export function moveGoalTo(data: AppData, id: string, index: number): AppData {
  const list = sortedGoals(data);
  const moved = moveTo(list, list.findIndex((g) => g.id === id), index);
  if (moved === list) return data;
  return { ...data, goals: renumber(data.goals, moved, 1) };
}

/** Moves an import rule; rules are checked from the top. */
export function moveRuleTo(data: AppData, id: string, index: number): AppData {
  const list = sortedRules(data.categoryRules);
  const moved = moveTo(list, list.findIndex((r) => r.id === id), index);
  if (moved === list) return data;
  return { ...data, categoryRules: renumber(data.categoryRules, moved) };
}
