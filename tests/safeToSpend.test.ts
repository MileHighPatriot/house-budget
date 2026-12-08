import { describe, expect, test } from 'vitest';
import { asOfDate, forecast } from '../src/lib/forecast';
import { safeToSpend } from '../src/lib/safeToSpend';
import { allPay } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { seed } from './helpers';

const TODAY = '2026-11-29';
const withBalance = (data: AppData, cents: number): AppData => ({ ...data, accounts: [{ ...data.accounts[0], balanceCents: cents }, ...data.accounts.slice(1)] });
const withCushion = (data: AppData, cents: number): AppData => ({ ...data, settings: { ...data.settings, cushionCents: cents } });
/** Enough in the account that no day up to the next check is short. */
const flush = (): AppData => withCushion(withBalance(seed(), 5000000), 0);
const windowMin = (data: AppData, from: string, to: string) =>
  Math.min(...forecast(data, TODAY).filter((d) => d.date >= from && d.date <= to).map((d) => d.balanceCents));

describe('safe to spend today', () => {
  test('it is the lowest balance from today through the next paycheck, less the cushion', () => {
    const data = flush();
    const s = safeToSpend(data, TODAY);
    const next = allPay(data, '2026-11-30', '2027-06-30', true).filter((p) => p.status === 'expected')[0];
    expect(s.payday?.date).toBe(next.landDate);
    expect(s.payday?.label).toContain(next.label);
    expect([s.windowFrom, s.windowTo]).toEqual([TODAY, next.landDate]);
    expect(s.limitCents).toBe(windowMin(data, TODAY, next.landDate));
    expect(s.cents).toBe(s.limitCents);
    expect(s.short).toBeUndefined();
    expect(forecast(data, TODAY).find((d) => d.date === s.limitDate)!.balanceCents).toBe(s.limitCents);
    // the lowest day of the whole forecast is reported apart: it may be later and lower
    const all = forecast(data, TODAY).filter((d) => d.date >= TODAY);
    expect(s.horizonLow.cents).toBe(Math.min(...all.map((d) => d.balanceCents)));
    expect(s.horizonLow.cents).toBeLessThanOrEqual(s.limitCents);
  });

  test('a bigger cushion lowers it by the same amount', () => {
    const base = safeToSpend(flush(), TODAY).cents;
    expect(safeToSpend(withCushion(flush(), 12345), TODAY).cents).toBe(base - 12345);
  });

  test('days before today do not count', () => {
    // the balance was read three days before today
    const start = flush();
    const data: AppData = { ...start, accounts: [{ ...start.accounts[0], balanceAsOf: '2026-11-26T09:00' }] };
    expect(asOfDate(data)).toBe('2026-11-26');
    const s = safeToSpend(data, TODAY);
    expect(s.windowFrom).toBe(TODAY);
    expect(s.asOfAfterToday).toBe(false);
    expect(s.limitDate >= TODAY).toBe(true);
    expect(s.limitCents).toBe(windowMin(data, TODAY, s.windowTo));
  });

  test('a balance read after today starts the days there', () => {
    const start = flush();
    const data: AppData = { ...start, accounts: [{ ...start.accounts[0], balanceAsOf: '2026-12-02T09:00' }] };
    const s = safeToSpend(data, TODAY);
    expect(s.asOfAfterToday).toBe(true);
    expect(s.windowFrom).toBe('2026-12-02');
    expect(s.payday!.date > '2026-12-02').toBe(true);
  });

  test('with no paycheck in view the days run to the end of the forecast', () => {
    const start = flush();
    const data: AppData = { ...start, streams: start.streams.map((x) => ({ ...x, includeInForecast: false })) };
    const s = safeToSpend(data, TODAY);
    const days = forecast(data, TODAY);
    expect(s.payday).toBeUndefined();
    expect(s.windowTo).toBe(days[days.length - 1].date);
    expect(s.limitCents).toBe(s.horizonLow.cents);
  });

  test('spending exactly the amount leaves the cushion; one cent more goes short', () => {
    const start = withCushion(flush(), 20000);
    const s = safeToSpend(start, TODAY);
    expect(s.cents).toBeGreaterThan(0);
    const exact = safeToSpend(withBalance(start, start.accounts[0].balanceCents - s.cents), TODAY);
    expect(exact.limitCents).toBe(20000);
    expect(exact.cents).toBe(0);
    expect(exact.short).toBeUndefined();
    const over = safeToSpend(withBalance(start, start.accounts[0].balanceCents - s.cents - 1), TODAY);
    expect(over.limitCents).toBe(19999);
    expect(over.cents).toBe(0);
    expect(over.short).toMatchObject({ gapCents: 1 });
  });

  test('a shortfall before the paycheck gives zero and says when', () => {
    const data = withCushion(withBalance(seed(), -5000), 0);
    const s = safeToSpend(data, TODAY);
    expect(s.cents).toBe(0);
    expect(s.short!.date).toBe(forecast(data, TODAY).filter((d) => d.date >= TODAY && d.date <= s.windowTo).find((d) => d.balanceCents < 0)!.date);
    expect(s.short!.gapCents).toBeGreaterThan(0);
  });
});
