// Running tabs: a weekly bill spent a little at a time. Every name and amount
// here is made up.

import { describe, expect, it } from 'vitest';
import { randomId, setOccurrenceStatus, upsert } from '../src/lib/actions';
import { bankCheckedAt, forgetBankChecked, noteBankChecked, watchBankChecked } from '../src/lib/bank';
import { addDays } from '../src/lib/dates';
import { estimateWeeks, fillFromDue } from '../src/lib/estimate';
import { forecast, monthSummary } from '../src/lib/forecast';
import { confirmMatch } from '../src/lib/match';
import { ROW_LEVEL, rereadAfterUpgrade } from '../src/lib/remote/engine';
import { fromRow, toRow, type Row } from '../src/lib/remote/rows';
import { safeToSpend } from '../src/lib/safeToSpend';
import { occurrences, flagsFor } from '../src/lib/schedule';
import { monthSpending, spendTotal } from '../src/lib/spending';
import { addCharge, autoLog, editCharge, removeCharge } from '../src/lib/tabCharges';
import { carriedLine, freshLine, pendingCharges, tabLine, tabPeriod, tabsNow, tabsOver, tabWeek, tabWeekStart } from '../src/lib/tabs';
import type { AppData, Obligation, Transaction } from '../src/lib/types';
import { cents, seed } from './helpers';

const FRI = '2026-12-04'; // a Friday: the made-up tabs run Friday to Thursday
const NEXT = '2026-12-11';
const THIRD = '2026-12-18';

function weekly(name: string, dollars: number, extra: Partial<Obligation> = {}): Obligation {
  return {
    id: randomId(), name, kind: 'expense', amountCents: cents(dollars), amountStatus: 'estimate',
    schedule: { type: 'weekly', date: FRI }, includeInForecast: true, review: 'done', status: 'active',
    startDate: FRI, notes: '', ...extra,
  };
}
const withBills = (...bills: Obligation[]): AppData => bills.reduce((d, b) => upsert(d, 'obligations', b), seed());
const charge = (data: AppData, ob: Obligation, date: string, dollars: number, today: string, note = ''): AppData => {
  const next = addCharge(data, ob.id, { date, cents: cents(dollars), note }, today);
  if (typeof next === 'string') throw new Error(next);
  return next;
};
let n = 0;
const bankRow = (date: string, dollars: number, description: string): Transaction => ({
  id: randomId(), date, amountCents: -cents(dollars), note: '', description, source: 'import',
  accountNickname: 'Checking', dedupeKey: `k${n++}`,
});
const outsFor = (data: AppData, today: string, id: string, from: string, to: string) =>
  forecast(data, today).filter((d) => d.date >= from && d.date <= to).flatMap((d) => d.outs.filter((o) => o.obligationId === id).map((o) => ({ date: d.date, cents: o.cents, label: o.label })));

describe('a running tab week', () => {
  const snacks = weekly('Snacks', 40, { tabFrom: FRI });

  it('shows what is spent and what is left', () => {
    let d = withBills(snacks);
    d = charge(d, snacks, '2026-12-05', 15, '2026-12-08');
    const w = tabWeek(d, snacks.id, FRI, '2026-12-08')!;
    expect(w).toMatchObject({ start: FRI, end: '2026-12-10', baseCents: 4000, allowanceCents: 4000, spentCents: 1500, leftCents: 2500, overCents: 0, ended: false });
    expect(tabLine(w)).toBe('$15.00 of $40.00 spent, $25.00 left');
    expect(w.charges).toHaveLength(1);
  });

  it('goes red when the charges pass the allowance', () => {
    let d = withBills(snacks);
    d = charge(d, snacks, '2026-12-05', 30, '2026-12-08');
    d = charge(d, snacks, '2026-12-07', 15, '2026-12-08');
    const w = tabWeek(d, snacks.id, FRI, '2026-12-08')!;
    expect(w).toMatchObject({ spentCents: 4500, leftCents: 0, overCents: 500 });
    expect(tabLine(w)).toBe('$45.00 of $40.00 spent, $5.00 over');
    expect(tabsOver(d, '2026-12-08')).toEqual([{ obligationId: snacks.id, name: 'Snacks', weekStart: FRI, overCents: 500 }]);
    // the alert is for this week only: it is gone once the week has ended
    expect(tabsOver(d, '2026-12-11')).toEqual([]);
  });

  it('is never overdue and needs no marking as paid: it is done when its last day passes', () => {
    const d = charge(withBills(snacks), snacks, '2026-12-05', 15, '2026-12-08');
    const during = occurrences(d, FRI, FRI, '2026-12-08').find((o) => o.obligationId === snacks.id)!;
    expect(during.status).toBe('unpaid');
    expect(flagsFor(during, '2026-12-08').overdue).toBe(false);
    expect(during).toMatchObject({ amountCents: 4000, remainingCents: 2500, partlyPaidCents: 1500 });
    expect(during.payments).toEqual([{ date: FRI, cents: 2500 }]);
    const after = occurrences(d, FRI, FRI, NEXT).find((o) => o.obligationId === snacks.id)!;
    expect(after).toMatchObject({ status: 'paid', remainingCents: 0, paidCents: 1500 });
    expect(after.payments).toEqual([]);
    expect(tabLine(after.tab!)).toBe('$15.00 of $40.00 spent, week ended');
  });

  it('starts with the week it is switched on in: earlier weeks stay as they were', () => {
    const late = weekly('Snacks', 40, { tabFrom: '2026-12-13' });
    const d = withBills(late);
    const list = occurrences(d, FRI, THIRD, '2026-12-14').filter((o) => o.obligationId === late.id);
    expect(list.map((o) => [o.dueDate, !!o.tab])).toEqual([[FRI, false], [NEXT, true], [THIRD, true]]);
    expect(typeof addCharge(d, late.id, { date: '2026-12-06', cents: 500, note: '' }, '2026-12-14')).toBe('string');
  });

  it('leaves a week settled by hand alone', () => {
    const d = setOccurrenceStatus(withBills(snacks), snacks.id, FRI, 'skipped');
    expect(tabWeek(d, snacks.id, FRI, '2026-12-08')).toBeUndefined();
    const occ = occurrences(d, FRI, FRI, '2026-12-08').find((o) => o.obligationId === snacks.id)!;
    expect(occ.tab).toBeUndefined();
    expect(occ.status).toBe('skipped');
    expect(typeof addCharge(d, snacks.id, { date: '2026-12-05', cents: 500, note: '' }, '2026-12-08')).toBe('string');
  });

  it('is only for weekly bills, and old data with no switch is untouched', () => {
    const monthly: Obligation = { ...weekly('Monthly thing', 40, { tabFrom: FRI }), schedule: { type: 'monthly', day: 4 } };
    const plain = weekly('Plain weekly', 40);
    const d = withBills(monthly, plain);
    for (const occ of occurrences(d, FRI, '2027-01-31', '2026-12-08')) expect(occ.tab).toBeUndefined();
    expect(pendingCharges(d, '2026-12-08')).toEqual([]);
  });
});

describe('leftover', () => {
  it('goes back by default: nothing is carried into the next week', () => {
    const snacks = weekly('Snacks', 40, { tabFrom: FRI });
    const d = charge(withBills(snacks), snacks, '2026-12-05', 15, '2026-12-12');
    expect(tabWeek(d, snacks.id, FRI, '2026-12-12')).toMatchObject({ ended: true, leftCents: 2500, carriedOutCents: 0 });
    expect(tabWeek(d, snacks.id, NEXT, '2026-12-12')).toMatchObject({ carriedInCents: 0, allowanceCents: 4000 });
  });

  it('rolls over once the week has ended, and shows what was carried', () => {
    const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
    const d = charge(withBills(coffee), coffee, '2026-12-06', 18, '2026-12-12');
    // while the week is open the leftover is still this week's to spend
    expect(tabWeek(d, coffee.id, NEXT, '2026-12-09')).toMatchObject({ carriedInCents: 0, allowanceCents: 3000 });
    const next = tabWeek(d, coffee.id, NEXT, '2026-12-12')!;
    expect(next).toMatchObject({ carriedInCents: 1200, allowanceCents: 4200, leftCents: 4200 });
    expect(carriedLine(next)).toBe('$30.00 + $12.00 carried');
    const occ = occurrences(d, NEXT, NEXT, '2026-12-12').find((o) => o.obligationId === coffee.id)!;
    expect(occ.amountCents).toBe(4200);
  });

  it('takes an overspend off next week straight away, and keeps what is still owed', () => {
    const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
    let d = charge(withBills(coffee), coffee, '2026-12-06', 38, '2026-12-08');
    expect(tabWeek(d, coffee.id, NEXT, '2026-12-08')).toMatchObject({ carriedInCents: -800, allowanceCents: 2200 });
    expect(carriedLine(tabWeek(d, coffee.id, NEXT, '2026-12-08')!)).toBe('$30.00 less $8.00 over from before');
    // the two weeks together stay on budget in the forecast
    const total = outsFor(d, '2026-12-08', coffee.id, FRI, '2026-12-17').reduce((s, o) => s + o.cents, 0);
    expect(total).toBe(6000);
    d = charge(d, coffee, '2026-12-07', 40, '2026-12-08');
    const next = tabWeek(d, coffee.id, NEXT, '2026-12-08')!;
    expect(next).toMatchObject({ carriedInCents: -4800, allowanceCents: 0, leftCents: 0 });
    // what went past zero comes off the week after too: 78 spent against 30 a week
    expect(tabWeek(d, coffee.id, THIRD, '2026-12-08')).toMatchObject({ carriedInCents: -1800, allowanceCents: 1200 });
    expect(tabWeek(d, coffee.id, addDays(THIRD, 7), '2026-12-08')).toMatchObject({ carriedInCents: 0, allowanceCents: 3000 });
  });

  it('carries an overspend bigger than a week in full, over two and three weeks', () => {
    const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
    const d = charge(withBills(coffee), coffee, '2026-12-06', 100, '2026-12-08');
    const at = (start: string, today: string) => tabWeek(d, coffee.id, start, today)!;
    for (const today of ['2026-12-08', '2027-01-20']) {
      expect(at(FRI, today)).toMatchObject({ overCents: 7000, carriedOutCents: -7000 });
      expect(at(NEXT, today)).toMatchObject({ carriedInCents: -7000, allowanceCents: 0, leftCents: 0, overCents: 0, carriedOutCents: -4000 });
      expect(at(THIRD, today)).toMatchObject({ carriedInCents: -4000, allowanceCents: 0, carriedOutCents: -1000 });
      expect(at(addDays(THIRD, 7), today)).toMatchObject({ carriedInCents: -1000, allowanceCents: 2000 });
    }
    // a later purchase in a week with nothing to spend is all over, and is carried on top
    const more = charge(d, coffee, '2026-12-12', 5, '2026-12-12');
    expect(tabWeek(more, coffee.id, NEXT, '2026-12-12')).toMatchObject({ allowanceCents: 0, overCents: 500, carriedOutCents: -4500 });
    // five weeks of the bill still come to five weeks of its amount: the overspend is paid down, not lost
    const total = outsFor(d, '2026-12-08', coffee.id, FRI, '2027-01-07').reduce((s, o) => s + o.cents, 0);
    expect(total).toBe(5 * 3000);
    // with leftover going back, nothing is carried at all
    const back = weekly('Tea', 30, { tabFrom: FRI });
    const b = charge(withBills(back), back, '2026-12-06', 100, '2026-12-08');
    expect(tabWeek(b, back.id, NEXT, '2026-12-08')).toMatchObject({ carriedInCents: 0, allowanceCents: 3000 });
  });

  it('keeps a carried amount when the next week has no allowance of its own', () => {
    const coffee = weekly('Coffee', 30, {
      tabFrom: FRI, tabRollover: true, amountChanges: [{ from: NEXT, amountCents: 0, amountStatus: 'confirmed' }],
    });
    const d = charge(withBills(coffee), coffee, '2026-12-06', 18, '2026-12-20');
    expect(tabWeek(d, coffee.id, NEXT, '2026-12-20')).toMatchObject({ baseCents: 0, carriedInCents: 1200, allowanceCents: 1200, ended: true, carriedOutCents: 1200 });
    // unspent, it keeps rolling until it is spent
    expect(tabWeek(d, coffee.id, THIRD, '2026-12-20')).toMatchObject({ baseCents: 0, carriedInCents: 1200, allowanceCents: 1200, leftCents: 1200 });
  });

  it('passes what was carried over a week that was skipped by hand', () => {
    const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
    let d = charge(withBills(coffee), coffee, '2026-12-06', 18, '2026-12-20');
    d = setOccurrenceStatus(d, coffee.id, NEXT, 'skipped');
    expect(tabWeek(d, coffee.id, THIRD, '2026-12-20')).toMatchObject({ carriedInCents: 1200, allowanceCents: 4200 });
  });
});

describe('the forecast', () => {
  const snacks = weekly('Snacks', 40, { tabFrom: FRI });

  it('is the same as before for a tab with no charges', () => {
    const today = '2026-12-05';
    const off = withBills({ ...snacks, tabFrom: undefined });
    const on = withBills(snacks);
    expect(forecast(on, today).map((d) => d.balanceCents)).toEqual(forecast(off, today).map((d) => d.balanceCents));
    expect(safeToSpend(on, today).cents).toBe(safeToSpend(off, today).cents);
  });

  it('takes a logged charge out on its day and keeps only what is left on the due day', () => {
    const d = charge(withBills(snacks), snacks, '2026-12-06', 15, '2026-12-08');
    expect(outsFor(d, '2026-12-08', snacks.id, FRI, '2026-12-10')).toEqual([
      { date: FRI, cents: 2500, label: 'Snacks (rest)' },
      { date: '2026-12-06', cents: 1500, label: 'Snacks (spent)' },
    ]);
  });

  it('does not move the total while the week is on budget, and moves it the day it goes over', () => {
    const today = '2026-12-08';
    const none = withBills(snacks);
    const under = charge(none, snacks, '2026-12-06', 15, today);
    const over = charge(under, snacks, '2026-12-07', 31, today);
    const end = (data: AppData) => forecast(data, today).at(-1)!.balanceCents;
    expect(end(under)).toBe(end(none));
    expect(end(over)).toBe(end(none) - 600);
    expect(safeToSpend(over, today).horizonLow.cents).toBe(safeToSpend(none, today).horizonLow.cents - 600);
  });

  it('counts a charge once when the balance was read after it', () => {
    let d = charge(withBills(snacks), snacks, '2026-12-06', 15, '2026-12-08');
    d = { ...d, accounts: [{ ...d.accounts[0], balanceAsOf: '2026-12-07T09:00' }] };
    expect(tabWeek(d, snacks.id, FRI, '2026-12-08')!.charges[0].inBalance).toBe(true);
    // the balance already holds the charge: only what is left still comes out, on the day the forecast starts
    expect(outsFor(d, '2026-12-08', snacks.id, '2026-12-01', '2026-12-10')).toEqual([{ date: '2026-12-07', cents: 2500, label: 'Snacks (rest)' }]);
    expect(pendingCharges(d, '2026-12-08')).toEqual([]);
  });

  it('does not take money out twice when the bank balance already dropped by the purchase', () => {
    // bought and logged on the day the balance was read: the balance has it, so only what is left is planned
    const today = '2026-12-08';
    const at = (data: AppData): AppData => ({ ...data, accounts: [{ ...data.accounts[0], balanceAsOf: '2026-12-08T07:00' }] });
    const none = at(withBills(snacks));
    const bought = at(charge(withBills(snacks), snacks, '2026-12-08', 15, today));
    expect(pendingCharges(bought, today)).toEqual([]);
    const end = (data: AppData) => forecast(data, today).at(-1)!.balanceCents;
    // the same starting balance with $15 logged ends $15 higher: left shrank, nothing else came out
    expect(end(bought)).toBe(end(none) + 1500);
    // so when the real balance is $15 lower, the forecast and safe to spend do not move at all
    const lower: AppData = { ...bought, accounts: [{ ...bought.accounts[0], balanceCents: bought.accounts[0].balanceCents - 1500 }] };
    expect(forecast(lower, today).map((d) => d.balanceCents).slice(1)).toEqual(forecast(none, today).map((d) => d.balanceCents).slice(1));
    expect(safeToSpend(lower, today).cents).toBe(safeToSpend(none, today).cents);
    // past the allowance, the balance drop is the only place the extra shows: it is not taken out again
    const over = at(charge(charge(withBills(snacks), snacks, '2026-12-08', 15, today), snacks, '2026-12-08', 31, today));
    expect(outsFor(over, today, snacks.id, '2026-12-01', '2026-12-10')).toEqual([]);
  });

  it('uses up exactly the allowance with nothing left and nothing over', () => {
    const d = charge(charge(withBills(snacks), snacks, '2026-12-05', 15, '2026-12-08'), snacks, '2026-12-06', 25, '2026-12-08');
    const w = tabPeriod(d, snacks.id, '2026-12-08')!;
    expect(w).toMatchObject({ spentCents: 4000, leftCents: 0, overCents: 0 });
    expect(w.charges.map((c) => c.id).sort()).toEqual(d.transactions.map((t) => t.id).sort());
    expect(tabLine(w)).toBe('$40.00 of $40.00 spent, $0.00 left');
    expect(tabsOver(d, '2026-12-08')).toEqual([]);
    expect(tabsNow(d, '2026-12-08').map((t) => [t.obligation.name, t.week.start, t.week.leftCents])).toEqual([['Snacks', FRI, 0]]);
  });

  it('keeps a weekly bill that is not a tab byte for byte the same', () => {
    const today = '2026-12-08';
    const plain = weekly('Plain weekly', 35);
    const before = withBills(plain);
    const after = charge(withBills(plain, snacks), snacks, '2026-12-06', 15, today);
    const mine = (data: AppData) => JSON.stringify(forecast(data, today).map((day) => day.outs.filter((o) => o.obligationId === plain.id)));
    expect(mine(after)).toBe(mine(before));
    const occ = (data: AppData) => JSON.stringify(occurrences(data, '2026-11-01', '2027-03-01', today).filter((o) => o.obligationId === plain.id));
    expect(occ(after)).toBe(occ(before));
  });

  it('forecasts nothing more for a week that has ended', () => {
    const d = charge(withBills(snacks), snacks, '2026-12-06', 15, '2026-12-12');
    expect(outsFor(d, '2026-12-12', snacks.id, '2026-11-28', '2026-12-10')).toEqual([{ date: '2026-12-06', cents: 1500, label: 'Snacks (spent)' }]);
  });

  it('leaves every bill that is not a tab exactly as it was', () => {
    const today = '2026-12-08';
    const base = seed();
    const d = charge(charge(withBills(snacks), snacks, '2026-12-06', 15, today), snacks, '2026-12-07', 40, today);
    const others = (data: AppData) => forecast(data, today).map((day) => day.outs.filter((o) => o.obligationId !== snacks.id));
    expect(others(d)).toEqual(others(base));
    expect(forecast(d, today).map((day) => day.ins)).toEqual(forecast(base, today).map((day) => day.ins));
    const plain = (data: AppData) => occurrences(data, '2026-11-01', '2027-02-28', today).filter((o) => o.obligationId !== snacks.id);
    expect(plain(d)).toEqual(plain(base));
  });

  it('matches the worksheet when it is filled from Due', () => {
    const today = '2026-12-08';
    const d = charge(withBills(snacks), snacks, '2026-12-06', 15, today);
    const weeks = estimateWeeks(d, fillFromDue(d, today), today, 6);
    const days = new Map(forecast(d, today).map((day) => [day.date, day.balanceCents]));
    for (const w of weeks) expect(w.leftCents).toBe(days.get(w.end));
  });
});

describe('every screen agrees, to the cent', () => {
  const today = '2026-12-16';
  const snacks = weekly('Snacks', 40, { tabFrom: FRI });
  const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
  let d = withBills(snacks, coffee);
  d = charge(d, snacks, '2026-12-05', 15, today);
  d = charge(d, snacks, '2026-12-09', 10, today);
  d = charge(d, snacks, '2026-12-12', 22, today);
  d = charge(d, snacks, '2026-12-15', 25, today);
  d = charge(d, coffee, '2026-12-06', 20, today);
  d = charge(d, coffee, '2026-12-14', 12, today);
  const base = seed();

  it('the Due lines', () => {
    const line = (id: string, week: string) => tabLine(occurrences(d, week, week, today).find((o) => o.obligationId === id)!.tab!);
    expect(line(snacks.id, FRI)).toBe('$25.00 of $40.00 spent, week ended');
    expect(line(snacks.id, NEXT)).toBe('$47.00 of $40.00 spent, $7.00 over');
    expect(line(coffee.id, FRI)).toBe('$20.00 of $30.00 spent, week ended');
    expect(line(coffee.id, NEXT)).toBe('$12.00 of $40.00 spent, $28.00 left');
    expect(tabsOver(d, today).map((t) => [t.name, t.overCents])).toEqual([['Snacks', 700]]);
  });

  it('the forecast for the week', () => {
    const week = (id: string) => outsFor(d, today, id, NEXT, '2026-12-17').reduce((s, o) => s + o.cents, 0);
    const s = tabWeek(d, snacks.id, NEXT, today)!;
    const c = tabWeek(d, coffee.id, NEXT, today)!;
    expect(week(snacks.id)).toBe(4700);
    expect(week(snacks.id)).toBe(s.spentCents + s.leftCents);
    expect(week(coffee.id)).toBe(4000);
    expect(week(coffee.id)).toBe(c.spentCents + c.leftCents);
  });

  it('the month totals, the charts and safe to spend', () => {
    // December: Snacks 25 + 47 + 40 + 40, Coffee 20 + 40 + 30 + 30
    const expected = cents(152) + cents(120);
    const month = '2026-12';
    expect(monthSummary(d, month, today).outCents - monthSummary(base, month, today).outCents).toBe(expected);
    expect(spendTotal(monthSpending(d, month, today)) - spendTotal(monthSpending(base, month, today))).toBe(expected);
    expect(spendTotal(monthSpending(d, month, today))).toBe(monthSummary(d, month, today).outCents);
    // the balance at the end of the month is lower by the same amount
    const on = (data: AppData, date: string) => forecast(data, today).find((day) => day.date === date)!.balanceCents;
    expect(on(base, '2026-12-31') - on(d, '2026-12-31')).toBe(expected);
    // safe to spend reads that same forecast
    const days = forecast(d, today).filter((day) => day.date >= today);
    const safe = safeToSpend(d, today);
    expect(safe.horizonLow.cents).toBe(Math.min(...days.map((day) => day.balanceCents)));
    expect(safe.cents).toBe(Math.max(0, safe.horizonLow.cents - d.settings.cushionCents));
  });

  it('counts each charge once', () => {
    const spent = d.transactions.reduce((s, t) => s - t.amountCents, 0);
    expect(spent).toBe(cents(104));
    expect(monthSummary(d, '2026-12', today).spendingCents - monthSummary(base, '2026-12', today).spendingCents).toBe(cents(104));
    const lines = monthSpending(d, '2026-12', today).flatMap((g) => g.lines).filter((l) => l.label === 'Snacks' || l.label === 'Coffee');
    expect(lines.filter((l) => l.kind === 'paid').reduce((s, l) => s + l.cents, 0)).toBe(cents(104));
    expect(lines.filter((l) => l.kind === 'entry')).toEqual([]);
  });
});

describe('logging charges by hand', () => {
  const snacks = weekly('Snacks', 40, { tabFrom: FRI });
  const today = '2026-12-13';

  it('refuses a day in the future, a zero amount and a bill that is not a tab', () => {
    const d = withBills(snacks, weekly('Plain weekly', 40));
    const plain = d.obligations.find((o) => o.name === 'Plain weekly')!;
    expect(addCharge(d, snacks.id, { date: '2026-12-14', cents: 500, note: '' }, today)).toMatch(/future/);
    expect(addCharge(d, snacks.id, { date: '2026-12-12', cents: 0, note: '' }, today)).toMatch(/more than zero/);
    expect(addCharge(d, plain.id, { date: '2026-12-12', cents: 500, note: '' }, today)).toMatch(/not a spending tab/);
  });

  it('moves a charge to another week when its day changes, and deletes it cleanly', () => {
    let d = charge(withBills(snacks), snacks, '2026-12-12', 9, today, 'corner shop');
    const id = d.transactions[0].id;
    expect(tabWeek(d, snacks.id, NEXT, today)!.spentCents).toBe(900);
    expect(d.transactions[0]).toMatchObject({ note: 'corner shop', amountCents: -900 });
    d = editCharge(d, id, { date: '2026-12-08', cents: 1100, note: '' }, today) as AppData;
    expect(tabWeek(d, snacks.id, NEXT, today)!.spentCents).toBe(0);
    expect(tabWeek(d, snacks.id, FRI, today)!.spentCents).toBe(1100);
    expect(d.matches).toHaveLength(1);
    d = removeCharge(d, id);
    expect(d.transactions).toEqual([]);
    expect(d.matches).toEqual([]);
    expect(tabWeek(d, snacks.id, FRI, today)!.spentCents).toBe(0);
  });

  it('puts a charge in the week of the bill, whatever day that week starts', () => {
    const tue: Obligation = { ...weekly('Tuesday tab', 20, { tabFrom: '2026-12-01', startDate: '2026-12-01' }), schedule: { type: 'weekly', date: '2026-12-01' } };
    expect(tabWeekStart(tue, '2026-12-07')).toBe('2026-12-01');
    expect(tabWeekStart(tue, '2026-12-08')).toBe('2026-12-08');
    const d = charge(withBills(tue), tue, '2026-12-07', 5, today);
    expect(tabWeek(d, tue.id, '2026-12-01', today)).toMatchObject({ end: '2026-12-07', spentCents: 500 });
  });
});

describe('auto-log from bank rows', () => {
  const today = '2026-12-13';
  const snacks = weekly('Snacks', 40, { tabFrom: FRI, matchWords: ['corner shop'] });
  const coffee = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true, matchWords: ['BEAN HUT', 'bean cart'] });
  const start = withBills(snacks, coffee);
  const add = (data: AppData, ...rows: Transaction[]): AppData => ({ ...data, transactions: [...data.transactions, ...rows] });

  it('logs purchases on the tab whose keyword is in the description', () => {
    const a = bankRow('2026-12-05', 6.5, 'CORNER SHOP #XXXX DENVER');
    const b = bankRow('2026-12-12', 4.25, 'sq *bean hut');
    const { data, logged } = autoLog(add(start, a, b), today);
    expect(logged.map((l) => [l.name, l.weekStart, l.cents, l.joined])).toEqual([['Snacks', FRI, 650, false], ['Coffee', NEXT, 425, false]]);
    expect(tabWeek(data, snacks.id, FRI, today)!.charges).toMatchObject([{ id: a.id, cents: 650, fromBank: true }]);
    expect(tabWeek(data, coffee.id, NEXT, today)!.charges).toMatchObject([{ id: b.id, cents: 425, fromBank: true }]);
  });

  it('leaves a row with no keyword alone', () => {
    const { data, logged } = autoLog(add(start, bankRow('2026-12-05', 6.5, 'HARDWARE BARN')), today);
    expect(logged).toEqual([]);
    expect(data.matches).toEqual([]);
  });

  it('joins a typed charge for the same amount within three days, so it is not counted twice', () => {
    let d = charge(start, snacks, '2026-12-10', 6.5, today, 'after work');
    const row = bankRow('2026-12-12', 6.5, 'CORNER SHOP');
    const { data, logged } = autoLog(add(d, row), today);
    expect(logged).toMatchObject([{ joined: true, weekStart: FRI }]);
    // the bank row took the typed charge's place, in the week it was typed in, with its note
    expect(data.transactions.map((t) => t.id)).toEqual([row.id]);
    expect(data.transactions[0].note).toBe('after work');
    expect(tabWeek(data, snacks.id, FRI, today)!.spentCents).toBe(650);
    expect(tabWeek(data, snacks.id, NEXT, today)!.spentCents).toBe(0);
    // a different amount, or more than three days apart, is its own purchase
    d = charge(start, snacks, '2026-12-05', 6.5, today);
    expect(autoLog(add(d, bankRow('2026-12-12', 6.5, 'CORNER SHOP')), today).logged).toMatchObject([{ joined: false }]);
    expect(autoLog(add(d, bankRow('2026-12-06', 7, 'CORNER SHOP')), today).logged).toMatchObject([{ joined: false }]);
  });

  it('does not count a loan or a subscription when the words are specific to the purchase', () => {
    const power = weekly('Car power', 25, { tabFrom: FRI, matchWords: ['VOLT FASTCHARGE'] });
    const d = withBills(power);
    const loan = bankRow('2026-12-05', 310, 'VOLT MOTORS AUTO LOAN PMT');
    const plan = bankRow('2026-12-06', 9.99, 'VOLT CONNECT SUBSCRIPTION');
    const fill = bankRow('2026-12-07', 11.4, 'VOLT FASTCHARGE STATION');
    const { data, logged } = autoLog(add(d, loan, plan, fill), today);
    expect(logged.map((l) => l.rowId)).toEqual([fill.id]);
    expect(tabWeek(data, power.id, FRI, today)!.spentCents).toBe(1140);
    // the brand word alone would have caught all three
    const loose = withBills({ ...power, matchWords: ['VOLT'] });
    expect(autoLog(add(loose, loan, plan, fill), today).logged).toHaveLength(3);
  });

  it('never logs the same row twice', () => {
    const row = bankRow('2026-12-05', 6.5, 'CORNER SHOP');
    const once = autoLog(add(start, row), today);
    const twice = autoLog(once.data, today);
    expect(twice.logged).toEqual([]);
    expect(twice.data.matches).toHaveLength(1);
    expect(tabWeek(twice.data, snacks.id, FRI, today)!.spentCents).toBe(650);
  });

  it('skips a row dated outside any tab week', () => {
    const before = bankRow('2026-12-01', 6.5, 'CORNER SHOP');
    const future = bankRow('2026-12-20', 6.5, 'CORNER SHOP');
    expect(autoLog(add(start, before, future), today).logged).toEqual([]);
  });

  it('skips a row already matched to another bill, money in, and a row that was undone', () => {
    const taken = bankRow('2026-12-05', 6.5, 'CORNER SHOP');
    const rent = start.obligations.find((o) => o.name.startsWith('Rent'))!;
    const matched = confirmMatch(add(start, taken), taken.id, { type: 'bill', obligationId: rent.id, dueDate: '2026-12-01' });
    expect(autoLog(matched, today).logged).toEqual([]);
    const refund: Transaction = { ...bankRow('2026-12-05', 6.5, 'CORNER SHOP REFUND'), amountCents: 650 };
    expect(autoLog(add(start, refund), today).logged).toEqual([]);
    const row = bankRow('2026-12-05', 6.5, 'CORNER SHOP');
    const undone = removeCharge(autoLog(add(start, row), today).data, row.id);
    expect(undone.transactions).toHaveLength(1);
    expect(undone.matches).toEqual([]);
    expect(autoLog(undone, today).logged).toEqual([]);
  });
});

describe('syncing the two new bill fields', () => {
  it('writes and reads them, and leaves them empty on every other bill', () => {
    const on = weekly('Coffee', 30, { tabFrom: FRI, tabRollover: true });
    const row = toRow('obligations', on as never, 'house');
    expect(row).toMatchObject({ tab_from: FRI, tab_rollover: true });
    const back = fromRow('obligations', { ...row, server_updated_at: '2026-12-08T00:00:00Z' } as Row).record!;
    expect(back).toMatchObject({ tabFrom: FRI, tabRollover: true });
    const off = toRow('obligations', weekly('Plain weekly', 30) as never, 'house');
    expect(off).toMatchObject({ tab_from: null, tab_rollover: null });
    const plain = fromRow('obligations', { ...off, server_updated_at: '2026-12-08T00:00:00Z' } as Row).record!;
    expect('tabFrom' in plain || 'tabRollover' in plain).toBe(false);
  });

  it('reads the bills again on a device that pulled them with an older copy of the app', () => {
    const d = seed();
    const old: AppData = { ...d, remote: { ...d.remote, level: 1, cursors: { obligations: 'x', goals: 'y' } } };
    const next = rereadAfterUpgrade(old);
    expect(next.remote.level).toBe(ROW_LEVEL);
    expect(next.remote.cursors).toEqual({ goals: 'y' });
  });
});

describe('a week ahead', () => {
  it('is planned at its full amount until its own week', () => {
    const snacks = weekly('Snacks', 40, { tabFrom: FRI });
    const d = withBills(snacks);
    const far = addDays(FRI, 28);
    const occ = occurrences(d, far, far, '2026-12-08').find((o) => o.obligationId === snacks.id)!;
    expect(occ).toMatchObject({ status: 'unpaid', amountCents: 4000, remainingCents: 4000 });
    expect(occ.payments).toEqual([{ date: far, cents: 4000 }]);
  });
});

describe('a charge made on the day the balance was read', () => {
  const snacks = weekly('Snacks', 40, { tabFrom: FRI });
  const today = '2026-12-08';
  // the balance was read at 10:00 in Denver, which is 17:00 UTC
  const at = (data: AppData, cents = data.accounts[0].balanceCents): AppData =>
    ({ ...data, accounts: [{ ...data.accounts[0], balanceAsOf: '2026-12-08T10:00', balanceCents: cents }] });
  const bought = (boughtAt?: string): Transaction => ({ ...bankRow('2026-12-08', 15, 'CORNER SHOP'), ...(boughtAt ? { boughtAt } : {}) });
  const on = (row: Transaction): AppData =>
    confirmMatch({ ...withBills(snacks), transactions: [row] }, row.id, { type: 'bill', obligationId: snacks.id, dueDate: FRI });
  const end = (data: AppData) => forecast(data, today).at(-1)!.balanceCents;
  const none = at(withBills(snacks));

  it('bought after the balance was read: it comes out once, on top of what is left', () => {
    const d = at(on(bought('2026-12-08T19:30:00.000Z'))); // 12:30 in Denver
    expect(pendingCharges(d, today).map((p) => p.charge.cents)).toEqual([1500]);
    const outs = outsFor(d, today, snacks.id, '2026-12-01', '2026-12-10');
    expect(outs).toHaveLength(2);
    expect(outs).toEqual(expect.arrayContaining([
      { date: today, cents: 2500, label: 'Snacks (rest)' }, { date: today, cents: 1500, label: 'Snacks (spent)' },
    ]));
    // the balance has not dropped yet, so the week still takes its whole amount: nothing lost, nothing twice
    expect(end(d)).toBe(end(none));
    // once the balance is read again, later that day, it is in the balance and no longer an outflow
    const later: AppData = { ...d, accounts: [{ ...d.accounts[0], balanceAsOf: '2026-12-08T13:00', balanceCents: d.accounts[0].balanceCents - 1500 }] };
    expect(pendingCharges(later, today)).toEqual([]);
    expect(end(later)).toBe(end(none));
    expect(safeToSpend(later, today).cents).toBe(safeToSpend(none, today).cents);
  });

  it('bought before the balance was read: it is in the balance and is not taken out again', () => {
    const d = at(on(bought('2026-12-08T10:36:00.000Z')), none.accounts[0].balanceCents - 1500); // 3:36 in the morning in Denver
    expect(pendingCharges(d, today)).toEqual([]);
    expect(outsFor(d, today, snacks.id, '2026-12-01', '2026-12-10')).toEqual([{ date: today, cents: 2500, label: 'Snacks (rest)' }]);
    expect(end(d)).toBe(end(none));
    expect(safeToSpend(d, today).cents).toBe(safeToSpend(none, today).cents);
    // bought the very minute the balance was read counts as in it
    expect(pendingCharges(at(on(bought('2026-12-08T17:00:00.000Z'))), today)).toEqual([]);
    expect(pendingCharges(at(on(bought('2026-12-08T17:01:00.000Z'))), today)).toHaveLength(1);
  });

  it('with no time, or only a date for a time, goes by the day alone', () => {
    for (const row of [bought(), bought('2026-12-08T00:00:00Z'), bought('2026-12-08T00:00:00.000Z'), bought('not a time')]) {
      expect(pendingCharges(at(on(row)), today)).toEqual([]);
    }
    // a typed charge has no time either
    expect(pendingCharges(at(charge(withBills(snacks), snacks, '2026-12-08', 15, today)), today)).toEqual([]);
    // the day still decides on any other day, whatever the time says
    const dayBefore: Transaction = { ...bought('2026-12-08T23:00:00.000Z'), date: '2026-12-07' };
    expect(pendingCharges(at(on(dayBefore)), today)).toEqual([]);
    const dayAfter = at(on({ ...bought('2026-12-08T10:00:00.000Z'), date: '2026-12-09' }));
    expect(pendingCharges(dayAfter, '2026-12-09')).toHaveLength(1);
  });

  it('keeps the time through the database row and back', () => {
    const row = bought('2026-12-08T19:30:00.000Z');
    const stored = toRow('transactions', row as never, 'household');
    expect(stored.bought_at).toBe('2026-12-08T19:30:00.000Z');
    const back = fromRow('transactions', { ...stored, bought_at: '2026-12-08T19:30:00+00:00', server_updated_at: 'x', updated_at: '2026-12-08T20:00:00Z' } as unknown as Row).record!;
    expect(back.boughtAt).toBe('2026-12-08T19:30:00.000Z');
    expect(toRow('transactions', bought() as never, 'household').bought_at).toBeNull();
    expect(ROW_LEVEL).toBeGreaterThanOrEqual(3);
  });
});

describe('the line that says how fresh the bank data is', () => {
  const base = withBills(weekly('Snacks', 40, { tabFrom: FRI, matchWords: ['CORNER SHOP'] }));
  const bankWrote = (asOf: string): AppData => ({ ...base, accounts: [{ ...base.accounts[0], balanceAsOf: asOf, updatedBy: undefined }] });
  const withRows = (data: AppData, ...rows: Transaction[]): AppData => ({ ...data, transactions: rows });
  const fromBank = (date: string, batch: string): Transaction => ({ ...bankRow(date, 5, 'CORNER SHOP'), batch });

  it('says when the bank was checked and the newest purchase seen', () => {
    const d = withRows(bankWrote('2026-12-09T08:27'), fromBank('2026-12-05', 'Bank'), fromBank('2026-12-08', 'Bank, pending'), fromBank('2026-12-07', 'Bank'));
    expect(freshLine(d, '2026-12-09')).toBe('Bank checked 8:27 AM, newest purchase seen Dec 8');
    expect(freshLine(bankWrote('2026-12-09T12:05'), '2026-12-09')).toBe('Bank checked 12:05 PM');
    expect(freshLine(bankWrote('2026-12-09T00:09'), '2026-12-09')).toBe('Bank checked 12:09 AM');
    // checked on an earlier day: the day is named
    expect(freshLine(bankWrote('2026-12-08T17:40'), '2026-12-09')).toBe('Bank checked Dec 8, 5:40 PM');
  });

  it('goes by when the server last fetched from the bank, once this device has heard it', () => {
    // the balance was last written at 8:27, but the bank was checked again at 9:28 and nothing had changed
    const d = withRows(bankWrote('2026-12-09T08:27'), fromBank('2026-12-08', 'Bank'));
    expect(freshLine(d, '2026-12-09', '2026-12-09T16:28:31.000Z')).toBe('Bank checked 9:28 AM, newest purchase seen Dec 8');
    expect(freshLine(d, '2026-12-10', '2026-12-09T16:28:31.000Z')).toBe('Bank checked Dec 9, 9:28 AM, newest purchase seen Dec 8');
    // a typed balance does not hide it, and nothing heard falls back to the balance
    const typed: AppData = { ...d, accounts: [{ ...d.accounts[0], updatedBy: 'device-1' }] };
    expect(freshLine(typed, '2026-12-09', '2026-12-09T16:28:31.000Z')).toBe('Bank checked 9:28 AM, newest purchase seen Dec 8');
    for (const none of [null, undefined, '', 'soon']) expect(freshLine(d, '2026-12-09', none)).toBe('Bank checked 8:27 AM, newest purchase seen Dec 8');
  });

  it('keeps the newest time a server answer gave, for as long as the app is open', () => {
    forgetBankChecked();
    let told = 0;
    const stop = watchBankChecked(() => { told += 1; });
    expect(bankCheckedAt()).toBeNull();
    noteBankChecked({ refreshedAt: '2026-12-09T16:28:31.000Z' });
    noteBankChecked({ refreshedAt: '2026-12-09T16:00:00.000Z' }); // older: ignored
    noteBankChecked({ refreshedAt: null });
    noteBankChecked({ refreshedAt: 'soon' });
    noteBankChecked(null);
    expect(bankCheckedAt()).toBe('2026-12-09T16:28:31.000Z');
    expect(told).toBe(1);
    stop();
    noteBankChecked({ refreshedAt: '2026-12-09T17:00:00.000Z' });
    expect(told).toBe(1);
    expect(bankCheckedAt()).toBe('2026-12-09T17:00:00.000Z');
    forgetBankChecked();
  });

  it('leaves out the half it does not know', () => {
    // a balance typed in by hand says nothing about the bank
    const typed: AppData = { ...base, accounts: [{ ...base.accounts[0], balanceAsOf: '2026-12-09T08:27', updatedBy: 'device-1' }] };
    expect(freshLine(typed, '2026-12-09')).toBe('');
    expect(freshLine(withRows(typed, fromBank('2026-12-08', 'Bank')), '2026-12-09')).toBe('Newest purchase seen Dec 8');
    // rows from a bank file, or typed in, are not purchases the bank reported
    expect(freshLine(withRows(typed, bankRow('2026-12-08', 5, 'CORNER SHOP'), { id: randomId(), date: '2026-12-08', amountCents: -500, note: '' }), '2026-12-09')).toBe('');
    expect(freshLine({ ...base, accounts: [] }, '2026-12-09')).toBe('');
  });
});
