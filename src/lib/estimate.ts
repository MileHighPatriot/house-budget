// The Estimate tab's maths: a draft of when each bill gets paid, laid out in
// Friday-to-Thursday weeks with the money carried forward. The draft changes
// nothing until it is applied; applying it uses the same edits as "Change when
// I pay", so the preview and the result cannot differ.

import { clearPlan, setPayDate, setPaymentPlan } from './actions';
import { addDays, diffDays, fmtDay, maxDate, weekday } from './dates';
import { asOfDate, horizonEnd } from './forecast';
import { allPay, countsInForecast, linkKey, occurrences, type Occurrence } from './schedule';
import type { AppData, ISODate, Obligation, PlanPart } from './types';

export type Move =
  /** Pay the whole thing on this day. */
  | { kind: 'day'; date: ISODate }
  /** Split into payments that add up to the amount. */
  | { kind: 'split'; parts: PlanPart[] };

export interface Draft {
  v: 1;
  /** By "billId|dueDate". */
  moves: Record<string, Move>;
  /** A guess for one paycheck, in cents, by "streamId|datedDate". Never saved to the data. */
  income: Record<string, number>;
}

export const emptyDraft = (): Draft => ({ v: 1, moves: {}, income: {} });
export const isEmptyDraft = (d: Draft): boolean =>
  Object.keys(d.moves).length === 0 && Object.keys(d.income).length === 0;
export const moveKey = linkKey;
const splitKey = (key: string): [string, ISODate] => {
  const i = key.lastIndexOf('|');
  return [key.slice(0, i), key.slice(i + 1)];
};

/** The Friday on or before a date: a week runs Friday to Thursday. */
export const payWeekStart = (d: ISODate): ISODate => addDays(d, -((weekday(d) + 2) % 7));

/** A bill that has to be paid unless someone says otherwise: a bill, a loan, repeating spending, or anything with a late fee. */
export const defaultMust = (ob: Obligation): boolean =>
  ob.kind === 'bill' || ob.kind === 'loan' || ob.kind === 'expense' || !!ob.lateFeeCents;

const occAt = (data: AppData, obligationId: string, dueDate: ISODate): Occurrence | undefined =>
  occurrences(data, dueDate, dueDate).find((o) => o.obligationId === obligationId);

/** A move still means something when its due date is there and unpaid. */
const live = (occ: Occurrence | undefined): occ is Occurrence => !!occ && occ.status === 'unpaid';

/** The data as it would be with every move in the draft made. Paycheck guesses are not part of it. */
export function applyDraft(data: AppData, draft: Draft, today: ISODate): AppData {
  let next = data;
  for (const [key, move] of Object.entries(draft.moves)) {
    const [obligationId, dueDate] = splitKey(key);
    const occ = occAt(next, obligationId, dueDate);
    if (!live(occ)) continue;
    const note = occ.plan?.note ?? '';
    if (move.kind === 'split') next = setPaymentPlan(next, obligationId, dueDate, move.parts, note, today);
    else if (move.date === dueDate) next = clearPlan(next, obligationId, dueDate);
    else next = setPayDate(next, obligationId, dueDate, move.date <= dueDate ? 'moved' : 'put-off', move.date, note);
  }
  return next;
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
  /** The due date it belongs to: "billId|dueDate". */
  key: string;
  occ: Occurrence;
  /** The day this payment leaves the account. */
  date: ISODate;
  cents: number;
  part?: { index: number; of: number };
  /** Its pay day has passed and it is still unpaid. */
  overdue: boolean;
  /** Changed in this estimate. */
  changed: boolean;
}

export interface Week {
  start: ISODate;
  end: ISODate;
  /** What is in the account going into the week. */
  startCents: number;
  ins: WeekPay[];
  bills: WeekBill[];
  /** Already paid this week: shown, not counted again. */
  done: Occurrence[];
  everydayCents: number;
  inCents: number;
  outCents: number;
  leftCents: number;
  short: boolean;
  /** How far below the cushion the week ends. */
  gapCents: number;
}

/** The most weeks worth showing: to the end of the forecast. */
export function maxWeeks(data: AppData, today: ISODate): number {
  const first = payWeekStart(today);
  let n = 1;
  while (addDays(first, n * 7) <= horizonEnd(data, today)) n += 1;
  return n;
}

/**
 * The next `count` weeks. Week 1 starts from the account balance; what is left
 * rolls into the next week. Counts the same things as the forecast: pay after
 * the balance's as-of date, unpaid bills that are in the forecast on the day
 * they will be paid, and everyday spending when that is switched on. Anything
 * dated before the first week (an overdue bill, pay not marked landed) is in
 * week 1.
 */
export function estimateWeeks(data: AppData, draft: Draft, today: ISODate, count: number): Week[] {
  const applied = applyDraft(data, draft, today);
  const asOf = asOfDate(applied);
  const first = payWeekStart(today);
  const last = addDays(first, count * 7 - 1);
  const indexOf = (d: ISODate): number => (d < first ? 0 : Math.floor(diffDays(d, first) / 7));
  const { cushionCents, includeEveryday, everydayDailyCents } = applied.settings;

  const weeks: Week[] = Array.from({ length: count }, (_, i) => ({
    start: addDays(first, i * 7), end: addDays(first, i * 7 + 6),
    startCents: 0, ins: [], bills: [], done: [], everydayCents: 0, inCents: 0, outCents: 0, leftCents: 0, short: false, gapCents: 0,
  }));

  for (const pay of allPay(applied, addDays(asOf, 1), last, true)) {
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

  for (const occ of occurrences(applied, addDays(asOf, -800), addDays(last, 62))) {
    if (!occ.included) continue;
    if (occ.status === 'paid') {
      const day = occ.paidDate ?? occ.dueDate;
      if (day >= first && day <= last) weeks[indexOf(day)].done.push(occ);
      continue;
    }
    if (!countsInForecast(occ)) continue;
    const key = moveKey(occ.obligationId, occ.dueDate);
    for (const payment of occ.payments) {
      if (payment.date > last) continue;
      weeks[indexOf(payment.date)].bills.push({
        key, occ, date: payment.date, cents: payment.cents, part: payment.part,
        overdue: payment.date < today, changed: key in draft.moves,
      });
    }
  }

  let carry = applied.accounts[0].balanceCents;
  for (const [i, week] of weeks.entries()) {
    if (includeEveryday) {
      // week 1 also takes the days between the balance and its first day
      const from = maxDate(addDays(asOf, 1), i === 0 ? addDays(asOf, 1) : week.start);
      for (let d = from; d <= week.end; d = addDays(d, 1)) week.everydayCents += everydayDailyCents;
    }
    week.ins.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
    week.bills.sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents || a.occ.name.localeCompare(b.occ.name));
    week.startCents = carry;
    week.inCents = week.ins.reduce((s, p) => s + p.cents, 0);
    week.outCents = week.bills.reduce((s, b) => s + b.cents, 0) + week.everydayCents;
    week.leftCents = week.startCents + week.inCents - week.outCents;
    week.short = week.leftCents < cushionCents;
    week.gapCents = week.short ? cushionCents - week.leftCents : 0;
    carry = week.leftCents;
  }
  return weeks;
}

/** The day a bill lands on when it is put in a week: its due date if that is in the week, otherwise the Friday (today, in a week already under way). */
export function dayInWeek(dueDate: ISODate, weekStart: ISODate, today: ISODate): ISODate {
  const end = addDays(weekStart, 6);
  if (dueDate >= weekStart && dueDate <= end) return dueDate;
  const day = maxDate(weekStart, today);
  return day > end ? end : day;
}

export interface Change { key: string; line: string }

const sameParts = (a: Occurrence, b: Occurrence): boolean =>
  a.payments.length === b.payments.length && a.payments.every((p, i) => p.date === b.payments[i].date && p.cents === b.payments[i].cents);

/**
 * What applying the draft would change in Due, one line per due date, and the
 * moves that no longer mean anything (the bill is gone, or was paid meanwhile).
 */
export function draftChanges(data: AppData, draft: Draft, today: ISODate): { changes: Change[]; stale: string[] } {
  const applied = applyDraft(data, draft, today);
  const changes: Change[] = [];
  const stale: string[] = [];
  for (const [key, move] of Object.entries(draft.moves)) {
    const [obligationId, dueDate] = splitKey(key);
    const before = occAt(data, obligationId, dueDate);
    const after = occAt(applied, obligationId, dueDate);
    if (!live(before) || !after) { stale.push(key); continue; }
    if (sameParts(before, after) && before.plan?.kind === after.plan?.kind) continue;
    const what =
      move.kind === 'split'
        ? `${move.parts.length} payments, ${fmtDay(move.parts[0].date)} to ${fmtDay(move.parts[move.parts.length - 1].date)}`
        : move.date === dueDate ? 'back to its due date'
        : move.date < dueDate ? `pay ${fmtDay(move.date)}` : `put off to ${fmtDay(move.date)}`;
    changes.push({ key, line: `${before.name}, due ${fmtDay(dueDate)}: ${what}` });
  }
  return { changes: changes.sort((a, b) => a.line.localeCompare(b.line)), stale };
}

/** The draft without moves that no longer mean anything. The same object when nothing was dropped. */
export function pruneDraft(data: AppData, draft: Draft, today: ISODate): Draft {
  const { stale } = draftChanges(data, draft, today);
  if (stale.length === 0) return draft;
  const moves = { ...draft.moves };
  for (const key of stale) delete moves[key];
  return { ...draft, moves };
}
