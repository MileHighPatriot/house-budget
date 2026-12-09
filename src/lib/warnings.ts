// Things on the plan that look wrong and are worth a second look. Reading
// only: nothing here changes a bill, a paycheck or the forecast.

import { addDays, diffDays, fmtDay, fmtMonth, monthKey, monthStart, today as dayOf } from './dates';
import { horizonEnd } from './forecast';
import { fmt } from './money';
import { amountOn, billTolerance, occurrences, scheduleText } from './schedule';
import { SEED_STAMP, type AppData, type ISODate, type Obligation } from './types';

export type WarningKind = 'duplicate' | 'stray' | 'override' | 'stream-dates' | 'stale';

export interface Warning {
  /** Stable for as long as the same thing is wrong, so a dismissal sticks. */
  id: string;
  kind: WarningKind;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  /** What the warning is about. */
  target: { type: 'bill' | 'occurrence' | 'stream' | 'goal'; id: string; dueDate?: ISODate };
  /** Only for a copy on a day the bill is not due: it can be taken away. */
  removable?: { obligationId: string; dueDate: ISODate };
}

/** Days an estimate may sit untouched before it is listed. */
export const STALE_DAYS = 14;

/** A bill name without case, brackets or punctuation. */
export const plainName = (name: string): string =>
  name.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

const alike = (a: string, b: string): boolean =>
  a !== '' && b !== '' && (a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `));

const billAmount = (ob: Obligation, on: ISODate): string => {
  const a = amountOn(ob, on);
  return a.amountUnknown ? 'no amount yet' : fmt(a.amountCents);
};

export function warnings(data: AppData, today: ISODate): Warning[] {
  const out: Warning[] = [];
  const end = horizonEnd(data, today);
  const bills = data.obligations.filter((o) => o.status === 'active' && o.includeInForecast);

  // a. two bills that look like the same bill, due in the same month
  const ahead = occurrences(data, monthStart(monthKey(today)), end, today).filter((o) => o.included && (o.status === 'unpaid' || o.status === 'open'));
  const months = new Map<string, Set<string>>();
  const dueDates = new Map<string, ISODate[]>();
  for (const occ of ahead) {
    months.set(occ.obligationId, (months.get(occ.obligationId) ?? new Set()).add(monthKey(occ.dueDate)));
    dueDates.set(occ.obligationId, [...(dueDates.get(occ.obligationId) ?? []), occ.dueDate]);
  }
  // look-alikes are joined into one group, so three copies make one warning, not three
  const group = new Map<string, string>(bills.map((o) => [o.id, o.id]));
  const root = (id: string): string => { let r = id; while (group.get(r) !== r) r = group.get(r)!; return r; };
  const firstMonth = new Map<string, string>();
  for (let i = 0; i < bills.length; i++) {
    for (let j = i + 1; j < bills.length; j++) {
      const [a, b] = [bills[i], bills[j]];
      if (!alike(plainName(a.name), plainName(b.name))) continue;
      const shared = [...(months.get(a.id) ?? [])].filter((m) => months.get(b.id)?.has(m)).sort()[0];
      if (!shared) continue;
      const [ra, rb] = [root(a.id), root(b.id)];
      const month = [shared, firstMonth.get(ra), firstMonth.get(rb)].filter((m): m is string => !!m).sort()[0];
      group.set(rb, ra);
      firstMonth.set(ra, month);
    }
  }
  const sets = new Map<string, Obligation[]>();
  for (const o of bills) sets.set(root(o.id), [...(sets.get(root(o.id)) ?? []), o]);
  for (const [key, set] of sets) {
    if (set.length < 2) continue;
    // payments entered one by one a steady number of weeks apart are a plan, not copies
    const dates = set.flatMap((o) => dueDates.get(o.id) ?? []).sort();
    const step = set.every((o) => o.schedule.type === 'two-weeks') ? 14 : 7;
    if (dates.every((d, i) => i === 0 || diffDays(d, dates[i - 1]) === step)) continue;
    const named = set.map((o) => `${o.name} (${billAmount(o, today)})`);
    out.push({
      id: `duplicate:${set.map((o) => o.id).sort().join(':')}`,
      kind: 'duplicate', severity: 'medium',
      title: set.length === 2 ? 'Two bills look alike' : `${set.length} bills look alike`,
      detail: `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]} are ${set.length === 2 ? 'both' : 'all'} due in ${fmtMonth(firstMonth.get(key)!)}. If ${set.length === 2 ? 'both' : 'all'} are real, dismiss this.`,
      target: { type: 'bill', id: set[0].id },
    });
  }

  // b. one due date that does not fit its bill
  const stored = new Map(data.occurrenceOverrides.map((o) => [o.id, o]));
  for (const occ of occurrences(data, addDays(today, -800), addDays(end, 62), today)) {
    if (!occ.included || occ.status !== 'unpaid') continue;
    if (occ.extra) {
      out.push({
        id: `stray:${occ.obligationId}:${occ.dueDate}`,
        kind: 'stray', severity: 'medium',
        title: 'A copy on a day the bill is not due',
        detail: `${occ.name}, ${fmt(occ.amountCents)} on ${fmtDay(occ.dueDate)}. The bill itself is ${scheduleText(occ.obligation.schedule).toLowerCase()}. If you meant it, dismiss this.`,
        target: { type: 'occurrence', id: occ.obligationId, dueDate: occ.dueDate },
        removable: { obligationId: occ.obligationId, dueDate: occ.dueDate },
      });
      continue;
    }
    const own = occ.overrideId ? stored.get(occ.overrideId)?.amountCents : undefined;
    const base = amountOn(occ.obligation, occ.dueDate);
    if (own === undefined || base.amountUnknown) continue;
    // a lower amount is a planned part payment or a lighter week: only a higher one is flagged
    if (own > base.amountCents + billTolerance(occ.obligation, base.amountCents)) {
      out.push({
        id: `override:${occ.obligationId}:${occ.dueDate}`,
        kind: 'override', severity: 'high',
        title: 'One due date is set higher than its bill',
        detail: `${occ.name} due ${fmtDay(occ.dueDate)} is set to ${fmt(own)}. The bill is ${fmt(base.amountCents)}.`,
        target: { type: 'occurrence', id: occ.obligationId, dueDate: occ.dueDate },
      });
    }
  }

  // c. a paycheck whose end date is before its start date
  for (const s of data.streams) {
    if (s.archived || !s.endDate || s.endDate >= s.startDate) continue;
    const kept = data.payOverrides.filter((o) => o.streamId === s.id && o.status === 'expected').length;
    // checks entered one by one after the end date: the end date is there on purpose, to stop the regular ones
    if (data.payOverrides.some((o) => o.streamId === s.id && o.status === 'expected' && o.datedDate > s.endDate!)) continue;
    out.push({
      id: `stream-dates:${s.id}`,
      kind: 'stream-dates', severity: 'low',
      title: 'A paycheck ends before it starts',
      detail:
        `${s.label} starts ${fmtDay(s.startDate)} and ends ${fmtDay(s.endDate)}, so only its ${kept} checks stored one by one count. ` +
        'Leave the end date as it is: clearing it would add the regular checks on top of those and count this income twice.',
      target: { type: 'stream', id: s.id },
    });
  }

  // d. estimates nobody has looked at for a while
  const stale: { warning: Warning; age: number }[] = [];
  const check = (type: Warning['target']['type'], id: string, name: string, updatedAt: string | undefined, dueDate?: ISODate) => {
    const touched = dayOf(new Date(updatedAt ?? SEED_STAMP));
    const age = diffDays(today, touched);
    if (age <= STALE_DAYS) return;
    stale.push({
      age,
      warning: {
        id: `stale:${type}:${id}:${dueDate ?? ''}:${touched}`,
        kind: 'stale', severity: 'low',
        title: `Not checked in ${age} days`,
        detail: `${name}${dueDate ? `, due ${fmtDay(dueDate)},` : ''} is still an estimate or needs confirming. Any edit to it resets this.`,
        target: { type, id, ...(dueDate ? { dueDate } : {}) },
      },
    });
  };
  const loose = (status: string | undefined) => status === 'estimate' || status === 'confirm';
  for (const ob of bills) if (loose(amountOn(ob, today).amountStatus) || ob.confirmNote) check('bill', ob.id, ob.name, ob.updatedAt);
  const names = new Map(data.obligations.map((o) => [o.id, o]));
  for (const o of data.occurrenceOverrides) {
    const ob = names.get(o.obligationId);
    if (!ob || ob.status !== 'active' || !ob.includeInForecast || (o.status ?? 'unpaid') !== 'unpaid' || o.dueDate < today) continue;
    if (loose(o.amountStatus)) check('occurrence', o.obligationId, ob.name, o.updatedAt, o.dueDate);
  }
  for (const s of data.streams) if (!s.archived && s.includeInForecast && loose(s.amountStatus)) check('stream', s.id, s.label, s.updatedAt);
  for (const g of data.goals) if (loose(g.amountStatus)) check('goal', g.id, g.name, g.updatedAt);
  stale.sort((a, b) => b.age - a.age || a.warning.id.localeCompare(b.warning.id));

  const order: WarningKind[] = ['duplicate', 'stray', 'override', 'stream-dates'];
  return [
    ...out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id.localeCompare(b.id)),
    ...stale.map((s) => s.warning),
  ];
}

/** The warnings still showing, and how many are put away. */
export function splitDismissed(list: Warning[], dismissed: readonly string[]): { showing: Warning[]; hidden: Warning[] } {
  const gone = new Set(dismissed);
  return { showing: list.filter((w) => !gone.has(w.id)), hidden: list.filter((w) => gone.has(w.id)) };
}
