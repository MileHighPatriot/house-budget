// The parts of the bank function that are plain sums and text, with no network
// or database in them, so the app's tests can run them.

import { instant, type Purchase } from '../_shared/purchases.ts';

export * from '../_shared/purchases.ts';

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
  if (storedCents !== cents || String(storedAsOf).slice(0, 10) !== nowWall.slice(0, 10)) return true;
  // the same amount on the same day: move "as of" along now and then, so the app can say when the bank was last checked
  const minutes = (wall: string) => Date.parse(`${String(wall).slice(0, 16)}:00Z`) / 60000;
  return minutes(nowWall) - minutes(storedAsOf) >= AS_OF_STALE_MINUTES;
}

/** A balance that has not changed still gets a fresh "as of" once it is this old. */
export const AS_OF_STALE_MINUTES = 15;

/** The bank is asked to look for new purchases at most this often. */
export const ASK_BANK_GAP_MS = 5 * 60 * 1000;

/** Whether the bank may be asked again, going by when balances were last fetched. */
export function mayAskBank(lastIso: string | null | undefined, now: Date): boolean {
  return !lastIso || now.getTime() - Date.parse(lastIso) >= ASK_BANK_GAP_MS;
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
  authorized_datetime?: string | null;
  datetime?: string | null;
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

/** One reported transaction as a charge (a plus) or a deposit (a minus), or null when it is for nothing or has no usable day. */
/** Why a reported purchase was not kept. */
export type DropReason = 'no amount' | 'zero amount' | 'no date' | 'no id' | 'pending copy of a posted one';

/** A reported purchase as ours, or why it cannot be kept. Nothing is left out without a reason. */
export async function readPurchase(householdId: string, tx: ReportedPurchase, account: string): Promise<{ purchase: Purchase } | { drop: DropReason }> {
  const cents = toCents(tx.amount);
  const date = tx.authorized_date || tx.date || '';
  if (cents === null) return { drop: 'no amount' };
  if (cents === 0) return { drop: 'zero amount' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { drop: 'no date' };
  if (!tx.transaction_id) return { drop: 'no id' };
  // the service reports money out as a plus and money in as a minus
  const name = maskLongDigits(tx.name);
  const merchant = maskLongDigits(tx.merchant_name);
  const description = merchant && !name.toLowerCase().includes(merchant.toLowerCase()) ? `${name} ${merchant}`.trim() : name;
  return {
    purchase: {
      // a posted purchase keeps the id it had while pending
      id: await purchaseId(householdId, tx.pending_transaction_id || tx.transaction_id),
      date, cents, description, pending: tx.pending === true, account,
      ...(instant(tx.authorized_datetime || tx.datetime) ? { at: instant(tx.authorized_datetime || tx.datetime) as string } : {}),
    },
  };
}

export async function toPurchase(householdId: string, tx: ReportedPurchase, account: string): Promise<Purchase | null> {
  const read = await readPurchase(householdId, tx, account);
  return 'purchase' in read ? read.purchase : null;
}

/** What one ticked account's pull came to. Counts only. */
export interface PullTally { returned: number; pending: number; kept: number; dropped: Partial<Record<DropReason, number>> }

/**
 * One log line for one account's pull: its nickname and counts, nothing else.
 * No ids, no amounts, and any run of digits in the nickname is masked.
 */
export function pullLogLine(nickname: string, tally: PullTally): string {
  const reasons = Object.entries(tally.dropped).filter(([, n]) => (n ?? 0) > 0);
  const dropped = reasons.reduce((sum, [, n]) => sum + (n ?? 0), 0);
  const why = reasons.length ? ` (${reasons.map(([reason, n]) => `${reason} ${n}`).join(', ')})` : '';
  return `charges: ${maskDigits(nickname) || 'account'}: ${tally.returned} returned, ${tally.pending} pending, ${tally.kept} kept, ${dropped} dropped${why}`;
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

// --- which spending tab a purchase belongs to, as the server works it out ---

/** A spending tab as the server reads it from the bills table. */
export interface TabRule {
  id: string;
  categoryId?: string | null;
  words: string[];
  /** A day the weekly bill is due: its weeks run from that weekday. */
  anchor: string;
  startDate: string;
  tabFrom: string;
}

const DAY = 24 * 60 * 60 * 1000;
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The start of the bill's own week that holds a date. */
export const ruleWeekStart = (anchor: string, date: string): string =>
  dayOf(dayMs(anchor) + Math.floor((dayMs(date) - dayMs(anchor)) / (7 * DAY)) * 7 * DAY);

/** The first week of the tab: the week it was switched on in, and not before the bill starts. */
export function firstRuleWeek(rule: TabRule): string {
  const firstDue = dayOf(dayMs(rule.anchor) + Math.ceil((dayMs(rule.startDate) - dayMs(rule.anchor)) / (7 * DAY)) * 7 * DAY);
  const from = ruleWeekStart(rule.anchor, rule.tabFrom);
  return from > firstDue ? from : firstDue;
}

/** The tab whose longest match word is in the description. */
export function ruleFor(rules: TabRule[], description: string): TabRule | undefined {
  const text = description.toLowerCase();
  const hit = (r: TabRule) => Math.max(0, ...r.words.map((w) => w.trim().toLowerCase()).filter((w) => w !== '' && text.includes(w)).map((w) => w.length));
  return rules.map((r) => ({ r, n: hit(r) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)[0]?.r;
}

/** "bill|week start" for a week settled by hand. */
export const weekKey = (billId: string, weekStart: string): string => `${billId}|${weekStart}`;

/**
 * The tab a purchase counts on: it is money out, a match word is in it, it is not dated after
 * today, its week is on or after the tab's first, and that week was not
 * settled by hand (marked paid, skipped and so on).
 */
export function tabRuleFor(rules: TabRule[], settled: Set<string>, today: string, p: Purchase): TabRule | undefined {
  const rule = ruleFor(rules, p.description);
  if (!rule || p.cents <= 0 || p.date > today) return undefined;
  const week = ruleWeekStart(rule.anchor, p.date);
  return week >= firstRuleWeek(rule) && !settled.has(weekKey(rule.id, week)) ? rule : undefined;
}

// --- webhooks from the bank link service ---

/** The key a webhook was signed with, as the service gives it. */
export interface WebhookKey { kty?: string; crv?: string; x?: string; y?: string; alg?: string; expired_at?: number | null }

/** A signed webhook older than this is refused. */
export const WEBHOOK_MAX_AGE_SECONDS = 5 * 60;

const fromBase64Url = (text: string): Uint8Array => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};
const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
/** Compares two texts without stopping at the first difference. */
const sameText = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/**
 * Whether a webhook really came from the bank link service: its signature
 * header is an ES256 token, signed with the service's key, made in the last
 * five minutes, and holding the SHA-256 of exactly this body.
 */
export async function verifyWebhook(
  token: string | null | undefined, rawBody: string, getKey: (kid: string) => Promise<WebhookKey | null>, now: Date,
): Promise<boolean> {
  try {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 3) return false;
    const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
    if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !header.kid) return false;
    const key = await getKey(header.kid);
    if (!key || key.expired_at || key.kty !== 'EC' || key.crv !== 'P-256' || !key.x || !key.y) return false;
    const publicKey = await crypto.subtle.importKey(
      'jwk', { kty: 'EC', crv: 'P-256', x: key.x, y: key.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const signed = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromBase64Url(parts[2]) as BufferSource, new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!signed) return false;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
    const age = now.getTime() / 1000 - Number(claims.iat);
    if (!Number.isFinite(age) || age > WEBHOOK_MAX_AGE_SECONDS || age < -WEBHOOK_MAX_AGE_SECONDS) return false;
    const bodyHash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody))));
    return typeof claims.request_body_sha256 === 'string' && sameText(bodyHash, claims.request_body_sha256.toLowerCase());
  } catch {
    return false;
  }
}

/** Webhooks that mean the list of purchases changed. Everything else is acknowledged and ignored. */
export function isPurchaseWebhook(body: unknown): body is { item_id: string } {
  const b = (body ?? {}) as { webhook_type?: unknown; webhook_code?: unknown; item_id?: unknown };
  return b.webhook_type === 'TRANSACTIONS' && typeof b.item_id === 'string' && b.item_id !== ''
    && ['DEFAULT_UPDATE', 'SYNC_UPDATES_AVAILABLE', 'TRANSACTIONS_REMOVED'].includes(String(b.webhook_code));
}
