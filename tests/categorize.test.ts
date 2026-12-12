// Which category a new row gets: a rule, then what the same place got before, then Uncategorized.
// Every name, word and amount here is made up.

import { describe, expect, it } from 'vitest';
import { randomId, remove, upsert } from '../src/lib/actions';
import { takePurchases } from '../src/lib/bankPurchases';
import { filterEntries, undoBulk } from '../src/lib/bulk';
import { categorizePlan, categorizeUncategorized, isUncategorized, merchantKey, needsCategory, pickCategory, ruleTextFor, samePlace, uncategorizedWith } from '../src/lib/categorize';
import { addRule, previewRows } from '../src/lib/csv';
import { parsePasted } from '../src/lib/paste';
import { autoLog } from '../src/lib/tabCharges';
import { tabPeriod } from '../src/lib/tabs';
import type { AppData, Obligation, Transaction } from '../src/lib/types';
import { UNCATEGORIZED_ID } from '../src/lib/types';
import { cents, seed } from './helpers';

const FRI = '2026-12-04';
const today = '2026-12-08';
const base = seed();
const [food, fun] = base.categories.filter((c) => !c.kind && !c.archived);
let n = 0;
const row = (date: string, dollars: number, description: string, categoryId: string | undefined = UNCATEGORIZED_ID, extra: Partial<Transaction> = {}): Transaction => ({
  id: randomId(), date, amountCents: -cents(dollars), note: '', description, source: 'import', accountNickname: 'Home Account',
  dedupeKey: `Home Account|${date}|${-cents(dollars)}|${description.toLowerCase()}|${n++}`, batch: '2026-12-07 09:00, Home Account',
  ...(categoryId ? { categoryId } : {}), ...extra,
});
const withRows = (data: AppData, ...rows: Transaction[]): AppData => rows.reduce((d, r) => upsert(d, 'transactions', r), data);
const cat = (data: AppData, id: string) => data.transactions.find((t) => t.id === id)!.categoryId;

describe('rule, then history, then Uncategorized', () => {
  it('a rule beats history', () => {
    const data = addRule(withRows(base, row('2026-12-01', 20, 'BIG GROCER #### DENVER', fun.id)), 'big grocer', food.id);
    expect(pickCategory(data, 'BIG GROCER #### DENVER', -500)).toEqual({ categoryId: food.id, from: 'rule' });
  });

  it('history beats Uncategorized: the newest row for the same place decides', () => {
    const data = withRows(base, row('2026-11-20', 20, 'BIG GROCER #### DENVER', fun.id), row('2026-12-01', 20, 'BIG GROCER #### DENVER', food.id));
    expect(pickCategory(data, 'BIG GROCER #### DENVER', -900)).toEqual({ categoryId: food.id, from: 'history' });
    // the bank's longer words for the same place still find it
    expect(pickCategory(data, 'POS DEBIT BIG GROCER', -900).from).toBe('history');
    expect(pickCategory(data, 'HARDWARE BARN', -900)).toEqual({ categoryId: UNCATEGORIZED_ID, from: 'none' });
    // another place that only shares some words is not the same place
    expect(pickCategory(data, 'BIG BOX DENVER', -900).from).toBe('none');
    expect(pickCategory(withRows(base, row('2026-12-01', 9, 'BEAN HUT (coffee shops)', food.id)), 'TEA ROOM (coffee shops)', -900).from).toBe('none');
    expect(samePlace('Bean Hut', 'POS BEAN HUT #### DENVER')).toBe(true);
    expect(merchantKey('POS DEBIT Big Grocer 123456')).toBe('big grocer');
  });

  it('history from an Uncategorized row, a row with no category or a deleted row says nothing', () => {
    const gone = row('2026-12-01', 20, 'BIG GROCER', food.id);
    const data = withRows(base, row('2026-12-02', 20, 'BIG GROCER'), row('2026-12-03', 20, 'BIG GROCER', undefined), gone);
    expect(pickCategory(data, 'BIG GROCER', -500).from).toBe('history');
    expect(pickCategory(remove(data, 'transactions', gone.id), 'BIG GROCER', -500)).toEqual({ categoryId: UNCATEGORIZED_ID, from: 'none' });
  });

  it('money in does not take the category money out got at the same place', () => {
    const data = withRows(base, row('2026-12-01', 20, 'BIG GROCER', food.id));
    expect(pickCategory(data, 'BIG GROCER', 2000).from).toBe('none');
  });

  it('is what the bank sync, a bank file and a paste all use', () => {
    const data = withRows(base, row('2026-12-01', 20, 'BIG GROCER #### DENVER', food.id));
    const took = takePurchases(data, { since: '2026-11-24', rows: [{ id: '00000000-0000-4000-9000-00000000000a', date: '2026-12-06', cents: 4200, description: 'BIG GROCER #### DENVER', pending: false, account: 'Checking' }] }, today).data;
    expect(took.transactions.find((t) => t.amountCents === -4200)!.categoryId).toBe(food.id);
    expect(previewRows(data, parsePasted('12/6 Big Grocer 42.00', 'Home Account', today))[0].categoryId).toBe(food.id);
    expect(previewRows(data, parsePasted('12/6 Hardware Barn 42.00', 'Home Account', today))[0].categoryId).toBe(UNCATEGORIZED_ID);
  });

  it('never changes a category that is set: a re-pull of a kept row leaves it', () => {
    const p = { id: '00000000-0000-4000-9000-00000000000b', date: '2026-12-06', cents: 4200, description: 'BIG GROCER', pending: true, account: 'Checking' };
    const first = takePurchases(base, { since: '2026-11-24', rows: [p] }, today).data;
    const set = { ...first, transactions: first.transactions.map((t) => ({ ...t, categoryId: fun.id })) };
    const ruled = addRule(set, 'big grocer', food.id);
    const again = takePurchases(ruled, { since: '2026-11-24', rows: [{ ...p, pending: false, cents: 4300 }] }, today).data;
    expect(again.transactions[0]).toMatchObject({ amountCents: -4300, categoryId: fun.id });
  });
});

describe('Categorize uncategorized', () => {
  const ruled = row('2026-12-02', 5, 'BEAN HUT ####');
  const remembered = row('2026-12-03', 30, 'BIG GROCER #### DENVER');
  const unknown = row('2026-12-03', 12, 'HARDWARE BARN');
  const kept = row('2026-12-04', 7, 'BEAN HUT ####', fun.id);
  const typed: Transaction = { id: randomId(), date: '2026-12-04', amountCents: -500, note: 'by hand' };
  const data = addRule(withRows(base, row('2026-11-20', 30, 'BIG GROCER #### DENVER', food.id), ruled, remembered, unknown, kept, typed), 'bean hut', food.id);

  it('says what it would change before it changes anything', () => {
    expect(needsCategory(data).map((t) => t.id).sort()).toEqual([ruled.id, remembered.id, unknown.id].sort());
    expect(categorizePlan(data).map((p) => [p.rowId, p.categoryId, p.from]).sort()).toEqual(
      [[ruled.id, food.id, 'rule'], [remembered.id, food.id, 'history']].sort(),
    );
    expect(filterEntries(data, { needsCategory: true }).map((t) => t.id).sort()).toEqual([ruled.id, remembered.id, unknown.id].sort());
  });

  it('touches only Uncategorized rows, reports the count, and can be undone', () => {
    const done = categorizeUncategorized(data, today);
    expect(done).toMatchObject({ changed: 2, left: 1 });
    expect(cat(done.data, ruled.id)).toBe(food.id);
    expect(cat(done.data, remembered.id)).toBe(food.id);
    expect(cat(done.data, unknown.id)).toBe(UNCATEGORIZED_ID);
    // the row a rule would move, but which already has a category, is left alone; so is the entry typed by hand
    expect(cat(done.data, kept.id)).toBe(fun.id);
    expect(done.data.transactions.find((t) => t.id === typed.id)).toEqual(data.transactions.find((t) => t.id === typed.id));
    expect(done.data.transactions.filter((t) => ![ruled.id, remembered.id].includes(t.id))).toEqual(data.transactions.filter((t) => ![ruled.id, remembered.id].includes(t.id)));
    expect(categorizeUncategorized(done.data, today)).toMatchObject({ changed: 0, left: 1 });
    const back = undoBulk(done.data, done.undo);
    expect(isUncategorized(back, back.transactions.find((t) => t.id === ruled.id)!)).toBe(true);
  });

  it('then runs the tab matcher: a purchase at a tab store goes on the tab once', () => {
    const tab: Obligation = {
      id: randomId(), name: 'Snacks', kind: 'expense', amountCents: 4000, amountStatus: 'estimate', schedule: { type: 'weekly', date: FRI },
      includeInForecast: true, review: 'done', status: 'active', startDate: FRI, notes: '', tabFrom: FRI, matchWords: ['BEAN HUT'],
    };
    const charge = row('2026-12-05', 6.5, 'BEAN HUT ####');
    // what was already here goes on the tab first, so only the new charge is left to place
    const withTab = withRows(autoLog(upsert(data, 'obligations', tab), today).data, charge);
    const before = tabPeriod(withTab, tab.id, today)!.spentCents;
    const done = categorizeUncategorized(withTab, today);
    expect(tabPeriod(done.data, tab.id, today)!.spentCents - before).toBe(650);
    expect(done.logged.map((l) => l.rowId)).toEqual([charge.id]);
    // again: nothing more is set and the tab does not move
    const again = categorizeUncategorized(done.data, today);
    expect(again.changed).toBe(0);
    expect(tabPeriod(again.data, tab.id, today)!.spentCents - before).toBe(650);
  });

  it('offers the words a place shares as the text of its rule, and finds the rows that rule would set', () => {
    const a = row('2026-12-02', 5, 'POS DEBIT BEAN HUT #### DENVER');
    const b = row('2026-12-03', 6, 'BEAN HUT #### BOULDER');
    const fresh = withRows(base, a, b, row('2026-12-03', 6, 'BEAN HUT ####', fun.id));
    expect(ruleTextFor(fresh, a)).toBe('bean hut');
    expect(uncategorizedWith(fresh, 'bean hut').map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
    expect(uncategorizedWith(fresh, '  ')).toEqual([]);
  });
});
