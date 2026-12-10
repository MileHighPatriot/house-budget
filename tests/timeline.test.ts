import { describe, expect, test } from 'vitest';
import { setPartPaid, setPayDate, setPaymentPlan } from '../src/lib/actions';
import { addDays } from '../src/lib/dates';
import { estimateWeeks, fillFromDue, maxWeeks, payWeekStart } from '../src/lib/estimate';
import { asOfDate, forecast, horizonEnd } from '../src/lib/forecast';
import { paydayGroups, type GroupBill } from '../src/lib/paydayGroups';
import { expandSplitParts, partLabel, payLabel } from '../src/lib/plan';
import { safeToSpend } from '../src/lib/safeToSpend';
import { countsInForecast, occurrences, showDate, type Occurrence } from '../src/lib/schedule';
import { timelineGroups, timelineList, type TimelineGroup } from '../src/lib/timeline';
import type { AppData, PlanPart } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const NAME = 'Phone plan (Sam)';
const DUE = '2026-12-08';
const EARLY = '2026-12-01';
const phone = (data: AppData) => bill(data, NAME);
const occ = (data: AppData) => occurrences(data, DUE, DUE).find((o) => o.name === NAME)!;
const total = (data: AppData) => occ(data).amountCents;
const plan = (data: AppData, parts: PlanPart[]) => setPaymentPlan(data, phone(data).id, DUE, parts, '', TODAY);

/** The due dates the Due page hands to its Timeline, with the All filter. */
const listed = (data: AppData): Occurrence[] => {
  const end = horizonEnd(data, TODAY);
  const all = occurrences(data, addDays(TODAY, -800), addDays(end, 300), TODAY);
  return timelineList(all.filter((o) => o.status !== 'open' && (o.included || o.obligation.schedule.type === 'once')), end, TODAY);
};
const timeline = (data: AppData, openOnly = false): TimelineGroup[] => timelineGroups(listed(data), TODAY, openOnly);
const sum = (groups: { unpaidCents: number }[]) => groups.reduce((s, g) => s + g.unpaidCents, 0);

/** The Timeline as it was before split bills were listed by payment: one row per due date, at the full amount. */
function before(data: AppData) {
  const groups = new Map<string, Occurrence[]>();
  for (const o of listed(data)) {
    const key = o.status === 'unpaid' && !o.tab && showDate(o) < TODAY ? 'overdue' : payWeekStart(showDate(o));
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  return [...groups.keys()]
    .sort((a, b) => (a === 'overdue' ? -1 : b === 'overdue' ? 1 : a.localeCompare(b)))
    .map((key) => {
      const rows = [...groups.get(key)!].sort((a, b) => showDate(a).localeCompare(showDate(b)));
      return {
        key,
        rows: rows.map((o) => o.obligationId + o.dueDate),
        unpaidCents: rows.filter((o) => o.status === 'unpaid' && o.included).reduce((s, o) => s + (o.tab ? o.remainingCents : o.amountCents), 0),
      };
    });
}
const plain = (groups: TimelineGroup[]) => groups.map((g) => ({ key: g.key, rows: g.rows.map((r) => r.key), unpaidCents: g.unpaidCents }));

/** The split bill's rows on the Timeline, as plain facts. */
const parts = (data: AppData, openOnly = false) =>
  timeline(data, openOnly).flatMap((g) =>
    g.rows.filter((r) => r.part && r.occ.name === NAME && r.occ.dueDate === DUE).map((r) => ({
      week: g.key, date: r.date, cents: r.part!.done ? r.part!.amountCents : r.part!.owedCents,
      label: partLabel(r.part!), due: r.part!.dueDate, done: r.part!.done, key: r.key,
    })));
/** The same bill under By paycheck. */
const byPaycheck = (data: AppData): GroupBill[] =>
  paydayGroups(data, TODAY).flatMap((g) => g.bills.filter((b) => b.name === NAME && b.dueDate === DUE));

/** By paycheck's bills as they were read before the shared split function: straight from the payments still to make. */
function oldPaycheckBills(data: AppData): string[] {
  const end = horizonEnd(data, TODAY);
  const out: string[] = [];
  for (const o of occurrences(data, addDays(asOfDate(data), -800), addDays(end, 62), TODAY)) {
    if (!countsInForecast(o)) continue;
    for (const p of o.payments) {
      if (p.date <= end) out.push([o.obligationId, o.dueDate, p.date, p.cents, p.part ? `${p.part.index} of ${p.part.of}` : ''].join('|'));
    }
  }
  return out.sort();
}
const newPaycheckBills = (data: AppData): string[] =>
  paydayGroups(data, TODAY).flatMap((g) => g.bills.map((b) => [b.obligationId, b.dueDate, b.date, b.cents, b.part ?? ''].join('|'))).sort();

const two = (data: AppData): AppData => {
  const first = Math.round(total(data) / 5);
  return plan(data, [{ date: EARLY, amountCents: first }, { date: DUE, amountCents: total(data) - first }]);
};
const three = (data: AppData): AppData => {
  const each = Math.floor(total(data) / 3);
  return plan(data, [
    { date: EARLY, amountCents: each }, { date: '2026-12-05', amountCents: each }, { date: DUE, amountCents: total(data) - 2 * each },
  ]);
};

describe('a split bill on the Timeline', () => {
  test('two payments are two rows, each on its own day in its own week, with the due date on both', () => {
    const data = two(seed());
    const rows = parts(data);
    const first = Math.round(total(data) / 5);
    expect(rows).toEqual([
      { week: payWeekStart(EARLY), date: EARLY, cents: first, label: 'Dec 1 · due Dec 8 · payment 1 of 2', due: DUE, done: false, key: `${phone(data).id}${DUE}#1` },
      { week: payWeekStart(DUE), date: DUE, cents: total(data) - first, label: 'Dec 8 · payment 2 of 2', due: DUE, done: false, key: `${phone(data).id}${DUE}#2` },
    ]);
    expect(rows[0].week).not.toBe(rows[1].week);
    // no row for the whole bill is left behind
    expect(timeline(data).flatMap((g) => g.rows).filter((r) => r.occ.name === NAME && r.occ.dueDate === DUE && !r.part)).toEqual([]);
  });

  test('three payments, two of them in the same week', () => {
    const data = three(seed());
    const rows = parts(data);
    expect(rows.map((r) => r.label)).toEqual(['Dec 1 · due Dec 8 · payment 1 of 3', 'Dec 5 · due Dec 8 · payment 2 of 3', 'Dec 8 · payment 3 of 3']);
    expect(rows.map((r) => r.week)).toEqual([payWeekStart(EARLY), '2026-12-04', '2026-12-04']);
    expect(rows.reduce((s, r) => s + r.cents, 0)).toBe(total(data));
    // the week holding two of them counts both, and nothing else changes in it
    const week = (d: AppData) => timeline(d).find((g) => g.key === '2026-12-04')!.unpaidCents;
    expect(week(data)).toBe(week(seed()) - rows[0].cents);
    expect(new Set(timeline(data).flatMap((g) => g.rows.map((r) => r.key))).size).toBe(timeline(data).flatMap((g) => g.rows).length);
  });

  test('a payment marked paid shows paid, the other stays unpaid, and By paycheck agrees', () => {
    const start = two(seed());
    const data = setPartPaid(start, phone(start).id, DUE, 0, true, TODAY);
    const rows = parts(data);
    expect(rows.map((r) => [r.label, r.done])).toEqual([['Dec 1 · due Dec 8 · payment 1 of 2', true], ['Dec 8 · payment 2 of 2', false]]);
    // By paycheck lists what is still to pay: the paid payment is gone from it
    expect(byPaycheck(data).map((b) => [b.date, b.cents, b.part])).toEqual([[DUE, rows[1].cents, '2 of 2']]);
    // the paid payment adds nothing to its week
    expect(sum(timeline(data))).toBe(sum(timeline(start)) - rows[0].cents);
    // the Unpaid filter leaves the paid payment out
    expect(parts(data, true).map((r) => r.label)).toEqual(['Dec 8 · payment 2 of 2']);
    // taking it back puts everything where it was
    const undone = setPartPaid(data, phone(data).id, DUE, 0, false, TODAY);
    expect(parts(undone)).toEqual(parts(start));
    expect(byPaycheck(undone)).toEqual(byPaycheck(start));
  });

  test('every payment paid: the bill is one paid row again', () => {
    let data = two(seed());
    data = setPartPaid(setPartPaid(data, phone(data).id, DUE, 0, true, TODAY), phone(data).id, DUE, 1, true, TODAY);
    expect(parts(data)).toEqual([]);
    const row = timeline(data).flatMap((g) => g.rows).find((r) => r.occ.name === NAME && r.occ.dueDate === DUE)!;
    expect(row.occ.status).toBe('paid');
    expect(row.unpaidCents).toBe(0);
    expect(byPaycheck(data)).toEqual([]);
  });

  test('an unpaid payment whose day has passed is listed under Overdue', () => {
    const data = plan(seed(), [{ date: '2026-11-20', amountCents: 1000 }, { date: DUE, amountCents: total(seed()) - 1000 }]);
    expect(parts(data).map((r) => r.week)).toEqual(['overdue', payWeekStart(DUE)]);
  });

  test('the totals for the whole range are the same as before, and the payments add up to the bill', () => {
    for (const make of [two, three]) {
      const data = make(seed());
      expect(sum(timeline(data))).toBe(sum(before(data)));
      expect(sum(timeline(data))).toBe(sum(timeline(seed())));
      expect(parts(data).reduce((s, r) => s + r.cents, 0)).toBe(total(data));
      expect(expandSplitParts(occ(data)).reduce((s, p) => s + p.owedCents, 0)).toBe(occ(data).remainingCents);
    }
  });

  test('bills that are not split are listed exactly as before', () => {
    const base = seed();
    const moved = setPayDate(base, bill(base, 'Rent').id, occurrences(base, TODAY, addDays(TODAY, 40), TODAY).find((o) => o.name.startsWith('Rent'))!.dueDate, 'put-off', addDays(TODAY, 20), '');
    for (const data of [base, moved]) expect(plain(timeline(data))).toEqual(before(data));
    // with a split, every other row and every other week is untouched
    const split = two(base);
    const others = (groups: { key: string; rows: string[] }[]) =>
      groups.map((g) => ({ key: g.key, rows: g.rows.filter((k) => !k.startsWith(phone(base).id + DUE)) })).filter((g) => g.rows.length > 0);
    expect(others(plain(timeline(split)))).toEqual(others(before(split)));
    expect(expandSplitParts(occ(base))).toEqual([]);
  });

  test('Timeline and By paycheck show the same payments: dates, amounts, labels and what is still unpaid', () => {
    const start = three(seed());
    for (const data of [two(seed()), start, setPartPaid(start, phone(start).id, DUE, 1, true, TODAY)]) {
      const open = parts(data).filter((r) => !r.done);
      const pay = byPaycheck(data);
      expect(open.map((r) => [r.date, r.cents, r.label, r.due])).toEqual(pay.map((b) => [b.date, b.cents, payLabel(b.date, b.dueDate, b.part), b.dueDate]));
      expect(open.length).toBeGreaterThan(0);
    }
  });

  test('By paycheck reads the same bills through the shared function as it did straight from the payments', () => {
    const start = three(seed());
    for (const data of [seed(), two(seed()), start, setPartPaid(start, phone(start).id, DUE, 0, true, TODAY)]) {
      expect(newPaycheckBills(data)).toEqual(oldPaycheckBills(data));
    }
  });

  test('the forecast, safe to spend and Estimate take out exactly the payments the Timeline lists', () => {
    const data = three(seed());
    const outs = forecast(data, TODAY).flatMap((d) => d.outs.filter((o) => o.label.startsWith(NAME) && o.dueDate === DUE).map((o) => [d.date, o.cents]));
    expect(outs).toEqual(parts(data).map((r) => [r.date, r.cents]));
    // splitting moves money between days only: the end of the forecast is where it was
    expect(forecast(data, TODAY).at(-1)!.balanceCents).toBe(forecast(seed(), TODAY).at(-1)!.balanceCents);
    expect(safeToSpend(data, TODAY).cents).toBeLessThanOrEqual(safeToSpend(seed(), TODAY).cents);
    const weeks = estimateWeeks(data, fillFromDue(data, TODAY), TODAY, maxWeeks(data, TODAY));
    for (const r of parts(data)) {
      const inWeek = weeks.find((w) => w.start === r.week)!.bills.filter((b) => b.bill.occ.name === NAME && b.bill.occ.dueDate === DUE).reduce((s, b) => s + b.cents, 0);
      const sameWeek = parts(data).filter((x) => x.week === r.week).reduce((s, x) => s + x.cents, 0);
      expect(inWeek).toBe(sameWeek);
    }
  });
});
