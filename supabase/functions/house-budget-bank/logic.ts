// The parts of the bank function that are plain sums and text, with no network
// or database in them, so the app's tests can run them.

/** Balances are fetched at most this often per household. */
export const REFRESH_GAP_MS = 10 * 60 * 1000;

/** What the bank link service reports for one account. */
export interface ReportedAccount {
  type?: string | null;
  subtype?: string | null;
  name?: string | null;
  balances?: { available?: number | null; current?: number | null } | null;
}

/** Bank names for an account often end in part of its number. No digit is ever kept. */
export const maskDigits = (text: unknown): string => String(text ?? '').replace(/\d/g, '•').trim();

/** Dollars as the bank reports them, to whole cents. */
export function toCents(dollars: number | null | undefined): number | null {
  if (typeof dollars !== 'number' || !Number.isFinite(dollars)) return null;
  return Math.round(dollars * 100);
}

/**
 * The money this account adds to "what we have".
 * Cash accounts: what is available to spend (holds already taken off), or the
 * current balance when the bank gives no available figure.
 * Credit and loans: what is owed, as a minus.
 */
export function balanceCents(account: ReportedAccount): number | null {
  const available = toCents(account.balances?.available);
  const current = toCents(account.balances?.current);
  if (account.type === 'credit' || account.type === 'loan') return current === null ? null : -current;
  return available ?? current;
}

/** The total of the accounts ticked to count. Null when none is ticked or one has no figure. */
export function totalCents(accounts: { counts: boolean; cents: number | null }[]): number | null {
  const counted = accounts.filter((a) => a.counts);
  if (!counted.length || counted.some((a) => a.cents === null)) return null;
  return counted.reduce((sum, a) => sum + (a.cents as number), 0);
}

/** Denver wall time, "YYYY-MM-DDTHH:mm": how the app stores "balance as of". */
export function denverWall(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** Fetch again only when the last fetch is old enough (or was never done). */
export function dueForRefresh(lastIso: string | null | undefined, now: Date, force = false): boolean {
  if (force || !lastIso) return true;
  return now.getTime() - Date.parse(lastIso) >= REFRESH_GAP_MS;
}

/**
 * Write the app's balance only when it says something new: a different amount,
 * or the same amount on a later day. Saves a sync round on every phone otherwise.
 */
export function shouldWrite(storedCents: number, storedAsOf: string, cents: number, nowWall: string): boolean {
  return storedCents !== cents || String(storedAsOf).slice(0, 10) !== nowWall.slice(0, 10);
}

// --- card purchases ---

/** How far back purchases are read. */
export const PURCHASE_DAYS = 14;

/** What the bank link service reports for one transaction. Only these fields are read. */
export interface ReportedPurchase {
  transaction_id?: string | null;
  pending_transaction_id?: string | null;
  account_id?: string | null;
  amount?: number | null;
  date?: string | null;
  authorized_date?: string | null;
  name?: string | null;
  merchant_name?: string | null;
  pending?: boolean | null;
}

/** What the app gets for one purchase. No id from the bank link service, no account number. */
export interface Purchase {
  /** Our own id for the purchase: the same on every phone, and the same once a pending purchase posts. */
  id: string;
  /** The day it was bought when the bank says, else the day it posted. */
  date: string;
  /** Money out, as a plus. */
  cents: number;
  description: string;
  pending: boolean;
  /** The account's label, digits masked. */
  account: string;
}

/** A description as the app stores it: any run of four or more digits is masked. */
export const maskLongDigits = (text: unknown): string =>
  String(text ?? '').replace(/[xX*#•.\-]*\d{4,}/g, '####').replace(/\s+/g, ' ').trim();

/**
 * Our id for a purchase: a one-way hash of the household and the service's
 * own id, shaped like a record id. The service's id never leaves the server.
 */
export async function purchaseId(householdId: string, linkId: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${householdId}:${linkId}`)));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** One reported transaction as a purchase, or null when it is not money out or has no usable day. */
export async function toPurchase(householdId: string, tx: ReportedPurchase, account: string): Promise<Purchase | null> {
  const cents = toCents(tx.amount);
  const date = tx.authorized_date || tx.date || '';
  // the service reports money out as a plus
  if (cents === null || cents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !tx.transaction_id) return null;
  const name = maskLongDigits(tx.name);
  const merchant = maskLongDigits(tx.merchant_name);
  const description = merchant && !name.toLowerCase().includes(merchant.toLowerCase()) ? `${name} ${merchant}`.trim() : name;
  return {
    // a posted purchase keeps the id it had while pending
    id: await purchaseId(householdId, tx.pending_transaction_id || tx.transaction_id),
    date, cents, description, pending: tx.pending === true, account,
  };
}

/** One purchase per id, the posted one winning over its pending copy, oldest first. */
export function uniquePurchases(list: Purchase[]): Purchase[] {
  const byId = new Map<string, Purchase>();
  for (const p of list) {
    const had = byId.get(p.id);
    if (!had || (had.pending && !p.pending)) byId.set(p.id, p);
  }
  return [...byId.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
