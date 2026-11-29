// Turns income streams and bills into dated occurrences. Only differences from
// the generated default are stored (the overrides).

import { addDays, clampedDate, diffDays, parts } from './dates';
import type {
  AmountStatus, AppData, IncomeStream, ISODate, Obligation, OccurrenceOverride,
  OccurrenceStatus, Owner, PayOverride, PayStatus, Schedule, Transaction,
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
  for (const m of data.matches) {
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
}

const cadenceDays = (s: IncomeStream) => (s.cadence === 'weekly' ? 7 : 14);

/** Dated paydays (anchor plus multiples of the cadence, both directions) in [from, to]. */
export function datedPaydays(stream: IncomeStream, from: ISODate, to: ISODate): ISODate[] {
  const step = cadenceDays(stream);
  const k = Math.ceil(diffDays(from, stream.anchorDate) / step);
  const out: ISODate[] = [];
  for (let d = addDays(stream.anchorDate, k * step); d <= to; d = addDays(d, step)) out.push(d);
  return out;
}

export const expectedLand = (stream: IncomeStream, dated: ISODate): ISODate =>
  addDays(dated, -stream.landOffsetDays);

function buildPay(stream: IncomeStream, dated: ISODate, stored?: PayOverride, link?: Link): PayOccurrence {
  const expectedLandDate = expectedLand(stream, dated);
  // Matched rows are the actual: their sum, on the date of the last one.
  const useRows = !!link && !link.keepManual;
  const o: PayOverride | undefined = useRows
    ? { ...(stored ?? { id: '', streamId: stream.id, datedDate: dated }), status: 'landed', actualCents: link.cents, actualLandDate: link.lastDate }
    : stored;
  const status = o?.status ?? 'expected';
  const landed = status === 'landed';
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
    plannedCents: stream.plannedCents,
    amountStatus: stream.amountStatus,
    actualCents: o?.actualCents,
    actualLandDate: o?.actualLandDate,
    note: o?.note,
    landDate: landed ? (o?.actualLandDate ?? expectedLandDate) : expectedLandDate,
    cents: landed ? (o?.actualCents ?? stream.plannedCents) : status === 'skipped' ? 0 : stream.plannedCents,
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
  for (const o of mine) if (!seen.has(o.datedDate)) out.push(buildPay(stream, o.datedDate, o, linkOf(o.datedDate)));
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
  const days = schedule.type === 'monthly' ? [schedule.day] : schedule.days;
  const out = new Set<ISODate>();
  let { y, m } = parts(from);
  const end = parts(to);
  while (y < end.y || (y === end.y && m <= end.m)) {
    for (const day of days) {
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
}

function buildOccurrence(ob: Obligation, dueDate: ISODate, o?: OccurrenceOverride, link?: Link): Occurrence {
  const base = amountOn(ob, dueDate);
  const lateDate = lateDateFor(ob, dueDate);
  const amountCents = o?.amountCents ?? base.amountCents;
  const storedStatus = o?.status ?? 'unpaid';
  // Matched rows pay the bill: fully when they reach the amount (within tolerance), partly otherwise.
  const matched = link?.cents ?? 0;
  const covered = !!link && matched >= amountCents - billTolerance(ob, amountCents);
  const partly = !!link && !covered;
  return {
    obligationId: ob.id,
    name: ob.name,
    dueDate,
    status: covered ? 'paid' : partly ? 'unpaid' : storedStatus,
    amountCents,
    amountStatus: o?.amountStatus ?? base.amountStatus,
    amountUnknown: o ? (o.amountUnknown ?? (o.amountCents === undefined && base.amountUnknown)) : base.amountUnknown,
    confirmNote: o?.confirmNote ?? base.confirmNote,
    paidCents: covered ? matched : o?.paidCents,
    paidDate: covered ? link!.lastDate : o?.paidDate,
    matchedRowIds: link?.rows.map((r) => r.id) ?? [],
    matchedCents: matched,
    ...(partly ? { partlyPaidCents: matched } : {}),
    remainingCents: covered ? 0 : Math.max(0, amountCents - matched),
    storedStatus,
    lateDate,
    lateFeeCents: lateDate ? ob.lateFeeCents : undefined,
    included: ob.includeInForecast,
    overrideId: o?.id,
    obligation: ob,
  };
}

/**
 * Due dates in [from, to] for every active bill. Generated from each bill's
 * start date on; earlier ones exist only if stored (the open items).
 */
export function occurrences(data: AppData, from: ISODate, to: ISODate): Occurrence[] {
  const out: Occurrence[] = [];
  const matched = links(data).bills;
  const linkOf = (ob: Obligation, due: ISODate) => matched.get(linkKey(ob.id, due));
  for (const ob of data.obligations) {
    if (ob.status !== 'active') continue;
    const mine = data.occurrenceOverrides.filter((o) => o.obligationId === ob.id);
    const byDue = new Map(mine.map((o) => [o.dueDate, o]));
    const seen = new Set<ISODate>();
    const start = ob.startDate > from ? ob.startDate : from;
    for (const due of dueDates(ob.schedule, start, to)) {
      seen.add(due);
      out.push(buildOccurrence(ob, due, byDue.get(due), linkOf(ob, due)));
    }
    for (const o of mine) {
      if (!seen.has(o.dueDate) && o.dueDate >= from && o.dueDate <= to) out.push(buildOccurrence(ob, o.dueDate, o, linkOf(ob, o.dueDate)));
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amountCents - a.amountCents || a.name.localeCompare(b.name));
}

/** Still expected to come out of the account. */
export const countsInForecast = (occ: Occurrence): boolean => occ.included && occ.status === 'unpaid';

/** What one month of a bill costs (twice-monthly counts twice, one-time counts zero). */
export const monthlyCents = (ob: Obligation): number =>
  ob.schedule.type === 'once' ? 0 : ob.amountCents * (ob.schedule.type === 'twice-monthly' ? 2 : 1);

export interface Flags {
  overdue: boolean;
  /** Unpaid and the late date has not passed yet. */
  lateFeeComing?: { date: ISODate; feeCents: number };
  /** Unpaid and today is after the late date. */
  lateFeeLikely?: { feeCents: number };
  estimate: boolean;
  confirm: boolean;
}

/** Badges for one due date. "Late fee coming" shows from two weeks before the due date. */
export function flagsFor(occ: Occurrence, todayDate: ISODate): Flags {
  const unpaid = occ.status === 'unpaid';
  const overdue = unpaid && occ.dueDate < todayDate;
  const flags: Flags = {
    overdue,
    estimate: occ.amountStatus === 'estimate',
    confirm: occ.amountStatus === 'confirm' || !!occ.confirmNote || occ.status === 'open' || occ.amountUnknown,
  };
  if (unpaid && occ.lateDate && occ.lateFeeCents) {
    if (todayDate > occ.lateDate) flags.lateFeeLikely = { feeCents: occ.lateFeeCents };
    else if (overdue || diffDays(occ.dueDate, todayDate) <= 14) {
      flags.lateFeeComing = { date: occ.lateDate, feeCents: occ.lateFeeCents };
    }
  }
  return flags;
}
