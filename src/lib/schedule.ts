// Turns income streams and bills into dated occurrences. Only differences from
// the generated default are stored (the overrides).

import { addDays, clampedDate, diffDays, fmtDay, fmtFull, parts, today as todayNow, weekday } from './dates';
import { uniqueMatches } from './matchRows';
import { isTab, tabWeeks, type TabWeek } from './tabs';
import type {
  AmountStatus, AppData, IncomeStream, ISODate, Obligation, OccurrenceOverride,
  OccurrenceStatus, Owner, PayOverride, PayStatus, PlanKind, PlanPart, Schedule, Transaction,
} from './types';

/** The imported rows matched to one due date or one payday. */
export interface Link {
  rows: Transaction[];
  /** Sum of the rows, as a positive amount. */
  cents: number;
  /** Date of the latest row. */
  lastDate: ISODate;
  /** Payday only: a hand-entered actual is kept, so the rows do not count. */
  keepManual: boolean;
}
export interface Links { bills: Map<string, Link>; pay: Map<string, Link> }
export const linkKey = (parentId: string, date: ISODate): string => `${parentId}|${date}`;

/** Every confirmed match, grouped by what it is matched to. */
export function links(data: AppData): Links {
  const out: Links = { bills: new Map(), pay: new Map() };
  if (data.matches.length === 0) return out;
  const rows = new Map(data.transactions.map((t) => [t.id, t]));
  for (const m of uniqueMatches(data.matches)) {
    const row = rows.get(m.rowId);
    if (!row) continue;
    const [map, key] = m.target.type === 'bill'
      ? [out.bills, linkKey(m.target.obligationId, m.target.dueDate)]
      : [out.pay, linkKey(m.target.streamId, m.target.datedDate)];
    const link = map.get(key) ?? { rows: [], cents: 0, lastDate: row.date, keepManual: false };
    link.rows.push(row);
    link.cents += Math.abs(row.amountCents);
    if (row.date > link.lastDate) link.lastDate = row.date;
    if (m.keepManual) link.keepManual = true;
    map.set(key, link);
  }
  return out;
}

/** How far a payment may be from a bill's amount and still be "the same": the larger of $1.00 or 2%, unless the bill says otherwise. */
export const billTolerance = (ob: Obligation, amountCents: number): number =>
  Math.max(ob.matchToleranceCents ?? 100, Math.round((amountCents * (ob.matchTolerancePct ?? 2)) / 100));

export interface PayOccurrence {
  streamId: string;
  owner: Owner;
  label: string;
  datedDate: ISODate;
  expectedLandDate: ISODate;
  /** Weekly lounge pay covers the Fri to Thu period ending the day before. */
  periodStart?: ISODate;
  periodEnd?: ISODate;
  status: PayStatus;
  plannedCents: number;
  amountStatus: 'confirmed' | 'estimate';
  actualCents?: number;
  actualLandDate?: ISODate;
  note?: string;
  /** Actual land date if landed, otherwise the expected one. */
  landDate: ISODate;
  /** Actual if landed, planned if expected, zero if skipped. */
  cents: number;
  overrideId?: string;
  /** Imported rows matched to this payday. */
  matchedRows: number;
  matchedCents: number;
  /** A hand-entered actual is kept; the matched rows are linked but do not count. */
  keepManual: boolean;
  /** This payday is expected at its own amount, not the stream's planning amount. */
  ownAmount: boolean;
  /** Not one of the stream's regular paydays: an extra check (a bonus) that was added by hand. */
  extra: boolean;
}

const cadenceDays = (s: IncomeStream) => (s.cadence === 'weekly' ? 7 : 14);

/** Dated paydays (anchor plus multiples of the cadence, both directions) in [from, to]. */
export function datedPaydays(stream: IncomeStream, from: ISODate, to: ISODate): ISODate[] {
  const semi=stream.semi
  if(semi && to>=semi.from){
    const old=from<semi.from?datedPaydays({...stream,semi:undefined},from,addDays(semi.from,-1)):[]
    return [...old,...dueDates({type:'twice-monthly',days:semi.days},from>semi.from?from:semi.from,to)]
  }
  const step = cadenceDays(stream);
  const k = Math.ceil(diffDays(from, stream.anchorDate) / step);
  const out: ISODate[] = [];
  for (let d = addDays(stream.anchorDate, k * step); d <= to; d = addDays(d, step)) out.push(d);
  return out;
}

export const expectedLand = (stream: IncomeStream, dated: ISODate): ISODate =>
  adjustLand(stream,dated);
function adjustLand(stream:IncomeStream,dated:string){
 let day=addDays(dated,-stream.landOffsetDays)
 const rule=stream.semi
 if(rule && dated>=rule.from && Math.abs(rule.shift)===1){
 for(let i=0;i<14&&([0,6].includes(weekday(day))||rule.holidays.includes(day));i++) day=addDays(day,rule.shift)
 }
 return day
}

function buildPay(stream: IncomeStream, dated: ISODate, stored?: PayOverride, link?: Link, extra = false): PayOccurrence {
  const expectedLandDate = expectedLand(stream, dated);
  // Matched rows are the actual: their sum, on the date of the last one.
  const useRows = !!link && !link.keepManual;
  const o: PayOverride | undefined = useRows
    ? { ...(stored ?? { id: '', streamId: stream.id, datedDate: dated }), status: 'landed', actualCents: link.cents, actualLandDate: link.lastDate }
    : stored;
  const status = o?.status ?? 'expected';
  const landed = status === 'landed';
  // An expected payday can carry its own amount (a short check, a bigger one): stored where the actual goes.
  const ownAmount = status === 'expected' && o?.actualCents !== undefined;
  const plannedCents = ownAmount ? o!.actualCents! : stream.plannedCents+(stream.semi&&dated>=stream.semi.from?stream.semi.tips:0);
  return {
    streamId: stream.id,
    owner: stream.owner,
    label: stream.label,
    datedDate: dated,
    expectedLandDate,
    ...(stream.cadence === 'weekly'
      ? { periodStart: addDays(dated, -7), periodEnd: addDays(dated, -1) }
      : {}),
    status,
    plannedCents,
    ownAmount,
    extra,
    amountStatus: stream.amountStatus,
    actualCents: ownAmount ? undefined : o?.actualCents,
    actualLandDate: o?.actualLandDate,
    note: o?.note,
    landDate: landed ? (o?.actualLandDate ?? expectedLandDate) : expectedLandDate,
    cents: landed ? (o?.actualCents ?? stream.plannedCents) : status === 'skipped' ? 0 : plannedCents,
    overrideId: stored?.id,
    matchedRows: link?.rows.length ?? 0,
    matchedCents: link?.cents ?? 0,
    keepManual: !!link?.keepManual,
  };
}

/**
 * Paydays whose land date (actual if landed, else expected) falls in [from, to].
 * Generated from the stream's start date on; anything earlier exists only if stored.
 */
export function payOccurrences(
  stream: IncomeStream, overrides: PayOverride[], from: ISODate, to: ISODate, matched?: Links,
): PayOccurrence[] {
  const linkOf = (dated: ISODate) => matched?.pay.get(linkKey(stream.id, dated));
  const mine = overrides.filter((o) => o.streamId === stream.id);
  const byDated = new Map(mine.map((o) => [o.datedDate, o]));
  const out: PayOccurrence[] = [];
  const seen = new Set<ISODate>();
  // Widen the dated window so early or late landings are not missed.
  for (const dated of datedPaydays(stream, addDays(from, -21), addDays(to, 21))) {
    const o = byDated.get(dated);
    const land = expectedLand(stream, dated);
    if (!o && !linkOf(dated) && (land < stream.startDate || (stream.endDate !== undefined && land > stream.endDate))) continue;
    seen.add(dated);
    out.push(buildPay(stream, dated, o, linkOf(dated)));
  }
  for (const o of mine) if (!seen.has(o.datedDate)) out.push(buildPay(stream, o.datedDate, o, linkOf(o.datedDate), true));
  return out
    .filter((p) => p.landDate >= from && p.landDate <= to)
    .sort((a, b) => a.landDate.localeCompare(b.landDate) || a.label.localeCompare(b.label));
}

/** One stream's paydays, with its matched rows applied. */
export const payFor = (data: AppData, stream: IncomeStream, from: ISODate, to: ISODate): PayOccurrence[] =>
  payOccurrences(stream, data.payOverrides, from, to, links(data));

export function allPay(data: AppData, from: ISODate, to: ISODate, forecastOnly = false): PayOccurrence[] {
  // Money that already landed always counts. Expected pay counts only for
  // streams that are in the forecast (not paused, not archived).
  const matched = links(data);
  return data.streams
    .flatMap((s) =>
      payOccurrences(s, data.payOverrides, from, to, matched).filter(
        (p) => !forecastOnly || p.status === 'landed' || (s.includeInForecast && !s.archived),
      ),
    )
    .sort((a, b) => a.landDate.localeCompare(b.landDate) || a.label.localeCompare(b.label));
}

/** Due dates of a schedule in [from, to]. Days past month end clamp to the last day. */
export function dueDates(schedule: Schedule, from: ISODate, to: ISODate): ISODate[] {
  if (from > to) return [];
  if (schedule.type === 'once') return schedule.date >= from && schedule.date <= to ? [schedule.date] : [];
  if (schedule.type === 'daily' || schedule.type === 'weekly' || schedule.type === 'two-weeks') {
    const step = schedule.type === 'daily' ? 1 : schedule.type === 'weekly' ? 7 : 14;
    const anchor = schedule.type === 'daily' ? from : schedule.date;
    const list: ISODate[] = [];
    for (let d = addDays(anchor, Math.ceil(diffDays(from, anchor) / step) * step); d <= to; d = addDays(d, step)) list.push(d);
    return list;
  }
  const anchor = schedule.type === 'two-months' ? parts(schedule.date) : null;
  const days = schedule.type === 'monthly' ? [schedule.day] : anchor ? [anchor.day] : (schedule as { days: number[] }).days;
  const out = new Set<ISODate>();
  let { y, m } = parts(from);
  const end = parts(to);
  while (y < end.y || (y === end.y && m <= end.m)) {
    // every other month, in step with the month it started in
    const onMonth = !anchor || ((y * 12 + m - (anchor.y * 12 + anchor.m)) % 2 + 2) % 2 === 0;
    for (const day of onMonth ? days : []) {
      const d = clampedDate(y, m, day);
      if (d >= from && d <= to) out.add(d);
    }
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return [...out].sort();
}

/** The date after which a late fee applies, for a bill due on dueDate. */
export function lateDateFor(ob: Obligation, dueDate: ISODate): ISODate | undefined {
  if (!ob.lateAfterDay) return undefined;
  const { y, m, day } = parts(dueDate);
  if (ob.lateAfterDay >= day) return clampedDate(y, m, ob.lateAfterDay);
  return m === 12 ? clampedDate(y + 1, 1, ob.lateAfterDay) : clampedDate(y, m + 1, ob.lateAfterDay);
}

export interface Amount {
  amountCents: number;
  amountStatus: AmountStatus;
  amountUnknown: boolean;
  confirmNote?: string;
}

/** A bill's amount on a date, after any dated amount changes. */
export function amountOn(ob: Obligation, date: ISODate): Amount {
  const change = [...(ob.amountChanges ?? [])]
    .sort((a, b) => a.from.localeCompare(b.from))
    .filter((ch) => ch.from <= date)
    .pop();
  if (change) {
    return {
      amountCents: change.amountCents,
      amountStatus: change.amountStatus,
      amountUnknown: false,
      confirmNote: change.confirmNote ?? ob.confirmNote,
    };
  }
  return {
    amountCents: ob.amountCents,
    amountStatus: ob.amountStatus,
    amountUnknown: !!ob.amountUnknown,
    confirmNote: ob.confirmNote,
  };
}

export interface Occurrence extends Amount {
  obligationId: string;
  name: string;
  dueDate: ISODate;
  status: OccurrenceStatus;
  paidCents?: number;
  paidDate?: ISODate;
  lateDate?: ISODate;
  lateFeeCents?: number;
  /** The bill is switched on for the forecast. */
  included: boolean;
  overrideId?: string;
  obligation: Obligation;
  /** Imported rows matched to this due date, and their total. */
  matchedRowIds: string[];
  matchedCents: number;
  /** Matched rows cover only part of the amount: this much is paid so far. */
  partlyPaidCents?: number;
  /** Still owed: the amount, less anything partly paid. */
  remainingCents: number;
  /** The status as stored, before matches were applied. */
  storedStatus: OccurrenceStatus;
  /** Set when this due date is being paid some other way than on the day. */
  plan?: OccurrencePlan;
  /** The payments still to make, in date order. Empty when nothing is owed. One entry unless there is a payment plan. */
  payments: Payment[];
  /** The day the next payment is expected to leave the account. The due date when there is no plan. */
  payDate: ISODate;
  /** The late fee for this due date is accepted and already in the amount: no late warning for it. */
  feeAccepted: boolean;
  /** Not made by the schedule: it exists only because it is stored (a copy, or a due date from before the bill's start). */
  storedOnly: boolean;
  /** A copy of the bill on a day that is not one of its regular due dates. */
  extra: boolean;
  /**
   * Set when this week of the bill is a running tab. The amount is then the
   * week's allowance, the matched rows are the charges, and what remains is
   * what is left to spend. An ended week counts as paid: nothing more comes out.
   */
  tab?: TabWeek;
}

export interface Payment {
  date: ISODate;
  cents: number;
  /** "2 of 3" for a payment plan. */
  part?: { index: number; of: number };
}

export interface PlanPartState extends PlanPart {
  /** How much of this payment is covered so far. */
  coveredCents: number;
  done: boolean;
}

export interface OccurrencePlan {
  kind: PlanKind;
  note?: string;
  /** moved and put-off: the chosen day. */
  payDate?: ISODate;
  /** plan: every payment, with what has been covered. */
  parts?: PlanPartState[];
}

/**
 * A payment ticked by hand is covered. Money from matched rows beyond what is
 * ticked is taken off the open payments in date order. Whatever the payments
 * do not account for (the amount was changed after the plan was made) lands
 * on the last payment still open, so the total owed is exact.
 */
function planPayments(parts: PlanPart[], paidCents: number, remainingCents: number): { states: PlanPartState[]; payments: Payment[] } {
  const ticked = parts.filter((p) => p.paid).reduce((sum, p) => sum + p.amountCents, 0);
  let credit = Math.max(0, paidCents - ticked);
  const states: PlanPartState[] = parts.map((part) => {
    const coveredCents = part.paid ? part.amountCents : Math.min(part.amountCents, credit);
    if (!part.paid) credit -= coveredCents;
    return { ...part, coveredCents, done: coveredCents >= part.amountCents };
  });
  const payments: Payment[] = states
    .map((s, i) => ({ date: s.date, cents: s.amountCents - s.coveredCents, part: { index: i + 1, of: parts.length } }))
    .filter((p) => p.cents > 0);
  const off = remainingCents - payments.reduce((sum, p) => sum + p.cents, 0);
  if (off !== 0 && remainingCents > 0) {
    if (payments.length === 0) {
      const last = parts[parts.length - 1];
      payments.push({ date: last.date, cents: remainingCents, part: { index: parts.length, of: parts.length } });
    } else {
      // take a shortfall off the last payments first, so none goes below zero
      let left = off;
      for (let i = payments.length - 1; i >= 0 && left !== 0; i--) {
        const next = Math.max(0, payments[i].cents + left);
        left -= next - payments[i].cents;
        payments[i] = { ...payments[i], cents: next };
      }
    }
  }
  return { states, payments: remainingCents > 0 ? payments.filter((p) => p.cents > 0) : [] };
}

function buildOccurrence(ob: Obligation, dueDate: ISODate, o?: OccurrenceOverride, link?: Link, storedOnly = false, asOf?: ISODate, tab?: TabWeek): Occurrence {
  const base = amountOn(ob, dueDate);
  const lateDate = lateDateFor(ob, dueDate);
  // Only explicitly allocated tips can supplement the entered budget.
  const amountCents = tab ? tab.allowanceCents : (o?.amountCents ?? base.amountCents);
  // Repeating spending that went by untouched before the balance was read is in that balance already: it is not owed.
  const lapsed = !tab && ob.kind === 'expense' && !o && !link && asOf !== undefined && dueDate < asOf;
  const storedStatus = o?.status ?? (lapsed ? 'skipped' : 'unpaid');
  // Matched rows pay the bill: fully when they reach the amount (within tolerance), partly otherwise.
  const matched = link?.cents ?? 0;
  // A tab week is settled when it has ended, or when the charges have used up the allowance.
  const covered = tab
    ? tab.ended || (matched > 0 && tab.leftCents === 0)
    : !!link && matched >= amountCents - billTolerance(ob, amountCents);
  // A payment plan also counts the payments ticked by hand. Never both: the larger of the two.
  const ticked = (o?.planParts ?? []).filter((p) => p.paid).reduce((sum, p) => sum + p.amountCents, 0);
  const paidSoFar = Math.max(matched, o?.planKind === 'plan' ? ticked : 0);
  const partly = !covered && paidSoFar > 0 && (!!link || storedStatus === 'unpaid');
  const status: OccurrenceStatus = covered ? 'paid' : partly ? 'unpaid' : storedStatus;
  const remainingCents = covered ? 0 : Math.max(0, amountCents - paidSoFar);
  const owing = status === 'unpaid' && remainingCents > 0;
  let plan: OccurrencePlan | undefined;
  let payments: Payment[] = owing ? [{ date: dueDate, cents: remainingCents }] : [];
  if (o?.planKind === 'plan' && o.planParts?.length) {
    const made = planPayments(o.planParts, paidSoFar, owing ? remainingCents : 0);
    plan = { kind: 'plan', note: o.planNote, parts: made.states };
    payments = made.payments;
  } else if ((o?.planKind === 'moved' || o?.planKind === 'put-off') && o.payDate) {
    plan = { kind: o.planKind, note: o.planNote, payDate: o.payDate };
    payments = owing ? [{ date: o.payDate, cents: remainingCents }] : [];
  }
  return {
    plan,
    payments,
    payDate: payments[0]?.date ?? (plan?.payDate ?? dueDate),
    obligationId: ob.id,
    name: ob.name,
    dueDate,
    status,
    amountCents,
    amountStatus: o?.amountStatus ?? base.amountStatus,
    amountUnknown: o ? (o.amountUnknown ?? (o.amountCents === undefined && base.amountUnknown)) : base.amountUnknown,
    confirmNote: o?.confirmNote ?? base.confirmNote,
    paidCents: covered ? matched : o?.paidCents,
    paidDate: covered ? (link?.lastDate ?? tab?.end) : o?.paidDate,
    matchedRowIds: link?.rows.map((r) => r.id) ?? [],
    matchedCents: matched,
    ...(partly ? { partlyPaidCents: paidSoFar } : {}),
    remainingCents,
    storedStatus,
    lateDate,
    lateFeeCents: lateDate ? ob.lateFeeCents : undefined,
    feeAccepted: o?.feeAccepted === true,
    included: ob.includeInForecast,
    overrideId: o?.id,
    obligation: ob,
    storedOnly,
    extra: storedOnly && dueDates(ob.schedule, dueDate, dueDate).length === 0,
    ...(tab ? { tab } : {}),
  };
}

/**
 * Due dates in [from, to] for every active bill. Generated from each bill's
 * start date on; earlier ones exist only if stored (the open items).
 * Today matters only to running tabs: a tab week that has ended owes nothing more.
 */
export function occurrences(data: AppData, from: ISODate, to: ISODate, todayDate: ISODate = todayNow()): Occurrence[] {
  const out: Occurrence[] = [];
  const matched = links(data).bills;
  const linkOf = (ob: Obligation, due: ISODate) => matched.get(linkKey(ob.id, due));
  const asOf = data.accounts[0]?.balanceAsOf.slice(0, 10);
  for (const ob of data.obligations) {
    if (ob.status !== 'active') continue;
    const mine = data.occurrenceOverrides.filter((o) => o.obligationId === ob.id);
    const byDue = new Map(mine.map((o) => [o.dueDate, o]));
    const seen = new Set<ISODate>();
    const start = ob.startDate > from ? ob.startDate : from;
    const tabs = isTab(ob) ? tabWeeks(data, ob, todayDate, to, matched) : undefined;
    for (const due of dueDates(ob.schedule, start, to)) {
      seen.add(due);
      const week = tabs?.get(due);
      // An unlinked budget uses the ordinary bill editor and its stored amount.
      // Keep it available all week, even after a midweek balance refresh.
      // Retain closed weeks so unused allowances do not become overdue bills.
      const history = week && (week.ended || week.charges.length || week.tips.length || week.tipsCarriedInCents) ? week : undefined;
      out.push(buildOccurrence(ob, due, byDue.get(due), linkOf(ob, due), false, week && !week.ended ? undefined : asOf, history));
    }
    for (const o of mine) {
      if (!seen.has(o.dueDate) && o.dueDate >= from && o.dueDate <= to) out.push(buildOccurrence(ob, o.dueDate, o, linkOf(ob, o.dueDate), true));
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amountCents - a.amountCents || a.name.localeCompare(b.name));
}

/** The earliest due date of a bill that is still to be settled (unpaid, or an open item), looking a year ahead. */
export function nextOpenDue(data: AppData, obligationId: string, todayDate: ISODate): Occurrence | undefined {
  return occurrences(data, addDays(todayDate, -800), addDays(todayDate, 400), todayDate)
    .find((o) => o.obligationId === obligationId && (o.status === 'unpaid' || o.status === 'open'));
}

/** The day a due date is listed under: the next planned payment while unpaid, otherwise the due date. */
export const showDate = (occ: Occurrence): ISODate => (occ.status === 'unpaid' ? occ.payDate : occ.dueDate);

/** Every day a due date appears on a calendar: each payment still to make, or the due date. */
export const showDates = (occ: Occurrence): ISODate[] =>
  occ.status === 'unpaid' && occ.payments.length ? [...new Set(occ.payments.map((p) => p.date))] : [occ.dueDate];

/** Still expected to come out of the account. */
export const countsInForecast = (occ: Occurrence): boolean => occ.included && occ.status === 'unpaid';

/** How many times a schedule comes due in an average month. */
const PER_MONTH: Record<Schedule['type'], number> = {
  once: 0, monthly: 1, 'twice-monthly': 2, 'two-months': 0.5, daily: 365 / 12, weekly: 52 / 12, 'two-weeks': 26 / 12,
};
/**
 * What an average month of a bill costs (one-time counts zero). With a date,
 * it uses the amount in effect on that day: a dated amount change counts from
 * its own date, not before.
 */
export const monthlyCents = (ob: Obligation, on?: ISODate): number =>
  Math.round((on ? amountOn(ob, on).amountCents : ob.amountCents) * PER_MONTH[ob.schedule.type]);

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ordinal = (n: number) => {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${tail}`;
};
/** "Every Friday", "Due the 8th each month". */
export function scheduleText(s: Schedule): string {
  switch (s.type) {
    case 'once': return `One time, due ${fmtFull(s.date)}`;
    case 'monthly': return `Due the ${ordinal(s.day)} each month`;
    case 'twice-monthly': return `Due the ${ordinal(s.days[0])} and ${ordinal(s.days[1])} each month`;
    case 'daily': return 'Every day';
    case 'weekly': return `Every ${WEEKDAY_NAMES[weekday(s.date)]}`;
    case 'two-weeks': return `Every other ${WEEKDAY_NAMES[weekday(s.date)]}, counted from ${fmtDay(s.date)}`;
    case 'two-months': return `Every two months on the ${ordinal(parts(s.date).day)}, counted from ${fmtDay(s.date)}`;
  }
}

export interface Flags {
  overdue: boolean;
  /** Unpaid and the late date has not passed yet. */
  lateFeeComing?: { date: ISODate; feeCents: number };
  /** Unpaid and today is after the late date. */
  lateFeeLikely?: { feeCents: number };
  /** The fee for this due date is accepted: the two late flags above stay off. */
  feeAccepted?: boolean;
  estimate: boolean;
  confirm: boolean;
}

/**
 * A due date that is, or would be, paid after its late day on a bill with a
 * late fee. Only then can the fee be marked as accepted.
 */
export function isLateWithFee(occ: Occurrence, todayDate: ISODate): boolean {
  if (!occ.lateDate || !occ.lateFeeCents) return false;
  if (occ.status === 'paid') return (occ.paidDate ?? occ.dueDate) > occ.lateDate;
  if (occ.status !== 'unpaid' && occ.status !== 'open') return false;
  const last = occ.payments[occ.payments.length - 1]?.date ?? occ.payDate;
  return last > occ.lateDate || todayDate > occ.lateDate;
}

/** Badges for one due date. "Late fee coming" shows from two weeks before the due date. */
export function flagsFor(occ: Occurrence, todayDate: ISODate): Flags {
  const unpaid = occ.status === 'unpaid';
  // with a plan, "overdue" means the planned day has passed, not the due date
  // a running tab is spent through its week: it is never overdue
  const overdue = unpaid && !occ.tab && occ.payDate < todayDate;
  const flags: Flags = {
    overdue,
    estimate: occ.amountStatus === 'estimate',
    confirm: occ.amountStatus === 'confirm' || !!occ.confirmNote || occ.status === 'open' || occ.amountUnknown,
  };
  if (unpaid && occ.lateDate && occ.lateFeeCents && occ.feeAccepted) flags.feeAccepted = true;
  else if (unpaid && occ.lateDate && occ.lateFeeCents) {
    if (todayDate > occ.lateDate) flags.lateFeeLikely = { feeCents: occ.lateFeeCents };
    else if (overdue || diffDays(occ.dueDate, todayDate) <= 14) {
      flags.lateFeeComing = { date: occ.lateDate, feeCents: occ.lateFeeCents };
    }
  }
  return flags;
}
