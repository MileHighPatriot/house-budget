// The Estimate tab's maths: a blank worksheet of Friday-to-Thursday weeks.
// Each week starts with only its paychecks. Bills are placed into weeks by
// hand, whole or in part, and what is left carries forward. Nothing changes
// until the draft is applied; applying it uses the same edits as "Change when
// I pay", so the worksheet and the result cannot differ.

import { clearPlan, setPayDate, setPaymentPlan } from './actions';
import { addDays, diffDays, fmtDay, maxDate, weekday } from './dates';
import { asOfDate, horizonEnd } from './forecast';
import { fmt } from './money';
import { allPay, countsInForecast, linkKey, occurrences, type Occurrence } from './schedule';
import type { AppData, ISODate, PlanPart } from './types';

/** Some or all of one due date, put in the week that starts on `week` (a Friday). */
export interface Placement { week: ISODate; cents: number }

export interface Draft {
  v: 2;
  /** By "billId|dueDate". */
  placed: Record<string, Placement[]>;
  /** A guess for one paycheck, in cents, by "streamId|datedDate". Never saved to the data. */
  income: Record<string, number>;
}

export const emptyDraft = (): Draft => ({ v: 2, placed: {}, income: {} });
export const isEmptyDraft = (d: Draft): boolean =>
  Object.keys(d.placed).length === 0 && Object.keys(d.income).length === 0;
export const moveKey = linkKey;
const splitKey = (key: string): [string, ISODate] => {
  const i = key.lastIndexOf('|');
  return [key.slice(0, i), key.slice(i + 1)];
};
const sum = (list: { cents: number }[]): number => list.reduce((s, p) => s + p.cents, 0);

/** The Friday on or before a date: a week runs Friday to Thursday. */
export const payWeekStart = (d: ISODate): ISODate => addDays(d, -((weekday(d) + 2) % 7));

/** The most weeks worth showing: to the end of the forecast. */
export function maxWeeks(data: AppData, today: ISODate): number {
  const first = payWeekStart(today);
  let n = 1;
  while (addDays(first, n * 7) <= horizonEnd(data, today)) n += 1;
  return n;
}

/** The day a bill is paid when it is put in a week: its due date if that is in the week, otherwise the Friday (today, in a week already under way). */
export function dayInWeek(dueDate: ISODate, weekStart: ISODate, today: ISODate): ISODate {
  const end = addDays(weekStart, 6);
  if (dueDate >= weekStart && dueDate <= end) return dueDate;
  const day = maxDate(weekStart, today);
  return day > end ? end : day;
}

/**
 * The day a bill is paid when it is put in a week. It keeps the day the Due
 * tab has it on when that is in the week (so a bill already moved stays where
 * it was moved to), then its original due date, then the Friday.
 */
export const payDayIn = (occ: Occurrence, weekStart: ISODate, today: ISODate): ISODate =>
  occ.payDate >= weekStart && occ.payDate <= addDays(weekStart, 6) ? occ.payDate : dayInWeek(occ.dueDate, weekStart, today);

/** One due date that can be placed: unpaid, in the forecast, with an amount. */
export interface Placeable {
  key: string;
  occ: Occurrence;
  /** The day the Due tab lists it under: where it has been moved to, or its due date. */
  when: ISODate;
  /** What is still owed on it. */
  owedCents: number;
  /** How much of that the draft has put in a week. */
  placedCents: number;
  leftCents: number;
  /** Already partly paid: it can only be placed whole. */
  wholeOnly: boolean;
}

/** Every due date that can go on the worksheet, earliest first: overdue ones and those due (or being paid) before the forecast ends. */
export function placeable(data: AppData, draft: Draft, today: ISODate): Placeable[] {
  const end = horizonEnd(data, today);
  const out: Placeable[] = [];
  for (const occ of occurrences(data, addDays(asOfDate(data), -800), addDays(end, 62))) {
    if (!countsInForecast(occ) || occ.remainingCents <= 0) continue;
    if (occ.dueDate > end && !occ.payments.some((p) => p.date <= end)) continue;
    const key = moveKey(occ.obligationId, occ.dueDate);
    const placedCents = Math.min(occ.remainingCents, sum(draft.placed[key] ?? []));
    out.push({
      key, occ, when: occ.payDate, owedCents: occ.remainingCents, placedCents, leftCents: occ.remainingCents - placedCents,
      wholeOnly: occ.remainingCents !== occ.amountCents,
    });
  }
  // in the Due tab's order: by the day each is listed under there
  return out.sort((a, b) => a.when.localeCompare(b.when) || a.occ.dueDate.localeCompare(b.occ.dueDate) || a.occ.name.localeCompare(b.occ.name));
}

const setPlaced = (draft: Draft, key: string, list: Placement[]): Draft => {
  const placed = { ...draft.placed };
  const kept = list.filter((p) => p.cents > 0).sort((a, b) => a.week.localeCompare(b.week));
  if (kept.length) placed[key] = kept; else delete placed[key];
  return { ...draft, placed };
};

/**
 * Sets how much of a bill is in a week (0 takes it out). The amount is held to
 * what is owed less what is in other weeks. A bill that can only be placed
 * whole goes in whole, in this one week.
 */
export function setPlacement(draft: Draft, bill: Placeable, week: ISODate, cents: number): Draft {
  const others = (draft.placed[bill.key] ?? []).filter((p) => p.week !== week);
  if (bill.wholeOnly) return setPlaced(draft, bill.key, cents > 0 ? [{ week, cents: bill.owedCents }] : []);
  const room = bill.owedCents - sum(others);
  return setPlaced(draft, bill.key, [...others, { week, cents: Math.max(0, Math.min(Math.round(cents), room)) }]);
}

/** Adds to what is already in the week (adding the same bill twice tops it up). */
export function place(draft: Draft, bill: Placeable, week: ISODate, cents: number): Draft {
  const here = (draft.placed[bill.key] ?? []).find((p) => p.week === week)?.cents ?? 0;
  return setPlacement(draft, bill, week, here + cents);
}

export const unplace = (draft: Draft, bill: Placeable, week: ISODate): Draft => setPlacement(draft, bill, week, 0);

/**
 * Moves what a bill has in one week to another week, at `cents` (what it had
 * there when not given). Anything of it already in the other week is added to.
 */
export function moveTo(draft: Draft, bill: Placeable, from: ISODate, to: ISODate, cents?: number): Draft {
  const here = (draft.placed[bill.key] ?? []).find((p) => p.week === from)?.cents ?? 0;
  const amount = cents ?? here;
  if (from === to) return setPlacement(draft, bill, from, amount);
  return place(unplace(draft, bill, from), bill, to, amount);
}

export interface WeekPay {
  key: string;
  streamId: string;
  datedDate: ISODate;
  label: string;
  date: ISODate;
  cents: number;
  plannedCents: number;
  landed: boolean;
  /** The amount is a guess typed into this estimate. */
  guessed: boolean;
  estimate: boolean;
}

export interface WeekBill {
  bill: Placeable;
  /** The day it would be paid. */
  date: ISODate;
  cents: number;
  /** Less than what is owed on the bill. */
  part: boolean;
}

export interface Week {
  start: ISODate;
  end: ISODate;
  /** What is in the account going into the week. */
  startCents: number;
  ins: WeekPay[];
  bills: WeekBill[];
  everydayCents: number;
  inCents: number;
  outCents: number;
  leftCents: number;
  short: boolean;
  /** How far below the cushion the week ends. */
  gapCents: number;
}

/**
 * The next `count` weeks. Week 1 starts from the account balance; what is left
 * rolls into the next week. Pay after the balance's as-of date counts (pay not
 * marked landed from before week 1 is in week 1). Only bills placed in the
 * draft come out. Everyday spending comes out too when it is switched on.
 */
export function estimateWeeks(data: AppData, draft: Draft, today: ISODate, count: number): Week[] {
  const asOf = asOfDate(data);
  const first = payWeekStart(today);
  const last = addDays(first, count * 7 - 1);
  const indexOf = (d: ISODate): number => (d < first ? 0 : Math.floor(diffDays(d, first) / 7));
  const { cushionCents, includeEveryday, everydayDailyCents } = data.settings;

  const weeks: Week[] = Array.from({ length: count }, (_, i) => ({
    start: addDays(first, i * 7), end: addDays(first, i * 7 + 6),
    startCents: 0, ins: [], bills: [], everydayCents: 0, inCents: 0, outCents: 0, leftCents: 0, short: false, gapCents: 0,
  }));

  for (const pay of allPay(data, addDays(asOf, 1), last, true)) {
    if (pay.status === 'skipped') continue;
    const key = linkKey(pay.streamId, pay.datedDate);
    const landed = pay.status === 'landed';
    const guess = landed ? undefined : draft.income[key];
    weeks[indexOf(pay.landDate)].ins.push({
      key, streamId: pay.streamId, datedDate: pay.datedDate, label: pay.extra ? `${pay.label} (extra)` : pay.label, date: pay.landDate,
      cents: guess ?? pay.cents, plannedCents: pay.plannedCents, landed,
      guessed: guess !== undefined, estimate: !landed && pay.amountStatus === 'estimate',
    });
  }

  for (const bill of placeable(data, draft, today)) {
    let room = bill.owedCents;
    for (const p of draft.placed[bill.key] ?? []) {
      const cents = Math.min(p.cents, room);
      room -= cents;
      const i = indexOf(p.week);
      if (cents <= 0 || i >= count) continue;
      weeks[i].bills.push({ bill, date: payDayIn(bill.occ, weeks[i].start, today), cents, part: cents < bill.owedCents });
    }
  }

  let carry = data.accounts[0].balanceCents;
  for (const [i, week] of weeks.entries()) {
    if (includeEveryday) {
      // week 1 also takes the days between the balance and its first day
      const from = i === 0 ? addDays(asOf, 1) : maxDate(addDays(asOf, 1), week.start);
      for (let d = from; d <= week.end; d = addDays(d, 1)) week.everydayCents += everydayDailyCents;
    }
    week.ins.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
    week.bills.sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents || a.bill.occ.name.localeCompare(b.bill.occ.name));
    week.startCents = carry;
    week.inCents = week.ins.reduce((s, p) => s + p.cents, 0);
    week.outCents = sum(week.bills) + week.everydayCents;
    week.leftCents = week.startCents + week.inCents - week.outCents;
    week.short = week.leftCents < cushionCents;
    week.gapCents = week.short ? cushionCents - week.leftCents : 0;
    carry = week.leftCents;
  }
  return weeks;
}

/** The week a payment falls in, with anything from before the first week counted in the first week. */
const weekOf = (date: ISODate, first: ISODate): ISODate => (date < first ? first : payWeekStart(date));

/** A draft with every bill where Due has it now: the old starting point, for when a blank page is not wanted. */
export function fillFromDue(data: AppData, today: ISODate, income: Draft['income'] = {}): Draft {
  const first = payWeekStart(today);
  let draft: Draft = { ...emptyDraft(), income };
  for (const bill of placeable(data, draft, today)) {
    const byWeek = new Map<ISODate, number>();
    for (const p of bill.occ.payments) byWeek.set(weekOf(p.date, first), (byWeek.get(weekOf(p.date, first)) ?? 0) + p.cents);
    draft = setPlaced(draft, bill.key, [...byWeek].map(([week, cents]) => ({ week, cents })));
  }
  return draft;
}

/**
 * The data as it would be with the draft applied. Per bill:
 * - placed whole in one week: paid that week ("moved" or "put off"), or back on its due date;
 * - placed in parts: a payment plan with a payment per week, and anything not placed on the day it is paid now;
 * - already where the draft has it, or not placed at all: left alone.
 * Paycheck guesses are not part of it.
 */
export function applyDraft(data: AppData, draft: Draft, today: ISODate): AppData {
  const first = payWeekStart(today);
  let next = data;
  for (const bill of placeable(data, draft, today)) {
    const placed = draft.placed[bill.key];
    if (!placed?.length) continue;
    const { occ } = bill;
    const want = new Map<ISODate, number>();
    let room = bill.owedCents;
    for (const p of placed) {
      const cents = Math.min(p.cents, room);
      room -= cents;
      if (cents > 0) want.set(p.week, (want.get(p.week) ?? 0) + cents);
    }
    const now = new Map<ISODate, number>();
    for (const p of occ.payments) now.set(weekOf(p.date, first), (now.get(weekOf(p.date, first)) ?? 0) + p.cents);
    const placedAll = room === 0;
    const same = placedAll && want.size === now.size && [...want].every(([week, cents]) => now.get(week) === cents);
    if (same) continue;

    // every payment by day; what is not placed stays on the day it is paid now
    const byDay = new Map<ISODate, number>();
    for (const [week, cents] of want) {
      const day = payDayIn(occ, week, today);
      byDay.set(day, (byDay.get(day) ?? 0) + cents);
    }
    if (room > 0) byDay.set(occ.payDate, (byDay.get(occ.payDate) ?? 0) + room);
    const note = occ.plan?.note ?? '';
    const [obligationId, dueDate] = splitKey(bill.key);
    if (byDay.size === 1) {
      const day = [...byDay.keys()][0];
      next = day === dueDate
        ? clearPlan(next, obligationId, dueDate)
        : setPayDate(next, obligationId, dueDate, day <= dueDate ? 'moved' : 'put-off', day, note);
    } else if (!bill.wholeOnly) {
      const parts: PlanPart[] = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, amountCents]) => ({ date, amountCents }));
      next = setPaymentPlan(next, obligationId, dueDate, parts, note, today);
    }
  }
  return next;
}

export interface Change { key: string; line: string }

/**
 * What applying the draft would change on Due, one line per bill, and the
 * placements that no longer mean anything (the bill is gone, or was paid).
 */
export function draftChanges(data: AppData, draft: Draft, today: ISODate): { changes: Change[]; stale: string[] } {
  const applied = applyDraft(data, draft, today);
  const live = new Map(placeable(data, draft, today).map((b) => [b.key, b]));
  const changes: Change[] = [];
  const stale: string[] = [];
  for (const key of Object.keys(draft.placed)) {
    const bill = live.get(key);
    if (!bill) { stale.push(key); continue; }
    const [obligationId, dueDate] = splitKey(key);
    const after = occurrences(applied, dueDate, dueDate).find((o) => o.obligationId === obligationId);
    if (!after) { stale.push(key); continue; }
    const before = bill.occ;
    const unchanged = before.payments.length === after.payments.length &&
      before.payments.every((p, i) => p.date === after.payments[i].date && p.cents === after.payments[i].cents);
    if (unchanged) continue;
    const what = after.payments.length > 1
      ? `${after.payments.length} payments: ${after.payments.map((p) => `${fmt(p.cents)} ${fmtDay(p.date)}`).join(', ')}`
      : after.payDate === dueDate ? 'back to its due date'
      : after.payDate < dueDate ? `pay ${fmtDay(after.payDate)}` : `put off to ${fmtDay(after.payDate)}`;
    changes.push({ key, line: `${before.name}, due ${fmtDay(dueDate)}: ${what}` });
  }
  return { changes: changes.sort((a, b) => a.line.localeCompare(b.line)), stale };
}

/** The draft without placements that no longer mean anything. The same object when nothing was dropped. */
export function pruneDraft(data: AppData, draft: Draft, today: ISODate): Draft {
  const live = new Set(placeable(data, draft, today).map((b) => b.key));
  const stale = Object.keys(draft.placed).filter((key) => !live.has(key));
  if (stale.length === 0) return draft;
  const placed = { ...draft.placed };
  for (const key of stale) delete placed[key];
  return { ...draft, placed };
}
