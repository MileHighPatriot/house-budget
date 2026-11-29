import { describe, expect, test } from 'vitest';
import { topCategories } from '../src/lib/categories';
import { addRule, sortedRules } from '../src/lib/csv';
import { goalPlan, sortedGoals } from '../src/lib/goals';
import { moveCategoryTo, moveGoalTo, moveRuleTo, moveTo } from '../src/lib/order';
import type { Store } from '../src/lib/store';
import { shared } from '../src/lib/sync';
import { SEED_STAMP, type AppData } from '../src/lib/types';
import { seed, seededStore } from './helpers';

describe('the move function', () => {
  const list = ['a', 'b', 'c', 'd'];
  test('to the top, to the bottom, to the middle', () => {
    expect(moveTo(list, 2, 0)).toEqual(['c', 'a', 'b', 'd']);
    expect(moveTo(list, 0, 3)).toEqual(['b', 'c', 'd', 'a']);
    expect(moveTo(list, 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(list).toEqual(['a', 'b', 'c', 'd']); // the original is not changed
  });
  test('the same spot returns the same list', () => {
    expect(moveTo(list, 1, 1)).toBe(list);
  });
  test('out of range: a target past the ends is clamped; a missing source does nothing', () => {
    expect(moveTo(list, 1, 99)).toEqual(['a', 'c', 'd', 'b']);
    expect(moveTo(list, 1, -5)).toEqual(['b', 'a', 'c', 'd']);
    expect(moveTo(list, 3, 99)).toBe(list);
    expect(moveTo(list, -1, 0)).toBe(list);
    expect(moveTo(list, 4, 0)).toBe(list);
    expect(moveTo(list, 1.5, 0)).toBe(list);
    expect(moveTo([], 0, 0)).toEqual([]);
  });
});

describe('reordering records', () => {
  test('goals: set-aside math follows the new order, saved amounts stay', () => {
    let data = seed();
    data = { ...data, goals: data.goals.map((g, i) => ({ ...g, savedCents: (i + 1) * 1000 })) };
    const pawn = data.goals.find((g) => g.tag === '2')!;
    const moved = moveGoalTo(data, pawn.id, 0);
    expect(sortedGoals(moved).map((g) => g.tag)).toEqual(['2', '1', '3a', '3b']);
    expect(moved.goals.find((g) => g.id === pawn.id)!.savedCents).toBe(2000);
    expect(goalPlan(sortedGoals(moved)[0], moved, '2026-11-28').perPaycheckCents).toBe(Math.ceil((90000 - 2000) / 4));
    expect(sortedGoals(moveGoalTo(data, pawn.id, 99)).map((g) => g.tag)).toEqual(['1', '3a', '3b', '2']);
    expect(moveGoalTo(data, pawn.id, 1)).toBe(data);
    expect(moveGoalTo(data, 'missing', 0)).toBe(data);
  });
  test('categories and rules move among their own siblings', () => {
    let data = seed();
    const fees = data.categories.find((c) => c.name === 'Bank fees')!;
    expect(topCategories(moveCategoryTo(data, fees.id, 0)).map((c) => c.name).slice(0, 2)).toEqual(['Bank fees', 'Housing / bills']);
    const pets = data.categories.find((c) => c.name === 'Animals')!;
    const kids = moveCategoryTo(data, pets.id, 0).categories.filter((c) => c.parentId === pets.parentId).sort((a, b) => a.order - b.order);
    expect(kids.map((c) => c.name)).toEqual(['Animals', 'Club card purchases', 'Clothes', 'Fitness', 'Hobby shops']);
    data = addRule(addRule(addRule(data, 'one', fees.id, () => 'ra'), 'two', fees.id, () => 'rb'), 'three', fees.id, () => 'rc');
    expect(sortedRules(moveRuleTo(data, 'rc', 0).categoryRules).map((r) => r.contains)).toEqual(['three', 'one', 'two']);
  });
  test('the order is saved and syncs; only the items whose position changed are stamped', async () => {
    let clock = Date.parse('2026-11-29T16:00:00.000Z');
    const make = async () => (await seededStore(() => new Date((clock += 1000)).toISOString())).store;
    const a = await make();
    const b = await make();
    const goals = (s: Store) => sortedGoals(s.get()!);
    // move the last goal up one: only the last two change places
    a.update((d: AppData) => moveGoalTo(d, goals(a)[3].id, 2));
    expect(goals(a).map((g) => g.tag)).toEqual(['1', '2', '3b', '3a']);
    expect(goals(a).map((g) => g.updatedAt === SEED_STAMP)).toEqual([true, true, false, false]);
    const preview = b.preview(a.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.result.counts).toEqual({ added: 0, changed: 2, deleted: 0, conflicts: 0 });
    b.merge(preview.file);
    expect(goals(b).map((g) => g.tag)).toEqual(['1', '2', '3b', '3a']);
    expect(shared(a.get()!)).toEqual(shared(b.get()!));
    // categories: moving the second to the top touches two records, not all sixteen
    const cats = topCategories(a.get()!);
    a.update((d: AppData) => moveCategoryTo(d, cats[1].id, 0));
    expect(a.get()!.categories.filter((c) => c.updatedAt !== SEED_STAMP).map((c) => c.name).sort()).toEqual(['Food / home', 'Housing / bills']);
  });
});
