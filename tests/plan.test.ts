import { describe, expect, test } from 'vitest';
import { clearPlan, countAsOwed, patchOccurrence, setOccurrenceStatus, setPartPaid, setPayDate, setPaymentPlan } from '../src/lib/actions';
import { parseBackup, serializeBackup } from '../src/lib/backup';
import { forecast } from '../src/lib/forecast';
import { evenParts, planLine, planProblem } from '../src/lib/plan';
import { fromRow, toRow } from '../src/lib/remote/rows';
import { flagsFor, nextOpenDue, occurrences, showDate, showDates } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const DUE = '2026-12-08';
const phone = (data: AppData) => bill(data, 'Phone plan (Sam)');
const occ = (data: AppData, name = 'Phone plan (Sam)', due = DUE) =>
  occurrences(data, due, due).find((o) => o.name.startsWith(name))!;
/** What the forecast takes out for one due date of a bill, as [day, cents, label]. */
const outs = (data: AppData, name = 'Phone plan (Sam)', due = DUE) =>
  forecast(data, TODAY).flatMap((d) =>
    d.outs.filter((o) => o.label.startsWith(name) && o.dueDate === due).map((o) => [d.date, o.cents, o.label] as const));

describe('splitting a bill into payments', () => {
  test('equal payments add up exactly: the odd cents go on the last one', () => {
    const parts = evenParts(18040, 3, '2026-12-08', 'two-weeks');
    expect(parts).toEqual([
      { date: '2026-12-08', amountCents: 6013 },
      { date: '2026-12-22', amountCents: 6013 },
      { date: '2027-01-05', amountCents: 6014 },
    ]);
    expect(evenParts(10000, 4, '2026-12-01', 'week').map((p) => p.date)).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22']);
    for (const [total, n] of [[1, 2], [999, 7], [150000, 12]] as const) {
      expect(evenParts(total, n, '2026-12-01', 'week').reduce((s, p) => s + p.amountCents, 0)).toBe(total);
    }
  });

  test('monthly payments keep the day, held to the end of short months, across a year end', () => {
    expect(evenParts(30000, 4, '2026-11-30', 'month').map((p) => p.date)).toEqual(['2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28']);
  });

  test('the number of payments is held between 2 and 12', () => {
    expect(evenParts(1000, 1, '2026-12-01', 'week')).toHaveLength(2);
    expect(evenParts(1000, 40, '2026-12-01', 'week')).toHaveLength(12);
  });

  test('a plan is refused in words when it does not hold together', () => {
    const good = evenParts(18040, 3, '2026-12-08', 'week');
    expect(planProblem(good, 18040)).toBe('');
    expect(planProblem(good.slice(0, 1), 18040)).toMatch(/at least 2/);
    expect(planProblem([{ ...good[0], amountCents: 0 }, good[1], good[2]], 18040)).toMatch(/above zero/);
    expect(planProblem([{ ...good[0], date: '' }, good[1], good[2]], 18040)).toMatch(/needs a date/);
    expect(planProblem([{ ...good[0], amountCents: 7000 }, good[1], good[2]], 18040)).toBe('The payments add up to $9.87 more than the bill.');
    expect(planProblem(good.slice(0, 2), 18040)).toBe('The payments add up to $60.14 less than the bill.');
  });
});

describe('putting a bill off, or paying it on a different day', () => {
  test('with no plan, nothing changes: one payment on the due date', () => {
    const o = occ(seed());
    expect(o.plan).toBeUndefined();
    expect(o.payDate).toBe(DUE);
    expect(o.payments).toEqual([{ date: DUE, cents: 18040 }]);
    expect(showDate(o)).toBe(DUE);
    expect(planLine(o)).toBe('');
    expect(outs(seed())).toEqual([[DUE, 18040, 'Phone plan (Sam)']]);
  });

  test('put off: the due date stays, the money leaves on the chosen day', () => {
    const base = seed();
    const data = setPayDate(base, phone(base).id, DUE, 'put-off', '2026-12-18', ' waiting on the next check ');
    const o = occ(data);
    expect(o.dueDate).toBe(DUE);
    expect(o.payDate).toBe('2026-12-18');
    expect(o.plan).toEqual({ kind: 'put-off', note: 'waiting on the next check', payDate: '2026-12-18' });
    expect(planLine(o)).toBe('put off to Dec 18');
    expect(showDates(o)).toEqual(['2026-12-18']);
    expect(outs(data)).toEqual([['2026-12-18', 18040, 'Phone plan (Sam)']]);
    // the same money, on another day: the forecast ends in the same place
    const end = (d: AppData) => forecast(d, TODAY).at(-1)!.balanceCents;
    expect(end(data)).toBe(end(base));
    // it is not overdue until the day it was put off to has passed
    expect(flagsFor(o, '2026-12-10').overdue).toBe(false);
    expect(flagsFor(o, '2026-12-18').overdue).toBe(false);
    expect(flagsFor(o, '2026-12-19').overdue).toBe(true);
  });

  test('putting off does not hide a late fee: that still goes by the due date', () => {
    const base = seed();
    const rent = bill(base, 'Rent');
    const data = setPayDate(base, rent.id, '2026-12-01', 'put-off', '2026-12-15');
    const o = occ(data, 'Rent', '2026-12-01');
    expect(o.lateDate).toBe('2026-12-08');
    expect(flagsFor(o, '2026-12-05').lateFeeComing).toEqual({ date: '2026-12-08', feeCents: 7500 });
    expect(flagsFor(o, '2026-12-10').lateFeeLikely).toEqual({ feeCents: 7500 });
    expect(flagsFor(o, '2026-12-10').overdue).toBe(false);
  });

  test('a different day can be earlier, and a bill past the horizon can be pulled inside it', () => {
    const base = seed();
    const data = setPayDate(base, phone(base).id, DUE, 'moved', '2026-12-04');
    expect(planLine(occ(data))).toBe('paying Dec 4');
    expect(outs(data)).toEqual([['2026-12-04', 18040, 'Phone plan (Sam)']]);
    const days = forecast(base, TODAY);
    const horizon = days.at(-1)!.date;
    const beyond = occurrences(base, horizon, '2027-12-31').find((o) => o.name.startsWith('Phone plan (Sam)') && o.dueDate > horizon)!;
    const early = setPayDate(base, phone(base).id, beyond.dueDate, 'moved', horizon);
    expect(outs(base, 'Phone plan (Sam)', beyond.dueDate)).toEqual([]);
    expect(outs(early, 'Phone plan (Sam)', beyond.dueDate)).toEqual([[horizon, 18040, 'Phone plan (Sam)']]);
  });

  test('estimate and confirm marks are untouched by a plan, and nothing is marked paid', () => {
    const base = seed();
    for (const ob of base.obligations.filter((o) => o.status === 'active' && o.schedule.type === 'monthly')) {
      const due = occurrences(base, '2026-12-01', '2026-12-31').find((o) => o.obligationId === ob.id);
      if (!due) continue;
      const before = flagsFor(due, TODAY);
      const after = occurrences(setPayDate(base, ob.id, due.dueDate, 'put-off', '2027-01-05'), due.dueDate, due.dueDate).find((o) => o.obligationId === ob.id)!;
      expect(after.status, ob.name).toBe(due.status);
      expect(after.amountStatus, ob.name).toBe(due.amountStatus);
      expect(flagsFor(after, TODAY).estimate, ob.name).toBe(before.estimate);
      expect(flagsFor(after, TODAY).confirm, ob.name).toBe(before.confirm);
    }
  });

  test('back to the due date leaves no trace', () => {
    const base = seed();
    const data = clearPlan(setPayDate(base, phone(base).id, DUE, 'put-off', '2026-12-18', 'why'), phone(base).id, DUE);
    expect(data.occurrenceOverrides).toEqual(base.occurrenceOverrides);
    expect(outs(data)).toEqual(outs(base));
  });

  test('paying it settles it: nothing more is expected on the planned day', () => {
    const base = seed();
    const put = setPayDate(base, phone(base).id, DUE, 'put-off', '2026-12-18');
    const paid = setOccurrenceStatus(put, phone(base).id, DUE, 'paid', { cents: 18040, date: '2026-12-17' });
    expect(occ(paid).payments).toEqual([]);
    expect(showDate(occ(paid))).toBe(DUE);
    expect(outs(paid)).toEqual([]);
  });
});

describe('a payment plan', () => {
  const planned = () => {
    const base = seed();
    const parts = evenParts(18040, 3, '2026-12-08', 'two-weeks');
    return { base, id: phone(base).id, data: setPaymentPlan(base, phone(base).id, DUE, parts, 'arranged by phone', TODAY) };
  };

  test('each payment leaves on its own day and they add up to the bill', () => {
    const { data } = planned();
    expect(outs(data)).toEqual([
      ['2026-12-08', 6013, 'Phone plan (Sam) (payment 1 of 3)'],
      ['2026-12-22', 6013, 'Phone plan (Sam) (payment 2 of 3)'],
      ['2027-01-05', 6014, 'Phone plan (Sam) (payment 3 of 3)'],
    ]);
    const o = occ(data);
    expect(o.status).toBe('unpaid');
    expect(o.remainingCents).toBe(18040);
    expect(planLine(o)).toBe('payment plan: 0 of 3 paid, next $60.13 Dec 8');
    expect(showDates(o)).toEqual(['2026-12-08', '2026-12-22', '2027-01-05']);
  });

  test('ticking a payment takes it out of the forecast and moves the bill to the next one', () => {
    const { data, id } = planned();
    const one = setPartPaid(data, id, DUE, 0, true, '2026-12-08');
    const o = occ(one);
    expect(o.status).toBe('unpaid');
    expect(o.partlyPaidCents).toBe(6013);
    expect(o.remainingCents).toBe(12027);
    expect(o.payDate).toBe('2026-12-22');
    expect(planLine(o)).toBe('payment plan: 1 of 3 paid, next $60.13 Dec 22');
    expect(outs(one).map((x) => x[0])).toEqual(['2026-12-22', '2027-01-05']);
    expect(flagsFor(o, '2026-12-20').overdue).toBe(false);
    expect(flagsFor(o, '2026-12-23').overdue).toBe(true);
  });

  test('the last tick makes the bill paid, and taking one back makes it unpaid again', () => {
    const { data, id } = planned();
    let next = setPartPaid(data, id, DUE, 0, true, '2026-12-08');
    next = setPartPaid(next, id, DUE, 1, true, '2026-12-22');
    expect(occ(next).status).toBe('unpaid');
    next = setPartPaid(next, id, DUE, 2, true, '2027-01-05');
    expect(occ(next).status).toBe('paid');
    expect(occ(next).paidCents).toBe(18040);
    expect(occ(next).paidDate).toBe('2027-01-05');
    expect(outs(next)).toEqual([]);
    const back = setPartPaid(next, id, DUE, 1, false, '2027-01-06');
    expect(occ(back).status).toBe('unpaid');
    expect(occ(back).paidDate).toBeUndefined();
    expect(outs(back)).toEqual([['2026-12-22', 6013, 'Phone plan (Sam) (payment 2 of 3)']]);
  });

  test('saving a plan with every payment ticked is a paid bill; unticking one on a later save undoes it', () => {
    const { base, id } = planned();
    const parts = evenParts(18040, 2, '2026-12-08', 'week').map((p) => ({ ...p, paid: true }));
    const paid = setPaymentPlan(base, id, DUE, parts, '', '2026-12-16');
    expect(occ(paid).status).toBe('paid');
    const undone = setPaymentPlan(paid, id, DUE, [parts[0], { date: parts[1].date, amountCents: parts[1].amountCents }], '', '2026-12-17');
    expect(occ(undone).status).toBe('unpaid');
    expect(occ(undone).remainingCents).toBe(9020);
  });

  test('the amount changed after the plan was made: what is owed is still exact', () => {
    const { data, id } = planned();
    const more = patchOccurrence(data, id, DUE, { amountCents: 20000, amountStatus: 'confirmed', amountUnknown: false });
    expect(outs(more).map((x) => x[1])).toEqual([6013, 6013, 7974]);
    const less = patchOccurrence(setPartPaid(data, id, DUE, 0, true, TODAY), id, DUE, { amountCents: 10000, amountStatus: 'confirmed', amountUnknown: false });
    expect(outs(less).map((x) => x[1])).toEqual([3987]);
    expect(outs(less).reduce((s, x) => s + x[1], 0)).toBe(10000 - 6013);
  });

  test('switching from a plan to one day drops the payments, and the other way round', () => {
    const { data, id } = planned();
    const moved = setPayDate(data, id, DUE, 'moved', '2026-12-11');
    const stored = moved.occurrenceOverrides.find((o) => o.obligationId === id && o.dueDate === DUE)!;
    expect(stored.planParts).toBeUndefined();
    expect(stored.planNote).toBeUndefined();
    expect(outs(moved)).toEqual([['2026-12-11', 18040, 'Phone plan (Sam)']]);
    const again = setPaymentPlan(moved, id, DUE, evenParts(18040, 2, '2026-12-11', 'week'), '', TODAY);
    expect(again.occurrenceOverrides.find((o) => o.obligationId === id && o.dueDate === DUE)!.payDate).toBeUndefined();
  });
});

describe('a plan travels with the data', () => {
  test('to the database and back', () => {
    const base = seed();
    const data = setPaymentPlan(base, phone(base).id, DUE, evenParts(18040, 3, DUE, 'week').map((p, i) => (i ? p : { ...p, paid: true })), 'note', TODAY);
    const stored = data.occurrenceOverrides.find((o) => o.dueDate === DUE && o.obligationId === phone(base).id)!;
    const row = toRow('occurrenceOverrides', { ...stored, updatedAt: '2026-11-29T12:00:00.000Z' } as never, 'h');
    expect(row.plan_kind).toBe('plan');
    expect(row.plan_parts).toEqual(stored.planParts);
    expect(row.plan_note).toBe('note');
    expect(row.pay_date ?? null).toBeNull();
    const back = fromRow('occurrenceOverrides', { ...row, server_updated_at: '2026-11-29T12:00:01.000Z', deleted_at: null } as never);
    expect(back.record).toMatchObject({ planKind: 'plan', planParts: stored.planParts, planNote: 'note' });
    expect((back.record as { payDate?: string }).payDate).toBeUndefined();
  });

  test('through a backup file', () => {
    const base = seed();
    const data = setPayDate(base, phone(base).id, DUE, 'put-off', '2026-12-18', 'why');
    const parsed = parseBackup(serializeBackup(data, '2026-11-29T12:00:00.000Z'), data);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const kept = parsed.file.data.occurrenceOverrides.find((o) => o.dueDate === DUE && o.obligationId === phone(base).id)!;
    expect(kept).toMatchObject({ planKind: 'put-off', payDate: '2026-12-18', planNote: 'why' });
  });
});

describe('every bill can be planned', () => {
  test('an open item with a plan counts as still owed, and keeps its amount marks', () => {
    const base = seed();
    const open = occurrences(base, '2026-01-01', '2026-12-31').find((o) => o.status === 'open')!;
    expect(open).toBeTruthy();
    expect(open.payments).toEqual([]); // not in the forecast while it is open
    const data = setPayDate(countAsOwed(base, open.obligationId, open.dueDate, true), open.obligationId, open.dueDate, 'put-off', '2026-12-20');
    const after = occurrences(data, open.dueDate, open.dueDate).find((o) => o.obligationId === open.obligationId)!;
    expect(after.status).toBe('unpaid');
    expect(after.amountStatus).toBe(open.amountStatus);
    expect(after.amountUnknown).toBe(open.amountUnknown);
    expect(after.payDate).toBe('2026-12-20');
    expect(after.plan?.kind).toBe('put-off');
  });

  test('a bill left out of the forecast goes in only when asked', () => {
    const base = seed();
    const out = base.obligations.find((o) => o.status === 'active' && !o.includeInForecast && o.schedule.type !== 'once')!;
    const next = nextOpenDue(base, out.id, TODAY)!;
    expect(next).toBeTruthy();
    const kept = countAsOwed(base, out.id, next.dueDate, false);
    expect(kept.obligations.find((o) => o.id === out.id)!.includeInForecast).toBe(false);
    const put = countAsOwed(base, out.id, next.dueDate, true);
    const ob = put.obligations.find((o) => o.id === out.id)!;
    expect(ob.includeInForecast).toBe(true);
    expect(ob.review).toBe('done');
    expect(ob.amountStatus).toBe(out.amountStatus);
    expect(ob.confirmNote).toBe(out.confirmNote);
  });

  test('the next due date to settle is the earliest unpaid one, and none for a cancelled bill', () => {
    const base = seed();
    expect(nextOpenDue(base, phone(base).id, TODAY)!.dueDate).toBe(DUE);
    const paid = setOccurrenceStatus(base, phone(base).id, DUE, 'paid', { cents: 18040, date: DUE });
    expect(nextOpenDue(paid, phone(base).id, TODAY)!.dueDate).toBe('2027-01-08');
    const cancelled = base.obligations.find((o) => o.status === 'cancelled')!;
    expect(nextOpenDue(base, cancelled.id, TODAY)).toBeUndefined();
  });
});
