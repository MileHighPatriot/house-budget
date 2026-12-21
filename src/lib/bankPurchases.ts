// The app imports bank entries after checking for overlap with files and
// hand-entered transactions. Only an explicit user action can link a bill.

import { remove, upsert } from './actions';
import type { PurchaseFeed } from './bank';
import { categorizer } from './categorize';
import { findOverlap } from './overlap';
import type { AppData, ISODate, Transaction } from './types';
import { BANK_BATCH, isManualKey, PENDING_BATCH, planBankRows, purchaseIdOf, type StoredBankRow } from '../../supabase/functions/_shared/purchases';

export interface Taken {
  data: AppData;
  /** Purchases that came in new. */
  added: number;
  /** Purchases whose day, amount or pending mark changed at the bank. */
  changed: number;
  /** Pending purchases the bank dropped. */
  removed: number;
  /** Entries typed in by hand that the bank has now reported: each stays one entry, with the bank's day and text. */
  replaced: number;
  /** Of those, the ones whose charge was already kept as its own entry: that entry was taken out. */
  merged: number;
  /** Charges left out because a row from a bank file already holds them. */
  linked: number;
  /** Charges that came in although a file row looks close: same amount and days, a different description. */
  unsure: number;
}

/** Whether an entry was read from the connected bank (and not typed in or imported from a file). */
export const isBankRow = (t: Pick<Transaction, 'batch'>): boolean => t.batch === BANK_BATCH || t.batch === PENDING_BATCH;

/**
 * The entries the bank connection brought in for one account: its key or its
 * batch says so. Never a row from a bank file or a paste, and never one typed
 * in by hand that the bank has not reported.
 */
export const syncedRowsOf = (data: AppData, nickname: string): Transaction[] =>
  data.transactions.filter((t) =>
    t.accountNickname === nickname && !isManualKey(t.dedupeKey) && (isBankRow(t) || String(t.dedupeKey ?? '').startsWith('bank:')));

/** Takes those entries out. They are remembered as deleted, so a later pull does not bring them back. */
export function removeSynced(data: AppData, nickname: string): { data: AppData; removed: number } {
  const rows = syncedRowsOf(data, nickname);
  return { data: rows.reduce((d, t) => remove(d, 'transactions', t.id), data), removed: rows.length };
}

/** Whether an entry was typed in by hand. Its key says so; a stored source is always "import", so the source cannot. */
export const isHandEntered = (t: Pick<Transaction, 'source' | 'dedupeKey'>): boolean => t.source !== 'import' || isManualKey(t.dedupeKey);

/** Hand-entered entries the bank has not reported yet. */
export const waitingManual = (data: AppData): Transaction[] => data.transactions.filter((t) => isManualKey(t.dedupeKey));

/**
 * Brings the bank's charges and deposits into the entries.
 * - Each comes in once: its id is the same on every phone.
 * - One that was typed in by hand first replaces that entry in place: same id, category and match.
 * - One that a bank file already brought in is not added again.
 * - One that was deleted here stays deleted.
 * - When the bank changes a purchase (a pending one posts, a tip is added),
 *   the entry follows, keeping its category.
 * - A pending purchase the bank no longer reports is taken out.
 */
export function takePurchases(data: AppData, feed: PurchaseFeed, _today?: ISODate): Taken {
  const matchedRows = new Set(data.matches.map((m) => m.rowId));
  const stored: StoredBankRow[] = [
    ...data.transactions.map((t) => {
      const id = purchaseIdOf(t);
      return {
        id, ...(id !== t.id ? { rowId: t.id } : {}), date: t.date, amountCents: t.amountCents, batch: t.batch, boughtAt: t.boughtAt,
        matched: matchedRows.has(t.id), account: t.accountNickname, text: t.description,
      };
    }),
    ...data.tombstones.filter((t) => t.collection === 'transactions').map((t) => ({ id: t.id, date: '', amountCents: 0, deleted: true })),
  ];
  // a charge a bank file already brought in is that row: it is not added a second time
  const known = new Set(stored.map((r) => r.id));
  const overlap = findOverlap(
    feed.rows.filter((p) => !known.has(p.id)).map((p) => ({ id: p.id, date: p.date, amountCents: -p.cents, description: p.description })),
    data.transactions.filter((t) => t.source === 'import' && !isBankRow(t) && !isManualKey(t.dedupeKey)).map((t) => ({ id: t.id, date: t.date, amountCents: t.amountCents, description: t.description ?? '' })),
  );
  // Category rules and history are independent of bill matching.
  const pick = categorizer(data);
  const plan = planBankRows(feed, stored, (p) => {
    if (overlap.pairs.has(p.id)) return undefined;
    return { categoryId: pick(p.description, -p.cents).categoryId };
  }, waitingManual(data).map((t) => ({ id: t.id, date: t.date, amountCents: t.amountCents, text: t.description || t.note })));
  const unsure = plan.add.filter((r) => overlap.unsure.includes(r.id)).length;
  // no descriptions or amounts here: only that it happened
  if (unsure) console.info(`Bank: ${unsure} new ${unsure === 1 ? 'row looks' : 'rows look'} close to a row from a bank file, and came in as its own row.`);
  let next = data;
  for (const id of [...plan.remove, ...plan.merge]) next = remove(next, 'transactions', id);
  for (const { id, ...patch } of plan.change) {
    const had = next.transactions.find((t) => t.id === id);
    if (!had) continue;
    next = upsert(next, 'transactions', { ...had, ...patch });
  }
  for (const { rowId, ...bank } of plan.adopt) {
    const had = next.transactions.find((t) => t.id === rowId);
    // the entry that was typed in stays, with its id, category and match, and now says what the bank says
    if (had) next = upsert(next, 'transactions', { ...had, ...bank });
  }
  for (const record of plan.add) next = upsert(next, 'transactions', record as Transaction);
  return {
    data: next, added: plan.add.length, changed: plan.change.length, removed: plan.remove.length, replaced: plan.adopt.length,
    merged: plan.merge.length, linked: overlap.pairs.size, unsure,
  };
}
