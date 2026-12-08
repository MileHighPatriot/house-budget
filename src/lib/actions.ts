// Pure edits: each takes the data and returns a new copy. The store saves it.

import { namedUuid, randomUuid } from './uuid';
import type {
  AppData, ISODate, OccurrenceOverride, OccurrenceStatus, PayOverride, PlanPart,
} from './types';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
/** A new random record id (a UUID with no long run of digits). */
export const randomId = randomUuid;

/**
 * The id of a payday or due-date override: its parent's id and its date.
 * Both phones arrive at the same id for the same payday, so they merge.
 */
export const overrideId = (parentId: string, date: ISODate): string => namedUuid(`${parentId}.${date}`);

/** The old letter ids of starting records ("seedaaaa", ...): the same sequence on every device. */
export function oldSeedIds(): () => string {
  let n = 0;
  return () => {
    let i = n++;
    let out = '';
    for (let k = 0; k < 4; k++) { out = LETTERS[i % 26] + out; i = Math.floor(i / 26); }
    return `seed${out}`;
  };
}
/** Ids for starting records: the same sequence on every device. */
export function seedIds(): () => string {
  const next = oldSeedIds();
  return () => namedUuid(next());
}

/** An override that says nothing beyond the default can be dropped. */
const isDefault = (o: OccurrenceOverride): boolean =>
  o.status === 'unpaid' && o.amountCents === undefined && o.confirmNote === undefined &&
  o.amountStatus === undefined && o.amountUnknown === undefined &&
  o.planKind === undefined && o.payDate === undefined && o.planParts === undefined && o.planNote === undefined &&
  o.feeAccepted !== true;

export function patchOccurrence(
  data: AppData, obligationId: string, dueDate: ISODate,
  patch: Partial<Omit<OccurrenceOverride, 'id' | 'obligationId' | 'dueDate'>>,
  clear: (keyof OccurrenceOverride)[] = [],
): AppData {
  const existing = data.occurrenceOverrides.find((o) => o.obligationId === obligationId && o.dueDate === dueDate);
  const next: OccurrenceOverride = {
    ...(existing ?? { id: overrideId(obligationId, dueDate), obligationId, dueDate, status: 'unpaid' }),
    ...patch,
  };
  for (const key of clear) delete next[key];
  const rest = data.occurrenceOverrides.filter((o) => o !== existing);
  return { ...data, occurrenceOverrides: isDefault(next) ? rest : [...rest, next] };
}

/** Accepts (or stops accepting) the late fee for one due date. Nothing else about it changes. */
export const setFeeAccepted = (data: AppData, obligationId: string, dueDate: ISODate, accepted: boolean): AppData =>
  accepted ? patchOccurrence(data, obligationId, dueDate, { feeAccepted: true }) : patchOccurrence(data, obligationId, dueDate, {}, ['feeAccepted']);

/** paid needs the amount and date; every other status clears them. */
export function setOccurrenceStatus(
  data: AppData, obligationId: string, dueDate: ISODate, status: OccurrenceStatus,
  paid?: { cents: number; date: ISODate },
): AppData {
  if (status === 'paid' && paid) {
    return patchOccurrence(data, obligationId, dueDate, { status, paidCents: paid.cents, paidDate: paid.date });
  }
  return patchOccurrence(data, obligationId, dueDate, { status }, ['paidCents', 'paidDate']);
}

/** "Still owed" on an open item: it becomes a normal unpaid bill and the question is settled. */
export const stillOwed = (data: AppData, obligationId: string, dueDate: ISODate): AppData =>
  patchOccurrence(data, obligationId, dueDate, { status: 'unpaid', confirmNote: '' }, ['paidCents', 'paidDate']);

export const paidElsewhere = (data: AppData, obligationId: string, dueDate: ISODate): AppData =>
  patchOccurrence(data, obligationId, dueDate, { status: 'paid-elsewhere', confirmNote: '' }, ['paidCents', 'paidDate']);

// --- paying a bill some other way than on its due date ---

type PlanKey = 'planKind' | 'payDate' | 'planParts' | 'planNote';

/** Pay this one due date on another day: 'moved' for a different day, 'put-off' for deliberately late. */
export function setPayDate(
  data: AppData, obligationId: string, dueDate: ISODate, kind: 'moved' | 'put-off', payDate: ISODate, note = '',
): AppData {
  const planNote = note.trim();
  const clear: PlanKey[] = planNote ? ['planParts'] : ['planParts', 'planNote'];
  return patchOccurrence(data, obligationId, dueDate, { planKind: kind, payDate, ...(planNote ? { planNote } : {}) }, clear);
}

/**
 * Split this one due date into several payments, kept in date order.
 * Payments can be ticked as paid: all ticked makes the due date paid, and
 * unticking one of a fully paid plan makes it unpaid again.
 */
export function setPaymentPlan(
  data: AppData, obligationId: string, dueDate: ISODate, parts: PlanPart[], note: string, today: ISODate,
): AppData {
  const existing = data.occurrenceOverrides.find((o) => o.obligationId === obligationId && o.dueDate === dueDate);
  const planNote = note.trim();
  const planParts = [...parts].sort((a, b) => a.date.localeCompare(b.date));
  const clear: (PlanKey | 'paidCents' | 'paidDate')[] = planNote ? ['payDate'] : ['payDate', 'planNote'];
  const plan = { planKind: 'plan' as const, planParts, ...(planNote ? { planNote } : {}) };
  if (planParts.every((part) => part.paid)) {
    const total = planParts.reduce((sum, part) => sum + part.amountCents, 0);
    return patchOccurrence(data, obligationId, dueDate, { ...plan, status: 'paid', paidCents: total, paidDate: existing?.paidDate ?? today }, clear);
  }
  const wasPaidByPlan = existing?.status === 'paid' && !!existing.planParts?.length && existing.planParts.every((part) => part.paid);
  return wasPaidByPlan
    ? patchOccurrence(data, obligationId, dueDate, { ...plan, status: 'unpaid' }, [...clear, 'paidCents', 'paidDate'])
    : patchOccurrence(data, obligationId, dueDate, plan, clear);
}

/**
 * Planning how to pay something says it is owed. An open item becomes a normal
 * unpaid bill. With include set, a bill left out of the forecast goes in.
 * Amount marks (estimate, confirm) are not touched.
 */
export function countAsOwed(data: AppData, obligationId: string, dueDate: ISODate, include: boolean): AppData {
  let next = data;
  const stored = data.occurrenceOverrides.find((o) => o.obligationId === obligationId && o.dueDate === dueDate);
  if (stored?.status === 'open') next = stillOwed(next, obligationId, dueDate);
  const ob = next.obligations.find((o) => o.id === obligationId);
  if (include && ob && !ob.includeInForecast) next = upsert(next, 'obligations', { ...ob, includeInForecast: true, review: 'done' });
  return next;
}

/**
 * Copy a bill onto one more day: an extra payment of it, beside its regular
 * due dates. The amount is always stored, which is what keeps the copy.
 */
export const copyBillTo = (data: AppData, obligationId: string, date: ISODate, amountCents: number): AppData =>
  patchOccurrence(countAsOwed(data, obligationId, date, true), obligationId, date, { status: 'unpaid', amountCents });

/** Take away a due date that only exists because it was stored (a copy), with any rows matched to it. */
export function removeOccurrence(data: AppData, obligationId: string, dueDate: ISODate): AppData {
  return {
    ...data,
    occurrenceOverrides: data.occurrenceOverrides.filter((o) => !(o.obligationId === obligationId && o.dueDate === dueDate)),
    matches: data.matches.filter((m) => !(m.target.type === 'bill' && m.target.obligationId === obligationId && m.target.dueDate === dueDate)),
  };
}

/** Back to the normal due date. What was paid stays paid. */
export const clearPlan = (data: AppData, obligationId: string, dueDate: ISODate): AppData =>
  patchOccurrence(data, obligationId, dueDate, {}, ['planKind', 'payDate', 'planParts', 'planNote']);

/**
 * Mark one payment of a plan paid, or not paid. When the last one is paid the
 * due date itself becomes paid; taking one back makes it unpaid again.
 */
export function setPartPaid(
  data: AppData, obligationId: string, dueDate: ISODate, index: number, paid: boolean, today: ISODate,
): AppData {
  const existing = data.occurrenceOverrides.find((o) => o.obligationId === obligationId && o.dueDate === dueDate);
  if (!existing?.planParts?.[index]) return data;
  const planParts: PlanPart[] = existing.planParts.map((part, i) =>
    i !== index ? part : paid ? { date: part.date, amountCents: part.amountCents, paid: true } : { date: part.date, amountCents: part.amountCents },
  );
  if (planParts.every((part) => part.paid)) {
    const total = planParts.reduce((sum, part) => sum + part.amountCents, 0);
    return patchOccurrence(data, obligationId, dueDate, { planParts, status: 'paid', paidCents: total, paidDate: today });
  }
  return existing.status === 'paid'
    ? patchOccurrence(data, obligationId, dueDate, { planParts, status: 'unpaid' }, ['paidCents', 'paidDate'])
    : patchOccurrence(data, obligationId, dueDate, { planParts });
}

export function patchPay(
  data: AppData, streamId: string, datedDate: ISODate,
  patch: Partial<Omit<PayOverride, 'id' | 'streamId' | 'datedDate'>> | null,
): AppData {
  const existing = data.payOverrides.find((o) => o.streamId === streamId && o.datedDate === datedDate);
  const rest = data.payOverrides.filter((o) => o !== existing);
  if (patch === null) return { ...data, payOverrides: rest };
  const next: PayOverride = {
    ...(existing ?? { id: overrideId(streamId, datedDate), streamId, datedDate, status: 'expected' }),
    ...patch,
  };
  return { ...data, payOverrides: [...rest, next] };
}

export const markLanded = (
  data: AppData, streamId: string, datedDate: ISODate, cents: number, date: ISODate,
): AppData => patchPay(data, streamId, datedDate, { status: 'landed', actualCents: cents, actualLandDate: date });

/** Back to a plain expected payday. */
export const undoLanded = (data: AppData, streamId: string, datedDate: ISODate): AppData =>
  patchPay(data, streamId, datedDate, null);

type ListKey = 'obligations' | 'goals' | 'transactions' | 'categories' | 'streams' | 'accounts';

export function upsert<K extends ListKey>(data: AppData, key: K, item: AppData[K][number]): AppData {
  const list = data[key] as { id: string }[];
  const exists = list.some((x) => x.id === item.id);
  return { ...data, [key]: exists ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item] };
}

export function remove(data: AppData, key: ListKey, id: string): AppData {
  const next = { ...data, [key]: (data[key] as { id: string }[]).filter((x) => x.id !== id) };
  if (key === 'obligations') next.occurrenceOverrides = data.occurrenceOverrides.filter((o) => o.obligationId !== id);
  if (key === 'streams') next.payOverrides = data.payOverrides.filter((o) => o.streamId !== id);
  // a match cannot outlive its row, its bill or its paycheck
  if (key === 'transactions') next.matches = data.matches.filter((m) => m.rowId !== id);
  if (key === 'obligations') next.matches = data.matches.filter((m) => !(m.target.type === 'bill' && m.target.obligationId === id));
  if (key === 'streams') next.matches = data.matches.filter((m) => !(m.target.type === 'pay' && m.target.streamId === id));
  return next;
}
