import { createElement } from 'react';
import { test, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { writeFileSync, readFileSync } from 'node:fs';
import { seed } from './helpers';
import { forecast, beforeDeposits } from '../src/lib/forecast';
import { housing, reserves, simulation, capture, business } from '../src/lib/health';
import { datedPaydays, expectedLand } from '../src/lib/schedule';
import { singletonId } from '../src/lib/remote/engine';
import { toRow } from '../src/lib/remote/rows';
import { AppCtx, type Ctx } from '../src/ui/ctx';
import { Health } from '../src/screens/Health';
const today = '2026-11-29';
function sample() {
  const d = seed();
  d.accounts[0].balanceAsOf = today + 'T12:00';
  d.streams = [
    {
      ...d.streams[0],
      role: undefined,
      includeInForecast: true,
      plannedCents: 10000,
      amountStatus: 'estimate',
      startDate: today,
      landOffsetDays: 0,
      semi: { from: today, days: [15, 31], shift: 0, holidays: [], tips: 0 },
    },
  ];
  d.obligations = [
    {
      ...d.obligations[0],
      schedule: { type: 'once', date: '2026-11-30' },
      amountCents: 5000,
      amountStatus: 'estimate',
      startDate: today,
    },
  ];
  d.matches = [];
  d.payOverrides = [];
  d.occurrenceOverrides = [];
  d.settings.includeEveryday = false;
  return d;
}
test('expected, intraday, conservative and delayed cash', () => {
  const d = sample(),
    day = forecast(d, today)[1];
  expect(day.ins[0].cents).toBe(10000);
  expect(beforeDeposits(day)).toBe(d.accounts[0].balanceCents - 5000);
  const alt = forecast(d, today, { cut: 20, rise: 10, delay: 1 });
  expect(alt[1].outs[0].cents).toBe(5500);
  expect(alt[1].ins).toHaveLength(0);
  expect(alt[2].ins[0].cents).toBe(8000);
  d.payOverrides = [
    {
      id: 'p',
      streamId: d.streams[0].id,
      datedDate: day.date,
      status: 'landed',
      actualCents: 9000,
      actualLandDate: day.date,
    },
  ];
  expect(forecast(d, today, { cut: 50, delay: 2 })[1].ins.map((p) => p.cents)).toEqual([9000]);
});
test('February clamp and weekend plus holiday', () => {
  const s = sample().streams[0];
  expect(datedPaydays(s, '2028-02-01', '2028-02-29')).toEqual(['2028-02-15', '2028-02-29']);
  expect(datedPaydays(s, '2027-02-01', '2027-02-28')[1]).toBe('2027-02-28');
  expect(expectedLand({ ...s, semi: { ...s.semi!, shift: -1, holidays: ['2027-02-26'] } }, '2027-02-28')).toBe(
    '2027-02-25',
  );
});
test('Flex and deferred balance remain owed', () => {
  const d = sample(),
    id = d.obligations[0].id;
  d.settings.health = { roles: { [id]: 'Rent' } };
  d.occurrenceOverrides = [
    {
      id: 'o',
      obligationId: id,
      dueDate: '2026-11-30',
      status: 'unpaid',
      planKind: 'plan',
      planParts: [
        { date: today, amountCents: 2000, paid: true },
        { date: '2026-12-02', amountCents: 3000 },
      ],
    },
  ];
  expect(housing(d, today)).toMatchObject({ total: 5000, paid: 2000, items: [{ remainingCents: 3000 }] });
  d.occurrenceOverrides[0].planKind = 'put-off';
  expect(housing(d, today).paid).toBe(0);
});
test('outside savings and simulations do not subtract twice or land', () => {
  const d = sample(),
    base = forecast(d, today);
  d.goals[0].savedCents = 400;
  d.settings.health = { roles: { [d.goals[0].id]: 'Emergency outside' } };
  expect(reserves(d)).toEqual({ emergency: 400, held: 0, rent: 0 });
  expect(simulation(d, today, today, 700, 500).free).toBe(200);
  expect(forecast(d, today)).toEqual(base);
});
test('unique transfers and immutable household week', () => {
  const d = sample();
  d.transactions = [{ id: 'x', date: today, amountCents: 500, note: '' }];
  const entry = {
    month: '2026-11',
    gross: 800,
    expenses: 100,
    tax: 100,
    row: 'x',
    projected: false,
    name: 'Example',
  };
  d.settings.health = { business: [entry, entry] };
  expect(business(d, entry.month).transferred).toBe(500);
  const saved = capture(d, today, { Cash: 100 });
  expect(capture(saved, today, { Cash: 0 })).toBe(saved);
  expect(singletonId('a', 'settings')).not.toBe(singletonId('b', 'settings'));
  expect(toRow('settings', { ...saved.settings, id: singletonId('a', 'settings') }, 'a')).toMatchObject({
    household_id: 'a',
    health: { weeks: { [today]: { Cash: 100 } } },
  });
});
test('mobile Health view and home navigation', () => {
  const html = renderToStaticMarkup(
    createElement(AppCtx.Provider, { value: { data: sample(), today } as Ctx }, createElement(Health)),
  );
  expect(html).toContain('Weekly progress');
  expect(readFileSync('src/App.tsx', 'utf8')).toContain("go('health')");
  if (process.env.HEALTH_PREVIEW)
    writeFileSync(
      '/tmp/health-preview.html',
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' +
        readFileSync('src/styles.css', 'utf8') +
        '</style><header class="top"><h1>Financial Health</h1></header><main class="main">' +
        html +
        '</main>',
    );
});
