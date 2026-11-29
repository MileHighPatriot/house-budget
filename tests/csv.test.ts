import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  addRule, applyRules, buildRows, guessMapping, importRows, isBlockedHeader, mappingProblem, maskDigits, moveRule,
  parseAmount, parseCsv, parseDate, previewRows, readTable, savedMapping, saveMapping,
} from '../src/lib/csv';
import { monthSummary } from '../src/lib/forecast';
import { migrate } from '../src/lib/migrate';
import { TRANSFER_ID, UNCATEGORIZED_ID, type AppData, type ColumnMap } from '../src/lib/types';
import { seed } from './helpers';

const debitCredit = readFileSync('tests/fixtures/bank-debit-credit.csv', 'utf8');
const signed = readFileSync('tests/fixtures/bank-signed.csv', 'utf8');
const DC_MAP: ColumnMap = { date: 'Date', description: 'Description', debit: 'Debit', credit: 'Credit', status: 'Status' };
const SIGNED_MAP: ColumnMap = { date: 'Posting Date', description: 'Details', amount: 'Amount' };
const ids = () => { let n = 0; return () => `imp${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n++ % 26))}`; };
const run = (data: AppData, text: string, map: ColumnMap) => {
  const preview = previewRows(data, buildRows(readTable(text), map, 'Home Account'));
  return { preview, ...importRows(data, preview, 'Home Account', ids()) };
};
const cat = (data: AppData, name: string) => data.categories.find((c) => c.name === name)!;

describe('reading the file', () => {
  test('quotes, commas inside quotes and doubled quotes', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
    const table = readTable(debitCredit);
    expect(table.rows).toHaveLength(9);
    expect(table.rows[8][1]).toBe('RIVERBEND PIZZA, "THE BIG ONE"');
  });
  test('dates: MM/DD/YYYY, M/D/YY and YYYY-MM-DD; bad dates are refused', () => {
    expect(parseDate('11/02/2026')).toBe('2026-11-02');
    expect(parseDate('1/5/26')).toBe('2026-01-05');
    expect(parseDate('2026-11-10')).toBe('2026-11-10');
    expect(parseDate('13/45/2026')).toBeNull();
    expect(parseDate('02/30/2026')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });
  test('amounts become cents', () => {
    expect(parseAmount('84.12')).toBe(8412);
    expect(parseAmount('"1,500.00"'.replace(/"/g, ''))).toBe(150000);
    expect(parseAmount('-42.10')).toBe(-4210);
    expect(parseAmount('($39.00)')).toBe(-3900);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('n/a')).toBeNull();
  });
});

describe('mapping', () => {
  test('identifier columns cannot be mapped at all', () => {
    for (const h of ['Account Number', 'Acct', 'Card Number', 'Routing', 'Member ID', 'IBAN', 'Check Number', 'Last 4', 'account']) {
      expect(isBlockedHeader(h)).toBe(true);
    }
    for (const h of ['Date', 'Description', 'Amount', 'Debit', 'Credit', 'Status', 'Details']) expect(isBlockedHeader(h)).toBe(false);
    const table = readTable(debitCredit);
    expect(table.blocked).toEqual(['Account Number', 'Check Number']);
    expect(table.mappable).toEqual(['Date', 'Description', 'Debit', 'Credit', 'Status', 'Running Balance']);
    expect(mappingProblem(table, { ...DC_MAP, description: 'Account Number' })).toMatch(/cannot be mapped/);
    expect(readTable(signed).blocked).toEqual(['Card Number']);
  });
  test('the first guess finds both layouts', () => {
    expect(guessMapping(readTable(debitCredit))).toEqual({ date: 'Date', description: 'Description', debit: 'Debit', credit: 'Credit', status: 'Status' });
    expect(guessMapping(readTable(signed))).toMatchObject({ date: 'Posting Date', description: 'Details', amount: 'Amount' });
    expect(mappingProblem(readTable(debitCredit), DC_MAP)).toBeNull();
    expect(mappingProblem(readTable(signed), { date: 'Posting Date', description: 'Details' })).toMatch(/amount/);
  });
  test('a saved mapping maps the next file of the same layout by itself', () => {
    const data = saveMapping(seed(), 'Home Account', DC_MAP, { headers: [] }, () => 'mapa');
    expect(savedMapping(data.importMappings, 'home account', readTable(debitCredit))).toEqual(DC_MAP);
    expect(savedMapping(data.importMappings, 'Home Account', readTable(signed))).toBeNull(); // different layout
    expect(savedMapping(data.importMappings, 'Another Bank', readTable(debitCredit))).toBeNull();
    expect(saveMapping(data, 'Home Account', SIGNED_MAP).importMappings).toHaveLength(1);
  });
});

describe('parsing rows', () => {
  test('debit and credit layout', () => {
    const rows = buildRows(readTable(debitCredit), DC_MAP, 'Home Account');
    expect(rows.map((r) => [r.date, r.amountCents, r.skip ?? ''])).toEqual([
      ['2026-11-02', -8412, ''], ['2026-11-03', 150000, ''], ['2026-11-04', -650, ''], ['2026-11-05', -425, ''],
      ['2026-11-05', -425, ''], ['2026-11-06', -20000, ''], ['2026-11-07', -3140, 'pending'], [null, -500, 'bad date'],
      ['2026-11-08', -2300, ''],
    ]);
  });
  test('signed-amount layout, with a flip for banks that show spending as positive', () => {
    const rows = buildRows(readTable(signed), SIGNED_MAP, 'Home Account');
    expect(rows.map((r) => [r.date, r.amountCents])).toEqual([
      ['2026-11-02', -4210], ['2026-11-09', -6133], ['2026-11-10', 1500], ['2026-11-12', -3900],
    ]);
    const flipped = buildRows(readTable(signed), { ...SIGNED_MAP, flipSign: true }, 'Home Account');
    expect(flipped.map((r) => r.amountCents)).toEqual([4210, 6133, -1500, 3900]);
  });
  test('digit runs and masked last-four forms become ####', () => {
    expect(maskDigits('MOUNTAIN GROCER #4471 DENVER CO')).toBe('MOUNTAIN GROCER #### DENVER CO');
    expect(maskDigits('CARD PURCHASE XXXX9921 PEAK COFFEE')).toBe('CARD PURCHASE #### PEAK COFFEE');
    expect(maskDigits('ALPINE FUEL *4410')).toBe('ALPINE FUEL ####');
    expect(maskDigits('REF 778812345566 x')).toBe('REF #### x');
    expect(maskDigits('ending in ...1234 and 12-345678')).toBe('ending in #### and 12####');
    expect(maskDigits('STORE 12 AISLE 345')).toBe('STORE 12 AISLE 345');
    const rows = [...buildRows(readTable(debitCredit), DC_MAP, 'Home Account'), ...buildRows(readTable(signed), SIGNED_MAP, 'Home Account')];
    for (const r of rows) expect(r.description).not.toMatch(/\d{4,}/);
  });
});

describe('saving', () => {
  test('only mapped columns reach a record; the account column is dropped', () => {
    const { data, added } = run(seed(), debitCredit, DC_MAP);
    expect(added).toBe(7);
    const imported = data.transactions.filter((t) => t.source === 'import');
    const allowed = ['accountNickname', 'amountCents', 'categoryId', 'date', 'dedupeKey', 'description', 'id', 'note', 'source'];
    for (const t of imported) {
      expect(Object.keys(t).sort()).toEqual(allowed);
      expect(t.accountNickname).toBe('Home Account');
      expect(t.description).not.toMatch(/\d{4,}/);
    }
    const text = JSON.stringify(imported);
    expect(text).not.toContain('000123456789'); // the Account Number column
    expect(text).not.toContain('Running Balance');
    expect(text).not.toContain('Posted'); // status is read to skip pending rows, never stored
  });
  test('two identical same-day rows both import once (ordinal in the key)', () => {
    const { data } = run(seed(), debitCredit, DC_MAP);
    const coffee = data.transactions.filter((t) => t.description === 'PEAK COFFEE');
    expect(coffee).toHaveLength(2);
    expect(coffee.map((t) => t.dedupeKey)).toEqual([
      'Home Account|2026-11-05|-425|peak coffee|0', 'Home Account|2026-11-05|-425|peak coffee|1',
    ]);
  });
  test('importing the same file a second time adds 0 rows', () => {
    const first = run(seed(), debitCredit, DC_MAP);
    const second = run(first.data, debitCredit, DC_MAP);
    expect(second.added).toBe(0);
    expect(second.data.transactions).toEqual(first.data.transactions);
    expect(second.preview.filter((r) => r.alreadyImported)).toHaveLength(7);
    expect(second.preview.some((r) => r.checked)).toBe(false);
    // the other layout is a different set of rows
    expect(run(first.data, signed, SIGNED_MAP).added).toBe(4);
  });
  test('pending and bad-date rows are never saved', () => {
    const { preview, data } = run(seed(), debitCredit, DC_MAP);
    expect(preview.filter((r) => r.skip).map((r) => [r.line, r.skip])).toEqual([[8, 'pending'], [9, 'bad date']]);
    expect(data.transactions.some((t) => /SUMMIT|BAD DATE/.test(t.description ?? ''))).toBe(false);
  });
  test('a row matching a hand entry within 2 days is a possible duplicate, unchecked', () => {
    const base = seed();
    const withManual: AppData = {
      ...base,
      transactions: [
        { id: 'm1', date: '2026-11-04', amountCents: -8412, note: 'groceries' }, // 2 days after the bank row
        { id: 'm2', date: '2026-11-11', amountCents: -2300, note: 'pizza' }, // 3 days: not a match
      ],
    };
    const { preview, added } = run(withManual, debitCredit, DC_MAP);
    expect(preview.filter((r) => r.possibleDuplicate).map((r) => r.description)).toEqual(['MOUNTAIN GROCER #### DENVER CO']);
    expect(preview.find((r) => r.possibleDuplicate)!.checked).toBe(false);
    expect(added).toBe(6);
  });
});

describe('category rules', () => {
  test('the first matching rule wins, any case; no match is Uncategorized', () => {
    let data = seed();
    const groceries = cat(data, 'Food / home').id;
    const eating = cat(data, 'Dining out').id;
    data = addRule(data, 'grocer', groceries, () => 'ra');
    data = addRule(data, 'PEAK COFFEE', eating, () => 'rb');
    data = addRule(data, 'mountain', eating, () => 'rc');
    expect(applyRules(data.categoryRules, 'MOUNTAIN GROCER #### DENVER CO')).toBe(groceries);
    expect(applyRules(data.categoryRules, 'card purchase #### peak coffee')).toBe(eating);
    expect(applyRules(data.categoryRules, 'SUMMIT HARDWARE')).toBe(UNCATEGORIZED_ID);
    // move "mountain" to the top and it wins instead
    const reordered = moveRule(moveRule(data, 'rc', -1), 'rc', -1);
    expect(applyRules(reordered.categoryRules, 'MOUNTAIN GROCER #### DENVER CO')).toBe(eating);
    const { data: saved } = run(data, debitCredit, DC_MAP);
    const by = (text: string) => saved.transactions.find((t) => t.description?.includes(text))!.categoryId;
    expect([by('GROCER'), by('PEAK'), by('PAYROLL')]).toEqual([groceries, eating, UNCATEGORIZED_ID]);
  });
  test('transfers are left out of spending and income totals', () => {
    let data = addRule(seed(), 'transfer to savings', TRANSFER_ID, () => 'rt');
    const before = monthSummary(data, '2026-11', '2026-11-28');
    data = run(data, debitCredit, DC_MAP).data;
    const after = monthSummary(data, '2026-11', '2026-11-28');
    // spending: 84.12 + 6.50 + 4.25 + 4.25 + 23.00, without the $200.00 transfer
    expect(after.spendingCents - before.spendingCents).toBe(8412 + 650 + 425 + 425 + 2300);
    expect(after.extraIncomeCents - before.extraIncomeCents).toBe(150000);
    expect(data.transactions.find((t) => t.categoryId === TRANSFER_ID)!.amountCents).toBe(-20000);
  });
});

test('version 3 data gains empty rule and mapping lists', () => {
  const { categoryRules: _r, importMappings: _m, ...old } = seed();
  const migrated = migrate({ ...old, schemaVersion: 3 }, { stamp: '' });
  expect([migrated.categoryRules, migrated.importMappings]).toEqual([[], []]);
});
