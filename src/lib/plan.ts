// Payment plans: splitting one due date into several payments.

import { addDays, fmtDay, isDate } from './dates';
import { fmt } from './money';
import type { Occurrence } from './schedule';
import type { ISODate, PlanPart } from './types';

export type PlanGap = 'week' | 'two-weeks' | 'month';
export const PLAN_GAPS: { value: PlanGap; label: string }[] = [
  { value: 'week', label: 'Every week' },
  { value: 'two-weeks', label: 'Every two weeks' },
  { value: 'month', label: 'Every month' },
];
export const MIN_PARTS = 2;
export const MAX_PARTS = 12;

const two = (n: number) => String(n).padStart(2, '0');

/** The date of payment number i (0 = the first), stepping by the gap. */
function stepDate(first: ISODate, gap: PlanGap, i: number): ISODate {
  if (gap === 'week') return addDays(first, 7 * i);
  if (gap === 'two-weeks') return addDays(first, 14 * i);
  // the same day each month, held to the month's last day
  const [y, m, day] = first.split('-').map(Number);
  const index = y * 12 + (m - 1) + i;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${two(month)}-${two(Math.min(day, last))}`;
}

/**
 * Equal payments that add up exactly to the total. Cents that do not divide
 * evenly go on the last payment, so the earlier ones are round.
 */
export function evenParts(totalCents: number, count: number, first: ISODate, gap: PlanGap): PlanPart[] {
  const n = Math.max(MIN_PARTS, Math.min(MAX_PARTS, Math.floor(count)));
  const each = Math.floor(totalCents / n);
  return Array.from({ length: n }, (_, i) => ({
    date: stepDate(first, gap, i),
    amountCents: i === n - 1 ? totalCents - each * (n - 1) : each,
  }));
}

/** What is wrong with a plan, in words, or '' when it is fine. */
export function planProblem(parts: PlanPart[], amountCents: number): string {
  if (parts.length < MIN_PARTS) return `A payment plan has at least ${MIN_PARTS} payments.`;
  if (parts.length > MAX_PARTS) return `A payment plan has at most ${MAX_PARTS} payments.`;
  if (parts.some((p) => !isDate(p.date))) return 'Every payment needs a date.';
  if (parts.some((p) => !Number.isInteger(p.amountCents) || p.amountCents <= 0)) return 'Every payment needs an amount above zero.';
  const total = parts.reduce((sum, p) => sum + p.amountCents, 0);
  if (total !== amountCents) {
    const off = (Math.abs(total - amountCents) / 100).toFixed(2);
    return `The payments add up to $${off} ${total > amountCents ? 'more' : 'less'} than the bill.`;
  }
  return '';
}

/** A few words about how a due date is being paid: "put off to Dec 12". Empty when there is no plan. */
export function planLine(occ: Occurrence): string {
  const plan = occ.plan;
  if (!plan) return '';
  if (plan.kind === 'plan' && plan.parts) {
    const done = plan.parts.filter((p) => p.done).length;
    const next = occ.payments[0];
    return `payment plan: ${done} of ${plan.parts.length} paid${next ? `, next ${fmt(next.cents)} ${fmtDay(next.date)}` : ''}`;
  }
  if (!plan.payDate) return '';
  return plan.kind === 'put-off' ? `put off to ${fmtDay(plan.payDate)}` : `paying ${fmtDay(plan.payDate)}`;
}
