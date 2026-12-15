// Data model. Money is integer cents. Dates are plain local calendar dates
// (YYYY-MM-DD, America/Denver). Accounts are known by nickname only: there is
// deliberately no field anywhere for a bank, card, loan or ticket identifier.

import { namedUuid } from './uuid';

export type ISODate = string; // YYYY-MM-DD
export type LocalDateTime = string; // YYYY-MM-DDTHH:mm, America/Denver wall time
/** Whose pay it is: a first name, as typed. */
export type Owner = string;
export type FundedBy = Owner | 'both';

/** confirmed = I checked it. estimate = a planning guess. confirm = needs checking. */
export type AmountStatus = 'confirmed' | 'estimate' | 'confirm';

/**
 * Every record carries when it last changed (a UTC instant) and on which
 * device, so two phones can merge their data by file.
 */
export interface Stamped {
  updatedAt?: string;
  updatedBy?: string;
}

export interface Account extends Stamped {
  id: string;
  nickname: string;
  balanceCents: number;
  balanceAsOf: LocalDateTime;
  note: string;
}

export interface IncomeStream extends Stamped {
  semi?: {from:string;days:[number,number];shift:number;holidays:string[];tips:number}
  id: string;
  owner: Owner;
  label: string;
  cadence: 'weekly' | 'biweekly';
  /** A dated payday (a Friday). Other paydays are this plus multiples of the cadence. */
  anchorDate: ISODate;
  /** Money lands this many days before the dated payday. */
  landOffsetDays: number;
  plannedCents: number;
  amountStatus: 'confirmed' | 'estimate';
  includeInForecast: boolean;
  /** Paydays are generated when their expected land date is on or after this. */
  startDate: ISODate;
  /** No paydays are generated after this date (set when a stream is archived). */
  endDate?: ISODate;
  /** Kept for its history and charts, but no longer active. */
  archived?: boolean;
  /** Weekly pay that comes as a check stream and a tips stream, which can share a combined week. */
  role?: 'lounge-check' | 'lounge-tips';
  /** Words that mark an imported deposit as this paycheck. */
  matchWords?: string[];
  note: string;
}

export type PayStatus = 'expected' | 'landed' | 'skipped';

/** Stored only when a payday differs from the generated default. */
export interface PayOverride extends Stamped {
  id: string;
  streamId: string;
  datedDate: ISODate;
  status: PayStatus;
  actualCents?: number;
  actualLandDate?: ISODate;
  note?: string;
  /** On the check stream: this actual is check and tips together, split unknown. */
  combined?: boolean;
  /** The pay week is not over yet, so the amount is "so far". */
  openWeek?: boolean;
  /** Set on both halves after a split: the week total they must add up to. */
  splitTotalCents?: number;
  /** The combined week's note, kept so undo can restore it. */
  combinedNote?: string;
  /** A suggested check / tips split for a combined week. A suggestion only: nothing is split until it is chosen. */
  suggestCheckCents?: number;
  suggestTipsCents?: number;
  suggestNote?: string;
  /** What is known so far about a week that has no full suggestion. */
  splitHint?: string;
}

export type Schedule =
  | { type: 'monthly'; day: number }
  | { type: 'twice-monthly'; days: [number, number] }
  | { type: 'once'; date: ISODate }
  | { type: 'daily' }
  /** Every 7 or 14 days, counted from `date`; every other month on `date`'s day of the month. */
  | { type: 'weekly' | 'two-weeks' | 'two-months'; date: ISODate };

/** 'expense' is spending that repeats (food each week): it is planned like a bill, but one that goes by unticked is taken as spent. */
export type ObligationKind = 'bill' | 'card' | 'loan' | 'subscription' | 'one-time' | 'expense';

export interface AmountChange {
  from: ISODate;
  amountCents: number;
  amountStatus: AmountStatus;
  confirmNote?: string;
}

export interface Obligation extends Stamped {
  id: string;
  name: string;
  kind: ObligationKind;
  amountCents: number;
  amountStatus: AmountStatus;
  /** True when the amount is not known yet (shows "enter amount"). */
  amountUnknown?: boolean;
  /** What still needs confirming (date, cadence, whether it is owed). Shows the confirm badge. */
  confirmNote?: string;
  schedule: Schedule;
  amountChanges?: AmountChange[];
  lateAfterDay?: number;
  lateFeeCents?: number;
  includeInForecast: boolean;
  /** pending = sits in the "to confirm" list while it is left out of the forecast. */
  review: 'pending' | 'done';
  status: 'active' | 'cancelled';
  /** Due dates are generated on or after this date. */
  startDate: ISODate;
  categoryId?: string;
  /** Words that mark an imported row as this bill (a word from the bank's description). */
  matchWords?: string[];
  /** Matching overrides. Defaults: the larger of $1.00 or 2%; 7 days before to 10 days after the due date. */
  matchToleranceCents?: number;
  matchTolerancePct?: number;
  matchDaysBefore?: number;
  matchDaysAfter?: number;
  /**
   * Spent a little at a time: from the week holding this date on, each week is
   * a running tab that charges are logged against. Weekly bills only. Missing = off.
   */
  tabFrom?: ISODate;
  /** Running tab: what is left at week end is added to next week, and going over is taken off it. Stored only when true. */
  tabRollover?: boolean;
  notes: string;
}

export type OccurrenceStatus = 'unpaid' | 'paid' | 'paid-elsewhere' | 'skipped' | 'open';

/** One payment of a payment plan. */
export interface PlanPart {
  date: ISODate;
  amountCents: number;
  /** Marked paid by hand. */
  paid?: boolean;
}

/**
 * How one due date will be paid when it is not simply "on the due date":
 * moved = paying on a different day; put-off = deliberately paying late;
 * plan = split into several payments.
 */
export type PlanKind = 'moved' | 'put-off' | 'plan';

/** Stored only when a due date differs from the generated default. */
export interface OccurrenceOverride extends Stamped {
  id: string;
  obligationId: string;
  dueDate: ISODate;
  status: OccurrenceStatus;
  paidCents?: number;
  paidDate?: ISODate;
  /** Amount for this one due date, when it differs from the bill's amount. */
  amountCents?: number;
  amountStatus?: AmountStatus;
  amountUnknown?: boolean;
  confirmNote?: string;
  /** Set when this due date is being paid some other way than on the day. The due date itself never moves. */
  planKind?: PlanKind;
  /** moved and put-off: the day it will be paid. */
  payDate?: ISODate;
  /** plan: the payments, in date order. They add up to the amount for this due date. */
  planParts?: PlanPart[];
  planNote?: string;
  /**
   * The late fee for this one due date is accepted and already in the amount:
   * no late warning for it. Stored only when true; missing means false.
   */
  feeAccepted?: boolean;
}

export interface Goal extends Stamped {
  id: string;
  order: number;
  tag: string; // "1", "2", "3a", "3b"
  name: string;
  targetCents: number;
  targetDate: ISODate;
  stretchDate?: ISODate;
  altTargetCents?: number;
  altDate?: ISODate;
  altNote?: string;
  savedCents: number;
  fundedBy: FundedBy;
  amountStatus: AmountStatus;
  confirmNote?: string;
  /** Marked done by hand. */
  done?: boolean;
  archived?: boolean;
  note: string;
}

/** Quick-add entry. Negative = spending, positive = extra income. */
export interface Transaction extends Stamped {
  id: string;
  date: ISODate;
  amountCents: number;
  categoryId?: string;
  note: string;
  /** Imported rows only: the bank's description, with every run of 4+ digits masked. */
  description?: string;
  /** Set on rows that came from a bank CSV. */
  source?: 'import';
  /** Which account (by nickname) an imported row belongs to. */
  accountNickname?: string;
  /** Imported rows only: nickname + date + amount + description + ordinal, so a row imports once. */
  dedupeKey?: string;
  /** Imported rows only: which import it came in with ("2026-12-10 09:00, Checking"). */
  batch?: string;
  /** Bank purchases only, when the bank gives it: the moment it was bought (a UTC instant). */
  boughtAt?: string;
  /** I looked: this row is not a bill or paycheck the app tracks. */
  noMatch?: boolean;
}

/** What an imported row was matched to: one due date of a bill, or one payday. */
export type MatchTarget =
  | { type: 'bill'; obligationId: string; dueDate: ISODate }
  | { type: 'pay'; streamId: string; datedDate: ISODate };

/**
 * A confirmed link between one imported row and one bill due date or payday.
 * The pair then counts once. The bill's or payday's own stored status is not
 * touched, so removing the match restores it exactly.
 */
export interface Match extends Stamped {
  /** "m." plus the row id: a row has at most one match. */
  id: string;
  rowId: string;
  target: MatchTarget;
  /** The payday already had a hand-entered actual and I chose to keep it; the row then does not count. */
  keepManual?: boolean;
}

/** "Description contains X, then category Y". The first matching rule wins. */
export interface CategoryRule extends Stamped {
  id: string;
  contains: string;
  categoryId: string;
  order: number;
}

/** Which CSV column holds what, remembered per bank nickname. Columns are header names. */
export interface ColumnMap {
  date: string;
  description: string;
  amount?: string;
  debit?: string;
  credit?: string;
  status?: string;
  /** For banks that export spending as positive amounts. */
  flipSign?: boolean;
}
/** A saved CSV layout: header names and which is which. Never any data rows. */
export interface ImportMapping extends Stamped {
  id: string;
  name: string;
  bankNickname: string;
  columns: ColumnMap;
  /** The mappable header names of the file it was made from (identifier columns are never kept). */
  headers: string[];
  /** The date style last seen in that file, for display. */
  dateFormat?: string;
  lastUsed?: ISODate;
  uses: number;
}

export interface Category extends Stamped {
  id: string;
  name: string;
  color: string;
  parentId?: string;
  /** Typical monthly amount. */
  plannedCents: number;
  /** Counts toward the everyday (variable) spending total. */
  everyday: boolean;
  /** Position among its siblings. */
  order: number;
  /** Hidden from pickers; history keeps it. */
  archived?: boolean;
  /** The value this started with. Differs from plannedCents once edited. */
  originalCents?: number;
  /** Built-in: uncategorized imports, and transfers (left out of spending). */
  kind?: 'uncategorized' | 'transfer';
}

export interface Snapshot extends Stamped {
  label: string;
  /** Short name of where the starting figures came from, for "was $X (source)". */
  source?: string;
  incomeCents: number;
  incomeByOwner: { owner: Owner; cents: number }[];
  outgoCents: number;
  categories: { categoryId: string; cents: number }[];
  netCents: number;
  altNetCents: number;
  altNote: string;
}

/** The forecast settings are shared by the household. The reminder is this device's own. */
export interface Settings extends Stamped {
  health?: import("./health").Plan;
  horizonDays: number;
  cushionCents: number;
  includeEveryday: boolean;
  everydayDailyCents: number;
  everydayStatus: 'confirmed' | 'estimate';
  /** The spending tab that logged tips go into (a bill's id). Unset: tips are a log only. */
  tipsTabId?: string;
  /** Backup reminder: after this many days or this many changes, whichever comes first. */
  reminder: { on: boolean; days: number; changes: number };
}

/**
 * Tips from one shift. Never income in the forecast, the month totals or the
 * average month. With a tab set, the entry adds to that spending tab's
 * allowance once the money has arrived (see tabs.ts): money set aside, not
 * money coming in.
 */
export interface TipEntry extends Stamped {
  id: string;
  workDate: ISODate;
  cents: number;
  note: string;
  /** These tips came on a paycheck, not as cash. */
  fromPaycheck?: boolean;
  /** The paycheck they came on: an income stream and one of its dated paydays. */
  payStreamId?: string;
  payDate?: ISODate;
  /** The spending tab they go into (a bill's id). Unset: log only. */
  tabId?: string;
}

/** Tip money taken back out of a spending tab, to use on anything. Deleting the record undoes it. */
export interface TipRelease extends Stamped {
  id: string;
  /** The spending tab it is released from (a bill's id). */
  tabId: string;
  date: ISODate;
  cents: number;
  note: string;
}

/** The lists of records that sync between devices. */
export const COLLECTIONS = [
  'accounts', 'streams', 'payOverrides', 'obligations', 'occurrenceOverrides', 'goals',
  'transactions', 'categories', 'categoryRules', 'importMappings', 'matches', 'tips', 'tipReleases',
] as const;
export type Collection = (typeof COLLECTIONS)[number];

/** A delete, remembered for 90 days so it reaches the other device. */
export interface Tombstone {
  collection: Collection;
  id: string;
  deletedAt: string;
  deletedBy: string;
}

/** This device. Never merged or replaced by another device's file. */
export interface Device {
  id: string;
  name: string;
  /** When the name last changed. */
  updatedAt?: string;
}

/** Every table that syncs with the database: the record lists, plus three one-of-a-kind rows. */
export const SYNC_TABLES = [...COLLECTIONS, 'snapshot', 'settings', 'devices'] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

/** One record as the other side has it, held until I choose. Null record = deleted there. */
export interface HeldConflict {
  theirs: (Stamped & { id: string }) | null;
  at: string;
  by: string;
  serverAt: string;
}

/** An edit made on this device that the database does not have yet. */
export interface OutboxEntry {
  table: SyncTable;
  id: string;
  /** The record as it was when this device last agreed with the database. Null = it did not exist. */
  base: (Stamped & { id: string }) | null;
  /** Set when the database copy changed the same fields: waits for my choice. */
  conflict?: HeldConflict;
}

/** Where this device stands with the database. Never part of a backup file. */
export interface RemoteState {
  /** The household this device's data belongs to, once signed in. */
  householdId?: string;
  /** Per table: the newest database change this device has seen. */
  cursors: Partial<Record<SyncTable, string>>;
  /** Per "table/id": the database version this device last saw. */
  versions: Record<string, string>;
  /** Edits waiting to be sent, oldest first. */
  outbox: OutboxEntry[];
  /** Names of the household's devices, by id. */
  devices: Record<string, string>;
  /** Which columns this device's cached rows were read with (see ROW_LEVEL). */
  level?: number;
}

export interface SyncState {
  /** Other devices we have received a backup from, by device id. */
  peers: Record<string, { name: string; at: string; fileAt: string }>;
  /** When this device last sent or exported a backup (or was set up). */
  lastBackupAt: string;
  /** Records changed on this device since then. */
  changesSinceBackup: number;
  /** "Later" was tapped: no reminder until this instant. */
  snoozeUntil?: string;
}

export interface AppData {
  schemaVersion: number;
  accounts: Account[];
  streams: IncomeStream[];
  payOverrides: PayOverride[];
  obligations: Obligation[];
  occurrenceOverrides: OccurrenceOverride[];
  goals: Goal[];
  transactions: Transaction[];
  categories: Category[];
  categoryRules: CategoryRule[];
  importMappings: ImportMapping[];
  matches: Match[];
  tips: TipEntry[];
  tipReleases: TipRelease[];
  snapshot: Snapshot;
  settings: Settings;
  tombstones: Tombstone[];
  device: Device;
  sync: SyncState;
  remote: RemoteState;
}

export const SCHEMA_VERSION = 10;

/** Seed records carry this stamp on every device, so untouched seeds never conflict. */
export const SEED_STAMP = '2026-11-29T05:47:00.000Z';
export const SEED_DEVICE = namedUuid('seed');

/** Fixed ids for the two built-in categories, the same on every device. */
export const UNCATEGORIZED_ID = namedUuid('catuncategorized');
export const TRANSFER_ID = namedUuid('cattransfer');
