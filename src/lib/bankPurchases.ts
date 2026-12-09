// Card purchases read from the connected bank. Only purchases that belong to
// a spending tab are kept: one whose description holds a tab's match word and
// whose day is in that tab's time. Everything else the bank reports is ignored,
// so the list of entries does not fill up with rows nobody asked for.

import { remove, upsert } from './actions';
import type { BankPurchase, PurchaseFeed } from './bank';
import { applyRules } from './csv';
import { unmatch } from './match';
import { autoLog, tabForText, wordTabs, type AutoLogged } from './tabCharges';
import { BANK_BATCH, PENDING_BATCH, tabWeekOn } from './tabs';
import type { AppData, ISODate, Obligation, Transaction } from './types';

const isBankRow = (t: Transaction): boolean => t.batch === BANK_BATCH || t.batch === PENDING_BATCH;

/** The tab a purchase belongs to, or nothing when no tab counts it. */
export function tabForPurchase(data: AppData, tabs: Obligation[], purchase: BankPurchase, today: ISODate): Obligation | undefined {
  const ob = tabForText(tabs, purchase.description);
  // a week settled by hand (marked paid or skipped) is not a tab week: its purchases are already counted
  return ob && purchase.date <= today && tabWeekOn(data, ob.id, purchase.date, today) ? ob : undefined;
}

export interface Taken {
  data: AppData;
  /** Purchases that came in new. */
  added: number;
  /** Purchases whose day, amount or pending mark changed at the bank. */
  changed: number;
  /** Pending purchases the bank dropped. */
  removed: number;
  logged: AutoLogged[];
}

/**
 * Brings the bank's purchases into the entries and onto their tabs.
 * - A purchase comes in once: its id is the same on every phone.
 * - A purchase that was deleted here stays deleted.
 * - When the bank changes a purchase (a pending one posts, a tip is added),
 *   the entry follows and is placed on its week again.
 * - A pending purchase the bank no longer reports is taken out.
 */
export function takePurchases(data: AppData, feed: PurchaseFeed, today: ISODate): Taken {
  const tabs = wordTabs(data);
  const deleted = new Set(data.tombstones.filter((t) => t.collection === 'transactions').map((t) => t.id));
  const reported = new Set(feed.rows.map((p) => p.id));
  let next = data;
  let added = 0, changed = 0, removed = 0;

  for (const row of data.transactions) {
    if (row.batch === PENDING_BATCH && row.date >= feed.since && !reported.has(row.id)) {
      next = remove(next, 'transactions', row.id);
      removed += 1;
    }
  }

  for (const purchase of feed.rows) {
    const batch = purchase.pending ? PENDING_BATCH : BANK_BATCH;
    const had = next.transactions.find((t) => t.id === purchase.id);
    if (had) {
      if (!isBankRow(had)) continue;
      const moved = had.date !== purchase.date || had.amountCents !== -purchase.cents;
      if (!moved && had.batch === batch) continue;
      // the week or the amount changed: take it off its week so it is placed again
      if (moved) next = unmatch(next, had.id);
      next = upsert(next, 'transactions', { ...had, date: purchase.date, amountCents: -purchase.cents, description: purchase.description, batch });
      changed += 1;
      continue;
    }
    if (deleted.has(purchase.id)) continue;
    const ob = tabForPurchase(next, tabs, purchase, today);
    if (!ob) continue;
    const categoryId = ob.categoryId ?? (applyRules(data.categoryRules, purchase.description) || undefined);
    next = upsert(next, 'transactions', {
      id: purchase.id, date: purchase.date, amountCents: -purchase.cents, ...(categoryId ? { categoryId } : {}), note: '',
      description: purchase.description, source: 'import', accountNickname: purchase.account, dedupeKey: `bank:${purchase.id}`, batch,
    } as Transaction);
    added += 1;
  }

  const auto = autoLog(next, today);
  return { data: auto.data, added, changed, removed, logged: auto.logged };
}

/** Whether asking the bank for purchases is any use: a tab has to count them. */
export const wantsPurchases = (data: AppData): boolean => wordTabs(data).length > 0;
