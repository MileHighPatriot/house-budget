import { describe, expect, test } from 'vitest';
import {
  applyRuleToPast, batches, bulkSetCategory, filterEntries, HAND_ENTRIES, matchedAmong, rulePreview, sharedWord, undoBulk,
} from '../src/lib/bulk';
import { familyIds, transferIds } from '../src/lib/categories';
import { monthSummary } from '../src/lib/forecast';
import { confirmMatch } from '../src/lib/match';
import { occurrences } from '../src/lib/schedule';
import { TRANSFER_ID, UNCATEGORIZED_ID, type AppData, type Transaction } from '../src/lib/types';
import { bill, seed } from './helpers';

const cat = (data: AppData, name: string) => data.categories.find((c) => c.name === name)!.id;
const imp = (id: string, date: string, dollars: number, description: string, more: Partial<Transaction> = {}): Transaction => ({
  id, date, amountCents: Math.round(dollars * 100), note: '', description, source: 'import', accountNickname: 'Home Account',
  categoryId: UNCATEGORIZED_ID, dedupeKey: id, batch: '2026-12-10 09:00, Home Account', ...more,
});
function sample(): AppData {
  const data = seed();
  return {
    ...data,
    transactions: [
      imp('r1', '2026-12-02', -5.25, 'PEAK COFFEE DENVER'),
      imp('r2', '2026-12-04', -6.1, 'PEAK COFFEE AURORA'),
      imp('r3', '2026-12-05', -84.12, 'MOUNTAIN GROCER ####'),
      imp('r4', '2026-12-06', -31.4, 'SUMMIT HARDWARE', { batch: '2026-12-20 08:00, Home Account' }),
      imp('r5', '2026-11-20', -4.9, 'PEAK COFFEE DENVER', { batch: '2026-11-21 08:00, Home Account' }),
      imp('r6', '2026-12-03', -1500, 'MAPLE COURT', { categoryId: cat(data, 'Housing / bills') }),
      { id: 'h1', date: '2026-12-05', amountCents: -12, categoryId: cat(data, 'Dining out'), note: 'coffee by hand' },
    ],
  };
}
const spent = (data: AppData, name: string, month = '2026-12') => {
  const ids = new Set(familyIds(data, cat(data, name)));
  return data.transactions.filter((t) => t.date.startsWith(month) && t.amountCents < 0 && ids.has(t.categoryId ?? '')).reduce((s, t) => s - t.amountCents, 0);
};
const ids = (list: Transaction[]) => list.map((t) => t.id);

describe('filters', () => {
  const data = sample();
  test('date range, account, category, batch and text search', () => {
    expect(ids(filterEntries(data, {}))).toEqual(['r4', 'h1', 'r3', 'r2', 'r6', 'r1', 'r5']);
    expect(ids(filterEntries(data, { from: '2026-12-04', to: '2026-12-05' }))).toEqual(['h1', 'r3', 'r2']);
    expect(ids(filterEntries(data, { account: 'Home Account' }))).not.toContain('h1');
    expect(ids(filterEntries(data, { account: HAND_ENTRIES }))).toEqual(['h1']);
    expect(ids(filterEntries(data, { categoryId: UNCATEGORIZED_ID }))).toEqual(['r4', 'r3', 'r2', 'r1', 'r5']);
    expect(ids(filterEntries(data, { batch: '2026-12-20 08:00, Home Account' }))).toEqual(['r4']);
    expect(ids(filterEntries(data, { text: 'peak denver' }))).toEqual(['r1', 'r5']);
    expect(ids(filterEntries(data, { text: 'COFFEE' }))).toEqual(['h1', 'r2', 'r1', 'r5']); // the note counts too
    expect(ids(filterEntries(data, { text: 'coffee', from: '2026-12-01', categoryId: UNCATEGORIZED_ID }))).toEqual(['r2', 'r1']);
    expect(batches(data)).toEqual(['2026-12-20 08:00, Home Account', '2026-12-10 09:00, Home Account', '2026-11-21 08:00, Home Account']);
  });
  test('a parent category includes its sub-categories', () => {
    const d = sample();
    const withGym = { ...d, transactions: [...d.transactions, imp('g1', '2026-12-07', -40, 'FITNESS OF THE ROCKIES', { categoryId: cat(d, 'Fitness') })] };
    expect(ids(filterEntries(withGym, { categoryId: cat(d, 'Misc') }))).toEqual(['g1']);
  });
});

describe('bulk set category', () => {
  test('sets the category on the chosen rows; totals and the donut follow', () => {
    const data = sample();
    const eating = cat(data, 'Dining out');
    const before = monthSummary(data, '2026-12', '2026-12-10');
    const { data: next, changed } = bulkSetCategory(data, ['r1', 'r2'], eating);
    expect(changed).toBe(2);
    expect(spent(next, 'Dining out') - spent(data, 'Dining out')).toBe(525 + 610);
    expect(spent(data, 'Uncategorized') - spent(next, 'Uncategorized')).toBe(525 + 610);
    expect(monthSummary(next, '2026-12', '2026-12-10').outCents).toBe(before.outCents); // moved, not added
    expect(next.transactions.find((t) => t.id === 'r3')).toBe(data.transactions.find((t) => t.id === 'r3'));
  });
  test('"select all filtered" only touches the filtered rows', () => {
    const data = sample();
    const filtered = filterEntries(data, { text: 'peak coffee', from: '2026-12-01' });
    expect(ids(filtered)).toEqual(['r2', 'r1']);
    const { data: next, changed } = bulkSetCategory(data, ids(filtered), cat(data, 'Dining out'));
    expect(changed).toBe(2);
    const touched = next.transactions.filter((t, i) => t !== data.transactions[i]).map((t) => t.id);
    expect(touched.sort()).toEqual(['r1', 'r2']);
    expect(next.transactions.find((t) => t.id === 'r5')!.categoryId).toBe(UNCATEGORIZED_ID); // November coffee is outside the filter
  });
  test('rows already in that category are not counted as changed', () => {
    const data = sample();
    const once = bulkSetCategory(data, ['r1', 'r2'], cat(data, 'Dining out')).data;
    const again = bulkSetCategory(once, ['r1', 'r2', 'r3'], cat(data, 'Dining out'));
    expect(again.changed).toBe(1);
    expect(Object.keys(again.undo.categories)).toEqual(['r3']);
    expect(bulkSetCategory(once, ['r1'], cat(data, 'Dining out')).data).toBe(once);
  });
  test('undo restores every row’s previous category', () => {
    const data = sample();
    const mixed = bulkSetCategory(data, ['r3'], cat(data, 'Food / home')).data; // rows now have different categories
    const { data: next, undo } = bulkSetCategory(mixed, ['r1', 'r2', 'r3', 'r6', 'h1'], cat(data, 'Bank fees'));
    expect(next.transactions.filter((t) => t.categoryId === cat(data, 'Bank fees'))).toHaveLength(5);
    expect(undoBulk(next, undo)).toEqual(mixed);
    // a row that had no category at all gets none back
    const bare = { ...data, transactions: [{ id: 'n1', date: '2026-12-01', amountCents: -100, note: '' }] };
    const set = bulkSetCategory(bare, ['n1'], cat(data, 'Bank fees'));
    expect(undoBulk(set.data, set.undo)).toEqual(bare);
  });
  test('moving rows to Transfer takes them out of spending totals', () => {
    const data = sample();
    const before = monthSummary(data, '2026-12', '2026-12-10').spendingCents;
    const { data: next } = bulkSetCategory(data, ['r3', 'r4'], TRANSFER_ID);
    expect(before - monthSummary(next, '2026-12', '2026-12-10').spendingCents).toBe(8412 + 3140);
    expect(transferIds(next).has(next.transactions.find((t) => t.id === 'r3')!.categoryId!)).toBe(true);
  });
  test('matched rows keep their matches, unless they become transfers (the caller asks first)', () => {
    const base = sample();
    const data = confirmMatch(base, 'r6', { type: 'bill', obligationId: bill(base, 'Rent').id, dueDate: '2026-12-01' });
    const rent = (d: AppData) => occurrences(d, '2026-12-01', '2026-12-01').find((o) => o.name.startsWith('Rent'))!.status;
    expect(matchedAmong(data, ['r1', 'r6'])).toBe(1);
    const moved = bulkSetCategory(data, ['r1', 'r6'], cat(data, 'Bank fees'));
    expect(moved.data.matches).toEqual(data.matches);
    expect(rent(moved.data)).toBe('paid');
    const transfer = bulkSetCategory(data, ['r1', 'r6'], TRANSFER_ID);
    expect(transfer.data.matches).toEqual([]);
    expect(rent(transfer.data)).toBe('unpaid');
    expect(transfer.undo.matches).toHaveLength(1);
    // undo brings the match back with the categories
    const back = undoBulk(transfer.data, transfer.undo);
    expect(back).toEqual(data);
    expect(rent(back)).toBe('paid');
  });
});

describe('rules from a selection', () => {
  test('a shared word is suggested from the descriptions', () => {
    expect(sharedWord(['PEAK COFFEE DENVER', 'PEAK COFFEE AURORA'])).toBe('peak coffee');
    expect(sharedWord(['CARD PURCHASE #### PEAK COFFEE', 'PEAK COFFEE'])).toBe('peak coffee');
    expect(sharedWord(['MOUNTAIN GROCER ####', 'GROCER OF THE MOUNTAIN'])).toBe('mountain grocer');
    expect(sharedWord(['PEAK COFFEE', 'SUMMIT HARDWARE'])).toBe('');
    expect(sharedWord([])).toBe('');
  });
  test('"apply to past rows": the preview count equals the rows changed', () => {
    const data = sample();
    const eating = cat(data, 'Dining out');
    const preview = rulePreview(data, 'Peak Coffee', eating);
    expect(ids(preview).sort()).toEqual(['r1', 'r2', 'r5']);
    const applied = applyRuleToPast(data, 'Peak Coffee', eating);
    expect(applied.changed).toBe(preview.length);
    expect(applied.data.transactions.filter((t) => t.categoryId === eating).map((t) => t.id).sort()).toEqual(['h1', 'r1', 'r2', 'r5']);
    // hand entries are not touched by a rule, and a second run has nothing to do
    expect(rulePreview(applied.data, 'Peak Coffee', eating)).toEqual([]);
    expect(applyRuleToPast(applied.data, 'Peak Coffee', eating).changed).toBe(0);
    expect(rulePreview(data, '   ', eating)).toEqual([]);
    expect(undoBulk(applied.data, applied.undo)).toEqual(data);
  });
});
