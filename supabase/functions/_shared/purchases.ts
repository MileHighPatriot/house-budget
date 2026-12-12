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

/** What is already kept of a purchase. "deleted" means it was removed here and must stay removed. */
export interface StoredBankRow {
  id: string;
  date: string;
  amountCents: number;
  batch?: string | null;
  boughtAt?: string | null;
  deleted?: boolean;
}

export interface BankChange {
  id: string;
  date: string;
  amountCents: number;
  description: string;
  batch: string;
  boughtAt?: string;
  /** Its day or amount changed: it has to be placed on its week again. */
  moved: boolean;
}

export interface BankPlan { add: BankRecord[]; change: BankChange[]; remove: string[] }

/**
 * What to do with the bank's list of purchases, given what is kept.
 * - A purchase comes in once, and only when "categoryFor" answers for it. The
 *   server answers for purchases a spending tab counts; a phone answers for
 *   every charge and deposit.
 * - A purchase that was deleted stays deleted.
 * - When the bank changes one (a pending purchase posts, a tip is added), the entry follows.
 * - A pending purchase the bank no longer reports is taken out.
 */
export function planBankRows(
  feed: { since: string; rows: Purchase[] }, stored: StoredBankRow[], categoryFor: (p: Purchase) => { categoryId?: string | null } | undefined,
): BankPlan {
  const plan: BankPlan = { add: [], change: [], remove: [] };
  const reported = new Set(feed.rows.map((p) => p.id));
  const kept = new Map(stored.map((r) => [r.id, r]));
  for (const row of stored) {
    if (!row.deleted && row.batch === PENDING_BATCH && row.date >= feed.since && !reported.has(row.id)) plan.remove.push(row.id);
  }
  const seen = new Set<string>();
  for (const p of feed.rows) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const had = kept.get(p.id);
    if (had) {
      if (had.deleted || (had.batch !== BANK_BATCH && had.batch !== PENDING_BATCH)) continue;
      const rec = purchaseRecord(p);
      const moved = had.date !== rec.date || had.amountCents !== rec.amountCents;
      const timed = !!rec.boughtAt && rec.boughtAt !== instant(had.boughtAt);
      if (!moved && had.batch === rec.batch && !timed) continue;
      plan.change.push({
        id: rec.id, date: rec.date, amountCents: rec.amountCents, description: rec.description, batch: rec.batch,
        ...(rec.boughtAt ? { boughtAt: rec.boughtAt } : {}), moved,
      });
      continue;
    }
    const tab = categoryFor(p);
    if (tab) plan.add.push(purchaseRecord(p, tab.categoryId));
  }
  return plan;
}
