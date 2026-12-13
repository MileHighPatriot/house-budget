// Card purchases read from the connected bank. Every name, word and amount
// here is made up.

import { describe, expect, it } from 'vitest';
import { randomId, remove, setOccurrenceStatus, upsert } from '../src/lib/actions';
import type { BankPurchase, PurchaseFeed } from '../src/lib/bank';
import { takePurchases } from '../src/lib/bankPurchases';
import { forecast } from '../src/lib/forecast';
import { safeToSpend } from '../src/lib/safeToSpend';
import { addCharge, removeCharge } from '../src/lib/tabCharges';
import { BANK_BATCH, PENDING_BATCH, tabPeriod } from '../src/lib/tabs';
import type { AppData, Obligation } from '../src/lib/types';
import {
  maskLongDigits, purchaseId, toPurchase, uniquePurchases,
} from '../supabase/functions/house-budget-bank/logic';
import { cents, seed } from './helpers';

const FRI = '2026-12-04';
const today = '2026-12-08';
const weekly = (name: string, dollars: number, extra: Partial<Obligation> = {}): Obligation => ({
  id: randomId(), name, kind: 'expense', amountCents: cents(dollars), amountStatus: 'estimate',
  schedule: { type: 'weekly', date: FRI }, includeInForecast: true, review: 'done', status: 'active',
  startDate: FRI, notes: '', ...extra,
});
const withBills = (...bills: Obligation[]): AppData => bills.reduce((d, b) => upsert(d, 'obligations', b), seed());
let n = 0;
const bought = (date: string, dollars: number, description: string, extra: Partial<BankPurchase> = {}): BankPurchase => ({
  id: `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}`, date, cents: cents(dollars), description, pending: false, account: 'Checking', ...extra,
});
const feed = (...rows: BankPurchase[]): PurchaseFeed => ({ since: '2026-11-24', rows });

describe('what the server makes of a reported transaction', () => {
  const home = 'household-one';

  it('keeps money out, the day it was bought, and a masked description', async () => {
    const p = await toPurchase(home, {
      transaction_id: 'abc', account_id: 'acct', amount: 12.34, date: '2026-12-07', authorized_date: '2026-12-05',
      name: 'CORNER SHOP 123456 DENVER', merchant_name: 'Corner Shop', pending: false,
    }, 'Checking');
    expect(p).toMatchObject({ date: '2026-12-05', cents: 1234, description: 'CORNER SHOP #### DENVER', pending: false, account: 'Checking' });
    expect(p!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(JSON.stringify(p)).not.toContain('abc');
    expect(JSON.stringify(p)).not.toContain('acct');
  });

  it('adds the merchant name when the description does not hold it', async () => {
    const p = await toPurchase(home, { transaction_id: 'a', amount: 5, date: '2026-12-05', name: 'POS DEBIT 99', merchant_name: 'Bean Hut' }, '');
    expect(p!.description).toBe('POS DEBIT 99 Bean Hut');
  });

  it('keeps money in as a minus, and leaves out anything for nothing or without a day or an id', async () => {
    expect(await toPurchase(home, { transaction_id: 'a', amount: -40, date: '2026-12-05', name: 'REFUND' }, 'Checking'))
      .toMatchObject({ cents: -4000, date: '2026-12-05', description: 'REFUND', pending: false });
    expect(await toPurchase(home, { transaction_id: 'a', amount: 0, date: '2026-12-05' }, '')).toBeNull();
    expect(await toPurchase(home, { transaction_id: 'a', amount: 4, date: 'soon' }, '')).toBeNull();
    expect(await toPurchase(home, { amount: 4, date: '2026-12-05' }, '')).toBeNull();
  });

  it('gives a posted purchase the id it had while pending', async () => {
    const pending = await toPurchase(home, { transaction_id: 'p1', amount: 9, date: '2026-12-05', pending: true }, '');
    const posted = await toPurchase(home, { transaction_id: 't9', pending_transaction_id: 'p1', amount: 9.5, date: '2026-12-05' }, '');
    expect(posted!.id).toBe(pending!.id);
    expect(uniquePurchases([pending!, posted!])).toEqual([posted]);
    expect(uniquePurchases([posted!, pending!])).toEqual([posted]);
  });

  it('makes the same id every time, and a different one per household', async () => {
    expect(await purchaseId(home, 'x')).toBe(await purchaseId(home, 'x'));
    expect(await purchaseId(home, 'x')).not.toBe(await purchaseId('household-two', 'x'));
    expect(await purchaseId(home, 'x')).not.toBe(await purchaseId(home, 'y'));
  });

  it('masks any run of four or more digits', () => {
    expect(maskLongDigits('SHOP x1234  AISLE 12')).toBe('SHOP #### AISLE 12');
    expect(maskLongDigits(null)).toBe('');
  });
});

describe('purchases from the bank', () => {
  const snacks = weekly('Snacks', 40, { tabFrom: FRI, matchWords: ['CORNER SHOP'] });
  const power = weekly('Car power', 25, { tabFrom: FRI, matchWords: ['VOLT FASTCHARGE'] });
  const start = withBills(snacks, power);

  it('keeps every charge, and puts the ones that match a tab on its week', () => {
    const a = bought('2026-12-05', 6.5, 'CORNER SHOP #### DENVER');
    const b = bought('2026-12-07', 11.4, 'VOLT FASTCHARGE STATION', { pending: true });
    const other = bought('2026-12-06', 80, 'BIG GROCER');
    const loan = bought('2026-12-06', 310, 'VOLT MOTORS AUTO LOAN PMT');
    const took = takePurchases(start, feed(a, b, other, loan), today);
    expect(took).toMatchObject({ added: 4, changed: 0, removed: 0, linked: 0 });
    expect(took.data.transactions.map((t) => t.id).sort()).toEqual([a.id, b.id, other.id, loan.id].sort());
    expect(took.data.matches.map((m) => m.rowId).sort()).toEqual([a.id, b.id].sort());
    expect(took.logged.map((l) => [l.name, l.cents])).toEqual([['Snacks', 650], ['Car power', 1140]]);
    expect(tabPeriod(took.data, snacks.id, today)).toMatchObject({ spentCents: 650, leftCents: 3350 });
    const w = tabPeriod(took.data, power.id, today)!;
    expect(w.charges[0]).toMatchObject({ fromBank: true, pending: true, description: 'VOLT FASTCHARGE STATION' });
    expect(took.data.transactions.find((t) => t.id === b.id)!.batch).toBe(PENDING_BATCH);
    expect(took.data.transactions.find((t) => t.id === a.id)!.batch).toBe(BANK_BATCH);
  });

  it('keeps a purchase in a week that was settled by hand as an entry, off the tab', () => {
    const paid = setOccurrenceStatus(start, power.id, FRI, 'paid');
    const took = takePurchases(paid, feed(bought('2026-12-05', 8, 'VOLT FASTCHARGE'), bought('2026-12-06', 6.5, 'CORNER SHOP')), today);
    expect(took.added).toBe(2);
    expect(took.logged.map((l) => l.name)).toEqual(['Snacks']);
    expect(took.data.matches).toHaveLength(1);
  });

  it('brings a purchase in once, however often the bank reports it', () => {
    const a = bought('2026-12-05', 6.5, 'CORNER SHOP');
    const once = takePurchases(start, feed(a), today);
    const twice = takePurchases(once.data, feed(a), today);
    expect(twice).toMatchObject({ added: 0, changed: 0, removed: 0, logged: [] });
    expect(twice.data).toBe(once.data);
  });

  it('keeps charges as plain entries when no tab counts purchases', () => {
    const plain = withBills(weekly('Snacks', 40, { tabFrom: FRI }), weekly('Other', 10, { matchWords: ['CORNER SHOP'] }));
    const took = takePurchases(plain, feed(bought('2026-12-05', 6.5, 'CORNER SHOP')), today);
    expect(took).toMatchObject({ added: 1, logged: [] });
    expect(took.data.matches).toEqual(plain.matches);
  });

  it('keeps a purchase from before the tab began or dated after today off the tab', () => {
    const took = takePurchases(start, feed(bought('2026-12-03', 5, 'CORNER SHOP'), bought('2026-12-09', 5, 'CORNER SHOP')), today);
    expect(took).toMatchObject({ added: 2, logged: [] });
    expect(tabPeriod(took.data, snacks.id, today)!.spentCents).toBe(0);
  });

  it('follows a pending purchase when it posts with a tip or on another day', () => {
    const p = bought('2026-12-05', 20, 'CORNER SHOP', { pending: true });
    const first = takePurchases(start, feed(p), today);
    const posted = takePurchases(first.data, feed({ ...p, cents: 2350, pending: false }), today);
    expect(posted).toMatchObject({ added: 0, changed: 1 });
    expect(posted.data.transactions).toHaveLength(1);
    expect(tabPeriod(posted.data, snacks.id, today)).toMatchObject({ spentCents: 2350 });
    expect(tabPeriod(posted.data, snacks.id, today)!.charges[0].pending).toBeUndefined();
    // a purchase that moves into another week moves on the tab too
    const later = takePurchases(posted.data, feed({ ...p, cents: 2350, pending: false, date: '2026-12-11' }), '2026-12-12');
    expect(tabPeriod(later.data, snacks.id, '2026-12-08', '2026-12-12')!.spentCents).toBe(0);
    expect(tabPeriod(later.data, snacks.id, '2026-12-12')!.spentCents).toBe(2350);
  });

  it('takes out a pending purchase the bank dropped, and never a posted one', () => {
    const hold = bought('2026-12-05', 1, 'CORNER SHOP', { pending: true });
    const real = bought('2026-12-06', 6.5, 'CORNER SHOP');
    const first = takePurchases(start, feed(hold, real), today);
    // an empty answer from the bank takes nothing out
    expect(takePurchases(first.data, feed(), today)).toMatchObject({ removed: 0 });
    const next = takePurchases(first.data, feed(real), today);
    expect(next.removed).toBe(1);
    expect(next.data.transactions.map((t) => t.id)).toEqual([real.id]);
    expect(next.data.matches.map((m) => m.rowId)).toEqual([real.id]);
    // an old pending row outside what the bank was asked for is left alone
    const old = takePurchases(first.data, { since: '2026-12-06', rows: [real] }, today);
    expect(old.removed).toBe(0);
  });

  it('does not bring back a purchase that was deleted here', () => {
    const a = bought('2026-12-05', 6.5, 'CORNER SHOP');
    const first = takePurchases(start, feed(a), today);
    const gone: AppData = {
      ...remove(first.data, 'transactions', a.id),
      tombstones: [{ collection: 'transactions', id: a.id, deletedAt: '2026-12-08T10:00:00.000Z', deletedBy: 'me' }],
    };
    expect(takePurchases(gone, feed(a), today).added).toBe(0);
  });

  it('leaves a purchase taken off its tab off it', () => {
    const a = bought('2026-12-05', 6.5, 'CORNER SHOP');
    const undone = removeCharge(takePurchases(start, feed(a), today).data, a.id);
    const again = takePurchases(undone, feed(a), today);
    expect(again.logged).toEqual([]);
    expect(tabPeriod(again.data, snacks.id, today)!.spentCents).toBe(0);
  });

  it('takes the place of the same purchase typed in earlier', () => {
    const typed = addCharge(start, snacks.id, { date: '2026-12-05', cents: 650, note: 'after work' }, today) as AppData;
    const a = bought('2026-12-06', 6.5, 'CORNER SHOP');
    const took = takePurchases(typed, feed(a), today);
    expect(took.logged[0]).toMatchObject({ joined: true });
    expect(took.data.transactions).toHaveLength(1);
    expect(took.data.transactions[0]).toMatchObject({ id: a.id, note: 'after work' });
    expect(tabPeriod(took.data, snacks.id, today)!.spentCents).toBe(650);
  });

  it('does not move safe to spend when the balance already fell by the purchase', () => {
    const a = bought('2026-12-07', 15, 'CORNER SHOP');
    const took = takePurchases(start, feed(a), today).data;
    const lower: AppData = { ...took, accounts: [{ ...took.accounts[0], balanceAsOf: '2026-12-08T07:00', balanceCents: took.accounts[0].balanceCents - 1500 }] };
    const before: AppData = { ...start, accounts: [{ ...start.accounts[0], balanceAsOf: '2026-12-08T07:00' }] };
    expect(safeToSpend(lower, today).cents).toBe(safeToSpend(before, today).cents);
    expect(forecast(lower, today).at(-1)!.balanceCents).toBe(forecast(before, today).at(-1)!.balanceCents);
  });
});
