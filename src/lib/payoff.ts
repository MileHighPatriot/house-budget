// A debt being paid off: what is left, every date that matters and where each
// date comes from. Reading only: nothing here changes a goal, a bill or the
// forecast. The dates are shown side by side, never picked between.

import { addDays, diffDays, makeDate } from './dates';
import { sortedGoals } from './goals';
import { monthlyCents, occurrences } from './schedule';
import type { AmountStatus, AppData, Goal, ISODate, Obligation } from './types';

export type PayoffSource = 'goal' | 'bill' | 'note';

export interface PayoffDate {
  date: ISODate;
  label: string;
  source: PayoffSource;
  /** Days from today: 0 today, negative once it has passed. */
  daysLeft: number;
  /** Set for an extension: what it costs and whether it is paid. */
  cents?: number;
  amountStatus?: AmountStatus;
  paid?: boolean;
}

export interface PayoffExtension {
  obligationId: string;
  name: string;
  dueDate: ISODate;
  cents: number;
  amountStatus: AmountStatus;
  paid: boolean;
  paidDate?: ISODate;
}

export interface Payoff {
  goalId: string;
  name: string;
  targetCents: number;
  savedCents: number;
  /** Target less saved. An extension buys time and does not lower this. */
  balanceCents: number;
  amountStatus: AmountStatus;
  timeline: PayoffDate[];
  scheduled: PayoffExtension[];
  paid: PayoffExtension[];
  scheduledCents: number;
  paidCents: number;
  /** What one more extension costs, from the next one scheduled (or the last one paid). */
  oneMoreCents: number | null;
  oneMoreStatus: AmountStatus | null;
  /** The first date still ahead, whatever its source. */
  next: PayoffDate | null;
}

const GOAL_WORDS = /pawn|payoff|pay off/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A date in a note counts only right after a word that makes it a deadline. */
const NOTE_DATE = /\b((?:deadline|due|ends?|by|until|last day)(?:\s+(?:is|on|of))?)\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/gi;

const firstWord = (name: string): string => name.trim().toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] ?? '';

/** The goals that are a payoff, in goal order. */
export const payoffGoals = (data: AppData): Goal[] => sortedGoals(data).filter((g) => GOAL_WORDS.test(g.name));

/** The bills that belong to a payoff goal: their name starts with the goal's first word. */
export const payoffBills = (data: AppData, goal: Goal): Obligation[] => {
  const word = firstWord(goal.name);
  return word.length < 3 ? [] : data.obligations.filter((o) => o.status === 'active' && firstWord(o.name) === word);
};

/** Dates written in a note, each in the year that puts it nearest the target date. */
export function noteDates(text: string, near: ISODate): { date: ISODate; label: string }[] {
  const out: { date: ISODate; label: string }[] = [];
  const year = Number(near.slice(0, 4));
  for (const m of text.matchAll(NOTE_DATE)) {
    const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    const day = Number(m[3]);
    if (day < 1 || day > 31) continue;
    const date = [year - 1, year, year + 1].map((y) => makeDate(y, month, day))
      .sort((a, b) => Math.abs(diffDays(a, near)) - Math.abs(diffDays(b, near)))[0];
    out.push({ date, label: m[0].replace(/\s+/g, ' ') });
  }
  return out;
}

export function payoff(data: AppData, goal: Goal, today: ISODate): Payoff {
  const bills = payoffBills(data, goal);
  const ids = new Set(bills.map((b) => b.id));
  const at = (date: ISODate, label: string, source: PayoffSource, more: Partial<PayoffDate> = {}): PayoffDate =>
    ({ date, label, source, daysLeft: diffDays(date, today), ...more });

  const extensions: PayoffExtension[] = occurrences(data, addDays(today, -800), addDays(today, 800), today)
    .filter((o) => ids.has(o.obligationId) && o.status !== 'skipped')
    .map((o) => {
      const paid = o.status === 'paid' || o.status === 'paid-elsewhere';
      return {
        obligationId: o.obligationId, name: o.name, dueDate: o.dueDate,
        cents: paid ? (o.paidCents ?? o.amountCents) : o.amountCents,
        amountStatus: o.amountStatus, paid, ...(o.paidDate ? { paidDate: o.paidDate } : {}),
      };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const scheduled = extensions.filter((e) => !e.paid);
  const paid = extensions.filter((e) => e.paid);

  const timeline: PayoffDate[] = [at(goal.targetDate, 'Payoff target date', 'goal')];
  if (goal.stretchDate) timeline.push(at(goal.stretchDate, 'Stretch date', 'goal'));
  if (goal.altDate) timeline.push(at(goal.altDate, goal.altNote ? `Second date: ${goal.altNote}` : 'Second date', 'goal'));
  for (const e of extensions) {
    timeline.push(at(e.dueDate, e.paid ? 'Extension paid' : 'Extension due', 'bill', { cents: e.cents, amountStatus: e.amountStatus, paid: e.paid }));
  }
  const notes = [goal.note, goal.confirmNote ?? '', ...bills.flatMap((b) => [b.notes, b.confirmNote ?? ''])];
  const seen = new Set<string>();
  for (const text of notes) {
    for (const n of noteDates(text, goal.targetDate)) {
      const key = `${n.date}|${n.label.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      timeline.push(at(n.date, `Note says: ${n.label}`, 'note'));
    }
  }
  const rank: Record<PayoffSource, number> = { goal: 0, note: 1, bill: 2 };
  timeline.sort((a, b) => a.date.localeCompare(b.date) || rank[a.source] - rank[b.source]);

  const model = scheduled[0] ?? paid[paid.length - 1];
  return {
    goalId: goal.id,
    name: goal.name,
    targetCents: goal.targetCents,
    savedCents: goal.savedCents,
    balanceCents: goal.done ? 0 : Math.max(0, goal.targetCents - goal.savedCents),
    amountStatus: goal.amountStatus,
    timeline,
    scheduled,
    paid,
    scheduledCents: scheduled.reduce((s, e) => s + e.cents, 0),
    paidCents: paid.reduce((s, e) => s + e.cents, 0),
    oneMoreCents: model ? model.cents : null,
    oneMoreStatus: model ? model.amountStatus : null,
    next: timeline.find((t) => t.daysLeft >= 0 && !t.paid) ?? null,
  };
}

/** Every payoff being tracked. Empty when no goal is one. */
export const payoffs = (data: AppData, today: ISODate): Payoff[] => payoffGoals(data).map((g) => payoff(data, g, today));

export interface OtherDebt { obligationId: string; name: string; kind: 'loan' | 'card'; monthlyCents: number; amountStatus: AmountStatus }

/** Loans and cards. The app keeps no balance for these: only what goes out a month. */
export const otherDebts = (data: AppData, today: ISODate): OtherDebt[] =>
  data.obligations
    .filter((o) => o.status === 'active' && (o.kind === 'loan' || o.kind === 'card'))
    .map((o) => ({ obligationId: o.id, name: o.name, kind: o.kind as 'loan' | 'card', monthlyCents: monthlyCents(o, today), amountStatus: o.amountStatus }))
    .sort((a, b) => b.monthlyCents - a.monthlyCents || a.name.localeCompare(b.name));

/** "in 8 days", "today", "12 days ago". */
export const daysText = (n: number): string =>
  n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;
