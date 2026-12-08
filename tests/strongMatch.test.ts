import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { buildRows, importRows, previewRows, readTable } from '../src/lib/csv';
import { confirmMatch, confirmStrong, needsMatching, strongMatches, suggest, STRONG_DAYS } from '../src/lib/match';
import { occurrences } from '../src/lib/schedule';
import { TRANSFER_ID, type AppData, type Transaction } from '../src/lib/types';
import { bill, seed } from './helpers';

let n = 0;
const row = (date: string, dollars: number, description: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: `strong-${n++}`, date, amountCents: Math.round(dollars * 100), note: '', description, source: 'import',
  accountNickname: 'Home Account', dedupeKey: `Home Account|${date}|${dollars}|${description}|${n}`, ...extra,
});
const withRows = (data: AppData, ...rows: Transaction[]): AppData => ({ ...data, transactions: [...data.transactions, ...rows] });
const top = (data: AppData, r: Transaction) => suggest(withRows(data, r), r)[0];
const status = (data: AppData, name: string, due: string) => occurrences(data, due, due).find((o) => o.name.startsWith(name))!.status;
/** Rent is 1,500.00, due on the 1st, and its match words are in the description. */
const RENT = 'MAPLE COURT';

describe('strong matches', () => {
  test('name, amount and a date within three days make a strong match; a missing name makes a weak one', () => {
    expect(STRONG_DAYS).toBe(3);
    expect(top(seed(), row('2026-12-03', -1500, RENT))).toMatchObject({ kind: 'exact', wordHit: true, strong: true });
    const weak = top(seed(), row('2026-12-03', -1500, 'ACH PAYMENT'));
    expect(weak).toMatchObject({ kind: 'exact', wordHit: false, label: 'Rent, Maple Court, due Dec 1' });
    expect(weak.strong).toBeUndefined();
  });

  test('three days from the due date is strong, four is only a suggestion', () => {
    expect(top(seed(), row('2026-12-04', -1500, RENT)).strong).toBe(true);
    expect(top(seed(), row('2026-11-28', -1500, RENT)).strong).toBe(true);
    const four = top(seed(), row('2026-12-05', -1500, RENT));
    expect(four).toMatchObject({ kind: 'exact', wordHit: true, dateDiff: 4 });
    expect(four.strong).toBeUndefined();
    // the existing window is as wide as before
    expect(top(seed(), row('2026-12-11', -1500, RENT))).toMatchObject({ kind: 'exact', dateDiff: 10 });
  });

  test('three days from a planned pay date counts too', () => {
    const start = seed();
    const data: AppData = {
      ...start,
      occurrenceOverrides: [...start.occurrenceOverrides, { id: 'moved', obligationId: bill(start, 'Rent').id, dueDate: '2026-12-01', status: 'unpaid', planKind: 'moved', payDate: '2026-12-09' }],
    };
    expect(top(data, row('2026-12-10', -1500, RENT)).strong).toBe(true);
    expect(top(start, row('2026-12-10', -1500, RENT)).strong).toBeUndefined();
  });

  test('an amount just outside the tolerance is not a strong match', () => {
    // 2% of the rent is 30.00
    expect(top(seed(), row('2026-12-02', -1530, RENT)).strong).toBe(true);
    const over = suggest(seed(), row('2026-12-02', -1530.01, RENT));
    expect(over.some((s) => s.strong)).toBe(false);
    const under = suggest(seed(), row('2026-12-02', -1469.99, RENT));
    expect(under.some((s) => s.strong)).toBe(false);
    expect(under[0].kind).toBe('partial');
  });

  test('a matched row, a set-aside row and a transfer are never strong matches', () => {
    const r = row('2026-12-03', -1500, RENT);
    const data = withRows(seed(), r);
    expect(strongMatches(data).map((m) => m.row.id)).toEqual([r.id]);
    const matched = confirmMatch(data, r.id, strongMatches(data)[0].suggestion.target);
    expect(strongMatches(matched)).toEqual([]);
    expect(strongMatches({ ...data, transactions: data.transactions.map((t) => (t.id === r.id ? { ...t, noMatch: true } : t)) })).toEqual([]);
    const transfer = row('2026-12-03', -1500, RENT, { categoryId: TRANSFER_ID });
    expect(strongMatches(withRows(seed(), transfer))).toEqual([]);
    // a second row for the same bill after the first is matched has nothing left to claim
    expect(strongMatches(withRows(matched, row('2026-12-02', -1500, RENT)))).toEqual([]);
  });

  test('two rows with a strong claim on one due date are both left as suggestions', () => {
    const data = withRows(seed(), row('2026-12-02', -1500, RENT), row('2026-12-03', -1500, RENT));
    expect(needsMatching(data)).toHaveLength(2);
    expect(strongMatches(data)).toEqual([]);
    expect(confirmStrong(data).matches).toEqual([]);
  });

  test('an imported file: nothing is matched until confirmed, then every strong one is marked paid', () => {
    const table = readTable(readFileSync(new URL('./fixtures/bank-strong.csv', import.meta.url), 'utf8'));
    const start = seed();
    const preview = previewRows(start, buildRows(table, { date: 'Date', description: 'Description', amount: 'Amount' }, 'Home Account'));
    const { data } = importRows(start, preview, 'Home Account');
    // long digit runs are masked
    expect(data.transactions.filter((t) => t.source === 'import').every((t) => !/\d{4,}/.test(t.description ?? ''))).toBe(true);
    expect(data.matches).toEqual([]);
    const strong = strongMatches(data);
    expect(strong.map((m) => m.suggestion.label).sort()).toEqual(['Rent, Maple Court, due Dec 1', 'Studio Pro, due Dec 5']);
    expect(status(data, 'Rent', '2026-12-01')).toBe('unpaid');
    const done = confirmStrong(data);
    expect(done.matches).toHaveLength(2);
    expect(status(done, 'Rent', '2026-12-01')).toBe('paid');
    expect(status(done, 'Studio Pro', '2026-12-05')).toBe('paid');
    // the weaker row is still waiting, untouched
    expect(strongMatches(done)).toEqual([]);
    expect(done.transactions).toEqual(data.transactions);
  });
});
