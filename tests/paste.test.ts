// Charges pasted as text become the rows a bank file gives, and are never saved twice.
// Every name, word and amount here is made up.

import { describe, expect, it } from 'vitest';
import { randomId, upsert } from '../src/lib/actions';
import { takePurchases } from '../src/lib/bankPurchases';
import { buildRows, importRows, previewRows, readTable } from '../src/lib/csv';
import { leadingDate, parsePasted } from '../src/lib/paste';
import type { Transaction } from '../src/lib/types';
import { seed } from './helpers';

const today = '2026-12-12';
const one = (line: string) => parsePasted(line, 'Home Account', today)[0];

describe('reading a pasted line', () => {
  it('reads a date, the place and a signed amount', () => {
    expect(one('12/11 CORNER SHOP -12.34')).toMatchObject({ line: 1, date: '2026-12-11', description: 'CORNER SHOP', amountCents: -1234 });
    expect(one('12/11 CORNER SHOP')).toMatchObject({ skip: 'bad amount' });
  });

  it('reads commas between the parts, a two-digit year and a bare amount as a charge', () => {
    expect(one('12/11/26, Book Nook, 12.34')).toMatchObject({ date: '2026-12-11', description: 'Book Nook', amountCents: -1234 });
    expect(one('12/11/2026, Book Nook, 1,012.34')).toMatchObject({ date: '2026-12-11', description: 'Book Nook', amountCents: -101234 });
  });

  it('reads a tab-separated line copied from a table, taking the first amount and not the balance after it', () => {
    expect(one('Dec 11, 2026\tBEAN HUT DENVER\t-4.50\t1,200.00')).toMatchObject({ date: '2026-12-11', description: 'BEAN HUT DENVER', amountCents: -450 });
    expect(one('BEAN HUT\t12/10\t$4.50')).toMatchObject({ date: '2026-12-10', description: 'BEAN HUT', amountCents: -450 });
  });

  it('takes a leading "$", brackets, a plus and a trailing "pending"', () => {
    expect(one('12/11 Bean Hut $4.50')).toMatchObject({ amountCents: -450, description: 'Bean Hut' });
    expect(one('12/11 Bean Hut -$4.50 pending')).toMatchObject({ amountCents: -450, description: 'Bean Hut' });
    expect(one('12/11 Bean Hut (4.50) Pending')).toMatchObject({ amountCents: -450 });
    expect(one('12/11 Bean Hut +4.50')).toMatchObject({ amountCents: 450 });
    expect(one('12/11 Bean Hut 4.50 - pending').skip).toBeUndefined();
  });

  it('counts a bare amount as money in only when the line says deposit, credit or refund', () => {
    expect(one('12/11 Refund Book Nook 8.00')).toMatchObject({ amountCents: 800 });
    expect(one('12/11 Mobile deposit 50')).toMatchObject({ amountCents: 5000 });
    expect(one('12/11 Store credit 5.00')).toMatchObject({ amountCents: 500 });
    expect(one('12/11 Book Nook 8.00')).toMatchObject({ amountCents: -800 });
    // a written sign always wins
    expect(one('12/11 Refund fee -8.00')).toMatchObject({ amountCents: -800 });
  });

  it('fills in this year, or last year when that day has not come yet', () => {
    expect(one('12/12 Bean Hut 4.50').date).toBe('2026-12-12');
    expect(one('12/13 Bean Hut 4.50').date).toBe('2025-12-13');
    expect(one('Dec 30 Bean Hut 4.50').date).toBe('2025-12-30');
    expect(one('1/2 Bean Hut 4.50').date).toBe('2026-01-02');
    // a year that was written is kept, even ahead of today
    expect(one('12/13/2026 Bean Hut 4.50').date).toBe('2026-12-13');
    expect(leadingDate('2026-12-01 x', today)).toMatchObject({ date: '2026-12-01' });
  });

  it('keeps a line it cannot read, marked, and leaves blank lines out', () => {
    const rows = parsePasted('12/11 Bean Hut 4.50\n\nBean Hut 4.50\n13/45 Bean Hut 4.50\n12/11 Bean Hut\n12/11 Bean Hut 0.00\nMarathon 12 4.50\n', 'Home Account', today);
    expect(rows.map((r) => [r.line, r.skip ?? 'ok'])).toEqual([[1, 'ok'], [3, 'bad date'], [4, 'bad date'], [5, 'bad amount'], [6, 'bad amount'], [7, 'bad date']]);
    expect(rows.filter((r) => r.skip).every((r) => r.key === '' && r.description !== '')).toBe(true);
    // none of the unread lines is ticked or saved
    const preview = previewRows(seed(), rows);
    expect(preview.filter((r) => r.checked).map((r) => r.line)).toEqual([1]);
    expect(importRows(seed(), preview, 'Home Account').added).toBe(1);
  });

  it('masks long runs of digits in the words', () => {
    expect(one('12/11 CORNER SHOP 123456 DENVER -5.00').description).toBe('CORNER SHOP #### DENVER');
    expect(one('BAD LINE 1234567').description).not.toMatch(/\d{4}/);
  });

  it('builds the same row a bank file builds, key and all', () => {
    const table = readTable('Date,Description,Amount\n12/11/2026,CORNER SHOP,-12.34\n12/11/2026,CORNER SHOP,-12.34\n');
    const fromFile = buildRows(table, { date: 'Date', description: 'Description', amount: 'Amount' }, 'Home Account');
    const fromPaste = parsePasted('12/11 CORNER SHOP -12.34\n12/11 CORNER SHOP -12.34', 'Home Account', today);
    expect(Object.keys(fromPaste[0]).sort()).toEqual(Object.keys(fromFile[0]).sort());
    expect(fromPaste.map(({ line: _l, ...r }) => r)).toEqual(fromFile.map(({ line: _l, ...r }) => r));
    expect(fromPaste.map((r) => r.key.slice(-2))).toEqual(['|0', '|1']);
  });
});

describe('a pasted line that is already here makes no second row', () => {
  const paste = (data = seed(), text = '12/11 CORNER SHOP -12.34') => previewRows(data, parsePasted(text, 'Home Account', today));
  const save = (data = seed(), text?: string) => importRows(data, paste(data, text), 'Home Account');

  it('a row from a bank file or an earlier paste: already imported', () => {
    const once = save();
    expect(once.added).toBe(1);
    const again = paste(once.data);
    expect(again[0]).toMatchObject({ alreadyImported: true, checked: false });
    expect(importRows(once.data, again, 'Home Account')).toMatchObject({ added: 0 });
    expect(importRows(once.data, again.map((r) => ({ ...r, checked: true })), 'Home Account').data.transactions).toHaveLength(1);
  });

  it('a row the connected bank brought in: left out', () => {
    const banked = takePurchases(seed(), { since: '2026-11-28', rows: [{ id: '00000000-0000-4000-9000-00000000000c', date: '2026-12-10', cents: 1234, description: 'POS CORNER SHOP #### DENVER', pending: false, account: 'Checking' }] }, today).data;
    const preview = paste(banked);
    expect(preview[0]).toMatchObject({ fromBank: true, checked: false });
    expect(importRows(banked, preview, 'Home Account').data.transactions).toHaveLength(1);
  });

  it('a row typed in by hand ("manual:"): flagged and left unticked', () => {
    const typed: Transaction = {
      id: randomId(), date: '2026-12-11', amountCents: -1234, note: '', description: 'Corner Shop', source: 'import',
      dedupeKey: 'manual:2026-12-11-corner-shop-1', batch: 'Manual, pending',
    };
    const data = upsert(seed(), 'transactions', typed);
    const preview = paste(data);
    expect(preview[0]).toMatchObject({ possibleDuplicate: true, checked: false });
    expect(importRows(data, preview, 'Home Account').data.transactions).toHaveLength(1);
  });

  it('and when the bank reports a pasted charge later, the pasted row is the one kept', () => {
    const pasted = save().data;
    const took = takePurchases(pasted, { since: '2026-11-28', rows: [{ id: '00000000-0000-4000-9000-00000000000d', date: '2026-12-11', cents: 1234, description: 'CORNER SHOP #### DENVER', pending: false, account: 'Checking' }] }, today);
    expect(took).toMatchObject({ added: 0, linked: 1 });
    expect(took.data.transactions).toHaveLength(1);
  });
});
