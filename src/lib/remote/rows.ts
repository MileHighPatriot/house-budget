// How each record is written as a database row and read back. The app's
// field names are camelCase; the columns are snake_case. Cents stay whole
// numbers (bigint), calendar dates stay YYYY-MM-DD (date).

import { SEED_STAMP, type Stamped, type SyncTable } from '../types';
import { isUuid } from '../uuid';

export type Rec = Stamped & { id: string } & Record<string, unknown>;

/** A row as the database returns it. */
export interface Row {
  id: string;
  household_id: string;
  updated_at: string;
  updated_by: string | null;
  server_updated_at: string;
  deleted_at: string | null;
  [column: string]: unknown;
}

type Kind =
  | 'text' | 'int' | 'bool' | 'date' | 'uuid' | 'json' | 'list'
  /** Denver wall time, "YYYY-MM-DDTHH:mm". */
  | 'wall'
  /** A moment in time: kept as UTC to the millisecond. */
  | 'instant';
/** [field in the app, column, kind, value to store when the field is unset and the column is required] */
type Field = [string, string, Kind, unknown?];

interface TableSpec {
  name: string;
  fields: Field[];
  /** Fields that do not map one to one. */
  toExtra?: (rec: Rec) => Record<string, unknown>;
  fromExtra?: (row: Row) => Record<string, unknown>;
}

export const TABLES: Record<SyncTable, TableSpec> = {
  accounts: {
    name: 'accounts',
    fields: [['nickname', 'nickname', 'text'], ['balanceCents', 'balance_cents', 'int'], ['balanceAsOf', 'balance_as_of', 'wall'], ['note', 'note', 'text', '']],
  },
  streams: {
    name: 'streams',
    fields: [
      ['semi','semi','json'], ['owner', 'owner', 'text'], ['label', 'label', 'text'], ['cadence', 'cadence', 'text'], ['anchorDate', 'anchor_date', 'date'],
      ['landOffsetDays', 'land_offset_days', 'int', 0], ['plannedCents', 'planned_cents', 'int'], ['amountStatus', 'amount_status', 'text'],
      ['includeInForecast', 'include_in_forecast', 'bool'], ['startDate', 'start_date', 'date'], ['endDate', 'end_date', 'date'],
      ['archived', 'archived', 'bool'], ['role', 'role', 'text'], ['matchWords', 'match_words', 'list'], ['note', 'note', 'text', ''],
    ],
  },
  payOverrides: {
    name: 'pay_overrides',
    fields: [
      ['streamId', 'stream_id', 'uuid'], ['datedDate', 'dated_date', 'date'], ['status', 'status', 'text'], ['actualCents', 'actual_cents', 'int'],
      ['actualLandDate', 'actual_land_date', 'date'], ['note', 'note', 'text'], ['combined', 'combined', 'bool'], ['openWeek', 'open_week', 'bool'],
      ['splitTotalCents', 'split_total_cents', 'int'], ['combinedNote', 'combined_note', 'text'], ['suggestCheckCents', 'suggest_check_cents', 'int'],
      ['suggestTipsCents', 'suggest_tips_cents', 'int'], ['suggestNote', 'suggest_note', 'text'], ['splitHint', 'split_hint', 'text'],
    ],
  },
  obligations: {
    name: 'obligations',
    fields: [
      ['name', 'name', 'text'], ['kind', 'kind', 'text'], ['amountCents', 'amount_cents', 'int'], ['amountStatus', 'amount_status', 'text'],
      ['amountUnknown', 'amount_unknown', 'bool'], ['confirmNote', 'confirm_note', 'text'], ['amountChanges', 'amount_changes', 'json'],
      ['lateAfterDay', 'late_after_day', 'int'], ['lateFeeCents', 'late_fee_cents', 'int'], ['includeInForecast', 'include_in_forecast', 'bool'],
      ['review', 'review', 'text'], ['status', 'status', 'text'], ['startDate', 'start_date', 'date'], ['categoryId', 'category_id', 'uuid'],
      ['matchWords', 'match_words', 'list'], ['matchToleranceCents', 'match_tolerance_cents', 'int'], ['matchTolerancePct', 'match_tolerance_pct', 'int'],
      ['matchDaysBefore', 'match_days_before', 'int'], ['matchDaysAfter', 'match_days_after', 'int'], ['notes', 'notes', 'text', ''],
      ['tabFrom', 'tab_from', 'date'], ['tabRollover', 'tab_rollover', 'bool'],
    ],
    toExtra: (rec) => {
      const s = (rec.schedule ?? {}) as { type?: string; day?: number; days?: number[]; date?: string };
      return { schedule_type: s.type ?? 'monthly', schedule_day: s.day ?? null, schedule_days: s.days ?? null, schedule_date: s.date ?? null };
    },
    fromExtra: (row) => ({
      schedule:
        row.schedule_type === 'twice-monthly' ? { type: 'twice-monthly', days: row.schedule_days }
        : row.schedule_type === 'once' ? { type: 'once', date: row.schedule_date }
        : row.schedule_type === 'daily' ? { type: 'daily' }
        : row.schedule_type === 'weekly' || row.schedule_type === 'two-weeks' || row.schedule_type === 'two-months' ? { type: row.schedule_type, date: row.schedule_date }
        : { type: 'monthly', day: row.schedule_day },
    }),
  },
  occurrenceOverrides: {
    name: 'occurrence_overrides',
    fields: [
      ['obligationId', 'obligation_id', 'uuid'], ['dueDate', 'due_date', 'date'], ['status', 'status', 'text'], ['paidCents', 'paid_cents', 'int'],
      ['paidDate', 'paid_date', 'date'], ['amountCents', 'amount_cents', 'int'], ['amountStatus', 'amount_status', 'text'],
      ['amountUnknown', 'amount_unknown', 'bool'], ['confirmNote', 'confirm_note', 'text'],
      ['planKind', 'plan_kind', 'text'], ['payDate', 'pay_date', 'date'], ['planParts', 'plan_parts', 'json'], ['planNote', 'plan_note', 'text'],
    ],
    // the column is never empty: false unless the fee was accepted, and the app keeps the field only when true
    toExtra: (rec) => ({ fee_accepted: rec.feeAccepted === true }),
    fromExtra: (row) => (row.fee_accepted === true ? { feeAccepted: true } : {}),
  },
  goals: {
    name: 'goals',
    fields: [
      ['order', 'position', 'int'], ['tag', 'tag', 'text'], ['name', 'name', 'text'], ['targetCents', 'target_cents', 'int'], ['targetDate', 'target_date', 'date'],
      ['stretchDate', 'stretch_date', 'date'], ['altTargetCents', 'alt_target_cents', 'int'], ['altDate', 'alt_date', 'date'], ['altNote', 'alt_note', 'text'],
      ['savedCents', 'saved_cents', 'int', 0], ['fundedBy', 'funded_by', 'text'], ['amountStatus', 'amount_status', 'text'], ['confirmNote', 'confirm_note', 'text'],
      ['done', 'done', 'bool'], ['archived', 'archived', 'bool'], ['note', 'note', 'text', ''],
    ],
  },
  transactions: {
    name: 'transactions',
    fields: [
      ['date', 'entry_date', 'date'], ['amountCents', 'amount_cents', 'int'], ['categoryId', 'category_id', 'uuid'], ['note', 'note', 'text', ''],
      ['description', 'description', 'text'], ['source', 'source', 'text'], ['accountNickname', 'account_nickname', 'text'], ['dedupeKey', 'dedupe_key', 'text'],
      ['batch', 'batch', 'text'], ['noMatch', 'no_match', 'bool'], ['boughtAt', 'bought_at', 'instant'],
    ],
  },
  categories: {
    name: 'categories',
    fields: [
      ['name', 'name', 'text'], ['color', 'color', 'text'], ['parentId', 'parent_id', 'uuid'], ['plannedCents', 'planned_cents', 'int', 0],
      ['everyday', 'everyday', 'bool', false], ['order', 'position', 'int', 0], ['archived', 'archived', 'bool'], ['originalCents', 'original_cents', 'int'],
      ['kind', 'kind', 'text'],
    ],
  },
  categoryRules: {
    name: 'category_rules',
    fields: [['contains', 'contains', 'text'], ['categoryId', 'category_id', 'uuid'], ['order', 'position', 'int', 0]],
  },
  importMappings: {
    name: 'import_mappings',
    fields: [
      ['name', 'name', 'text'], ['bankNickname', 'bank_nickname', 'text'], ['columns', 'columns', 'json'], ['headers', 'headers', 'list', []],
      ['dateFormat', 'date_format', 'text'], ['lastUsed', 'last_used', 'date'], ['uses', 'uses', 'int', 0],
    ],
  },
  matches: {
    name: 'matches',
    fields: [['rowId', 'row_id', 'uuid'], ['keepManual', 'keep_manual', 'bool']],
    toExtra: (rec) => {
      const t = (rec.target ?? {}) as { type?: string; obligationId?: string; dueDate?: string; streamId?: string; datedDate?: string };
      return t.type === 'pay'
        ? { target_type: 'pay', target_id: t.streamId, target_date: t.datedDate }
        : { target_type: 'bill', target_id: t.obligationId, target_date: t.dueDate };
    },
    fromExtra: (row) => ({
      target: row.target_type === 'pay'
        ? { type: 'pay', streamId: row.target_id, datedDate: row.target_date }
        : { type: 'bill', obligationId: row.target_id, dueDate: row.target_date },
    }),
  },
  tips: {
    name: 'tips_log',
    fields: [
      ['workDate', 'work_date', 'date'], ['cents', 'cents', 'int'], ['note', 'note', 'text', ''], ['fromPaycheck', 'from_paycheck', 'bool'],
      ['payStreamId', 'pay_stream_id', 'uuid'], ['payDate', 'pay_date', 'date'], ['tabId', 'tab_id', 'uuid'],
    ],
  },
  tipReleases: {
    name: 'tip_releases',
    fields: [['tabId', 'tab_id', 'uuid'], ['date', 'release_date', 'date'], ['cents', 'cents', 'int'], ['note', 'note', 'text', '']],
  },
  snapshot: {
    name: 'snapshots',
    fields: [
      ['label', 'label', 'text', ''], ['source', 'source', 'text'], ['incomeCents', 'income_cents', 'int', 0], ['incomeByOwner', 'income_by_owner', 'json', []],
      ['outgoCents', 'outgo_cents', 'int', 0], ['categories', 'categories', 'json', []], ['netCents', 'net_cents', 'int', 0],
      ['altNetCents', 'alt_net_cents', 'int', 0], ['altNote', 'alt_note', 'text', ''],
    ],
  },
  settings: {
    name: 'settings',
    fields: [
      ['health','health','json'],
      ['horizonDays', 'horizon_days', 'int'], ['cushionCents', 'cushion_cents', 'int', 0], ['includeEveryday', 'include_everyday', 'bool', false],
      ['everydayDailyCents', 'everyday_daily_cents', 'int', 0], ['everydayStatus', 'everyday_status', 'text'], ['tipsTabId', 'tips_tab_id', 'uuid'],
    ],
  },
  devices: { name: 'devices', fields: [['name', 'name', 'text', '']] },
};

/** Database times come back with microseconds and an offset; the app keeps UTC to the millisecond. */
export const toInstant = (value: string): string => new Date(value).toISOString();

export function toRow(table: SyncTable, rec: Rec, householdId: string): Record<string, unknown> {
  const spec = TABLES[table];
  const row: Record<string, unknown> = {
    id: rec.id,
    household_id: householdId,
    updated_at: rec.updatedAt ?? SEED_STAMP,
    updated_by: isUuid(rec.updatedBy) ? rec.updatedBy : null,
    deleted_at: null,
  };
  for (const [key, column, , fallback] of spec.fields) {
    const value = rec[key];
    row[column] = value === undefined || value === null ? (fallback ?? null) : value;
  }
  return { ...row, ...spec.toExtra?.(rec) };
}

export interface FromRow {
  /** Null when the row is a delete. */
  record: Rec | null;
  /** When it was edited (or deleted), by the editing device's clock. */
  at: string;
  by: string;
  serverAt: string;
}

export function fromRow(table: SyncTable, row: Row): FromRow {
  const at = toInstant(row.updated_at);
  const by = row.updated_by ?? '';
  if (row.deleted_at) return { record: null, at, by, serverAt: row.server_updated_at };
  const spec = TABLES[table];
  const rec: Rec = { id: row.id };
  for (const [key, column, kind] of spec.fields) {
    const value = row[column];
    if (value === null || value === undefined) continue;
    rec[key] =
      kind === 'wall' ? String(value).slice(0, 16)
      : kind === 'int' ? Number(value)
      : kind === 'instant' ? toInstant(String(value))
      : value;
  }
  Object.assign(rec, spec.fromExtra?.(row));
  rec.updatedAt = at;
  if (by) rec.updatedBy = by;
  return { record: rec, at, by, serverAt: row.server_updated_at };
}

/** What the engine needs from the database. One household at a time. */
export interface Remote {
  /** Rows changed after "since" (all rows when it is not given), oldest change first. Includes deleted rows. */
  changedSince(table: SyncTable, since?: string): Promise<Row[]>;
  byIds(table: SyncTable, ids: string[]): Promise<Row[]>;
  /** Writes rows by id. Returns the rows that were written: a row older than the stored one is left out. */
  upsert(table: SyncTable, rows: Record<string, unknown>[]): Promise<Row[]>;
  /** Marks rows deleted. Returns the rows that were changed. */
  markDeleted(table: SyncTable, items: { id: string; at: string; by: string }[]): Promise<Row[]>;
}
