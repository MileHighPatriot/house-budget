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
  /** The moment it was bought, when the bank gives one. */
  at?: string;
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

/** A time from the bank as a UTC instant, or nothing when it is missing or is only a date (midnight). */
export function instant(value: string | null | undefined): string | undefined {
  const ms = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms) || ms % (24 * 60 * 60 * 1000) === 0) return undefined;
  return new Date(ms).toISOString();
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
    ...(instant(tx.authorized_datetime || tx.datetime) ? { at: instant(tx.authorized_datetime || tx.datetime) as string } : {}),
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

// --- purchases as entries: the same on a phone and on the server ---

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
 * - A purchase comes in once, and only when a spending tab counts it.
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
 * The tab a purchase counts on: a match word is in it, it is not dated after
 * today, its week is on or after the tab's first, and that week was not
 * settled by hand (marked paid, skipped and so on).
 */
export function tabRuleFor(rules: TabRule[], settled: Set<string>, today: string, p: Purchase): TabRule | undefined {
  const rule = ruleFor(rules, p.description);
  if (!rule || p.date > today) return undefined;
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
