import { describe, expect, test } from 'vitest';
import { setPayDate, setPaymentPlan } from '../src/lib/actions';
import { addDays } from '../src/lib/dates';
import { asOfDate, forecast, horizonEnd } from '../src/lib/forecast';
import { paydayGroups } from '../src/lib/paydayGroups';
import { allPay, countsInForecast, occurrences } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const noEveryday = (data: AppData): AppData => ({ ...data, settings: { ...data.settings, includeEveryday: false } });
const NAME = 'Phone plan (Sam)';
const DUE = '2026-12-08';
const groupOf = (data: AppData, name: string, due: string) =>
  paydayGroups(data, TODAY).filter((g) => g.bills.some((b) => b.name === name && b.dueDate === due));

describe('the plan by paycheck', () => {
  test('there is one group per day a check lands, after a group for what comes before the next check', () => {
    const data = noEveryday(seed());
    const groups = paydayGroups(data, TODAY);
    const end = horizonEnd(data, TODAY);
    const pays = allPay(data, '2026-11-30', end, true).filter((p) => p.status !== 'skipped');
    expect(asOfDate(data) <= TODAY).toBe(true);
    expect(groups[0]).toMatchObject({ key: 'before', checks: [], inCents: data.accounts[0].balanceCents });
    expect(groups.slice(1).map((g) => g.landDate)).toEqual([...new Set(pays.map((p) => p.landDate))].sort());
    // checks landing the same day share a group, each with its owner
    for (const g of groups.slice(1)) {
      const same = pays.filter((p) => p.landDate === g.landDate);
      expect(g.checks.map((c) => `${c.owner}|${c.label}|${c.cents}`).sort()).toEqual(same.map((p) => `${p.owner}|${p.label}|${p.cents}`).sort());
      expect(g.inCents).toBe(same.reduce((s, p) => s + p.cents, 0));
    }
    expect(groups.some((g) => new Set(g.checks.map((c) => c.owner)).size > 1) || new Set(groups.flatMap((g) => g.checks.map((c) => c.owner))).size > 1).toBe(true);
  });

  test('each bill sits under the last check on or before the day it is paid, the land day included', () => {
    const data = noEveryday(seed());
    const groups = paydayGroups(data, TODAY);
    for (const [i, g] of groups.entries()) {
      const next = groups[i + 1]?.landDate;
      for (const b of g.bills) {
        if (g.landDate) expect(b.date >= g.landDate).toBe(true);
        if (next) expect(b.date < next).toBe(true);
      }
      expect(g.billsCents).toBe(g.bills.reduce((s, b) => s + b.cents, 0));
      expect(g.leftCents).toBe(g.inCents - g.billsCents);
    }
    // move a bill onto the exact day a check lands: it goes to that check, not the one before
    const land = groups[2].landDate!;
    const moved = setPayDate(data, bill(data, NAME).id, DUE, 'moved', land);
    expect(groupOf(moved, NAME, DUE).map((g) => g.key)).toEqual([land]);
    // and the day before it belongs to the earlier group
    const early = setPayDate(data, bill(data, NAME).id, DUE, 'moved', addDays(land, -1));
    expect(groupOf(early, NAME, DUE).map((g) => g.key)).toEqual([groups[1].landDate]);
  });

  test('a bill paid before the first check is in the group that starts from the balance', () => {
    const data = noEveryday(seed());
    const first = paydayGroups(data, TODAY)[1].landDate!;
    const moved = setPayDate(data, bill(data, NAME).id, DUE, 'moved', addDays(first, -1));
    const before = paydayGroups(moved, TODAY)[0];
    expect(before.bills.some((b) => b.name === NAME && b.dueDate === DUE)).toBe(true);
    expect(before.leftCents).toBe(moved.accounts[0].balanceCents - before.billsCents);
    expect(before.endDate).toBe(addDays(first, -1));
  });

  test('a split bill puts each payment under its own check', () => {
    const data = noEveryday(seed());
    const groups = paydayGroups(data, TODAY);
    const [a, b] = [groups[2].landDate!, groups[4].landDate!];
    const ob = bill(data, NAME);
    const split = setPaymentPlan(data, ob.id, DUE, [{ date: a, amountCents: 5000 }, { date: b, amountCents: ob.amountCents - 5000 }], '', TODAY);
    const mine = paydayGroups(split, TODAY).flatMap((g) => g.bills.filter((x) => x.name === NAME && x.dueDate === DUE).map((x) => ({ key: g.key, cents: x.cents, part: x.part })));
    expect(mine).toEqual([{ key: a, cents: 5000, part: '1 of 2' }, { key: b, cents: ob.amountCents - 5000, part: '2 of 2' }]);
  });

  test('the bills add up to every payment the forecast counts, and the running balance is the forecast', () => {
    for (const data of [noEveryday(seed()), seed()]) {
      const groups = paydayGroups(data, TODAY);
      const end = horizonEnd(data, TODAY);
      const counted = occurrences(data, '2024-01-01', '2028-01-01').filter(countsInForecast).flatMap((o) => o.payments).filter((p) => p.date <= end);
      expect(groups.reduce((s, g) => s + g.billsCents, 0)).toBe(counted.reduce((s, p) => s + p.cents, 0));
      expect(groups.reduce((s, g) => s + g.bills.length, 0)).toBe(counted.length);
      const days = new Map(forecast(data, TODAY).map((d) => [d.date, d.balanceCents]));
      for (const g of groups) expect(g.endBalanceCents).toBe(days.get(g.endDate));
      expect(groups[groups.length - 1].endDate).toBe(end);
    }
    // with no everyday spending, the groups walk to the same balance on their own
    const data = noEveryday(seed());
    let running = 0;
    for (const g of paydayGroups(data, TODAY)) {
      running += g.leftCents;
      expect(running).toBe(g.endBalanceCents);
    }
  });
});
