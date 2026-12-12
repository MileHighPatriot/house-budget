// Bank balances, reported by the bank itself.
//
// The app never talks to a bank or to the bank link service's data. It asks
// our own server function, which answers with nicknames and balances only.
// Sign-in to the bank happens on the bank link service's own screen: this
// app never sees a bank password, a token or an account number.

import { chargeSync, noteCharges } from './chargeSync';
import { supabase } from './remote/supabase';
import type { ISODate } from './types';

export const BANK_FUNCTION = 'house-budget-bank';

export interface BankAccount {
  id: string;
  /** The bank's name for the account, digits masked. */
  label: string;
  kind: string;
  /** Ticked: part of the app's balance. */
  counts: boolean;
  /** Its charges and deposits come in. On unless it was switched off (a reply that does not say counts as on); only a ticked account has the choice. */
  syncCharges?: boolean;
  cents: number | null;
  at: string | null;
}
export interface Bank {
  id: string;
  name: string;
  needsSignIn: boolean;
  accounts: BankAccount[];
}
export interface BankStatus {
  banks: Bank[];
  refreshedAt: string | null;
  lastError: string;
  /** This call changed the app's balance. */
  wrote?: boolean;
  /** Asked for with a refresh: recent charges and deposits from the ticked accounts. */
  purchases?: PurchaseFeed;
  /** Why the purchases could not be read, when they could not. */
  purchaseError?: string;
}

/** One charge or deposit as the server reports it. Its id is our own, never the bank link service's. */
export interface BankPurchase {
  id: string;
  date: ISODate;
  /** Money out as a plus, money in as a minus. */
  cents: number;
  description: string;
  pending: boolean;
  account: string;
  /** The moment it was bought, when the bank gives one. */
  at?: string;
}
/** Every purchase since a day. A purchase missing from it is gone at the bank. */
export interface PurchaseFeed { since: ISODate; rows: BankPurchase[] }

/** Whether an account's charges come in: on unless it was switched off. */
export const syncsCharges = (account: Pick<BankAccount, 'syncCharges'>): boolean => account.syncCharges !== false;

/** The balance the ticked accounts add up to, or null when nothing is ticked or a figure is missing. */
export function countedCents(status: BankStatus): number | null {
  const counted = status.banks.flatMap((b) => b.accounts).filter((a) => a.counts);
  if (!counted.length || counted.some((a) => a.cents === null)) return null;
  return counted.reduce((sum, a) => sum + (a.cents as number), 0);
}

/** One line about where the balance comes from. Empty when no bank is connected. */
export function bankLine(status: BankStatus | null): string {
  if (!status || !status.banks.length) return '';
  if (status.banks.some((b) => b.needsSignIn)) return 'A bank needs you to sign in again.';
  const counted = status.banks.flatMap((b) => b.accounts).filter((a) => a.counts).length;
  if (!counted) return 'Tick the accounts that make up your balance.';
  return `The balance comes from ${counted} bank ${counted === 1 ? 'account' : 'accounts'}.`;
}

export async function bankCall(action: string, body: Record<string, unknown> = {}): Promise<BankStatus & { linkToken?: string }> {
  if (!supabase) throw new Error('Sign in first.');
  const { data, error } = await supabase.functions.invoke(BANK_FUNCTION, { body: { action, ...body } });
  if (error) {
    // the function's own message, when it gave one
    const response = (error as { context?: Response }).context;
    const said = response && typeof response.json === 'function' ? await response.json().catch(() => null) : null;
    throw new Error(said?.error ?? error.message);
  }
  noteBankChecked(data);
  if (data?.purchases) noteCharges(true);
  else if (data?.purchaseError) noteCharges(false);
  return data;
}

// --- when the bank was last checked ---
// The server keeps this (bank_state.refreshed_at) and sends it with every
// answer. It is not a synced record, so it is held here for as long as the
// app is open, and nowhere else.

let checkedAt: string | null = null;
const watchers = new Set<() => void>();

/** The last time the server fetched from the bank, as far as this device has heard. A UTC instant, or null. */
export const bankCheckedAt = (): string | null => checkedAt;
export function watchBankChecked(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => { watchers.delete(onChange); };
}
/** Takes the time from a server answer. An older or missing time changes nothing. */
export function noteBankChecked(status: { refreshedAt?: string | null } | null | undefined): void {
  const at = status?.refreshedAt;
  if (!at || Number.isNaN(Date.parse(at)) || (checkedAt && Date.parse(at) <= Date.parse(checkedAt))) return;
  checkedAt = at;
  for (const tell of watchers) tell();
}
/** For tests. */
export const forgetBankChecked = (): void => { checkedAt = null; };

// --- auto refresh ---

const CLIENT_GAP_MS = 5 * 60 * 1000;
let lastAsked = 0;
let missing = false; // the server side is not set up: stop asking until the next launch

/**
 * Ask the server to fetch fresh balances and put them in the app's balance,
 * and for the recent charges and deposits of the ticked accounts.
 * Safe to call often: it is rate limited here and again on the server.
 * Never throws: a bank that cannot be reached just leaves the old balance
 * and the entries as they are.
 */
export async function refreshBalances(
  appAccountId: string, now = Date.now(),
): Promise<{ wrote: boolean; purchases?: PurchaseFeed }> {
  if (!supabase || missing || now - lastAsked < CLIENT_GAP_MS) return { wrote: false };
  lastAsked = now;
  try {
    const got = await bankCall('refresh', { appAccountId, purchases: true });
    return { wrote: got.wrote === true, ...(got.purchases ? { purchases: got.purchases } : {}) };
  } catch (err) {
    if (/not found|failed to send|404/i.test(String((err as Error).message))) missing = true;
    // a bank was read here before: say that this try did not work
    else if (chargeSync().at || chargeSync().failed) noteCharges(false);
    return { wrote: false };
  }
}

/** "Try again" on the charges line: the next ask is not held back by the gap between asks. */
export const RETRY_EVENT = 'house-budget-ask-bank';
export function retryCharges(): void {
  lastAsked = 0;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RETRY_EVENT));
}

// --- the bank link service's sign-in screen ---

const LINK_SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';

interface LinkHandler { open: () => void; destroy?: () => void }
interface LinkGlobal {
  create: (options: {
    token: string;
    onSuccess: (publicToken: string, meta: { institution?: { name?: string } | null }) => void;
    onExit: (error: { display_message?: string; error_message?: string } | null) => void;
  }) => LinkHandler;
}

function loadLink(): Promise<LinkGlobal> {
  const existing = (window as unknown as { Plaid?: LinkGlobal }).Plaid;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = LINK_SCRIPT;
    tag.onload = () => resolve((window as unknown as { Plaid: LinkGlobal }).Plaid);
    tag.onerror = () => reject(new Error('Could not load the bank sign-in screen. Check the connection and try again.'));
    document.head.appendChild(tag);
  });
}

/** Opens the sign-in screen. Resolves with what it handed back, or null when it was closed. */
export async function openBankSignIn(linkToken: string): Promise<{ publicToken: string; bankName: string } | null> {
  const link = await loadLink();
  return new Promise((resolve, reject) => {
    const handler = link.create({
      token: linkToken,
      onSuccess: (publicToken, meta) => resolve({ publicToken, bankName: meta.institution?.name ?? 'Bank' }),
      onExit: (error) => (error ? reject(new Error(error.display_message || error.error_message || 'The bank sign-in did not finish.')) : resolve(null)),
    });
    handler.open();
  });
}
