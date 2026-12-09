// Field-by-field comparison of two versions of a record, in plain words:
// money as dollars, dates as "Sun Nov 29", linked records by name.

import { fmtAsOf, isDate, weekday, parts } from './dates';
import { fmt } from './money';
import type { AppData } from './types';

export interface DiffRow {
  /** Dotted path of the field, such as "schedule.day". */
  key: string;
  label: string;
  mine: string;
  theirs: string;
  changed: boolean;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Sun Nov 29" */
export const fmtShortDate = (d: string): string => `${WEEKDAYS[weekday(d)]} ${MONTHS[parts(d).m - 1]} ${parts(d).day}`;

const SKIP = new Set(['id', 'updatedAt', 'updatedBy']);
const NAMES: Record<string, string> = {
  amountCents: 'Amount', balanceCents: 'Balance', balanceAsOf: 'Balance as of', plannedCents: 'Planned amount',
  actualCents: 'Actual amount', paidCents: 'Paid amount', targetCents: 'Target', savedCents: 'Saved so far',
  categoryId: 'Category', parentId: 'Inside', streamId: 'Paycheck', obligationId: 'Bill', rowId: 'Imported row',
  includeInForecast: 'In the forecast', amountStatus: 'Amount is', 'target.type': 'Matched to a',
  'target.obligationId': 'Matched bill', 'target.dueDate': 'Matched due date', 'target.streamId': 'Matched paycheck',
  'target.datedDate': 'Matched payday', keepManual: 'Keep the hand-entered amount', dedupeKey: 'Import key',
  tabFrom: 'Spending tab from', tabRollover: 'Leftover rolls over',
  planKind: 'How it is being paid', payDate: 'Paying on', planParts: 'Payments', planNote: 'Plan note',
};

function labelFor(path: string): string {
  if (NAMES[path]) return NAMES[path];
  const last = path.split('.').pop()!;
  if (NAMES[last] && !path.includes('.')) return NAMES[last];
  const words = path.replace(/\./g, ' ').replace(/Cents\b|Id\b/g, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function show(data: AppData, path: string, value: unknown): string {
  const key = path.split('.').pop()!;
  if (value === undefined || value === null || value === '') return 'not set';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return /Cents$/.test(key) ? fmt(value) : String(value);
  if (Array.isArray(value)) return value.length ? value.map((v) => show(data, path, v)).join(', ') : 'none';
  if (typeof value === 'string') {
    if (key === 'categoryId' || key === 'parentId') return data.categories.find((c) => c.id === value)?.name ?? 'a category that is gone';
    if (key === 'streamId') return data.streams.find((s) => s.id === value)?.label ?? 'a paycheck that is gone';
    if (key === 'obligationId') return data.obligations.find((o) => o.id === value)?.name ?? 'a bill that is gone';
    if (key === 'rowId') {
      const row = data.transactions.find((t) => t.id === value);
      return row ? `${row.description ?? row.note ?? 'row'} (${fmtShortDate(row.date)})` : 'a row that is gone';
    }
    if (isDate(value)) return fmtShortDate(value);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return fmtAsOf(value);
    return value;
  }
  return JSON.stringify(value);
}

/** Nested objects become dotted paths; arrays stay whole. */
function flatten(value: unknown, prefix = '', out = new Map<string, unknown>()): Map<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (!prefix && SKIP.has(k)) continue;
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (prefix) out.set(prefix, value);
  return out;
}

/**
 * Every field of the two versions, with the ones that differ marked. A
 * version that is null was deleted on that side.
 */
export function fieldDiff(data: AppData, mine: unknown, theirs: unknown): DiffRow[] {
  const a = flatten(mine ?? {});
  const b = flatten(theirs ?? {});
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  const rows = keys.map((key): DiffRow => {
    const left = mine === null ? 'deleted' : show(data, key, a.get(key));
    const right = theirs === null ? 'deleted' : show(data, key, b.get(key));
    return { key, label: labelFor(key), mine: left, theirs: right, changed: JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key)) || mine === null || theirs === null };
  });
  // changed fields first, then the rest in their stored order
  return [...rows.filter((r) => r.changed), ...rows.filter((r) => !r.changed)];
}

export const changedFields = (rows: DiffRow[]): string[] => rows.filter((r) => r.changed).map((r) => r.key);
