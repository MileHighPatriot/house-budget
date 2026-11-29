// Pure edits: each takes the data and returns a new copy. The store saves it.

import { namedUuid, randomUuid } from './uuid';
import type {
  AppData, ISODate, OccurrenceOverride, OccurrenceStatus, PayOverride,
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
  o.amountStatus === undefined && o.amountUnknown === undefined;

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
