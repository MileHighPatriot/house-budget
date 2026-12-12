// What a phone and the server must agree on about charges and deposits read
// from the bank: how one is marked, what entry it becomes, and what to do with
// the bank's list given what is already kept. The app and the bank function both
// import this file, and it imports nothing, so neither pulls in the other's code.

/** What the app gets for one purchase. No id from the bank link service, no account number. */
export interface Purchase {
  /** Our own id for the purchase: the same on every phone, and the same once a pending purchase posts. */
  id: string;
  /** The day it was bought when the bank says, else the day it posted. */
  date: string;
  /** Money out as a plus, money in as a minus. Never zero. */
  cents: number;
  description: string;
  pending: boolean;
  /** The account's label, digits masked. */
  account: string;
  /** The moment it was bought, when the bank gives one. */
  at?: string;
}

/** A time from the bank as a UTC instant, or nothing when it is missing or is only a date (midnight). */
export function instant(value: string | null | undefined): string | undefined {
  const ms = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms) || ms % (24 * 60 * 60 * 1000) === 0) return undefined;
  return new Date(ms).toISOString();
}

/** How an entry read from the bank is marked: posted, or still pending. */
export const BANK_BATCH = 'Bank';
export const PENDING_BATCH = 'Bank, pending';

/** A purchase as the entry the app keeps. Both the app and the server make it here, so they cannot differ. */
export interface BankRecord {
  id: string;
  date: string;
  amountCents: number;
  categoryId?: string;
  note: string;
  description: string;
  source: 'import';
  accountNickname: string;
  dedupeKey: string;
  batch: string;
  boughtAt?: string;
}

export function purchaseRecord(p: Purchase, categoryId?: string | null): BankRecord {
  return {
    id: p.id, date: p.date, amountCents: -p.cents, ...(categoryId ? { categoryId } : {}), note: '',
    description: p.description, source: 'import', accountNickname: p.account, dedupeKey: `bank:${p.id}`,
    batch: p.pending ? PENDING_BATCH : BANK_BATCH, ...(p.at ? { boughtAt: p.at } : {}),
  };
}

// --- telling whether two descriptions are for the same place ---

// words every bank adds, which say nothing about where the money went
const NOISE = new Set([
  'pos', 'debit', 'credit', 'card', 'purchase', 'payment', 'pmt', 'ach', 'web', 'online', 'recurring', 'visa', 'check', 'checkcard',
  'the', 'and', 'inc', 'llc', 'com', 'www', 'pending', 'withdrawal', 'deposit', 'transfer', 'from',
]);

/** The words of a description that name the place: letters only, three or more, the bank's own filler left out. */
export const nameWords = (description: string): string[] =>
  [...new Set(description.toLowerCase().replace(/[^a-z]+/g, ' ').split(' ').filter((w) => w.length >= 3 && !NOISE.has(w)))];

/** Whether two descriptions are for the same place: they share at least half the words of the shorter one. */
export function similarText(a: string, b: string): boolean {
  const first = nameWords(a);
  const second = new Set(nameWords(b));
  if (!first.length || !second.size) return false;
  const shared = first.filter((w) => second.has(w)).length;
  return shared > 0 && shared * 2 >= Math.min(first.length, second.size);
}

/** Two rows for one charge are at most this many days apart. */
export const SAME_CHARGE_GAP_DAYS = 3;
const daysApart = (a: string, b: string): number =>
  Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / (24 * 60 * 60 * 1000)));

// --- entries typed in by hand ---

/** An entry typed in by hand has a key that starts with this. (Its source says "import", as every stored source must.) */
export const MANUAL_KEY = 'manual:';
export const isManualKey = (dedupeKey: string | null | undefined): boolean => String(dedupeKey ?? '').startsWith(MANUAL_KEY);

/** A hand-entered entry, as much of it as pairing needs. "text" is what was typed for the place. */
export interface ManualRow { id: string; date: string; amountCents: number; text: string }

/** A hand-entered entry that the bank has now reported: the entry stays, and takes the bank's day, text and marks. */
export interface BankAdopt {
  /** The hand-entered entry. Its id, category and match stay. */
  rowId: string;
  date: string;
  description: string;
  dedupeKey: string;
  batch: string;
  boughtAt?: string;
}

/** What is already kept of a purchase. "deleted" means it was removed here and must stay removed. */
export interface StoredBankRow {
  /** Our id for the purchase: the entry's own id, or for a hand-entered entry the bank later reported, the id in its key. */
  id: string;
  /** The entry's own id, when it is not the purchase's. */
  rowId?: string;
  date: string;
  amountCents: number;
  batch?: string | null;
  boughtAt?: string | null;
  deleted?: boolean;
  /** It is matched to a bill, a tab week or a paycheck. */
  matched?: boolean;
}

export interface BankChange {
  /** The entry's own id. */
  id: string;
  date: string;
  amountCents: number;
  description: string;
  batch: string;
  boughtAt?: string;
  /** Its day or amount changed: it has to be placed on its week again. */
  moved: boolean;
}

/**
 * "remove" holds entry ids. "merge" holds the ids of bank entries whose
 * purchase a hand-entered entry now holds (it is in "adopt"): they are taken out.
 */
export interface BankPlan { add: BankRecord[]; change: BankChange[]; remove: string[]; adopt: BankAdopt[]; merge: string[] }

/** The purchase a kept entry holds, going by its key: "bank:" and our id for the purchase. */
export const purchaseIdOf = (row: { id: string; dedupeKey?: string | null }): string =>
  String(row.dedupeKey ?? '').startsWith('bank:') ? String(row.dedupeKey).slice(5) : row.id;

/**
 * What to do with the bank's list of purchases, given what is kept.
 * - A purchase comes in once, and only when "categoryFor" answers for it. The
 *   server answers for purchases a spending tab counts; a phone answers for
 *   every charge and deposit.
 * - A purchase that was deleted stays deleted.
 * - When the bank changes one (a pending purchase posts, a tip is added), the entry follows.
 * - A pending purchase the bank no longer reports is taken out.
 * - A purchase that was typed in by hand first (same amount, same place, at
 *   most three days apart) is that entry: the entry is kept and takes the
 *   bank's day, text and marks. Hand-entered entries pair with purchases one
 *   to one, oldest first; an entry with no purchase stays as it is.
 * - The same goes for a purchase that was already kept as its own entry when
 *   it was typed in: the hand-entered entry takes it over and the bank's own
 *   entry is taken out. Only when the bank's entry is matched to nothing, so
 *   nothing that was set on it is lost; otherwise both stay.
 */
export function planBankRows(
  feed: { since: string; rows: Purchase[] }, stored: StoredBankRow[], categoryFor: (p: Purchase) => { categoryId?: string | null } | undefined,
  manual: ManualRow[] = [],
): BankPlan {
  const plan: BankPlan = { add: [], change: [], remove: [], adopt: [], merge: [] };
  const waiting = [...manual].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const adopted = new Set<string>();
  const reported = new Set(feed.rows.map((p) => p.id));
  // an entry that is still there wins over a deleted one for the same purchase
  const kept = new Map<string, StoredBankRow>();
  for (const r of stored) if (!kept.has(r.id) || kept.get(r.id)!.deleted) kept.set(r.id, r);
  const twinOf = (rec: BankRecord): ManualRow | undefined => waiting.find((m) =>
    !adopted.has(m.id) && m.amountCents === rec.amountCents && daysApart(m.date, rec.date) <= SAME_CHARGE_GAP_DAYS && similarText(m.text, rec.description));
  const adopt = (typed: ManualRow, rec: BankRecord): void => {
    adopted.add(typed.id);
    plan.adopt.push({
      rowId: typed.id, date: rec.date, description: rec.description, dedupeKey: rec.dedupeKey, batch: rec.batch,
      ...(rec.boughtAt ? { boughtAt: rec.boughtAt } : {}),
    });
  };
  for (const row of stored) {
    if (!row.deleted && row.batch === PENDING_BATCH && row.date >= feed.since && !reported.has(row.id)) plan.remove.push(row.rowId ?? row.id);
  }
  const seen = new Set<string>();
  for (const p of [...feed.rows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const had = kept.get(p.id);
    if (had) {
      if (had.deleted || (had.batch !== BANK_BATCH && had.batch !== PENDING_BATCH)) continue;
      const rec = purchaseRecord(p);
      // typed in after the bank's entry was already kept: the hand-entered entry takes the purchase over
      const late = !had.rowId && !had.matched ? twinOf(rec) : undefined;
      if (late) {
        adopt(late, rec);
        plan.merge.push(had.id);
        continue;
      }
      const moved = had.date !== rec.date || had.amountCents !== rec.amountCents;
      const timed = !!rec.boughtAt && rec.boughtAt !== instant(had.boughtAt);
      if (!moved && had.batch === rec.batch && !timed) continue;
      plan.change.push({
        id: had.rowId ?? rec.id, date: rec.date, amountCents: rec.amountCents, description: rec.description, batch: rec.batch,
        ...(rec.boughtAt ? { boughtAt: rec.boughtAt } : {}), moved,
      });
      continue;
    }
    const rec = purchaseRecord(p);
    const typed = twinOf(rec);
    if (typed) {
      adopt(typed, rec);
      continue;
    }
    const tab = categoryFor(p);
    if (tab) plan.add.push(purchaseRecord(p, tab.categoryId));
  }
  return plan;
}
