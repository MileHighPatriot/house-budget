// Card purchases read from the connected bank. Only purchases that belong to
// a spending tab are kept: one whose description holds a tab's match word and
// whose day is in a week of that tab. Everything else the bank reports is
// ignored, so the list of entries does not fill up with rows nobody asked for.
//
// The server does the same job when the bank link service tells it a bank has
// news. Both use planBankRows and purchaseRecord from the function's own
// logic file, so a purchase is the same entry whichever side saves it first.

import { remove, upsert } from './actions';
import type { BankPurchase, PurchaseFeed } from './bank';
import { applyRules } from './csv';
import { unmatch } from './match';
import { autoLog, tabForText, wordTabs, type AutoLogged } from './tabCharges';
import { tabWeekOn } from './tabs';
import type { AppData, ISODate, Obligation, Transaction } from './types';
import { planBankRows, type StoredBankRow } from '../../supabase/functions/house-budget-bank/logic';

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
  const stored: StoredBankRow[] = [
    ...data.transactions.map((t) => ({ id: t.id, date: t.date, amountCents: t.amountCents, batch: t.batch, boughtAt: t.boughtAt })),
    ...data.tombstones.filter((t) => t.collection === 'transactions').map((t) => ({ id: t.id, date: '', amountCents: 0, deleted: true })),
  ];
  const plan = planBankRows(feed, stored, (p) => {
    const ob = tabForPurchase(data, tabs, p, today);
    return ob && { categoryId: ob.categoryId ?? (applyRules(data.categoryRules, p.description) || undefined) };
  });
  let next = data;
  for (const id of plan.remove) next = remove(next, 'transactions', id);
  for (const { id, moved, ...patch } of plan.change) {
    const had = next.transactions.find((t) => t.id === id);
    if (!had) continue;
    // the week or the amount changed: take it off its week so it is placed again
    if (moved) next = unmatch(next, id);
    next = upsert(next, 'transactions', { ...had, ...patch });
  }
  for (const record of plan.add) next = upsert(next, 'transactions', record as Transaction);
  const auto = autoLog(next, today);
  return { data: auto.data, added: plan.add.length, changed: plan.change.length, removed: plan.remove.length, logged: auto.logged };
}

/** Whether asking the bank for purchases is any use: a tab has to count them. */
export const wantsPurchases = (data: AppData): boolean => wordTabs(data).length > 0;
