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

const lowAll = (data: AppData, from = TODAY) => Math.min(...forecast(data, TODAY).filter((d) => d.date >= from).map((d) => d.balanceCents));
/** Only paychecks move the balance, plus the one-time bills added here. */
const quiet = (bills: { date: string; cents: number }[]): AppData => {
  const start = flush();
  const model = start.obligations[0];
  return {
    ...start,
    settings: { ...start.settings, everydayDailyCents: 0 },
    obligations: [
      ...start.obligations.map((o) => ({ ...o, includeInForecast: false })),
      ...bills.map((b, i) => ({ ...model, id: `one-${i}`, name: `One time ${i}`, status: 'active' as const, includeInForecast: true, amountCents: b.cents, amountChanges: [], schedule: { type: 'once' as const, date: b.date } })),
    ],
  };
};

describe('safe to spend today', () => {
  test('a later day that is lower than any day before the paycheck sets the amount', () => {
    const base = safeToSpend(quiet([]), TODAY);
    const after = base.payday!.date < '2027-01-20' ? '2027-01-20' : '2027-02-20';
    const data = withCushion(quiet([{ date: '2026-11-30', cents: 100000 }, { date: after, cents: 4990000 }]), 2500);
    const s = safeToSpend(data, TODAY);
    expect(s.horizonLow.date > s.windowTo).toBe(true);
    expect(s.horizonLow.cents).toBe(lowAll(data));
    expect(s.horizonLow.cents).toBeLessThan(s.limitCents);
    // the amount is the lowest day ahead less the cushion; the days before the paycheck are shown apart
    expect(s.cents).toBe(s.horizonLow.cents - 2500);
    expect(s.limitCents).toBe(windowMin(data, TODAY, s.windowTo));
    expect(s.limitCents).toBe(5000000 - 100000);
    expect(s.short).toBeUndefined();
    // spending it today leaves that later day exactly on the cushion
    const spent = safeToSpend(withBalance(data, 5000000 - s.cents), TODAY);
    expect(spent.horizonLow.cents).toBe(2500);
    expect(spent.cents).toBe(0);
    expect(spent.short).toBeUndefined();
    expect(safeToSpend(withBalance(data, 5000000 - s.cents - 1), TODAY).short).toMatchObject({ date: s.horizonLow.date, gapCents: 1 });
  });

  test('when the lowest day is before the paycheck, that day sets the amount', () => {
    const data = quiet([{ date: '2026-11-30', cents: 100000 }]);
    const s = safeToSpend(data, TODAY);
    expect(s.limitDate <= s.windowTo).toBe(true);
    expect(s.horizonLow.cents).toBe(s.limitCents);
    expect(s.cents).toBe(s.limitCents);
    expect(s.cents).toBe(4900000);
  });

  test('a later day below the cushion gives zero, never a negative amount', () => {
    const data = withCushion(quiet([{ date: '2027-02-20', cents: 9900000 }]), 1000);
    const s = safeToSpend(data, TODAY);
    expect(s.horizonLow.cents).toBeLessThan(0);
    expect(s.limitCents).toBeGreaterThan(0);
    expect(s.cents).toBe(0);
    expect(s.short).toMatchObject({ date: '2027-02-20', gapCents: 1000 - s.horizonLow.cents });
  });

  test('the days before the paycheck are found from today through the next paycheck', () => {
    const data = flush();
    const s = safeToSpend(data, TODAY);
    const next = allPay(data, '2026-11-30', '2027-06-30', true).filter((p) => p.status === 'expected')[0];
    expect(s.payday?.date).toBe(next.landDate);
    expect(s.payday?.label).toContain(next.label);
    expect([s.windowFrom, s.windowTo]).toEqual([TODAY, next.landDate]);
    expect(s.limitCents).toBe(windowMin(data, TODAY, next.landDate));
    expect(forecast(data, TODAY).find((d) => d.date === s.limitDate)!.balanceCents).toBe(s.limitCents);
    expect(s.horizonLow.cents).toBe(lowAll(data));
    expect(s.cents).toBe(Math.min(s.limitCents, s.horizonLow.cents));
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
    expect(s.horizonLow.date >= TODAY).toBe(true);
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

  test('a shortfall gives zero and names the first short day', () => {
    const data = withCushion(withBalance(seed(), -5000), 0);
    const s = safeToSpend(data, TODAY);
    expect(s.cents).toBe(0);
    expect(s.short!.date).toBe(forecast(data, TODAY).filter((d) => d.date >= TODAY).find((d) => d.balanceCents < 0)!.date);
    expect(s.short!.gapCents).toBeGreaterThan(0);
  });
});
