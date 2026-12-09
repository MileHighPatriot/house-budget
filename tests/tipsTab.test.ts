// Tips that go into a spending tab. Every name and amount here is made up.

import { describe, expect, it } from 'vitest';
import { markLanded, randomId, setOccurrenceStatus, upsert } from '../src/lib/actions';
import { parseBackup, serializeBackup } from '../src/lib/backup';
import { estimateWeeks, fillFromDue } from '../src/lib/estimate';
import { forecast, monthSummary } from '../src/lib/forecast';
import { goalStatus } from '../src/lib/goals';
import { confirmMatch } from '../src/lib/match';
import { migrate } from '../src/lib/migrate';
import { ROW_LEVEL, rereadAfterUpgrade } from '../src/lib/remote/engine';
import { fromRow, toRow, type Rec, type Row } from '../src/lib/remote/rows';
import { safeToSpend } from '../src/lib/safeToSpend';
import { occurrences } from '../src/lib/schedule';
import { averageSpending, monthSpending, spendTotal } from '../src/lib/spending';
import { addCharge } from '../src/lib/tabCharges';
import { tabLine, tabPeriod, tabsNow, tabWeek, tipsAdded, tipsLine } from '../src/lib/tabs';
import {
  addTip, defaultPayday, editTip, paydayChoices, releaseTips, setTipsTarget, tipsLeft, tipsTarget, tipState, tipSummary, tipTabs, undoRelease,
} from '../src/lib/tips';
import { SCHEMA_VERSION, type AppData, type Obligation, type TipEntry } from '../src/lib/types';
import { warnings } from '../src/lib/warnings';
import { cents, seed, seededStore, stream } from './helpers';

const FRI = '2026-12-04'; // a Friday: the made-up tab and the weekly paycheck both run Friday to Thursday
const NEXT = '2026-12-11';
const THIRD = '2026-12-18';

function tabBill(extra: Partial<Obligation> = {}): Obligation {
  return {
    id: randomId(), name: 'Snacks', kind: 'expense', amountCents: cents(40), amountStatus: 'estimate',
    schedule: { type: 'weekly', date: FRI }, includeInForecast: true, review: 'done', status: 'active',
    startDate: FRI, notes: '', tabFrom: FRI, ...extra,
  };
}
/** The starting data with one spending tab, a roomy balance, and the balance read at a chosen time. */
function start(ob: Obligation, asOf: string, balanceDollars = 5000): AppData {
  const d = upsert(seed(), 'obligations', ob);
  return { ...d, accounts: [{ ...d.accounts[0], balanceCents: cents(balanceDollars), balanceAsOf: asOf }] };
}
const readAt = (d: AppData, asOf: string, addDollars = 0): AppData =>
  ({ ...d, accounts: [{ ...d.accounts[0], balanceAsOf: asOf, balanceCents: d.accounts[0].balanceCents + cents(addDollars) }] });
const spend = (d: AppData, ob: Obligation, date: string, dollars: number, today: string): AppData => {
  const next = addCharge(d, ob.id, { date, cents: cents(dollars), note: '' }, today);
  if (typeof next === 'string') throw new Error(next);
  return next;
};
const release = (d: AppData, ob: Obligation, dollars: number, today: string, note = ''): AppData => {
  const next = releaseTips(d, ob.id, { cents: cents(dollars), note }, today);
  if (typeof next === 'string') throw new Error(next);
  return next;
};
const low = (d: AppData, today: string): number => safeToSpend(d, today).horizonLow.cents;
/** Tips with no paycheck linked: they arrive by their date. */
const cashTip = (d: AppData, ob: Obligation, workDate: string, dollars: number, id = randomId()): AppData =>
  addTip(d, { workDate, cents: cents(dollars), tabId: ob.id }, id);

/** Every number a screen shows that the tab math feeds. Two sets of data that agree here look the same everywhere. */
function everyNumber(d: AppData, today: string) {
  const month = today.slice(0, 7);
  return {
    forecast: forecast(d, today).map((day) => [day.date, day.balanceCents, day.outs.map((o) => `${o.label} ${o.cents}`).join('|'), day.ins.map((i) => `${i.label} ${i.cents}`).join('|')]),
    safe: safeToSpend(d, today),
    month: monthSummary(d, month, today),
    spending: monthSpending(d, month, today),
    average: averageSpending(d, today),
    goals: d.goals.map((g) => goalStatus(g, d, today)),
    warnings: warnings(d, today),
    worksheet: estimateWeeks(d, fillFromDue(d, today), today, 6).map((w) => [w.start, w.leftCents]),
    due: occurrences(d, '2026-11-01', '2027-02-28', today).map((o) => [o.obligationId, o.dueDate, o.status, o.amountCents, o.remainingCents, o.payments.map((p) => `${p.date} ${p.cents}`).join('|')]),
  };
}

describe('tips that have not arrived', () => {
  const ob = tabBill();
  const today = '2026-12-09';
  const before = start(ob, '2026-12-08T09:00');
  const check = stream(before, 'club check');
  // logged for the paycheck dated the 11th, which has not come
  const withTips = addTip(before, { workDate: '2026-12-08', cents: cents(18), fromPaycheck: true, payStreamId: check.id, payDate: NEXT, tabId: ob.id });

  it('change no number anywhere', () => {
    expect(everyNumber(withTips, today)).toEqual(everyNumber(before, today));
    // the paycheck is still planned at its own amount: no tips in it
    const pay = (d: AppData) => forecast(d, today).flatMap((day) => day.ins).filter((i) => i.label.includes('club check')).map((i) => i.cents);
    expect(pay(withTips)).toEqual(pay(before));
    expect(pay(withTips)[0]).toBe(check.plannedCents);
  });

  it('show on the tab as expected, and add nothing to it', () => {
    const w = tabPeriod(withTips, ob.id, today)!;
    expect(w).toMatchObject({
      allowanceCents: 4000, baseAllowanceCents: 4000, baseLeftCents: 4000, leftCents: 4000,
      tipsLandedCents: 0, tipsLeftCents: 0, tipsReleasedCents: 0, tipsExpectedCents: 1800,
    });
    expect(w.tips.map((t) => [t.entry.cents, t.landed])).toEqual([[1800, false]]);
    expect(tabLine(w)).toBe('$0.00 of $40.00 spent, $40.00 left');
    expect(tipsLine(w)).toBe('$40.00 base left, $0.00 tips left');
    expect(tipsAdded(w)).toBe('');
    expect(tipState(withTips, withTips.tips[0])).toMatchObject({ landed: false, date: NEXT });
    // nothing to release, so nothing can be released
    expect(tipsLeft(withTips, ob.id, today)).toBe(0);
    expect(releaseTips(withTips, ob.id, { cents: 500 }, today)).toBe('There are no unspent tips in this tab.');
  });

  it('a date in the future with no paycheck linked is expected too', () => {
    const d = cashTip(before, ob, '2026-12-09', 18);
    expect(everyNumber(d, today)).toEqual(everyNumber(before, today));
    expect(tabPeriod(d, ob.id, today)!.tipsExpectedCents).toBe(1800);
  });
});

describe('tips that came on a paycheck that has posted', () => {
  const ob = tabBill();
  const today = NEXT;
  // the day before payday: the check is planned at base pay, and tips are logged for it
  const dayBefore = start(ob, '2026-12-10T18:00');
  const check = stream(dayBefore, 'club check');
  const tip = cents(22);
  const logged = addTip(dayBefore, { workDate: '2026-12-09', cents: tip, fromPaycheck: true, payStreamId: check.id, payDate: NEXT, tabId: ob.id }, 'tip-a');
  const deposit = check.plannedCents + tip;

  it('are set aside in the tab, so safe to spend is what it was before the deposit', () => {
    // payday: the deposit, base pay and tips together, is typed in as landed
    const landed = markLanded(logged, check.id, NEXT, deposit, NEXT);
    expect(low(landed, today)).toBe(low(logged, today));
    expect(low(landed, today)).toBe(low(dayBefore, today));
    expect(safeToSpend(landed, today).cents).toBe(safeToSpend(dayBefore, today).cents);
    // every day of the forecast is where it was: the tips came in and were set aside the same day
    const balances = (d: AppData) => forecast(d, today).map((day) => [day.date, day.balanceCents]);
    expect(balances(landed)).toEqual(balances(dayBefore));
    // and once the balance is read with the deposit in it, it is the same as a base-pay check with no tips at all
    const readWithTips = readAt(landed, '2026-12-11T10:00', deposit / 100);
    const readBaseOnly = readAt(markLanded(dayBefore, check.id, NEXT, check.plannedCents, NEXT), '2026-12-11T10:00', check.plannedCents / 100);
    expect(balances(readWithTips)).toEqual(balances(readBaseOnly));
    expect(safeToSpend(readWithTips, today).cents).toBe(safeToSpend(readBaseOnly, today).cents);
    // without the tab taking them, the same deposit would have raised it by the tips
    const loose = editTip(landed, 'tip-a', { tabId: undefined });
    expect(low(loose, today) - low(landed, today)).toBe(tip);
    const w = tabPeriod(landed, ob.id, today)!;
    expect(w).toMatchObject({
      start: NEXT, baseCents: 4000, baseAllowanceCents: 4000, allowanceCents: 4000 + tip, tipsLandedCents: tip, tipsLeftCents: tip,
      baseLeftCents: 4000, leftCents: 4000 + tip, tipsExpectedCents: 0,
    });
    expect(tipsAdded(w)).toBe('+ $22.00 tips');
    expect(tabLine(w)).toBe('$0.00 of $62.00 spent, $62.00 left');
    expect(tipState(landed, landed.tips[0])).toMatchObject({ landed: true, date: NEXT });
  });

  it('count the same when the deposit is a bank row matched to the payday', () => {
    const row = { id: randomId(), date: NEXT, amountCents: deposit, note: '', description: 'DEPOSIT', source: 'import' as const, accountNickname: 'Checking', dedupeKey: 'dep' };
    const matched = confirmMatch(upsert(logged, 'transactions', row), row.id, { type: 'pay', streamId: check.id, datedDate: NEXT });
    expect(tabPeriod(matched, ob.id, today)!.tipsLandedCents).toBe(tip);
    expect(low(matched, today)).toBe(low(logged, today));
  });

  it('stay expected while the paycheck is only expected, whatever the balance date', () => {
    const later = readAt(logged, '2026-12-11T10:00');
    expect(tabPeriod(later, ob.id, today)!).toMatchObject({ tipsLandedCents: 0, tipsExpectedCents: tip, allowanceCents: 4000 });
  });

  it('the tab is reserved in the forecast for the week the tips arrived in', () => {
    const landed = markLanded(logged, check.id, NEXT, deposit, NEXT);
    const outs = (d: AppData) => forecast(d, today).flatMap((day) => day.outs.filter((o) => o.obligationId === ob.id).map((o) => [day.date, o.cents]));
    expect(outs(landed)).toEqual([[NEXT, 4000 + tip], ...outs(landed).slice(1)]);
    // later weeks are planned at the bill's own amount
    expect(outs(landed).slice(1).every(([, c]) => c === 4000)).toBe(true);
  });
});

describe('tips with no paycheck linked', () => {
  const ob = tabBill();

  it('arrive once the balance has been read on or after their date', () => {
    const d = cashTip(start(ob, '2026-12-08T09:00'), ob, '2026-12-09', 12);
    expect(tabPeriod(d, ob.id, '2026-12-09')!).toMatchObject({ tipsLandedCents: 0, tipsExpectedCents: 1200 });
    const read = readAt(d, '2026-12-09T07:00');
    expect(tabPeriod(read, ob.id, '2026-12-09')!).toMatchObject({ tipsLandedCents: 1200, tipsExpectedCents: 0, allowanceCents: 5200 });
    // and they belong to the week their date is in
    expect(tabWeek(read, ob.id, FRI, '2026-12-09')!.tipsLandedCents).toBe(1200);
  });

  it('linked to a paycheck that no longer exists go by their date as well', () => {
    const d = addTip(start(ob, '2026-12-09T07:00'), { workDate: '2026-12-08', cents: 900, fromPaycheck: true, payStreamId: randomId(), payDate: NEXT, tabId: ob.id });
    expect(tabPeriod(d, ob.id, '2026-12-09')!.tipsLandedCents).toBe(900);
  });

  it('wait for the next tab week when they arrive before the tab starts or in a week settled by hand', () => {
    const early = cashTip(start(ob, '2026-12-09T07:00'), ob, '2026-11-30', 7);
    expect(tabWeek(early, ob.id, FRI, '2026-12-09')!.tipsLandedCents).toBe(700);
    const skipped = setOccurrenceStatus(cashTip(start(ob, '2026-12-12T07:00'), ob, '2026-12-06', 7), ob.id, FRI, 'skipped');
    expect(tabWeek(skipped, ob.id, FRI, '2026-12-12')).toBeUndefined();
    expect(tabWeek(skipped, ob.id, NEXT, '2026-12-12')!.tipsLandedCents).toBe(700);
  });
});

describe('use tips elsewhere', () => {
  const ob = tabBill();
  const today = '2026-12-09';
  const d0 = cashTip(start(ob, '2026-12-09T07:00'), ob, '2026-12-08', 20);

  it('releases part of the unspent tips, and safe to spend rises by exactly that', () => {
    const d = release(d0, ob, 8, today, 'Lunch out');
    expect(d.tipReleases).toHaveLength(1);
    expect(d.tipReleases[0]).toMatchObject({ tabId: ob.id, date: today, cents: 800, note: 'Lunch out' });
    expect(low(d, today) - low(d0, today)).toBe(800);
    expect(safeToSpend(d, today).cents - safeToSpend(d0, today).cents).toBe(800);
    const w = tabPeriod(d, ob.id, today)!;
    expect(w).toMatchObject({ tipsLandedCents: 2000, tipsReleasedCents: 800, tipsLeftCents: 1200, baseLeftCents: 4000, allowanceCents: 5200 });
    expect(tipsLine(w)).toBe('$40.00 base left, $12.00 tips left, $8.00 released');
    expect(tipsAdded(w)).toBe('+ $12.00 tips');
  });

  it('releases all of them, and the tab is back to its own allowance', () => {
    const d = release(d0, ob, 20, today);
    expect(low(d, today) - low(d0, today)).toBe(2000);
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ tipsLeftCents: 0, tipsReleasedCents: 2000, allowanceCents: 4000, baseLeftCents: 4000 });
    // with every tip released, each number is what it is with no tips at all
    const none = { ...d0, tips: [] };
    expect(everyNumber(d, today)).toEqual(everyNumber(none, today));
  });

  it('never releases more than the unspent tips, and never touches the base', () => {
    // 45 spent: the 40 of base is gone and 5 of the tips with it, so 15 of tips is left
    const spent = spend(d0, ob, '2026-12-08', 45, today);
    expect(tabPeriod(spent, ob.id, today)!).toMatchObject({ baseLeftCents: 0, tipsSpentCents: 500, tipsLeftCents: 1500, overCents: 0 });
    const d = release(spent, ob, 100, today);
    expect(d.tipReleases[0].cents).toBe(1500);
    expect(low(d, today) - low(spent, today)).toBe(1500);
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ tipsLeftCents: 0, baseLeftCents: 0, leftCents: 0, overCents: 0, spentCents: 4500 });
    // nothing left to release
    expect(releaseTips(d, ob.id, { cents: 100 }, today)).toBe('There are no unspent tips in this tab.');
    expect(releaseTips(spent, ob.id, { cents: 0 }, today)).toBe('Amount: enter more than zero.');
    // with base still unspent, a release still stops at the tips
    const big = release(d0, ob, 999, today);
    expect(big.tipReleases[0].cents).toBe(2000);
    expect(tabPeriod(big, ob.id, today)!.baseLeftCents).toBe(4000);
  });

  it('a charge that comes in after a release never takes tips below zero', () => {
    const d = spend(release(d0, ob, 20, today), ob, '2026-12-09', 55, today);
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ tipsLeftCents: 0, tipsSpentCents: 0, overCents: 1500 });
    // a release bigger than the tips there turned out to be (the entry was edited down) counts only up to them
    const edited = editTip(release(d0, ob, 20, today), d0.tips[0].id, { cents: 500 });
    expect(tabPeriod(edited, ob.id, today)!).toMatchObject({ tipsLandedCents: 500, tipsReleasedCents: 500, tipsLeftCents: 0, allowanceCents: 4000 });
  });

  it('undo puts the reserve back exactly', () => {
    const released = release(d0, ob, 8, today);
    const undone = undoRelease(released, released.tipReleases[0].id);
    expect(undone.tipReleases).toEqual([]);
    expect(everyNumber(undone, today)).toEqual(everyNumber(d0, today));
    expect(tabPeriod(undone, ob.id, today)).toEqual(tabPeriod(d0, ob.id, today));
  });
});

describe('across two weeks', () => {
  const today = '2026-12-12'; // the second week
  const build = (ob: Obligation) => cashTip(start(ob, '2026-12-12T07:00'), ob, '2026-12-06', 20);

  it('unspent tips roll forward with the rest when leftover rolls over, and can still be released', () => {
    const ob = tabBill({ tabRollover: true });
    const d = spend(build(ob), ob, '2026-12-07', 10, today);
    expect(tabWeek(d, ob.id, FRI, today)!).toMatchObject({
      ended: true, tipsLandedCents: 2000, tipsLeftCents: 2000, tipsCarriedOutCents: 2000, baseLeftCents: 3000, carriedOutCents: 3000,
    });
    const w = tabPeriod(d, ob.id, today)!;
    expect(w).toMatchObject({
      start: NEXT, carriedInCents: 3000, tipsCarriedInCents: 2000, tipsLandedCents: 0, tipsLeftCents: 2000,
      baseAllowanceCents: 7000, allowanceCents: 9000, leftCents: 9000,
    });
    expect(tipsAdded(w)).toBe('+ $20.00 tips');
    const released = release(d, ob, 15, today);
    expect(low(released, today) - low(d, today)).toBe(1500);
    expect(tabPeriod(released, ob.id, today)!).toMatchObject({ tipsReleasedCents: 1500, tipsLeftCents: 500, baseLeftCents: 7000 });
    // and what is left keeps rolling
    expect(tabWeek(released, ob.id, THIRD, '2026-12-19')!.tipsCarriedInCents).toBe(500);
  });

  it('unspent tips go back to the account with the rest when leftover goes back', () => {
    const ob = tabBill();
    const d = spend(build(ob), ob, '2026-12-07', 10, today);
    expect(tabWeek(d, ob.id, FRI, today)!).toMatchObject({ ended: true, tipsLeftCents: 2000, tipsCarriedOutCents: 0, carriedOutCents: 0 });
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ tipsCarriedInCents: 0, tipsLeftCents: 0, allowanceCents: 4000 });
    expect(tipsLeft(d, ob.id, today)).toBe(0);
    // nothing is held back for the week that ended: the money numbers are the ones with no tips
    const { due: _mine, ...mine } = everyNumber(d, today);
    const { due: _theirs, ...theirs } = everyNumber({ ...d, tips: [] }, today);
    expect(mine).toEqual(theirs);
  });
});

describe('going over with tips in the tab', () => {
  const today = '2026-12-12';
  const build = (ob: Obligation, dollars: number) =>
    spend(cashTip(start(ob, '2026-12-12T07:00'), ob, '2026-12-05', 10), ob, '2026-12-07', dollars, today);

  it('uses the base first, then the tips, then carries the rest as an overspend', () => {
    const ob = tabBill({ tabRollover: true });
    const d = build(ob, 60);
    const first = tabWeek(d, ob.id, FRI, today)!;
    expect(first).toMatchObject({
      allowanceCents: 5000, spentCents: 6000, baseLeftCents: 0, tipsSpentCents: 1000, tipsLeftCents: 0, overCents: 1000,
      carriedOutCents: -1000, tipsCarriedOutCents: 0,
    });
    expect(tabLine(first)).toBe('$60.00 of $50.00 spent, $10.00 over');
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ carriedInCents: -1000, baseAllowanceCents: 3000, allowanceCents: 3000, tipsLeftCents: 0 });
    // the same spending with no tips would have carried the tips' worth more
    const none = { ...d, tips: [] };
    expect(tabPeriod(none, ob.id, today)!.carriedInCents).toBe(-2000);
  });

  it('is not carried when leftover goes back, exactly as before', () => {
    const ob = tabBill();
    const d = build(ob, 60);
    expect(tabWeek(d, ob.id, FRI, today)!).toMatchObject({ overCents: 1000, carriedOutCents: 0 });
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ carriedInCents: 0, allowanceCents: 4000 });
  });

  it('spends tips only after the base is gone', () => {
    const ob = tabBill();
    expect(tabWeek(build(ob, 30), ob.id, FRI, '2026-12-08')!).toMatchObject({ baseLeftCents: 1000, tipsSpentCents: 0, tipsLeftCents: 1000 });
    expect(tabWeek(build(ob, 40), ob.id, FRI, '2026-12-08')!).toMatchObject({ baseLeftCents: 0, tipsSpentCents: 0, tipsLeftCents: 1000 });
    expect(tabWeek(build(ob, 46), ob.id, FRI, '2026-12-08')!).toMatchObject({ baseLeftCents: 0, tipsSpentCents: 600, tipsLeftCents: 400, overCents: 0 });
  });

  it('an old overspend comes off the base, not off new tips', () => {
    const ob = tabBill({ tabRollover: true });
    // week one: 70 spent of 40. Week two: 12 of tips arrive.
    let d = spend(start(ob, '2026-12-13T07:00'), ob, '2026-12-07', 70, '2026-12-13');
    d = cashTip(d, ob, '2026-12-12', 12);
    expect(tabPeriod(d, ob.id, '2026-12-13')!).toMatchObject({
      carriedInCents: -3000, baseAllowanceCents: 1000, tipsLandedCents: 1200, tipsLeftCents: 1200, allowanceCents: 2200,
    });
  });
});

describe('with no tab picked for tips', () => {
  const ob = tabBill();
  const today = '2026-12-09';
  const d0 = start(ob, '2026-12-09T07:00');

  it('tips stay a log only', () => {
    expect(tipsTarget(d0)).toBeUndefined();
    const d = addTip(addTip(d0, { workDate: '2026-12-05', cents: 3000 }), { workDate: '2026-12-08', cents: 1500, fromPaycheck: true });
    expect(everyNumber(d, today)).toEqual(everyNumber(d0, today));
    expect(tabPeriod(d, ob.id, today)!).toMatchObject({ tipsLandedCents: 0, tipsExpectedCents: 0, tipsLeftCents: 0, allowanceCents: 4000 });
    expect(tipsLine(tabPeriod(d, ob.id, today)!)).toBe('');
    expect(tipState(d, d.tips[0]).tab).toBeUndefined();
    // the log itself still adds them up as it always did
    expect(tipSummary(d, today).weeks[0].cents).toBe(4500);
  });

  it('the picked tab is the default for new entries, and only while it is still a spending tab', () => {
    const picked = setTipsTarget(d0, ob.id);
    expect(picked.settings.tipsTabId).toBe(ob.id);
    expect(tipsTarget(picked)?.id).toBe(ob.id);
    expect(tipTabs(picked).map((t) => t.id)).toEqual([ob.id]);
    // the bill stops being a tab: the setting points nowhere, and its tips count nowhere
    const off = upsert(cashTip(picked, ob, '2026-12-08', 10), 'obligations', { ...ob, tabFrom: undefined });
    expect(tipsTarget(off)).toBeUndefined();
    expect(tipState(off, off.tips[0]).tab).toBeUndefined();
    expect(everyNumber(off, today)).toEqual(everyNumber({ ...off, tips: [] }, today));
    const cleared = setTipsTarget(picked, undefined);
    expect('tipsTabId' in cleared.settings).toBe(false);
  });

  it('a paycheck link is kept only on tips that came on a paycheck', () => {
    const check = stream(d0, 'club check');
    const d = addTip(d0, { workDate: '2026-12-08', cents: 500, fromPaycheck: false, payStreamId: check.id, payDate: NEXT, tabId: ob.id }, 'tip-x');
    expect(d.tips[0]).toEqual({ id: 'tip-x', workDate: '2026-12-08', cents: 500, note: '', tabId: ob.id });
    const linked = editTip(d, 'tip-x', { fromPaycheck: true, payStreamId: check.id, payDate: NEXT, tabId: ob.id });
    expect(linked.tips[0]).toMatchObject({ fromPaycheck: true, payStreamId: check.id, payDate: NEXT, tabId: ob.id });
    // changing only the amount leaves where it goes alone
    expect(editTip(linked, 'tip-x', { cents: 700 }).tips[0]).toMatchObject({ cents: 700, payDate: NEXT, tabId: ob.id });
    const logOnly = editTip(linked, 'tip-x', { fromPaycheck: false, tabId: undefined });
    expect(logOnly.tips[0]).toEqual({ id: 'tip-x', workDate: '2026-12-08', cents: 500, note: '' });
  });

  it('offers the paydays near a shift, and guesses the weekly check whose pay week holds it', () => {
    const check = stream(d0, 'club check');
    const guess = defaultPayday(d0, '2026-12-08')!; // a shift in the Fri to Thu week paid on the 11th
    expect([guess.streamId, guess.datedDate]).toEqual([check.id, NEXT]);
    expect(defaultPayday(d0, '2026-12-11')!.datedDate).toBe(THIRD);
    const choices = paydayChoices(d0, '2026-12-08');
    expect(choices.some((c) => c.streamId === check.id && c.datedDate === NEXT)).toBe(true);
    // a tips stream is not a paycheck
    expect(choices.some((c) => c.streamId === stream(d0, 'cash tips').id)).toBe(false);
  });
});

describe('syncing and backing up tips and releases', () => {
  const ob = tabBill();
  const today = '2026-12-09';
  const base = setTipsTarget(start(ob, '2026-12-09T07:00'), ob.id);
  const check = stream(base, 'club check');
  const full = release(
    addTip(cashTip(base, ob, '2026-12-08', 20, randomId()), { workDate: '2026-12-08', cents: 600, note: 'Late shift', fromPaycheck: true, payStreamId: check.id, payDate: NEXT, tabId: ob.id }, randomId()),
    ob, 5, today, 'Gas',
  );

  it('every new field survives the trip to a database row and back', () => {
    const trip = (table: 'tips' | 'tipReleases' | 'settings', rec: Rec): Rec => {
      const row = { ...toRow(table, rec, 'household-test'), server_updated_at: '2027-01-01T00:00:00+00:00' } as Row;
      return fromRow(table, row).record!;
    };
    for (const t of full.tips) {
      const { updatedAt: _a, ...back } = trip('tips', t as unknown as Rec);
      expect(back).toEqual(t);
    }
    const releaseRow = toRow('tipReleases', full.tipReleases[0] as unknown as Rec, 'household-test');
    expect(releaseRow).toMatchObject({ tab_id: ob.id, release_date: today, cents: 500, note: 'Gas', deleted_at: null });
    const { updatedAt: _b, ...backRelease } = trip('tipReleases', full.tipReleases[0] as unknown as Rec);
    expect(backRelease).toEqual(full.tipReleases[0]);
    expect(toRow('settings', { ...full.settings, id: 'x' } as unknown as Rec, 'h').tips_tab_id).toBe(ob.id);
    expect(trip('settings', { ...full.settings, id: 'x' } as unknown as Rec).tipsTabId).toBe(ob.id);
    // an entry with none of it writes empty columns and reads back with no new fields
    const plain: TipEntry = { id: randomId(), workDate: '2026-12-08', cents: 100, note: '' };
    expect(toRow('tips', plain as unknown as Rec, 'h')).toMatchObject({ from_paycheck: null, pay_stream_id: null, pay_date: null, tab_id: null });
    const { updatedAt: _c, ...backPlain } = trip('tips', plain as unknown as Rec);
    expect(backPlain).toEqual(plain);
    expect(toRow('settings', { ...base.settings, tipsTabId: undefined, id: 'x' } as unknown as Rec, 'h').tips_tab_id).toBeNull();
  });

  it('a device that read tips and settings with an older copy of the app reads them again', () => {
    const seen: AppData = { ...full, remote: { ...full.remote, level: 3, cursors: { tips: 'x', settings: 'y', obligations: 'z' }, versions: {} } };
    const next = rereadAfterUpgrade(seen);
    expect(next.remote.cursors).toEqual({ obligations: 'z' });
    expect(next.remote.level).toBe(ROW_LEVEL);
    expect(ROW_LEVEL).toBe(4);
  });

  it('a backup keeps them, and an older backup loads with no releases', () => {
    const parsed = parseBackup(serializeBackup(full, '2026-12-09T15:00:00.000Z'), full);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.file.data.tipReleases).toEqual(full.tipReleases);
    expect(parsed.file.data.tips).toEqual(full.tips);
    expect(parsed.file.data.settings.tipsTabId).toBe(ob.id);
    expect(everyNumber(parsed.file.data, today)).toEqual(everyNumber(full, today));
    // a file from before this version has no list of releases
    const { tipReleases: _r, ...old } = base;
    const migrated = migrate({ ...old, schemaVersion: 9 }, { stamp: '' });
    expect(migrated.tipReleases).toEqual([]);
    expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
    const oldFile = JSON.parse(serializeBackup(base, '2026-12-09T15:00:00.000Z'));
    delete oldFile.data.tipReleases;
    oldFile.schemaVersion = 9;
    oldFile.data.schemaVersion = 9;
    const loaded = parseBackup(JSON.stringify(oldFile), base);
    if (!loaded.ok) throw new Error(loaded.error);
    expect(loaded.file.data.tipReleases).toEqual([]);
  });

  it('a release is stamped when made, and undoing it leaves a delete for the other devices', async () => {
    const { store } = await seededStore(() => '2026-12-09T20:00:00.000Z');
    store.update((d) => cashTip(readAt(upsert(d, 'obligations', ob), '2026-12-09T07:00'), ob, '2026-12-08', 20));
    store.update((d) => release(d, ob, 5, today));
    const made = store.get()!.tipReleases[0];
    expect(made).toMatchObject({ cents: 500, updatedAt: '2026-12-09T20:00:00.000Z' });
    store.update((d) => undoRelease(d, made.id));
    expect(store.get()!.tipReleases).toEqual([]);
    expect(store.get()!.tombstones.some((t) => t.collection === 'tipReleases' && t.id === made.id)).toBe(true);
  });
});

describe('every screen agrees, to the cent, with tips in a tab', () => {
  const today = '2026-12-16';
  const snacks = tabBill();
  const coffee = tabBill({ id: randomId(), name: 'Coffee', amountCents: cents(30), tabRollover: true });
  let d = upsert(start(snacks, '2026-12-16T07:00'), 'obligations', coffee);
  d = spend(d, snacks, '2026-12-05', 15, today);
  d = spend(d, snacks, '2026-12-12', 44, today); // 40 of base and 4 of tips
  d = spend(d, coffee, '2026-12-06', 20, today);
  d = spend(d, coffee, '2026-12-14', 12, today);
  d = cashTip(d, snacks, '2026-12-13', 10);
  d = cashTip(d, coffee, '2026-12-07', 9); // week one: rolls into week two
  d = cashTip(d, coffee, '2026-12-15', 6);
  d = cashTip(d, coffee, '2026-12-17', 50); // tomorrow: expected only
  d = release(d, coffee, 5, today);
  const noTips: AppData = { ...d, tips: [], tipReleases: [] };

  it('the tab card, the Due line and the tab period are one set of numbers', () => {
    for (const ob of [snacks, coffee]) {
      const period = tabPeriod(d, ob.id, today)!;
      const due = occurrences(d, NEXT, NEXT, today).find((o) => o.obligationId === ob.id)!;
      const card = tabsNow(d, today).find((t) => t.obligation.id === ob.id)!.week;
      expect(due.tab).toEqual(period);
      expect(card).toEqual(period);
      expect(due.amountCents).toBe(period.allowanceCents);
      expect(due.remainingCents).toBe(period.leftCents);
      // the parts add up to the whole
      expect(period.baseLeftCents + period.tipsLeftCents).toBe(period.leftCents);
      expect(period.baseAllowanceCents + period.tipsCarriedInCents + period.tipsLandedCents - period.tipsReleasedCents).toBe(period.allowanceCents);
      expect(period.tipsSpentCents + period.tipsLeftCents).toBe(period.tipsCarriedInCents + period.tipsLandedCents - period.tipsReleasedCents);
    }
    expect(tabPeriod(d, snacks.id, today)!).toMatchObject({
      baseAllowanceCents: 4000, tipsLandedCents: 1000, tipsSpentCents: 400, tipsLeftCents: 600, baseLeftCents: 0, allowanceCents: 5000, spentCents: 4400, leftCents: 600,
    });
    // Coffee: 10 of base and 9 of tips rolled in; 6 more arrived; 5 released; 50 only expected
    expect(tabPeriod(d, coffee.id, today)!).toMatchObject({
      carriedInCents: 1000, baseAllowanceCents: 4000, tipsCarriedInCents: 900, tipsLandedCents: 600, tipsReleasedCents: 500, tipsLeftCents: 1000,
      baseLeftCents: 2800, allowanceCents: 5000, leftCents: 3800, tipsExpectedCents: 5000,
    });
  });

  it('the forecast, safe to spend, the worksheet and the month totals move by the tips held, and by nothing else', () => {
    // held right now: 6.00 in Snacks and 10.00 in Coffee
    const held = 600 + 1000;
    const on = (data: AppData, date: string) => forecast(data, today).find((day) => day.date === date)!.balanceCents;
    for (const date of [today, '2026-12-20', '2026-12-31', '2027-01-15']) expect(on(noTips, date) - on(d, date)).toBe(held);
    expect(low(noTips, today) - low(d, today)).toBe(held);
    expect(safeToSpend(noTips, today).cents - safeToSpend(d, today).cents).toBe(held);
    const month = '2026-12';
    expect(monthSummary(d, month, today).outCents - monthSummary(noTips, month, today).outCents).toBe(held);
    expect(spendTotal(monthSpending(d, month, today)) - spendTotal(monthSpending(noTips, month, today))).toBe(held);
    expect(spendTotal(monthSpending(d, month, today))).toBe(monthSummary(d, month, today).outCents);
    // income is not touched: tips are money set aside, never money coming in
    expect(monthSummary(d, month, today).inCents).toBe(monthSummary(noTips, month, today).inCents);
    expect(averageSpending(d, today)).toEqual(averageSpending(noTips, today));
    const sheet = (data: AppData) => estimateWeeks(data, fillFromDue(data, today), today, 6);
    const days = new Map(forecast(d, today).map((day) => [day.date, day.balanceCents]));
    for (const w of sheet(d)) expect(w.leftCents).toBe(days.get(w.end));
    sheet(d).forEach((w, i) => expect(sheet(noTips)[i].leftCents - w.leftCents).toBe(held));
  });

  it('the expected tips are in none of it', () => {
    const without: AppData = { ...d, tips: d.tips.filter((t) => t.workDate !== '2026-12-17') };
    expect(everyNumber(without, today)).toEqual(everyNumber(d, today));
  });

  it('each tab week owes what its period says is left, and nothing for a week that ended', () => {
    for (const ob of [snacks, coffee]) {
      const owed = forecast(d, today).flatMap((day) => day.outs).filter((o) => o.obligationId === ob.id && o.dueDate === NEXT).reduce((s, o) => s + o.cents, 0);
      expect(owed).toBe(tabPeriod(d, ob.id, today)!.leftCents);
      expect(forecast(d, today).flatMap((day) => day.outs).filter((o) => o.obligationId === ob.id && o.dueDate === FRI)).toEqual([]);
    }
  });
});
