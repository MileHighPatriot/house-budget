import { describe, expect, test } from 'vitest';
import { markLanded } from '../src/lib/actions';
import { emptyDraft, estimateWeeks } from '../src/lib/estimate';
import { forecast } from '../src/lib/forecast';
import { fromRow, toRow } from '../src/lib/remote/rows';
import { payFor } from '../src/lib/schedule';
import { loungeWeeks } from '../src/lib/split';
import { expectNext, expectPay, setPaused } from '../src/lib/streams';
import type { AppData } from '../src/lib/types';
import { seed, stream } from './helpers';

const TODAY = '2026-11-29';
const weekly = (data: AppData) => data.streams.find((s) => s.cadence === 'weekly')!;
const upcoming = (data: AppData) => payFor(data, weekly(data), TODAY, '2027-01-31');

describe('a payday expected at its own amount', () => {
  test('the next three checks take the amount; the fourth is back to the planning amount', () => {
    const start = seed();
    const s = weekly(start);
    const { data, dates } = expectNext(start, s.id, 42900, 3, TODAY);
    expect(dates).toEqual(upcoming(start).slice(0, 3).map((p) => p.datedDate));
    const pays = upcoming(data);
    expect(pays.slice(0, 4).map((p) => [p.cents, p.plannedCents, p.ownAmount, p.status])).toEqual([
      [42900, 42900, true, 'expected'], [42900, 42900, true, 'expected'], [42900, 42900, true, 'expected'],
      [s.plannedCents, s.plannedCents, false, 'expected'],
    ]);
  });

  test('the forecast and the estimate weeks use it', () => {
    const start = seed();
    const s = weekly(start);
    const { data } = expectNext(start, s.id, s.plannedCents - 10000, 3, TODAY);
    const last = (d: AppData) => forecast(d, TODAY).at(-1)!.balanceCents;
    expect(last(data)).toBe(last(start) - 30000);
    const end = (d: AppData) => estimateWeeks(d, emptyDraft(), TODAY, 8).at(-1)!.leftCents;
    expect(end(data)).toBe(end(start) - 30000);
  });

  test('one payday can be set and put back; landing it replaces the expected amount', () => {
    const start = seed();
    const s = weekly(start);
    const dated = upcoming(start)[1].datedDate;
    const set = expectPay(start, s.id, dated, 99900);
    expect(upcoming(set)[1].cents).toBe(99900);
    expect(expectPay(set, s.id, dated, null).payOverrides).toEqual(start.payOverrides);
    const landed = markLanded(set, s.id, dated, 50000, dated);
    const pay = payFor(landed, s, dated, dated)[0];
    expect([pay.status, pay.cents, pay.ownAmount, pay.plannedCents]).toEqual(['landed', 50000, false, s.plannedCents]);
    // a landed payday is never turned back into an expected one
    expect(expectPay(landed, s.id, dated, 100)).toBe(landed);
  });

  test('it does not count as a lounge week, and it survives the trip to the database', () => {
    const start = seed();
    const check = stream(start, 'check');
    const { data, dates } = expectNext(start, check.id, 42900, 2, TODAY);
    expect(loungeWeeks(data)).toEqual(loungeWeeks(start));
    const rec = data.payOverrides.find((o) => o.streamId === check.id && o.datedDate === dates[0])!;
    const back = fromRow('payOverrides', { ...toRow('payOverrides', rec as never, 'h'), server_updated_at: '2026-12-01T00:00:00Z' } as never).record!;
    expect([back.status, back.actualCents]).toEqual(['expected', 42900]);
  });

  test('pausing a stream takes its expected pay out of the estimate', () => {
    const start = seed();
    const tips = stream(start, 'tips');
    const paused = setPaused(start, tips.id, true);
    const names = (d: AppData) => estimateWeeks(d, emptyDraft(), TODAY, 4).flatMap((w) => w.ins).filter((p) => !p.landed).map((p) => p.label);
    expect(names(start)).toContain(tips.label);
    expect(names(paused)).not.toContain(tips.label);
  });
});
