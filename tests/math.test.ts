import { describe, expect, test } from 'vitest';
import { clampedDate, fmtAsOf, today, weekday } from '../src/lib/dates';
import { fmt, fmtSigned, parseMoney } from '../src/lib/money';
import {
  amountOn, datedPaydays, dueDates, expectedLand, flagsFor, monthlyCents, occurrences, payOccurrences,
} from '../src/lib/schedule';
import { firstShortfall, forecast, monthSummary } from '../src/lib/forecast';
import { goalPlan } from '../src/lib/goals';
import { markLanded, paidElsewhere, setOccurrenceStatus, stillOwed, undoLanded } from '../src/lib/actions';
import {
  EVERYDAY_DAILY_CENTS, EVERYDAY_MONTHLY_CENTS, KNOWN_RECURRING, COMBINED_WEEKS, MAYBE_OWED,
} from './fixtures/household';
import type { AppData } from '../src/lib/types';
import { bill, cents, seed, stream } from './helpers';

const TODAY = '2026-11-28';
const day = (data: AppData, date: string, todayDate = TODAY) =>
  forecast(data, todayDate).find((d) => d.date === date)!;
const everydayOff = (data: AppData): AppData => ({ ...data, settings: { ...data.settings, includeEveryday: false } });

describe('dates and money', () => {
  test('today is the Denver calendar date', () => {
    expect(today(new Date('2026-11-29T05:47:00Z'))).toBe('2026-11-28'); // 10:47 PM MST
    expect(today(new Date('2026-11-29T07:00:00Z'))).toBe('2026-11-29');
  });
  test('as-of time reads in Mountain time', () => {
    expect(fmtAsOf('2026-11-28T22:47')).toBe('Nov 28, 2026, 10:47 PM MST');
  });
  test('money formats and parses as cents', () => {
    expect(fmt(118515)).toBe('$1,185.15');
    expect(fmt(-144495)).toBe('-$1,444.95');
    expect(fmtSigned(67400)).toBe('+$674.00');
    expect(parseMoney('2,500.00')).toBe(250000);
    expect(parseMoney('$50')).toBe(5000);
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('1.234')).toBeNull();
  });
});

describe('biweekly paydays (Sam)', () => {
  const data = seed();
  const sam = stream(data, 'Sam');
  test('dated Fridays after the anchor and their land dates', () => {
    const dated = datedPaydays(sam, '2026-11-21', '2027-01-31');
    expect(dated).toEqual(['2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15', '2027-01-29']);
    expect(dated.every((d) => weekday(d) === 5)).toBe(true);
    expect(dated.map((d) => expectedLand(sam, d))).toEqual([
      '2026-12-02', '2026-12-16', '2026-12-30', '2027-01-13', '2027-01-27',
    ]);
  });
  test('the anchor also runs backward', () => {
    expect(datedPaydays(sam, '2026-10-01', '2026-11-20')).toEqual([
      '2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20',
    ]);
  });
  test('offset 1 lands the Dec 4 check on Thu Dec 3', () => {
    const land = expectedLand({ ...sam, landOffsetDays: 1 }, '2026-12-04');
    expect(land).toBe('2026-12-03');
    expect(weekday(land)).toBe(4);
  });
  test('three checks land in December; the Jan 1 dated check counts in December only', () => {
    const dec = payOccurrences(sam, data.payOverrides, '2026-12-01', '2026-12-31');
    expect(dec.map((p) => p.landDate)).toEqual(['2026-12-02', '2026-12-16', '2026-12-30']);
    expect(dec[2].datedDate).toBe('2027-01-01');
    const jan = payOccurrences(sam, data.payOverrides, '2027-01-01', '2027-01-31');
    expect(jan.map((p) => p.datedDate)).toEqual(['2027-01-15', '2027-01-29']);
  });
  test('landed history is kept with its real dates', () => {
    const hist = payOccurrences(sam, data.payOverrides, '2026-10-01', '2026-11-28');
    expect(hist.map((p) => [p.landDate, p.cents])).toEqual([
      ['2026-10-07', 240000], ['2026-10-24', 190000], ['2026-11-04', 230000], ['2026-11-19', 200000],
    ]);
  });
});

describe('weekly paydays (Alex)', () => {
  const data = seed();
  const check = stream(data, 'club check');
  test('Friday check covers the Fri to Thu period ending the day before', () => {
    const [nov27] = payOccurrences(check, data.payOverrides, '2026-11-27', '2026-11-27');
    expect([nov27.datedDate, nov27.periodStart, nov27.periodEnd]).toEqual(['2026-11-27', '2026-11-20', '2026-11-26']);
    const [next] = payOccurrences(check, data.payOverrides, '2026-11-28', '2026-12-04');
    expect([next.datedDate, next.periodStart, next.periodEnd]).toEqual(['2026-12-04', '2026-11-27', '2026-12-03']);
    expect(next.landDate).toBe('2026-12-04');
    expect(weekday(next.landDate)).toBe(5);
  });
});

describe('due dates', () => {
  test('a due day of 30 in February 2027 falls on the 28th', () => {
    expect(clampedDate(2027, 2, 30)).toBe('2027-02-28');
    expect(dueDates({ type: 'monthly', day: 30 }, '2027-01-01', '2027-03-31')).toEqual([
      '2027-01-30', '2027-02-28', '2027-03-30',
    ]);
  });
  test('twice monthly and one-time', () => {
    expect(dueDates({ type: 'twice-monthly', days: [13, 28] }, '2026-11-28', '2026-12-31')).toEqual([
      '2026-11-28', '2026-12-13', '2026-12-28',
    ]);
    expect(dueDates({ type: 'once', date: '2026-12-01' }, '2026-11-28', '2026-12-31')).toEqual(['2026-12-01']);
    expect(dueDates({ type: 'once', date: '2026-12-01' }, '2026-12-02', '2026-12-31')).toEqual([]);
  });
  test('Bookshelf is $1.25 until Dec 19, then $9.49 as an estimate', () => {
    const bookshelf = bill(seed(), 'Bookshelf');
    expect(amountOn(bookshelf, '2026-12-18').amountCents).toBe(125);
    const later = amountOn(bookshelf, '2026-12-19');
    expect([later.amountCents, later.amountStatus]).toEqual([949, 'estimate']);
  });
});

describe('seed totals', () => {
  const data = seed();
  const sum = (names: { name: string }[]) =>
    names.reduce((s, b) => s + monthlyCents(bill(data, b.name)), 0);
  test('known recurring bills are $2,917.77; with Volt and Prairie $3,707.77', () => {
    expect(sum(KNOWN_RECURRING)).toBe(cents(2917.77));
    expect(sum(KNOWN_RECURRING) + sum(MAYBE_OWED)).toBe(cents(3707.77));
    const included = data.obligations.filter((o) => o.includeInForecast).reduce((s, o) => s + monthlyCents(o), 0);
    expect(included).toBe(cents(3707.77));
  });
  test('everyday spending is $2,636.00 a month and $86.60 a day', () => {
    const everyday = data.categories.filter((c) => c.everyday && !c.parentId).reduce((s, c) => s + c.plannedCents, 0);
    expect(everyday).toBe(cents(2636));
    expect(EVERYDAY_MONTHLY_CENTS).toBe(cents(2636));
    expect(Math.round(EVERYDAY_MONTHLY_CENTS / 30.44)).toBe(cents(86.6));
    expect(EVERYDAY_DAILY_CENTS).toBe(cents(86.6));
    expect(data.settings.everydayDailyCents).toBe(cents(86.6));
  });
  test('the Misc breakdown adds up to Misc', () => {
    const other = data.categories.find((c) => c.name === 'Misc')!;
    const kids = data.categories.filter((c) => c.parentId === other.id);
    expect(kids.reduce((s, c) => s + c.plannedCents, 0)).toBe(cents(900));
    expect(other.plannedCents).toBe(cents(900));
  });
  test('snapshot categories sum to $6,346.00 and match the category list', () => {
    const snap = data.snapshot;
    expect(snap.categories.reduce((s, c) => s + c.cents, 0)).toBe(cents(6346));
    expect(snap.outgoCents).toBe(cents(6346));
    const top = data.categories.filter((c) => !c.parentId && !c.kind);
    expect(top.map((c) => [c.id, c.plannedCents])).toEqual(snap.categories.map((c) => [c.categoryId, c.cents]));
    expect(snap.incomeByOwner.reduce((s, o) => s + o.cents, 0)).toBe(snap.incomeCents);
    expect(snap.incomeCents).toBe(cents(7020));
  });
  test('snapshot net is $674.00, and -$116.00 if Volt and Prairie are owed', () => {
    const snap = data.snapshot;
    expect(snap.incomeCents - snap.outgoCents).toBe(cents(674));
    expect(snap.netCents).toBe(cents(674));
    expect(snap.netCents - cents(480) - cents(310)).toBe(-cents(116));
    expect(snap.altNetCents).toBe(-cents(116));
  });
  test('six complete weeks sum to $3,270.00, average $545.00, same as check plus tips', () => {
    const total = COMBINED_WEEKS.reduce((s, [, amount]) => s + cents(amount), 0);
    expect(total).toBe(cents(3270));
    expect(Math.round(total / 6)).toBe(cents(545));
    const planned = stream(data, 'club check').plannedCents + stream(data, 'tips').plannedCents;
    expect(planned).toBe(cents(310) + cents(235));
    expect(planned).toBe(cents(545));
    const check = stream(data, 'club check');
    const landed = payOccurrences(check, data.payOverrides, '2026-10-01', '2026-11-26');
    expect(landed.reduce((s, p) => s + p.cents, 0)).toBe(cents(3270));
  });
  test('estimate and confirm flags are kept in the seed', () => {
    expect(data.streams.every((s) => s.amountStatus === 'estimate')).toBe(true);
    expect(bill(data, 'Northwind').amountStatus).toBe('estimate');
    expect(bill(data, 'After-school').amountStatus).toBe('estimate');
    expect(bill(data, 'After-school').confirmNote).toBeTruthy();
    expect(bill(data, 'Shield').confirmNote).toBeTruthy();
    expect(bill(data, 'Volt Payment').amountStatus).toBe('confirm');
    expect(bill(data, 'Prairie').amountStatus).toBe('estimate');
    expect(bill(data, 'Prairie').confirmNote).toBeTruthy();
    const off = data.obligations.filter((o) => !o.includeInForecast && o.status === 'active');
    expect(off).toHaveLength(12);
    expect(off.every((o) => o.amountStatus === 'confirm' && o.review === 'pending')).toBe(true);
    expect(data.obligations.filter((o) => o.status === 'cancelled').map((o) => o.name)).toEqual([
      'Cinema Max', 'Chat Plus', 'SuperBot Heavy',
    ]);
    expect(data.goals.map((g) => [g.tag, g.amountStatus, g.savedCents])).toEqual([
      ['1', 'confirm', 0], ['2', 'confirm', 0], ['3a', 'confirmed', 0], ['3b', 'confirmed', 0],
    ]);
    expect(data.settings.everydayStatus).toBe('estimate');
  });
});

describe('forecast from the seed, everyday spending off', () => {
  const data = everydayOff(seed());
  test('Nov 28, Nov 30, Dec 1 and Dec 2', () => {
    expect(forecast(data, TODAY)[0].date).toBe('2026-11-28');
    expect(day(data, '2026-11-28').balanceCents).toBe(cents(387.35));
    expect(day(data, '2026-11-28').outs.map((o) => o.label)).toEqual(['Orchid card']);
    expect(day(data, '2026-11-29').balanceCents).toBe(cents(387.35));
    expect(day(data, '2026-11-30').balanceCents).toBe(cents(314.85));
    expect(day(data, '2026-11-30').outs.map((o) => o.label)).toEqual(['Stream TV']);
    expect(day(data, '2026-12-01').balanceCents).toBe(-cents(1185.15));
    expect(day(data, '2026-12-01').outs.map((o) => o.label)).toEqual(['Rent, Maple Court']);
    expect(day(data, '2026-12-02').balanceCents).toBe(cents(964.85));
  });
  test('first shortfall is Dec 1, $1,185.15, caused by rent, covered before the late fee', () => {
    const s = firstShortfall(forecast(data, TODAY), data.settings.cushionCents)!;
    expect(s.date).toBe('2026-12-01');
    expect(s.gapCents).toBe(cents(1185.15));
    expect(s.causes.map((c) => c.label)).toEqual(['Rent, Maple Court']);
    expect(s.coveredBy).toBe('2026-12-02');
    expect(s.late).toEqual({ date: '2026-12-08', feeCents: 7500, coveredInTime: true });
    expect(s.outlook).toBe('covered by Dec 2, before the Dec 8 late fee');
  });
  test('the forecast runs 90 days from the as-of date', () => {
    const days = forecast(data, TODAY);
    expect(days).toHaveLength(91);
    expect(days[90].date).toBe('2027-02-26');
  });
  test('pay that landed on or before the as-of date is not added again', () => {
    expect(day(data, '2026-11-28').ins).toEqual([]);
    expect(day(data, '2026-12-04').ins.map((i) => i.cents).sort()).toEqual([23500, 31000]);
  });
  test('Bookshelf comes out at $9.49 from Dec 19', () => {
    expect(day(data, '2026-12-19').outs.find((o) => o.label === 'Bookshelf')!.cents).toBe(949);
  });
  test('a cushion makes the gap bigger; a late rule that is missed says so', () => {
    const tight = { ...data, settings: { ...data.settings, cushionCents: cents(700) } };
    const s = firstShortfall(forecast(tight, TODAY), cents(700))!;
    expect(s.date).toBe('2026-11-28');
    const noSam = { ...data, streams: data.streams.filter((x) => x.owner !== 'Sam') };
    const s2 = firstShortfall(forecast(noSam, TODAY), 0)!;
    expect(s2.date).toBe('2026-12-01');
    expect(s2.outlook).toBe('still short on Dec 8, $75.00 late fee likely');
  });
});

describe('forecast from the seed, everyday spending on', () => {
  const data = seed();
  test('$86.60 a day starts Nov 29', () => {
    expect(data.settings.includeEveryday).toBe(true);
    expect(day(data, '2026-11-28').balanceCents).toBe(cents(387.35));
    expect(day(data, '2026-11-28').everydayCents).toBe(0);
    expect(day(data, '2026-11-29').balanceCents).toBe(cents(300.75));
    expect(day(data, '2026-12-01').balanceCents).toBe(-cents(1444.95));
    expect(day(data, '2026-12-02').balanceCents).toBe(cents(618.45));
  });
  test('first shortfall is Dec 1, $1,444.95, still covered before Dec 8', () => {
    const s = firstShortfall(forecast(data, TODAY), 0)!;
    expect([s.date, s.gapCents]).toEqual(['2026-12-01', cents(1444.95)]);
    expect(s.outlook).toBe('covered by Dec 2, before the Dec 8 late fee');
  });
});

describe('what is left out of the forecast', () => {
  const data = everydayOff(seed());
  const rent = bill(data, 'Rent');
  const volt = bill(data, 'Volt Payment');
  test('a paid bill is left out', () => {
    const paid = setOccurrenceStatus(data, rent.id, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-01' });
    expect(day(paid, '2026-12-01').balanceCents).toBe(cents(314.85));
    expect(firstShortfall(forecast(paid, TODAY), 0)?.date).not.toBe('2026-12-01');
    const back = setOccurrenceStatus(paid, rent.id, '2026-12-01', 'unpaid');
    expect(back.occurrenceOverrides).toEqual(data.occurrenceOverrides);
    expect(day(back, '2026-12-01').balanceCents).toBe(-cents(1185.15));
  });
  test('paid elsewhere and skipped are left out', () => {
    for (const status of ['paid-elsewhere', 'skipped'] as const) {
      const d = setOccurrenceStatus(data, rent.id, '2026-12-01', status);
      expect(day(d, '2026-12-01').balanceCents).toBe(cents(314.85));
    }
  });
  test('open items are left out', () => {
    const open = occurrences(data, '2026-10-01', '2026-11-27').filter((o) => o.status === 'open');
    expect(open.map((o) => [o.name, o.dueDate, o.amountCents])).toEqual([
      ['Prairie Energy', '2026-10-22', 31000],
      ['Volt Payment', '2026-10-25', 48000],
      ['Prairie Energy', '2026-11-22', 0],
      ['Volt Payment', '2026-11-25', 48000],
    ]);
    expect(open.every((o) => flagsFor(o, TODAY).confirm)).toBe(true);
    expect(forecast(data, TODAY).flatMap((d) => d.outs).some((o) => o.dueDate < '2026-11-28')).toBe(false);
  });
  test('include-off items are left out, and count once turned on', () => {
    expect(day(data, '2026-12-02').outs.map((o) => o.label)).toEqual([]);
    expect(day(data, '2026-12-01').outs.map((o) => o.label)).not.toContain('Car tags renewal');
    const on = {
      ...data,
      obligations: data.obligations.map((o) => (o.name.startsWith('Outfitter') ? { ...o, includeInForecast: true } : o)),
    };
    expect(day(on, '2026-12-02').balanceCents).toBe(cents(964.85) - 2200);
  });
  test('"still owed" on the Nov 25 Volt open item puts $480.00 back in', () => {
    const owed = stillOwed(data, volt.id, '2026-11-25');
    const first = day(owed, '2026-11-28');
    const out = first.outs.find((o) => o.label === 'Volt Payment')!;
    expect([out.cents, out.dueDate, out.carried]).toEqual([48000, '2026-11-25', true]);
    expect(first.balanceCents).toBe(cents(387.35) - 48000);
    const occ = occurrences(owed, '2026-11-25', '2026-11-25')[0];
    expect(flagsFor(occ, TODAY).overdue).toBe(true);
    // the Oct 25 one is still an open question
    expect(occurrences(owed, '2026-10-25', '2026-10-25')[0].status).toBe('open');
  });
  test('"paid elsewhere" on an open item keeps it out', () => {
    const d = paidElsewhere(data, volt.id, '2026-11-25');
    expect(day(d, '2026-11-28').balanceCents).toBe(cents(387.35));
    expect(occurrences(d, '2026-11-25', '2026-11-25')[0].status).toBe('paid-elsewhere');
  });
  test('Orchid card on the as-of date is a normal unpaid bill with a confirm badge', () => {
    const occ = occurrences(data, '2026-11-28', '2026-11-28')[0];
    expect([occ.name, occ.status, occ.amountCents]).toEqual(['Orchid card', 'unpaid', 2500]);
    expect(flagsFor(occ, TODAY).confirm).toBe(true);
  });
});

describe('marking pay landed', () => {
  const data = everydayOff(seed());
  const sam = stream(data, 'Sam');
  test('Dec 4 check landed Dec 2 at $2,100.00 moves the line by -$50.00 from Dec 2 on', () => {
    const landed = markLanded(data, sam.id, '2026-12-04', 210000, '2026-12-02');
    expect(day(landed, '2026-12-01').balanceCents).toBe(day(data, '2026-12-01').balanceCents);
    for (const d of ['2026-12-02', '2026-12-15', '2027-02-26']) {
      expect(day(landed, d).balanceCents - day(data, d).balanceCents).toBe(-5000);
    }
    expect(undoLanded(landed, sam.id, '2026-12-04').payOverrides).toEqual(data.payOverrides);
  });
});

describe('overdue and late fees', () => {
  const data = seed();
  const rentOn = (todayDate: string) => {
    const occ = occurrences(data, '2026-12-01', '2026-12-01').find((o) => o.name.startsWith('Rent'))!;
    return flagsFor(occ, todayDate);
  };
  test('not overdue on or before the due date', () => {
    expect(rentOn('2026-12-01').overdue).toBe(false);
    expect(rentOn('2026-11-28').lateFeeComing).toEqual({ date: '2026-12-08', feeCents: 7500 });
  });
  test('Dec 5: overdue, late fee after Dec 8', () => {
    const f = rentOn('2026-12-05');
    expect(f.overdue).toBe(true);
    expect(f.lateFeeComing).toEqual({ date: '2026-12-08', feeCents: 7500 });
    expect(f.lateFeeLikely).toBeUndefined();
  });
  test('Dec 8 is the last day before the fee', () => {
    expect(rentOn('2026-12-08').lateFeeLikely).toBeUndefined();
  });
  test('Dec 9: overdue and late fee likely +$75.00', () => {
    const f = rentOn('2026-12-09');
    expect(f.overdue).toBe(true);
    expect(f.lateFeeLikely).toEqual({ feeCents: 7500 });
    expect(`late fee likely +${fmt(f.lateFeeLikely!.feeCents)}`).toBe('late fee likely +$75.00');
  });
  test('a paid bill is never overdue', () => {
    const rent = bill(data, 'Rent');
    const paid = setOccurrenceStatus(data, rent.id, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-03' });
    const occ = occurrences(paid, '2026-12-01', '2026-12-01').find((o) => o.name.startsWith('Rent'))!;
    const f = flagsFor(occ, '2026-12-09');
    expect([f.overdue, f.lateFeeLikely]).toEqual([false, undefined]);
  });
});

describe('goal set-aside per paycheck', () => {
  const data = seed();
  const goal = (tag: string) => data.goals.find((g) => g.tag === tag)!;
  test('Pawn loan funded by Alex: 4 Fridays, $225.00', () => {
    const plan = goalPlan(goal('2'), data, TODAY);
    expect(plan.landDates).toEqual(['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
    expect(plan.perPaycheckCents).toBe(22500);
    expect(plan.progress).toBe(0);
  });
  test('Pawn loan funded by both: 7 land dates, $128.58', () => {
    const plan = goalPlan({ ...goal('2'), fundedBy: 'both' }, data, TODAY);
    expect(plan.landDates).toEqual([
      '2026-12-02', '2026-12-04', '2026-12-11', '2026-12-16', '2026-12-18', '2026-12-25', '2026-12-30',
    ]);
    expect(plan.perPaycheckCents).toBe(12858);
  });
  test('Volt catch-up funded by both: Dec 2, Dec 4, Dec 11, $160.00', () => {
    const plan = goalPlan(goal('1'), data, TODAY);
    expect(plan.landDates).toEqual(['2026-12-02', '2026-12-04', '2026-12-11']);
    expect(plan.perPaycheckCents).toBe(16000);
  });
  test('rent goals', () => {
    expect(goalPlan(goal('3a'), data, TODAY).landDates).toEqual(['2026-12-02', '2026-12-16', '2026-12-30']);
    expect(goalPlan(goal('3a'), data, TODAY).perPaycheckCents).toBe(50000);
    expect(goalPlan(goal('3b'), data, TODAY).landDates).toHaveLength(14);
    expect(goalPlan(goal('3b'), data, TODAY).perPaycheckCents).toBe(10715);
  });
  test('a goal past its date with money still needed shows "needed now"', () => {
    const plan = goalPlan(goal('1'), data, '2026-12-12');
    expect(plan.perPaycheckCents).toBeNull();
    expect(plan.neededNowCents).toBe(48000);
  });
  test('progress is saved over target, and a met goal needs nothing', () => {
    expect(goalPlan({ ...goal('2'), savedCents: 22500 }, data, TODAY).progress).toBe(0.25);
    expect(goalPlan({ ...goal('2'), savedCents: 22500 }, data, TODAY).perPaycheckCents).toBe(16875);
    const done = goalPlan({ ...goal('2'), savedCents: 90000 }, data, '2027-02-01');
    expect([done.done, done.perPaycheckCents, done.neededNowCents]).toEqual([true, null, null]);
  });
});

describe('monthly in vs out', () => {
  const data = seed();
  test('December 2026: three biweekly checks and four Fridays', () => {
    const m = monthSummary(data, '2026-12', TODAY);
    expect(m.payCents).toBe(3 * 215000 + 4 * 54500);
    expect(m.projected).toBe(true);
    expect(m.allowanceCents).toBe(31 * 8660);
    // $3,707.77 of bills, with Bookshelf at $9.49 instead of $1.25
    expect(m.billsCents).toBe(370777 - 125 + 949);
    expect(m.outCents).toBe(m.billsCents + m.allowanceCents);
  });
  test('January 2027 has two biweekly checks (no double count of the Jan 1 check)', () => {
    const m = monthSummary(data, '2027-01', TODAY);
    expect(m.payCents).toBe(2 * 215000 + 5 * 54500);
  });
  test('quick-add entries count: income any day, spending up to today', () => {
    const withTx: AppData = {
      ...data,
      transactions: [
        { id: 'x', date: '2026-12-03', amountCents: -5000, note: '' },
        { id: 'y', date: '2026-12-20', amountCents: 12000, note: '' },
      ],
    };
    const m = monthSummary(withTx, '2026-12', '2026-12-10');
    expect(m.spendingCents).toBe(5000);
    expect(m.extraIncomeCents).toBe(12000);
    expect(m.allowanceCents).toBe(21 * 8660);
  });
  test('a past month is not a projection', () => {
    expect(monthSummary(data, '2026-12', '2027-01-05').projected).toBe(false);
  });
});
