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
