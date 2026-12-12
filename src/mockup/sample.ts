// A made-up household for the mockup, pinned to Fri Dec 11, 2026. Every name
// and amount here is invented. It has the same shape as the real tables
// (accounts, streams, obligations, goals, transactions) and is run through the
// app's own forecast, so the mockup shows what the real screens would.

import { overrideId } from '../lib/actions';
import { emptyData } from '../lib/empty';
import { occurrences } from '../lib/schedule';
import type { AppData, Goal, IncomeStream, Obligation, Schedule, Transaction } from '../lib/types';
import { namedUuid } from '../lib/uuid';

export const SAMPLE_TODAY = '2026-12-11';
const MONTH_START = '2026-12-01';

const c = (dollars: number): number => Math.round(dollars * 100);
const id = (name: string): string => namedUuid(`mockup.${name}`);

const bill = (name: string, dollars: number, schedule: Schedule, kind: Obligation['kind'] = 'bill'): Obligation => ({
  id: id(name), name, kind, amountCents: c(dollars), amountStatus: 'confirmed', schedule,
  includeInForecast: true, review: 'done', status: 'active', startDate: MONTH_START, notes: '',
});
const monthly = (day: number): Schedule => ({ type: 'monthly', day });
const once = (date: string): Schedule => ({ type: 'once', date });

const stream = (label: string, owner: string, cadence: IncomeStream['cadence'], anchorDate: string, dollars: number): IncomeStream => ({
  id: id(label), owner, label, cadence, anchorDate, landOffsetDays: 0, plannedCents: c(dollars),
  amountStatus: 'confirmed', includeInForecast: true, startDate: MONTH_START, note: '',
});

const goal = (order: number, name: string, target: number, saved: number, targetDate: string): Goal => ({
  id: id(name), order, tag: String(order), name, targetCents: c(target), targetDate, savedCents: c(saved),
  fundedBy: 'both', amountStatus: 'confirmed', note: '',
});

const spend = (date: string, dollars: number, note: string): Transaction => ({ id: id(`${date}.${note}`), date, amountCents: -c(dollars), note });

export function sampleData(): AppData {
  const data = emptyData(id('device'), `${SAMPLE_TODAY}T14:30:00.000Z`);
  data.accounts = [{ id: id('checking'), nickname: 'Checking', balanceCents: c(2300), balanceAsOf: `${SAMPLE_TODAY}T07:30`, note: '' }];
  data.streams = [
    stream('Sam, clinic', 'Sam', 'biweekly', '2026-12-04', 1900),
    stream('Alex, cafe', 'Alex', 'weekly', '2026-12-04', 640),
  ];
  data.obligations = [
    bill('Rent, Maple Court', 1500, monthly(1)),
    bill('After-school club', 300, monthly(3)),
    bill('Northwind auto loan', 420, monthly(5), 'loan'),
    bill('Stream TV', 18, monthly(8), 'subscription'),
    bill('Shield Insurance', 190, monthly(12)),
    bill('Fiber Internet', 85, monthly(15)),
    bill('Prairie Energy', 130, monthly(18)),
    bill('Phone plan', 95, monthly(20)),
    bill('Summit card', 250, monthly(22), 'card'),
    bill('Orchid card', 150, monthly(25), 'card'),
    bill('Tune Family', 17, monthly(27), 'subscription'),
    bill('Groceries', 220, { type: 'weekly', date: '2026-12-06' }, 'expense'),
    bill('Fuel', 60, { type: 'weekly', date: '2026-12-09' }, 'expense'),
    bill('Winter tires', 900, once('2026-12-29'), 'one-time'),
    bill('Car repair', 1800, once('2027-01-14'), 'one-time'),
    bill('Trip deposit', 1700, once('2027-02-25'), 'one-time'),
    bill('Roof repair', 2900, once('2027-03-09'), 'one-time'),
    bill('Car registration', 600, once('2027-04-20'), 'one-time'),
  ];
  // Everything due before the balance was read is already paid and in that balance.
  data.occurrenceOverrides = occurrences(data, MONTH_START, '2026-12-10', SAMPLE_TODAY).map((occ) => ({
    id: overrideId(occ.obligationId, occ.dueDate), obligationId: occ.obligationId, dueDate: occ.dueDate,
    status: 'paid' as const, paidCents: occ.amountCents, paidDate: occ.dueDate,
  }));
  data.goals = [
    goal(1, 'Emergency fund', 3000, 1100, '2027-06-30'),
    goal(2, 'Summer trip', 2500, 400, '2027-07-15'),
    goal(3, 'New laptop', 1200, 900, '2027-03-01'),
  ];
  data.transactions = [
    spend('2026-12-02', 40, 'Lunch out'),
    spend('2026-12-05', 70, 'Hardware store'),
    spend('2026-12-08', 30, 'Pharmacy'),
  ];
  data.settings = { ...data.settings, horizonDays: 90, cushionCents: c(500), includeEveryday: true, everydayDailyCents: c(20), everydayStatus: 'estimate' };
  return data;
}
