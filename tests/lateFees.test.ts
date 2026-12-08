import { describe, expect, test } from 'vitest';
import { setPayDate, setPaymentPlan, upsert } from '../src/lib/actions';
import { forecast } from '../src/lib/forecast';
import { lateView } from '../src/lib/lateFees';
import { flagsFor, lateDateFor, occurrences } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const RENT = 'Rent, Maple Court';
const DUE = '2026-12-01';
const row = (data: AppData, today: string, due = DUE) => lateView(data, today).rows.find((r) => r.name === RENT && r.dueDate === due)!;

describe('late fees and grace days', () => {
  test('a row carries the late day, the fee, the days left and the planned pay day', () => {
    const data = seed();
    const rent = bill(data, RENT);
    const r = row(data, '2026-11-29');
    expect(r).toMatchObject({
      obligationId: rent.id, lateAfterDay: 8, lateFeeCents: 7500, lateDate: '2026-12-08', daysLeft: 9,
      payDate: DUE, paidInFullDate: DUE, plannedLate: false, level: 'ok', owedCents: rent.amountCents,
    });
    // amber inside a week, still not red while the plan is in time
    expect(row(data, '2026-12-01')).toMatchObject({ daysLeft: 7, level: 'amber' });
  });

  test('planned after the late date is red; on or before it is not', () => {
    const rent = bill(seed(), RENT);
    const on = setPayDate(seed(), rent.id, DUE, 'moved', '2026-12-08');
    expect(row(on, '2026-11-29')).toMatchObject({ payDate: '2026-12-08', plannedLate: false, level: 'ok' });
    const after = setPayDate(seed(), rent.id, DUE, 'put-off', '2026-12-11');
    expect(row(after, '2026-11-29')).toMatchObject({ payDate: '2026-12-11', plannedLate: true, level: 'red', daysLeft: 9 });
    // the days left count down to zero on the late date and go negative after it
    expect(row(after, '2026-12-08').daysLeft).toBe(0);
    expect(row(after, '2026-12-09')).toMatchObject({ daysLeft: -1, level: 'red' });
    expect(lateView(after, '2026-11-29').redCount).toBe(1);
    expect(lateView(on, '2026-11-29').redCount).toBe(0);
  });

  test('unpaid past the late date is red even with no plan; a split is judged by its last payment', () => {
    const data = seed();
    const rent = bill(data, RENT);
    expect(row(data, '2026-12-09')).toMatchObject({ daysLeft: -1, level: 'red', plannedLate: false });
    const split = setPaymentPlan(data, rent.id, DUE, [
      { date: '2026-12-04', amountCents: 100000 }, { date: '2026-12-18', amountCents: rent.amountCents - 100000 },
    ], '', '2026-11-29');
    expect(row(split, '2026-11-29')).toMatchObject({ payDate: '2026-12-04', paidInFullDate: '2026-12-18', plannedLate: true, level: 'red' });
  });

  test('a bill with no late day set is never red and is listed apart', () => {
    const data = seed();
    const view = lateView(data, '2027-01-20');
    const named = new Set(view.rows.map((r) => r.name));
    expect([...named]).toEqual([RENT]);
    expect(view.none.some((n) => n.name === 'Fiber Internet')).toBe(true);
    expect(view.none.some((n) => n.name === RENT)).toBe(false);
    // each bill once
    expect(new Set(view.none.map((n) => n.obligationId)).size).toBe(view.none.length);
    // taking the late day off the rent moves it to that list
    const plain = upsert(data, 'obligations', { ...bill(data, RENT), lateAfterDay: undefined, lateFeeCents: undefined });
    expect(lateView(plain, '2027-01-20').rows).toEqual([]);
    expect(lateView(plain, '2027-01-20').redCount).toBe(0);
  });

  test('a late day past the end of a short month lands on its last day', () => {
    const data = upsert(seed(), 'obligations', { ...bill(seed(), RENT), schedule: { type: 'monthly', day: 20 }, lateAfterDay: 31 });
    const feb = lateView(data, '2027-02-01').rows.find((r) => r.dueDate === '2027-02-20')!;
    expect(feb.lateDate).toBe('2027-02-28');
    expect(feb.lateDate).toBe(lateDateFor(bill(data, RENT), '2027-02-20'));
    // a late day earlier than the due day belongs to the next month
    const wrap = upsert(seed(), 'obligations', { ...bill(seed(), RENT), schedule: { type: 'monthly', day: 25 }, lateAfterDay: 5 });
    expect(lateView(wrap, '2026-12-01').rows.find((r) => r.dueDate === '2026-12-25')!.lateDate).toBe('2027-01-05');
  });

  test('paid bills drop out, the badges keep their wording, and nothing changes the forecast', () => {
    const data = setPayDate(seed(), bill(seed(), RENT).id, DUE, 'put-off', '2026-12-11');
    const before = JSON.stringify(forecast(data, '2026-11-29'));
    lateView(data, '2026-11-29');
    expect(JSON.stringify(forecast(data, '2026-11-29'))).toBe(before);
    const occ = occurrences(data, DUE, DUE).find((o) => o.name === RENT)!;
    expect(flagsFor(occ, '2026-11-29').lateFeeComing).toEqual({ date: '2026-12-08', feeCents: 7500 });
    expect(flagsFor(occ, '2026-12-12').lateFeeLikely).toEqual({ feeCents: 7500 });
    const paid: AppData = {
      ...data,
      occurrenceOverrides: data.occurrenceOverrides.map((o) => (o.dueDate === DUE && o.obligationId === occ.obligationId ? { ...o, status: 'paid', paidCents: occ.amountCents, paidDate: '2026-12-02' } : o)),
    };
    expect(lateView(paid, '2026-11-29').rows.some((r) => r.dueDate === DUE)).toBe(false);
  });
});
