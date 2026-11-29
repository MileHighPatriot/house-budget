import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseBackup } from '../src/lib/backup';
import {
  addCategory, categoryUsage, childrenOf, deleteCategory, isEdited, isUnused, moveCategory, recolorCategory,
  renameCategory, setArchived, setCategoryAmount, topCategories, typicalCategories, typicalTotal,
} from '../src/lib/categories';
import { migrate } from '../src/lib/migrate';
import { memoryStorage } from '../src/lib/storage';
import { Store } from '../src/lib/store';
import { SCHEMA_VERSION, TRANSFER_ID, UNCATEGORIZED_ID, type AppData } from '../src/lib/types';
import { cents, seed } from './helpers';

const cat = (data: AppData, name: string) => data.categories.find((c) => c.name === name)!;
const withEntries = (): AppData => {
  const data = seed();
  return {
    ...data,
    transactions: [
      { id: 'ta', date: '2026-11-20', amountCents: -5000, categoryId: cat(data, 'Food / home').id, note: '' },
      { id: 'tb', date: '2026-11-21', amountCents: -1250, categoryId: cat(data, 'Fitness').id, note: '' },
      { id: 'tc', date: '2026-11-22', amountCents: -800, categoryId: cat(data, 'Fitness').id, note: '' },
      { id: 'td', date: '2026-11-23', amountCents: -300, categoryId: cat(data, 'Dining out').id, note: '' },
    ],
  };
};
const spentBy = (data: AppData) =>
  Object.fromEntries(data.categories.map((c) => [c.id, data.transactions.filter((t) => t.categoryId === c.id).reduce((s, t) => s - t.amountCents, 0)]));

describe('the untouched seed', () => {
  const data = seed();
  test('still totals $6,346.00 and has the two built-ins', () => {
    expect(typicalTotal(data)).toBe(cents(6346));
    expect(data.snapshot.outgoCents).toBe(cents(6346));
    expect(typicalCategories(data)).toHaveLength(9);
    expect(data.categories.filter((c) => c.kind).map((c) => c.id)).toEqual([UNCATEGORIZED_ID, TRANSFER_ID]);
    expect(data.categories.some(isEdited)).toBe(false);
  });
  test('the snapshot points at categories by id', () => {
    for (const entry of data.snapshot.categories) {
      expect(data.categories.find((c) => c.id === entry.categoryId)?.plannedCents).toBe(entry.cents);
    }
  });
});

describe('rename, recolor, reorder, archive', () => {
  test('rename keeps every entry’s category and every total identical', () => {
    const before = withEntries();
    const gym = cat(before, 'Fitness');
    const after = renameCategory(renameCategory(before, gym.id, 'Fitness'), cat(before, 'Food / home').id, 'Food at home');
    expect(after.transactions).toEqual(before.transactions);
    expect(spentBy(after)).toEqual(spentBy(before));
    expect(typicalTotal(after)).toBe(typicalTotal(before));
    expect(after.snapshot).toEqual(before.snapshot);
    expect(after.categories.find((c) => c.id === gym.id)!.name).toBe('Fitness');
    expect(after.categories.map((c) => c.id)).toEqual(before.categories.map((c) => c.id));
  });
  test('recolor and archive change nothing else', () => {
    const before = withEntries();
    const eat = cat(before, 'Dining out');
    const after = setArchived(recolorCategory(before, eat.id, 's8'), eat.id, true);
    expect(after.transactions).toEqual(before.transactions);
    expect(typicalTotal(after)).toBe(typicalTotal(before));
    expect(after.categories.find((c) => c.id === eat.id)).toMatchObject({ color: 's8', archived: true });
  });
  test('reorder moves a category among its siblings only', () => {
    const data = seed();
    const names = (d: AppData) => topCategories(d).map((c) => c.name);
    const moved = moveCategory(data, cat(data, 'Food / home').id, -1);
    expect(names(moved).slice(0, 2)).toEqual(['Food / home', 'Housing / bills']);
    expect(moveCategory(moved, cat(data, 'Food / home').id, -1)).toBe(moved);
    expect(typicalTotal(moved)).toBe(cents(6346));
    const kids = moveCategory(data, cat(data, 'Animals').id, -1);
    expect(childrenOf(kids, cat(data, 'Misc').id).map((c) => c.name).slice(-2)).toEqual(['Animals', 'Hobby shops']);
  });
  test('add a category, top level or inside another', () => {
    const data = seed();
    const withTop = addCategory(data, { name: 'Gifts', color: 's5' }, () => 'newtop');
    expect(topCategories(withTop).at(-1)).toMatchObject({ id: 'newtop', name: 'Gifts', plannedCents: 0 });
    expect(typicalTotal(withTop)).toBe(cents(6346));
    const groceries = cat(data, 'Food / home');
    const withChild = addCategory(data, { name: 'Warehouse club', color: 's2', parentId: groceries.id }, () => 'newkid');
    expect(childrenOf(withChild, groceries.id).map((c) => c.id)).toEqual(['newkid']);
    // a part with no amount leaves the parent's own figure alone
    expect(cat(withChild, 'Food / home').plannedCents).toBe(cents(1200));
  });
});

describe('delete', () => {
  test('only an unused category can be deleted outright', () => {
    const data = withEntries();
    expect(isUnused(categoryUsage(data, cat(data, 'Bank fees').id))).toBe(true);
    expect(isUnused(categoryUsage(data, cat(data, 'Fitness').id))).toBe(false);
    expect(typeof deleteCategory(data, cat(data, 'Fitness').id)).toBe('string');
    expect(typeof deleteCategory(data, cat(data, 'Misc').id)).toBe('string'); // has sub-categories
    expect(typeof deleteCategory(data, UNCATEGORIZED_ID)).toBe('string');
    expect(data.categories.some((c) => c.name === 'Fitness')).toBe(true);
  });
  test('delete-with-move moves all entries, then deletes', () => {
    const data = withEntries();
    const gym = cat(data, 'Fitness');
    const shopping = cat(data, 'Clothes');
    const after = deleteCategory(data, gym.id, shopping.id) as AppData;
    expect(after.categories.some((c) => c.id === gym.id)).toBe(false);
    expect(after.transactions.filter((t) => t.categoryId === gym.id)).toHaveLength(0);
    expect(after.transactions.filter((t) => t.categoryId === shopping.id).map((t) => t.id)).toEqual(['tb', 'tc']);
    expect(after.transactions).toHaveLength(4);
    // Misc now totals the four parts that are left
    expect(cat(after, 'Misc').plannedCents).toBe(cents(900) - cents(200));
  });
  test('deleting an unused top-level category drops it from the typical month', () => {
    const data = seed();
    const after = deleteCategory(data, cat(data, 'Bank fees').id) as AppData;
    expect(typicalTotal(after)).toBe(cents(6346) - 600);
    expect(after.snapshot.outgoCents).toBe(cents(6346) - 600);
    expect(after.snapshot.categories).toHaveLength(8);
  });
});

describe('the Misc breakdown', () => {
  test('Misc is always the sum of its children; donut and typical month follow', () => {
    const data = seed();
    const other = cat(data, 'Misc');
    let next = setCategoryAmount(data, cat(data, 'Fitness').id, cents(300));
    expect(cat(next, 'Misc').plannedCents).toBe(cents(900) - cents(200) + cents(300));
    next = addCategory(next, { name: 'Haircuts', color: 'neutral', parentId: other.id, plannedCents: cents(40) }, () => 'hair');
    next = deleteCategory(next, cat(next, 'Animals').id) as AppData;
    const kids = childrenOf(next, other.id);
    const sum = kids.reduce((s, k) => s + k.plannedCents, 0);
    expect(kids.map((k) => k.name)).toEqual(['Club card purchases', 'Clothes', 'Fitness', 'Hobby shops', 'Haircuts']);
    expect(cat(next, 'Misc').plannedCents).toBe(sum);
    expect(sum).toBe(cents(250) + cents(220) + cents(300) + cents(180) + cents(40));
    const delta = sum - cents(900);
    expect(typicalTotal(next)).toBe(cents(6346) + delta);
    expect(next.snapshot.outgoCents).toBe(cents(6346) + delta);
    expect(next.snapshot.netCents).toBe(cents(674) - delta);
    expect(next.snapshot.altNetCents).toBe(-cents(116) - delta);
    expect(next.snapshot.categories.find((c) => c.categoryId === other.id)!.cents).toBe(sum);
  });
  test('edited values are flagged and keep the starter sheet value', () => {
    const data = seed();
    const next = setCategoryAmount(data, cat(data, 'Fitness').id, cents(300));
    expect(isEdited(cat(next, 'Fitness'))).toBe(true);
    expect(cat(next, 'Fitness').originalCents).toBe(cents(200));
    expect(isEdited(cat(next, 'Misc'))).toBe(true);
    expect(cat(next, 'Misc').originalCents).toBe(cents(900));
    expect(isEdited(cat(next, 'Clothes'))).toBe(false);
    const back = setCategoryAmount(next, cat(data, 'Fitness').id, cents(200));
    expect(back.categories.some(isEdited)).toBe(false);
    expect(typicalTotal(back)).toBe(cents(6346));
  });
});

describe('old data still loads', () => {
  const text = readFileSync('tests/fixtures/v1-export.json', 'utf8');
  const old = JSON.parse(text);
  test('a version 1 backup file imports and keeps its figures', () => {
    expect(old.schemaVersion).toBe(1);
    expect(old.data.snapshot.categories[0].name).toBe('Housing / bills');
    const parsed = parseBackup(text, seed());
    if (!parsed.ok) throw new Error(parsed.error);
    const data = parsed.file.data;
    expect(data.schemaVersion).toBe(SCHEMA_VERSION);
    expect(data.accounts[0].balanceCents).toBe(old.data.accounts[0].balanceCents);
    expect(data.transactions.map((t) => [t.date, t.amountCents, t.note])).toEqual(
      old.data.transactions.map((t: { date: string; amountCents: number; note: string }) => [t.date, t.amountCents, t.note]),
    );
    // the entry still points at the food category, by id, after the ids were aligned
    expect(data.categories.find((c) => c.id === data.transactions[0].categoryId)!.name).toBe('Food / home');
    expect(data.obligations.map((o) => o.name)).toEqual(old.data.obligations.map((o: { name: string }) => o.name));
    expect(typicalTotal(data)).toBe(cents(6346));
    expect(data.snapshot.outgoCents).toBe(cents(6346));
    expect(data.snapshot.incomeCents).toBe(cents(7020));
    expect(data.snapshot.categories.every((c) => data.categories.some((x) => x.id === c.categoryId))).toBe(true);
    expect(data.categories.filter((c) => c.kind)).toHaveLength(2);
    expect(data.categories.every((c) => typeof c.order === 'number')).toBe(true);
    expect(data.goals.map((g) => g.name)).toEqual(old.data.goals.map((g: { name: string }) => g.name));
  });
  test('version 1 data saved on the device is migrated on load, once', async () => {
    const storage = memoryStorage(old.data);
    const store = new Store(storage);
    expect(await store.init()).toEqual({ fresh: false });
    expect(store.get()!.schemaVersion).toBe(SCHEMA_VERSION);
    expect(storage.saved!.schemaVersion).toBe(SCHEMA_VERSION);
    expect(typicalTotal(store.get()!)).toBe(cents(6346));
    const again = migrate(structuredClone(storage.saved), { stamp: '2026-11-30T10:00:00.000Z' });
    expect(again).toEqual(storage.saved);
  });
  test('data from a newer version is refused', () => {
    expect(() => migrate({ ...old.data, schemaVersion: SCHEMA_VERSION + 1 }, { stamp: '' })).toThrow();
  });
});
