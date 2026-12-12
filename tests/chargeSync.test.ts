// Every charge and deposit the connected bank reports becomes an entry, once.
// Every name, word and amount here is made up.

import { beforeEach, describe, expect, it } from 'vitest';
import { randomId, upsert } from '../src/lib/actions';
import type { BankPurchase, PurchaseFeed } from '../src/lib/bank';
import { isBankRow, isHandEntered, removeSynced, syncedRowsOf, takePurchases, waitingManual } from '../src/lib/bankPurchases';
import { syncsCharges } from '../src/lib/bank';
import { chargeSync, chargeSyncLine, forgetChargeSync, noteCharges, readChargeSync } from '../src/lib/chargeSync';
import { addRule, buildRows, previewRows, readTable } from '../src/lib/csv';
import { forecast } from '../src/lib/forecast';
import { confirmMatch, needsMatching } from '../src/lib/match';
import { findOverlap, nameWords, similarText } from '../src/lib/overlap';
import { safeToSpend } from '../src/lib/safeToSpend';
import { monthSpending, spendTotal } from '../src/lib/spending';
import { BANK_BATCH, PENDING_BATCH, tabPeriod } from '../src/lib/tabs';
import type { AppData, Obligation, Transaction } from '../src/lib/types';
import { UNCATEGORIZED_ID } from '../src/lib/types';
import { cents, seed } from './helpers';

const FRI = '2026-12-04';
const today = '2026-12-08';
const weekly = (name: string, dollars: number, extra: Partial<Obligation> = {}): Obligation => ({
  id: randomId(), name, kind: 'expense', amountCents: cents(dollars), amountStatus: 'estimate',
  schedule: { type: 'weekly', date: FRI }, includeInForecast: true, review: 'done', status: 'active',
  startDate: FRI, notes: '', ...extra,
});
let n = 0;
const bought = (date: string, dollars: number, description: string, extra: Partial<BankPurchase> = {}): BankPurchase => ({
  id: `00000000-0000-4000-9000-${String(n++).padStart(12, '0')}`, date, cents: cents(dollars), description, pending: false, account: 'Checking', ...extra,
});
const feed = (...rows: BankPurchase[]): PurchaseFeed => ({ since: '2026-11-24', rows });
/** A row as a bank file import leaves it. */
const fromFile = (date: string, dollars: number, description: string): Transaction => ({
  id: randomId(), date, amountCents: -cents(dollars), categoryId: UNCATEGORIZED_ID, note: '', description, source: 'import',
  accountNickname: 'Home Account', dedupeKey: `Home Account|${date}|${-cents(dollars)}|${description.toLowerCase()}|0`, batch: '2026-12-07 09:00, Home Account',
});
const snacks = weekly('Snacks', 40, { tabFrom: FRI, matchWords: ['CORNER SHOP'] });
const start = upsert(seed(), 'obligations', snacks);

describe('charges and deposits come in from the bank', () => {
  it('adds each one on the first pull, and nothing on a second identical pull', () => {
    const rows = [bought('2026-12-05', 80, 'BIG GROCER'), bought('2026-12-06', 12.5, 'BOOK NOOK', { pending: true }), bought('2026-12-06', -200, 'REFUND DEPOT')];
    const once = takePurchases(start, feed(...rows), today);
    expect(once).toMatchObject({ added: 3, changed: 0, removed: 0, linked: 0, unsure: 0 });
    const kept = once.data.transactions;
    expect(kept.map((t) => t.amountCents).sort((a, b) => a - b)).toEqual([-8000, -1250, 20000]);
    expect(kept.every((t) => t.source === 'import' && t.accountNickname === 'Checking' && t.dedupeKey === `bank:${t.id}` && isBankRow(t))).toBe(true);
    expect(kept.find((t) => t.description === 'BOOK NOOK')!.batch).toBe(PENDING_BATCH);
    const twice = takePurchases(once.data, feed(...rows), today);
    expect(twice).toMatchObject({ added: 0, changed: 0, removed: 0 });
    expect(twice.data).toBe(once.data);
    expect(new Set(twice.data.transactions.map((t) => t.dedupeKey)).size).toBe(3);
  });

  it('gives a new row the category its description has a rule for, and none otherwise', () => {
    const groceries = start.categories.find((c) => !c.kind)!;
    const ruled = addRule(start, 'big grocer', groceries.id);
    const took = takePurchases(ruled, feed(bought('2026-12-05', 80, 'BIG GROCER ####'), bought('2026-12-05', 9, 'ELSEWHERE')), today).data;
    expect(took.transactions.find((t) => t.description === 'BIG GROCER ####')!.categoryId).toBe(groceries.id);
    expect(took.transactions.find((t) => t.description === 'ELSEWHERE')!.categoryId).toBe(UNCATEGORIZED_ID);
  });

  it('updates the same row when a pending charge posts, and keeps its id, category and match', () => {
    const rent = weekly('Lawn', 20);
    const groceries = start.categories.find((c) => !c.kind)!;
    const p = bought('2026-12-05', 20, 'TABLE AND VINE', { pending: true });
    let data = takePurchases(upsert(start, 'obligations', rent), feed(p), today).data;
    // set by hand: a category, and a match to a bill
    data = upsert(data, 'transactions', { ...data.transactions[0], categoryId: groceries.id });
    data = confirmMatch(data, p.id, { type: 'bill', obligationId: rent.id, dueDate: '2026-12-05' });
    const posted = takePurchases(data, feed({ ...p, cents: 2400, pending: false, date: '2026-12-06', description: 'TABLE AND VINE DENVER' }), today);
    expect(posted).toMatchObject({ added: 0, changed: 1, removed: 0 });
    expect(posted.data.transactions).toHaveLength(1);
    expect(posted.data.transactions[0]).toMatchObject({
      id: p.id, date: '2026-12-06', amountCents: -2400, description: 'TABLE AND VINE DENVER', batch: BANK_BATCH, categoryId: groceries.id, dedupeKey: `bank:${p.id}`,
    });
    expect(posted.data.matches.map((m) => m.rowId)).toEqual([p.id]);
  });

  it('takes out a pending charge that drops off', () => {
    const hold = bought('2026-12-05', 1, 'FUEL STOP', { pending: true });
    const first = takePurchases(start, feed(hold), today);
    const next = takePurchases(first.data, feed(), today);
    expect(next.removed).toBe(1);
    expect(next.data.transactions).toEqual([]);
    // a posted charge is never taken out for being missing from the list
    const real = takePurchases(start, feed(bought('2026-12-05', 9, 'FUEL STOP')), today);
    expect(takePurchases(real.data, feed(), today)).toMatchObject({ removed: 0 });
  });

  it('links a charge a bank file already brought in, and does not add it again', () => {
    const file = fromFile('2026-12-06', 80, 'BIG GROCER #### DENVER CO');
    const had = upsert(start, 'transactions', file);
    const took = takePurchases(had, feed(bought('2026-12-05', 80, 'Big Grocer'), bought('2026-12-05', 14, 'BOOK NOOK')), today);
    expect(took).toMatchObject({ added: 1, linked: 1, unsure: 0 });
    expect(took.data.transactions.map((t) => t.description).sort()).toEqual(['BIG GROCER #### DENVER CO', 'BOOK NOOK']);
    // every later pull finds the same link
    const again = bought('2026-12-05', 80, 'Big Grocer');
    expect(takePurchases(took.data, feed(again), today)).toMatchObject({ added: 0, linked: 1 });
  });

  it('does not merge a near miss: another amount, a day too far, or another place', () => {
    const had = upsert(start, 'transactions', fromFile('2026-12-01', 80, 'BIG GROCER'));
    const took = takePurchases(had, feed(
      bought('2026-12-02', 80.01, 'BIG GROCER'), // a cent off
      bought('2026-12-05', 80, 'BIG GROCER'), // four days away
      bought('2026-12-02', 80, 'HARDWARE BARN'), // the same amount, somewhere else
    ), today);
    expect(took).toMatchObject({ added: 3, linked: 0, unsure: 1 });
    expect(took.data.transactions).toHaveLength(4);
  });

  it('counts a charge at a weekly tab against it, and what is left drops by exactly that much', () => {
    const before = tabPeriod(start, snacks.id, today)!;
    const took = takePurchases(start, feed(bought('2026-12-07', 13.37, 'CORNER SHOP ####')), today).data;
    const after = tabPeriod(took, snacks.id, today)!;
    expect(after.spentCents - before.spentCents).toBe(1337);
    expect(before.leftCents - after.leftCents).toBe(1337);
  });

  it('counts nothing twice in the forecast or safe to spend for a charge the balance already has', () => {
    const asOf = (d: AppData, less = 0): AppData => ({ ...d, accounts: [{ ...d.accounts[0], balanceAsOf: '2026-12-08T07:00', balanceCents: d.accounts[0].balanceCents - less }] });
    const before = asOf(start);
    // a charge at no tab and no bill: the balance fell by it, and nothing else moves
    const loose = takePurchases(before, feed(bought('2026-12-07', 55, 'HARDWARE BARN'), bought('2026-12-06', -30, 'REFUND DEPOT')), today).data;
    expect(forecast(loose, today)).toEqual(forecast(before, today));
    expect(safeToSpend(loose, today)).toEqual(safeToSpend(before, today));
    // a charge at a tab: the balance fell by it and the tab holds back that much less, so the end is the same
    const onTab = asOf(takePurchases(start, feed(bought('2026-12-07', 15, 'CORNER SHOP')), today).data, 1500);
    expect(forecast(onTab, today).at(-1)!.balanceCents).toBe(forecast(before, today).at(-1)!.balanceCents);
    expect(safeToSpend(onTab, today).cents).toBe(safeToSpend(before, today).cents);
  });

  it('counts a charge once in the month, and asks about one that looks like a bill', () => {
    const month = '2026-12';
    const barn = bought('2026-12-07', 55, 'HARDWARE BARN');
    const took = takePurchases(start, feed(barn), today).data;
    expect(spendTotal(monthSpending(took, month, today)) - spendTotal(monthSpending(start, month, today))).toBe(5500);
    // a second pull changes no total
    expect(spendTotal(monthSpending(takePurchases(took, feed(barn), today).data, month, today)))
      .toBe(spendTotal(monthSpending(took, month, today)));
    // a charge for a bill's amount near its due date is offered as a match, not matched on its own
    const due = weekly('Lawn', 31, { matchWords: ['GREEN YARD'] });
    const withBill = upsert(start, 'obligations', due);
    const paid = takePurchases(withBill, feed(bought('2026-12-04', 31, 'GREEN YARD CO')), today).data;
    expect(paid.matches).toEqual(withBill.matches);
    expect(needsMatching(paid).map((p) => p.suggestions[0].label)).toEqual([expect.stringContaining('Lawn')]);
  });

  it('changes nothing when no list arrives', () => {
    const took = takePurchases(start, feed(bought('2026-12-05', 80, 'BIG GROCER')), today).data;
    // a pull that was held back or failed hands the app no list: the entries are as they were
    expect(takePurchases(took, { since: '2026-12-09', rows: [] }, today).data).toBe(took);
  });
});

describe('a charge typed in by hand before the bank reported it', () => {
  let m = 0;
  /** An entry as it is stored when typed in by hand: the source says "import", the key says "manual:". */
  const typed = (date: string, dollars: number, merchant: string, extra: Partial<Transaction> = {}): Transaction => ({
    id: randomId(), date, amountCents: -cents(dollars), note: '', description: merchant, source: 'import',
    dedupeKey: `manual:${date}-${merchant.toLowerCase().replace(/ /g, '-')}-${m++}`, batch: 'Manual, pending', ...extra,
  });
  const withRows = (...rows: Transaction[]): AppData => rows.reduce((d, r) => upsert(d, 'transactions', r), start);

  it('is told from a bank row by its key, not its source', () => {
    const row = typed('2026-12-05', 9, 'Bean Hut');
    expect(isHandEntered(row)).toBe(true);
    expect(isHandEntered({ source: 'import', dedupeKey: 'bank:abc' })).toBe(false);
    expect(isHandEntered({ dedupeKey: undefined })).toBe(true);
  });

  it('becomes the bank charge in place: one row, the same id, category and match, the bank key', () => {
    const groceries = start.categories.find((c) => !c.kind)!;
    const lawn = weekly('Lawn', 9);
    const row = typed('2026-12-06', 9, 'Bean Hut', { categoryId: groceries.id });
    let data = upsert(withRows(row), 'obligations', lawn);
    data = confirmMatch(data, row.id, { type: 'bill', obligationId: lawn.id, dueDate: FRI });
    const p = bought('2026-12-05', 9, 'POS DEBIT BEAN HUT #### DENVER', { pending: true, account: 'Checking' });
    const took = takePurchases(data, feed(p), today);
    expect(took).toMatchObject({ added: 0, replaced: 1, changed: 0, removed: 0 });
    expect(took.data.transactions).toHaveLength(1);
    expect(took.data.transactions[0]).toMatchObject({
      id: row.id, categoryId: groceries.id, amountCents: -900, date: '2026-12-05', description: 'POS DEBIT BEAN HUT #### DENVER',
      dedupeKey: `bank:${p.id}`, batch: PENDING_BATCH, source: 'import',
    });
    expect(took.data.matches.map((x) => x.rowId)).toEqual([row.id]);
    expect(waitingManual(took.data)).toEqual([]);
    // the next pull adds no second copy, and a posted charge still follows on the same row
    const again = takePurchases(took.data, feed(p), today);
    expect(again.data).toBe(took.data);
    const posted = takePurchases(took.data, feed({ ...p, pending: false, cents: 950 }), today);
    expect(posted).toMatchObject({ added: 0, replaced: 0, changed: 1 });
    expect(posted.data.transactions).toHaveLength(1);
    expect(posted.data.transactions[0]).toMatchObject({ id: row.id, amountCents: -950, batch: BANK_BATCH, categoryId: groceries.id, dedupeKey: `bank:${p.id}` });
    // and if the bank drops it while pending, that one row goes
    expect(takePurchases(took.data, feed(), today)).toMatchObject({ removed: 1 });
  });

  it('pairs three identical rows on one day with three bank charges: still three rows', () => {
    const rows = [typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut')];
    const charges = [bought('2026-12-05', 4.5, 'BEAN HUT'), bought('2026-12-05', 4.5, 'BEAN HUT'), bought('2026-12-06', 4.5, 'BEAN HUT')];
    const took = takePurchases(withRows(...rows), feed(...charges), today);
    expect(took).toMatchObject({ added: 0, replaced: 3 });
    expect(took.data.transactions.map((t) => t.id).sort()).toEqual(rows.map((r) => r.id).sort());
    expect(new Set(took.data.transactions.map((t) => t.dedupeKey))).toEqual(new Set(charges.map((c) => `bank:${c.id}`)));
    expect(takePurchases(took.data, feed(...charges), today).data).toBe(took.data);
  });

  it('with only two bank charges, replaces two and leaves one hand-entered row as it is', () => {
    const rows = [typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut')];
    const took = takePurchases(withRows(...rows), feed(bought('2026-12-05', 4.5, 'BEAN HUT'), bought('2026-12-05', 4.5, 'BEAN HUT')), today);
    expect(took).toMatchObject({ added: 0, replaced: 2 });
    expect(took.data.transactions).toHaveLength(3);
    const left = waitingManual(took.data);
    expect(left).toHaveLength(1);
    expect(left[0]).toEqual(rows.find((r) => r.id === left[0].id));
  });

  it('pairs the oldest hand-entered row first, and leaves alone another amount, another place or a day too far', () => {
    const old = typed('2026-12-03', 4.5, 'Bean Hut');
    const newer = typed('2026-12-05', 4.5, 'Bean Hut');
    const took = takePurchases(withRows(newer, old), feed(bought('2026-12-04', 4.5, 'BEAN HUT')), today);
    expect(waitingManual(took.data).map((t) => t.id)).toEqual([newer.id]);
    const others = [typed('2026-12-05', 4.51, 'Bean Hut'), typed('2026-12-05', 4.5, 'Hardware Barn'), typed('2026-11-30', 4.5, 'Bean Hut')];
    const none = takePurchases(withRows(...others), feed(bought('2026-12-05', 4.5, 'BEAN HUT')), today);
    expect(none).toMatchObject({ added: 1, replaced: 0 });
    expect(waitingManual(none.data)).toHaveLength(3);
  });

  it('takes over a bank charge that was already in when it was typed, and takes that row out', () => {
    const groceries = start.categories.find((c) => !c.kind)!;
    const p = bought('2026-12-05', 9, 'POS DEBIT BEAN HUT ####', { pending: true });
    const first = takePurchases(start, feed(p), today).data;
    const row = typed('2026-12-06', 9, 'Bean Hut', { categoryId: groceries.id });
    const took = takePurchases(upsert(first, 'transactions', row), feed(p), today);
    expect(took).toMatchObject({ added: 0, replaced: 1, merged: 1, removed: 0 });
    expect(took.data.transactions).toHaveLength(1);
    expect(took.data.transactions[0]).toMatchObject({
      id: row.id, categoryId: groceries.id, date: '2026-12-05', description: 'POS DEBIT BEAN HUT ####', dedupeKey: `bank:${p.id}`, batch: PENDING_BATCH,
    });
    // the bank's own row is remembered as taken out, and the purchase is still followed on the row that is left
    const after: AppData = { ...took.data, tombstones: [...took.data.tombstones, { collection: 'transactions', id: p.id, deletedAt: '2026-12-08T10:00:00.000Z', deletedBy: 'me' }] };
    expect(takePurchases(after, feed(p), today).data).toBe(after);
    const posted = takePurchases(after, feed({ ...p, pending: false, cents: 925 }), today);
    expect(posted).toMatchObject({ added: 0, changed: 1, replaced: 0 });
    expect(posted.data.transactions).toHaveLength(1);
    expect(posted.data.transactions[0]).toMatchObject({ id: row.id, amountCents: -925, batch: BANK_BATCH });
  });

  it('leaves both rows when the bank row is matched to something, or the place is not the same', () => {
    const lawn = weekly('Lawn', 9);
    const p = bought('2026-12-05', 9, 'BEAN HUT');
    let data = takePurchases(upsert(start, 'obligations', lawn), feed(p), today).data;
    data = confirmMatch(data, p.id, { type: 'bill', obligationId: lawn.id, dueDate: FRI });
    const matched = takePurchases(upsert(data, 'transactions', typed('2026-12-05', 9, 'Bean Hut')), feed(p), today);
    expect(matched).toMatchObject({ replaced: 0, merged: 0 });
    expect(matched.data.transactions).toHaveLength(2);
    const q = bought('2026-12-05', 9, 'HARDWARE BARN');
    const other = takePurchases(upsert(takePurchases(start, feed(q), today).data, 'transactions', typed('2026-12-05', 9, 'Bean Hut')), feed(q), today);
    expect(other).toMatchObject({ replaced: 0, merged: 0 });
    expect(other.data.transactions).toHaveLength(2);
  });

  it('pairs each bank row already in with one hand-entered row, and no more', () => {
    const charges = [bought('2026-12-05', 4.5, 'BEAN HUT'), bought('2026-12-05', 4.5, 'BEAN HUT')];
    const first = takePurchases(start, feed(...charges), today).data;
    const rows = [typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut'), typed('2026-12-05', 4.5, 'Bean Hut')];
    const took = takePurchases(rows.reduce((d, r) => upsert(d, 'transactions', r), first), feed(...charges), today);
    expect(took).toMatchObject({ replaced: 2, merged: 2, added: 0 });
    expect(took.data.transactions).toHaveLength(3);
    expect(waitingManual(took.data)).toHaveLength(1);
  });

  it('puts a hand-entered purchase at a tab store on the tab once the bank reports it, counted once', () => {
    const row = typed('2026-12-06', 6.5, 'Corner Shop');
    const took = takePurchases(withRows(row), feed(bought('2026-12-06', 6.5, 'CORNER SHOP ####')), today);
    expect(took.data.transactions).toHaveLength(1);
    expect(tabPeriod(took.data, snacks.id, today)).toMatchObject({ spentCents: 650, leftCents: 3350 });
  });
});

describe('a bank file after the bank already brought the charges in', () => {
  const text = 'Date,Description,Amount\n12/06/2026,BIG GROCER 123456 DENVER CO,-80.00\n12/06/2026,BIG GROCER 123456 DENVER CO,-80.00\n12/07/2026,BOOK NOOK,-14.00\n';
  const map = { date: 'Date', description: 'Description', amount: 'Amount' };

  it('leaves out the rows that are already in, one for one', () => {
    const synced = takePurchases(start, feed(bought('2026-12-05', 80, 'Big Grocer')), today).data;
    const preview = previewRows(synced, buildRows(readTable(text), map, 'Home Account'));
    expect(preview.map((r) => [r.fromBank, r.checked])).toEqual([[true, false], [false, true], [false, true]]);
  });
});

describe('telling two rows for one charge from two charges', () => {
  it('reads the words that name the place', () => {
    expect(nameWords('POS DEBIT 1234 Big Grocer #### DENVER CO')).toEqual(['big', 'grocer', 'denver']);
    expect(similarText('BIG GROCER #### DENVER CO', 'Big Grocer')).toBe(true);
    expect(similarText('BIG GROCER', 'HARDWARE BARN')).toBe(false);
    expect(similarText('POS DEBIT ####', 'POS DEBIT ####')).toBe(false);
  });

  it('pairs one to one, the closest day first', () => {
    const kept = [{ id: 'k1', date: '2026-12-05', amountCents: -500, description: 'BEAN HUT' }, { id: 'k2', date: '2026-12-07', amountCents: -500, description: 'BEAN HUT' }];
    const fresh = [
      { id: 'f1', date: '2026-12-07', amountCents: -500, description: 'Bean Hut' }, { id: 'f2', date: '2026-12-05', amountCents: -500, description: 'Bean Hut' },
      { id: 'f3', date: '2026-12-06', amountCents: -500, description: 'Bean Hut' },
    ];
    const found = findOverlap(fresh, kept);
    // two kept rows hold two of the three: the third is a charge of its own
    expect([...found.pairs]).toEqual([['f2', 'k1'], ['f3', 'k2']]);
    expect(found.pairs.has('f1')).toBe(false);
  });
});

describe('the "Charges synced" line', () => {
  const fmt = (instant: string) => `at ${instant.slice(11, 16)}`;
  beforeEach(() => forgetChargeSync());

  it('shows nothing until a list has been asked for', () => {
    expect(chargeSyncLine(chargeSync(), fmt)).toBe('');
  });

  it('shows the time a list arrived, and keeps it when a later try fails', () => {
    noteCharges(true, new Date('2026-12-08T16:02:00Z'));
    expect(chargeSyncLine(chargeSync(), fmt)).toBe('Charges synced at 16:02');
    noteCharges(false, new Date('2026-12-08T16:30:00Z'));
    expect(chargeSync()).toEqual({ at: '2026-12-08T16:02:00.000Z', failed: true });
    expect(chargeSyncLine(chargeSync(), fmt)).toBe('Couldn’t sync charges. Last synced at 16:02.');
    noteCharges(true, new Date('2026-12-08T16:40:00Z'));
    expect(chargeSyncLine(chargeSync(), fmt)).toBe('Charges synced at 16:40');
  });

  it('trusts what was kept only when it is a time and a yes or no', () => {
    expect(readChargeSync('{"at":"2026-12-08T16:02:00.000Z","failed":false}')).toEqual({ at: '2026-12-08T16:02:00.000Z', failed: false });
    expect(readChargeSync('{"at":"soon","failed":"yes"}')).toEqual({ at: null, failed: false });
    expect(readChargeSync('not json')).toEqual({ at: null, failed: false });
    expect(readChargeSync(null)).toEqual({ at: null, failed: false });
    expect(chargeSyncLine({ at: null, failed: true }, fmt)).toBe('Couldn’t sync charges.');
  });
});

describe('Remove synced charges from an account', () => {
  const spare = (date: string, dollars: number, description: string, extra: Partial<BankPurchase> = {}) => bought(date, dollars, description, { account: 'Spare', ...extra });
  const typed: Transaction = {
    id: randomId(), date: '2026-12-06', amountCents: -cents(3), note: '', description: 'Bean Hut', source: 'import', accountNickname: 'Spare',
    dedupeKey: 'manual:2026-12-06-bean-hut-1', batch: 'Manual, pending',
  };
  const filed: Transaction = { ...fromFile('2026-12-01', 20, 'OLD FILE ROW'), accountNickname: 'Spare' };
  const pasted: Transaction = { ...fromFile('2026-12-02', 21, 'PASTED ROW'), accountNickname: 'Spare', batch: '2026-12-07 09:00, Spare, pasted' };
  const charges = [spare('2026-12-05', 80, 'BIG GROCER'), spare('2026-12-06', 12.5, 'BOOK NOOK', { pending: true }), bought('2026-12-06', 6.5, 'CORNER SHOP ####')];
  const loaded = takePurchases([typed, filed, pasted].reduce((d, r) => upsert(d, 'transactions', r), start), feed(...charges), today).data;

  it('counts and takes out only the rows the bank connection brought in for that account', () => {
    expect(syncedRowsOf(loaded, 'Spare').map((t) => t.description).sort()).toEqual(['BIG GROCER', 'BOOK NOOK']);
    const done = removeSynced(loaded, 'Spare');
    expect(done.removed).toBe(2);
    // the file row, the pasted row, the hand-entered row and the other account's charge all stay, untouched
    expect(done.data.transactions.map((t) => t.id).sort()).toEqual([typed.id, filed.id, pasted.id, charges[2].id].sort());
    expect(done.data.transactions.find((t) => t.id === typed.id)).toEqual(typed);
    expect(tabPeriod(done.data, snacks.id, today)).toMatchObject({ spentCents: 650 });
    expect(removeSynced(done.data, 'Spare')).toMatchObject({ removed: 0 });
    expect(removeSynced(loaded, 'No Such Account').data).toBe(loaded);
  });

  it('a removed row stays removed after a re-pull, even one that still reports it', () => {
    const done = removeSynced(loaded, 'Spare').data;
    // the app remembers each removed row as deleted
    const kept: AppData = {
      ...done,
      tombstones: [...done.tombstones, ...charges.slice(0, 2).map((c) => ({ collection: 'transactions' as const, id: c.id, deletedAt: '2026-12-08T10:00:00.000Z', deletedBy: 'me' }))],
    };
    const again = takePurchases(kept, feed(...charges.map((c) => ({ ...c, pending: false }))), today);
    expect(again).toMatchObject({ added: 0, changed: 0 });
    expect(again.data.transactions.map((t) => t.id).sort()).toEqual(kept.transactions.map((t) => t.id).sort());
    // and with the account switched off, its charges are not in the pull at all
    expect(takePurchases(kept, feed(charges[2]), today).data).toBe(kept);
  });

  it('a reply that does not say counts as syncing on', () => {
    expect(syncsCharges({})).toBe(true);
    expect(syncsCharges({ syncCharges: true })).toBe(true);
    expect(syncsCharges({ syncCharges: false })).toBe(false);
  });
});
