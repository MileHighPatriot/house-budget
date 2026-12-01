import { describe, expect, test } from 'vitest';
import { copyBillTo, patchOccurrence, removeOccurrence, setOccurrenceStatus, setPayDate } from '../src/lib/actions';
import { forecast } from '../src/lib/forecast';
import { occurrences } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const NAME = 'Phone plan (Sam)';
const COPY = '2026-12-04';
const REGULAR = '2026-12-08';
const mine = (data: AppData) => occurrences(data, '2026-12-01', '2026-12-31').filter((o) => o.name.startsWith(NAME));
const outs = (data: AppData) =>
  forecast(data, TODAY).flatMap((d) => d.outs.filter((o) => o.label.startsWith(NAME)).map((o) => [d.date, o.cents] as const))
    .filter(([date]) => date <= '2026-12-31');

describe('copying a bill to another day', () => {
  test('the copy sits beside the regular due date, and the forecast takes both out', () => {
    const start = seed();
    const ob = bill(start, NAME);
    const data = copyBillTo(start, ob.id, COPY, ob.amountCents);
    expect(mine(data).map((o) => [o.dueDate, o.extra, o.status, o.amountCents])).toEqual([
      [COPY, true, 'unpaid', ob.amountCents],
      [REGULAR, false, 'unpaid', ob.amountCents],
    ]);
    expect(outs(data)).toEqual([[COPY, ob.amountCents], [REGULAR, ob.amountCents]]);
    expect(data.obligations).toHaveLength(start.obligations.length);
  });

  test('the copy can have its own amount, and survives being paid, unpaid and moved', () => {
    const start = seed();
    const ob = bill(start, NAME);
    let data = copyBillTo(start, ob.id, COPY, 5000);
    data = setOccurrenceStatus(data, ob.id, COPY, 'paid', { cents: 5000, date: COPY });
    expect(mine(data)[0].status).toBe('paid');
    data = setOccurrenceStatus(data, ob.id, COPY, 'unpaid');
    data = setPayDate(data, ob.id, COPY, 'moved', '2026-12-06');
    // what the edit sheet saves for a copy whose amount equals the bill's
    data = patchOccurrence(data, ob.id, COPY, { amountCents: ob.amountCents, amountUnknown: false });
    const copy = mine(data)[0];
    expect([copy.dueDate, copy.extra, copy.payDate, copy.amountCents]).toEqual([COPY, true, '2026-12-06', ob.amountCents]);
  });

  test('removing the copy leaves the regular due date alone', () => {
    const start = seed();
    const ob = bill(start, NAME);
    const data = removeOccurrence(copyBillTo(start, ob.id, COPY, ob.amountCents), ob.id, COPY);
    expect(mine(data).map((o) => o.dueDate)).toEqual([REGULAR]);
    expect(data.occurrenceOverrides).toEqual(start.occurrenceOverrides);
  });

  test('copying a bill that is left out of the forecast puts it in', () => {
    const start = seed();
    const out = start.obligations.find((o) => o.status === 'active' && !o.includeInForecast && o.schedule.type !== 'once');
    if (!out) return;
    const data = copyBillTo(start, out.id, COPY, 1234);
    expect(data.obligations.find((o) => o.id === out.id)!.includeInForecast).toBe(true);
  });

  test('a regular due date is never marked as a copy', () => {
    expect(occurrences(seed(), '2026-10-01', '2027-01-31').some((o) => o.extra)).toBe(false);
  });
});
