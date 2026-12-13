// Everything the bank function does, with the outside world handed in: the
// database (Store), the bank link service (plaid), who is signed in (userOf)
// and the clock. index.ts supplies the real ones; the app's tests supply
// stand-ins, so every path here can be run without a network.
//
// Who can call it: a signed-in member of a household, for their own household
// only. The one exception is the webhook, which carries no sign-in: it is
// accepted only with the bank link service's own signature.
// What comes back: bank names, account labels with every digit masked, kinds,
// balances and times, and (when asked) recent charges and deposits from the
// ticked accounts. Never a token, never an id from the bank link service.

import {
  ASK_BANK_GAP_MS, balanceCents, denverWall, dueForRefresh, isPurchaseWebhook, maskDigits, mayAskBank, planBankRows, pullLogLine, PURCHASE_DAYS, readPurchase, shouldWrite,
  tabRuleFor, totalCents, uniquePurchases, verifyWebhook,
  type BankAdopt, type BankRecord, type ManualRow, type PullTally, type Purchase, type ReportedAccount, type ReportedPurchase, type StoredBankRow, type TabRule, type WebhookKey,
} from './logic.ts';

export interface ItemRow { id: string; access_token: string; needs_sign_in: boolean; bank_name?: string; created_at?: string }
export interface AccountRow {
  id: string; item_id: string; link_account: string; label: string; kind: string; counts: boolean;
  last_cents: number | null; last_at: string | null;
  /** Whether its charges come in. Empty: it follows "counts". Only ever asked of a ticked account. */
  sync_charges?: boolean | null;
}

/** Whether an account's charges and deposits are brought in: it is ticked, and its charges were not switched off. The balance goes by the tick alone. */
export const syncsCharges = (a: Pick<AccountRow, 'counts' | 'sync_charges'>): boolean => a.counts && a.sync_charges !== false;
export interface AppAccountRow { id: string; balance_cents: number; balance_as_of: string; updated_at: string }
/** A kept purchase as the database has it. */
export interface KeptRow extends StoredBankRow { updatedAt: string }

/** The database, as much of it as this function uses. Every call is for one household. */
export interface Store {
  householdOf(userId: string): Promise<string | null>;
  /** Looked up by the bank link service's item id, which is never read back out. */
  householdOfItem(linkItem: string): Promise<string | null>;
  items(householdId: string): Promise<ItemRow[]>;
  item(householdId: string, id: unknown): Promise<ItemRow | null>;
  addItem(row: { household_id: string; access_token: unknown; link_item: unknown; bank_name: string; created_by: string }): Promise<ItemRow>;
  removeItem(id: string): Promise<void>;
  setNeedsSignIn(id: string, needs: boolean): Promise<void>;
  accounts(householdId: string): Promise<AccountRow[]>;
  /** By bank and the service's account id. "counts" is left as it is. */
  saveAccount(row: { item_id: string; household_id: string; link_account: string; label: string; kind: string; last_cents: number | null; last_at: string }): Promise<void>;
  setCounts(householdId: string, accountId: unknown, counts: boolean): Promise<void>;
  /** Whether this account's charges come in. Its tick and its balance are left as they are. */
  setSyncCharges(householdId: string, accountId: unknown, sync: boolean): Promise<void>;
  state(householdId: string): Promise<{ refreshed_at: string | null; last_error: string } | null>;
  saveState(householdId: string, refreshedAt: string, lastError: string): Promise<void>;
  /**
   * Takes the turn to ask the bank: sets "refreshed at" to now, but only when
   * it is unset or older than the cutoff, in one statement. True for the one
   * request that set it; every other request at the same moment gets false.
   */
  claimAsk(householdId: string, nowIso: string, olderThanIso: string): Promise<boolean>;
  appAccount(householdId: string, id: string): Promise<AppAccountRow | null>;
  /** The app's accounts that are not deleted. */
  appAccountIds(householdId: string): Promise<string[]>;
  saveBalance(householdId: string, id: string, cents: number, asOf: string, stamp: string): Promise<void>;
  /** Bills that are spending tabs: tab_from set, active, not deleted. */
  tabRules(householdId: string): Promise<TabRule[]>;
  /** "bill|week" for each week of those bills that was settled by hand. */
  settledWeeks(householdId: string, billIds: string[]): Promise<string[]>;
  /**
   * Kept purchases with these ids (deleted ones too), and every pending one since a day.
   * A hand-entered entry the bank later reported is found by its key: "id" is then the purchase's and "rowId" the entry's.
   */
  keptRows(householdId: string, ids: string[], since: string): Promise<KeptRow[]>;
  /** Entries typed in by hand that the bank has not reported yet: not deleted, with a key that starts "manual:". */
  manualRows(householdId: string): Promise<ManualRow[]>;
  /** Gives a hand-entered entry the bank's day, text and marks. Its id, amount, category and match stay. */
  adoptRow(householdId: string, row: BankAdopt, stamp: string): Promise<void>;
  addRows(householdId: string, rows: BankRecord[], stamp: string): Promise<void>;
  changeRow(householdId: string, id: string, patch: { date: string; amountCents: number; description: string; batch: string; boughtAt?: string; dedupeKey?: string }, stamp: string): Promise<void>;
  removeRow(householdId: string, id: string, stamp: string): Promise<void>;
  /** Takes a purchase off its tab week, so the app places it again. A match to anything but these bills stays. */
  dropMatch(householdId: string, rowId: string, stamp: string, billIds: string[]): Promise<void>;
}

export interface Deps {
  store: Store;
  /** Calls the bank link service. Throws a Refused with the service's error code on a refusal. */
  plaid(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The signed-in person a token belongs to, or null. */
  userOf(token: string): Promise<string | null>;
  now(): Date;
  /** Where the bank link service is told to send webhooks. */
  webhookUrl: string;
  /** Work that may finish after the reply is sent. */
  background(work: Promise<unknown>): void;
  /** One line for the function's log. Never a token, an id or a body. */
  log(line: string): void;
}

export class Refused extends Error {
  code = '';
  constructor(public status: number, message: string, code = '') { super(message); this.code = code; }
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

const codeOf = (err: unknown): string => String((err as { code?: string }).code || 'ERROR').replace(/[^A-Z_]/g, '').slice(0, 60) || 'ERROR';

/** Who is calling, and which household they belong to. Every action but the webhook starts here. */
async function caller(req: Request, deps: Deps): Promise<{ userId: string; householdId: string }> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) throw new Refused(401, 'Sign in first.');
  const userId = await deps.userOf(token);
  if (!userId) throw new Refused(401, 'Sign in first.');
  const householdId = await deps.store.householdOf(userId);
  if (!householdId) throw new Refused(403, 'This sign-in is not in a household.');
  return { userId, householdId };
}

/** What the app is allowed to see. Our own row ids only. */
async function status(deps: Deps, householdId: string) {
  const [items, accounts, state] = await Promise.all([
    deps.store.items(householdId), deps.store.accounts(householdId), deps.store.state(householdId),
  ]);
  return {
    banks: items.map((item) => ({
      id: item.id, name: item.bank_name ?? '', needsSignIn: item.needs_sign_in,
      accounts: accounts.filter((a) => a.item_id === item.id).sort((a, b) => a.label.localeCompare(b.label)).map((a) => ({
        id: a.id, label: a.label, kind: a.kind, counts: a.counts, syncCharges: a.sync_charges !== false, cents: a.last_cents, at: a.last_at,
      })),
    })),
    refreshedAt: state?.refreshed_at ?? null,
    lastError: state?.last_error ?? '',
  };
}

/** Ask one bank for its balances and store them. */
async function fetchItem(deps: Deps, item: ItemRow, householdId: string): Promise<void> {
  let reported: (ReportedAccount & { account_id: string })[];
  try {
    reported = (await deps.plaid('/accounts/balance/get', { access_token: item.access_token })).accounts as typeof reported;
  } catch (err) {
    if ((err as { code?: string }).code === 'ITEM_LOGIN_REQUIRED') await deps.store.setNeedsSignIn(item.id, true);
    throw err;
  }
  const now = deps.now().toISOString();
  for (const account of reported) {
    await deps.store.saveAccount({
      item_id: item.id, household_id: householdId, link_account: account.account_id,
      label: maskDigits(account.name), kind: maskDigits(account.subtype ?? account.type ?? ''),
      last_cents: balanceCents(account), last_at: now,
    });
  }
  if (item.needs_sign_in) await deps.store.setNeedsSignIn(item.id, false);
}

/** Put the total of the ticked accounts into the app's balance, when it says something new. */
async function applyTotal(deps: Deps, householdId: string, appAccountId: unknown): Promise<boolean> {
  if (typeof appAccountId !== 'string') return false;
  const total = totalCents((await deps.store.accounts(householdId)).map((a) => ({ counts: a.counts, cents: a.last_cents })));
  if (total === null) return false;
  const found = await deps.store.appAccount(householdId, appAccountId);
  if (!found) return false;
  const now = deps.now();
  const wall = denverWall(now);
  if (!shouldWrite(Number(found.balance_cents), String(found.balance_as_of), total, wall)) return false;
  // never older than the stored edit, or the database would keep the stored one
  const stamp = new Date(Math.max(now.getTime(), Date.parse(found.updated_at) + 1)).toISOString();
  await deps.store.saveBalance(householdId, appAccountId, total, wall, stamp);
  return true;
}

/**
 * Asks the bank link service to look at the bank now, instead of on its own
 * schedule. It answers later, with a webhook, so nothing here waits for it.
 * It is an add-on: when it is not switched on for the account the call is
 * refused, and that is only noted.
 */
function askBank(deps: Deps, item: ItemRow): void {
  deps.background(
    deps.plaid('/transactions/refresh', { access_token: item.access_token })
      .then(() => deps.log('ask bank: ok'))
      .catch((err) => deps.log(`ask bank: ${codeOf(err)}`)),
  );
}

/** Makes sure the bank link service sends this bank's webhooks here. The token never leaves this function. */
async function pointWebhook(deps: Deps, item: ItemRow): Promise<void> {
  try {
    const got = await deps.plaid('/item/get', { access_token: item.access_token });
    if ((got.item as { webhook?: string | null } | undefined)?.webhook === deps.webhookUrl) return;
    await deps.plaid('/item/webhook/update', { access_token: item.access_token, webhook: deps.webhookUrl });
    deps.log('webhook: now points at this function');
  } catch (err) {
    deps.log(`webhook: could not be set, ${codeOf(err)}`);
  }
}

/** Fetches balances when they are old enough. With "ask", also nudges the bank and checks the webhook, at most every five minutes. */
async function refresh(deps: Deps, householdId: string, force: boolean, ask = true): Promise<void> {
  const state = await deps.store.state(householdId);
  const now = deps.now();
  if (!dueForRefresh(state?.refreshed_at, now, force)) return;
  const items = await deps.store.items(householdId);
  if (!items.length) return;
  // the stamp is taken before the bank is asked, and only one request can take it: three at once make one call
  const asking = ask && mayAskBank(state?.refreshed_at, now)
    && await deps.store.claimAsk(householdId, now.toISOString(), new Date(now.getTime() - ASK_BANK_GAP_MS).toISOString());
  const problems: string[] = [];
  for (const item of items) {
    if (asking) {
      askBank(deps, item);
      await pointWebhook(deps, item);
    }
    try { await fetchItem(deps, item, householdId); } catch (err) { problems.push(maskDigits((err as Error).message)); }
  }
  await deps.store.saveState(householdId, deps.now().toISOString(), problems.join(' · '));
}

/**
 * Recent charges and deposits of the ticked accounts, pending included. Throws when a
 * bank cannot be read, so a short list is never taken for the whole list.
 */
async function purchases(deps: Deps, householdId: string): Promise<{ since: string; rows: Purchase[] }> {
  const [items, accounts] = await Promise.all([deps.store.items(householdId), deps.store.accounts(householdId)]);
  const now = deps.now().getTime();
  const day = 24 * 60 * 60 * 1000;
  const since = denverWall(new Date(now - PURCHASE_DAYS * day)).slice(0, 10);
  const until = denverWall(new Date(now + day)).slice(0, 10);
  const found: Purchase[] = [];
  // per ticked account: what came back, how much of it was pending, and what was left out and why
  const tallies = new Map<string, { label: string; ids: Set<string>; read: number; tally: PullTally }>();
  for (const item of items) {
    // ticked, and its charges not switched off. Nothing is asked for, read or kept for any other account.
    const mine = accounts.filter((a) => a.item_id === item.id && syncsCharges(a));
    if (!mine.length) continue;
    const labels = new Map(mine.map((a) => [a.link_account, a.label]));
    for (const a of mine) tallies.set(a.link_account, { label: a.label, ids: new Set(), read: 0, tally: { returned: 0, pending: 0, kept: 0, dropped: {} } });
    for (let offset = 0, total = 1; offset < total;) {
      const page = await deps.plaid('/transactions/get', {
        access_token: item.access_token, start_date: since, end_date: until,
        options: { account_ids: [...labels.keys()], count: 500, offset },
      });
      const list = (page.transactions ?? []) as ReportedPurchase[];
      total = Number(page.total_transactions ?? 0);
      for (const tx of list) {
        // only the ticked accounts were asked for: anything else is dropped unread
        if (!labels.has(String(tx.account_id))) continue;
        const count = tallies.get(String(tx.account_id))!;
        count.tally.returned++;
        if (tx.pending === true) count.tally.pending++;
        const read = await readPurchase(householdId, tx, labels.get(String(tx.account_id)) ?? '');
        if ('drop' in read) { count.tally.dropped[read.drop] = (count.tally.dropped[read.drop] ?? 0) + 1; continue; }
        count.read++;
        count.ids.add(read.purchase.id);
        found.push(read.purchase);
      }
      if (!list.length) break;
      offset += list.length;
    }
  }
  for (const count of tallies.values()) {
    // a posted purchase and its pending copy are one purchase: the copy is not kept
    count.tally.kept = count.ids.size;
    if (count.read > count.ids.size) count.tally.dropped['pending copy of a posted one'] = count.read - count.ids.size;
    deps.log(pullLogLine(count.label, count.tally));
  }
  return { since, rows: uniquePurchases(found) };
}

/**
 * Keeps the purchases that belong to a spending tab, as entries. The app does
 * the same with the same list (planBankRows), so whichever gets there first,
 * the other finds nothing left to do.
 */
export async function keepPurchases(
  deps: Deps, householdId: string, feed: { since: string; rows: Purchase[] },
): Promise<{ added: number; changed: number; removed: number; replaced: number }> {
  const tabs = await deps.store.tabRules(householdId);
  const tabIds = tabs.map((r) => r.id);
  const rules = tabs.filter((r) => r.words.some((w) => w.trim() !== ''));
  const [settled, kept, manual] = await Promise.all([
    deps.store.settledWeeks(householdId, rules.map((r) => r.id)).then((list) => new Set(list)),
    deps.store.keptRows(householdId, feed.rows.map((p) => p.id), feed.since),
    deps.store.manualRows(householdId),
  ]);
  const today = denverWall(deps.now()).slice(0, 10);
  const plan = planBankRows(feed, kept, (p) => tabRuleFor(rules, settled, today, p), manual);
  const now = deps.now().getTime();
  // never older than the stored edit, or the database would keep the stored one
  const stampFor = (id: string) => new Date(Math.max(now, Date.parse(kept.find((r) => (r.rowId ?? r.id) === id)?.updatedAt ?? '') + 1 || now)).toISOString();
  // a hand-entered entry the bank now reports: the entry stays and says what the bank says. A phone does the same.
  // the bank's own entry for a purchase a hand-entered entry now holds goes first, so the purchase is never kept twice
  for (const id of plan.merge) await deps.store.removeRow(householdId, id, stampFor(id));
  for (const row of plan.adopt) await deps.store.adoptRow(householdId, row, new Date(now).toISOString());
  if (plan.add.length) await deps.store.addRows(householdId, plan.add, new Date(now).toISOString());
  for (const change of plan.change) {
    const { id, moved, ...patch } = change;
    await deps.store.changeRow(householdId, id, patch, stampFor(id));
    if (moved) await deps.store.dropMatch(householdId, id, new Date(now).toISOString(), tabIds);
  }
  for (const id of plan.remove) {
    await deps.store.removeRow(householdId, id, stampFor(id));
    await deps.store.dropMatch(householdId, id, new Date(now).toISOString(), tabIds);
  }
  return { added: plan.add.length, changed: plan.change.length, removed: plan.remove.length, replaced: plan.adopt.length };
}

// the service's signing keys, by key id, for as long as this instance lives
const keys = new Map<string, WebhookKey>();
// key ids the service did not know, and until when not to ask about them again
const unknownKeys = new Map<string, number>();
/** A key id that was not found is not looked up again for this long. */
export const UNKNOWN_KEY_MS = 5 * 60 * 1000;
/** How many key ids are remembered, known or not. Past that the oldest is dropped. */
export const KEY_CACHE_MAX = 50;
/** A webhook body bigger than this is refused unread. Real ones are a few hundred bytes. */
export const WEBHOOK_MAX_BYTES = 64 * 1024;

const remember = <V>(map: Map<string, V>, key: string, value: V): void => {
  map.delete(key);
  map.set(key, value);
  while (map.size > KEY_CACHE_MAX) map.delete(map.keys().next().value as string);
};

/** The body as text, or null when it is over the cap. Stops reading as soon as it is. */
async function readCapped(req: Request, cap: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > cap) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(all);
}

/** The bank link service says a bank's purchases changed: read them, keep the tab ones, and refresh the balance. */
async function purchasesChanged(deps: Deps, linkItem: string): Promise<void> {
  try {
    const householdId = await deps.store.householdOfItem(linkItem);
    if (!householdId) { deps.log('webhook: no such bank here'); return; }
    const took = await keepPurchases(deps, householdId, await purchases(deps, householdId));
    // the balance moves with the purchases, so a phone never has one without the other
    await refresh(deps, householdId, true, false);
    const ids = await deps.store.appAccountIds(householdId);
    const wrote = ids.length === 1 ? await applyTotal(deps, householdId, ids[0]) : false;
    deps.log(`webhook: ${took.added} added, ${took.changed} changed, ${took.removed} removed, ${took.replaced} typed in before, balance ${wrote ? 'written' : 'as it was'}`);
  } catch (err) {
    deps.log(`webhook: failed, ${codeOf(err)}`);
  }
}

async function webhook(req: Request, deps: Deps): Promise<Response> {
  // too big to be a real webhook: refused before it is read, hashed or parsed
  const raw = await readCapped(req, WEBHOOK_MAX_BYTES);
  if (raw === null) return reply(413, { error: 'Too large.' });
  const getKey = async (kid: string): Promise<WebhookKey | null> => {
    const had = keys.get(kid);
    if (had) return had;
    const now = deps.now().getTime();
    // a key id the service did not know a moment ago is not asked about again: a flood of made-up ids costs one call each
    if ((unknownKeys.get(kid) ?? 0) > now) return null;
    let got: WebhookKey | undefined;
    try {
      got = (await deps.plaid('/webhook_verification_key/get', { key_id: kid.slice(0, 200) })).key as WebhookKey | undefined;
    } catch (err) {
      // the service said no to this key id: remember that. Anything else (it is down) may be tried again.
      if (err instanceof Refused && err.code) remember(unknownKeys, kid, now + UNKNOWN_KEY_MS);
      throw err;
    }
    if (got && !got.expired_at) remember(keys, kid, got);
    else remember(unknownKeys, kid, now + UNKNOWN_KEY_MS);
    return got ?? null;
  };
  if (!(await verifyWebhook(req.headers.get('Plaid-Verification'), raw, getKey, deps.now()))) return reply(401, { error: 'Not verified.' });
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* signed but not JSON: nothing to do */ }
  if (isPurchaseWebhook(body)) deps.background(purchasesChanged(deps, body.item_id));
  return reply(200, { ok: true });
}

/** Forgets the cached signing keys. For tests. */
export const forgetKeys = (): void => { keys.clear(); unknownKeys.clear(); };

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new Refused(405, 'POST only.');
    // the webhook is picked by the address, never by the body: a body is only trusted after its signature checks out
    if (new URL(req.url).searchParams.get('action') === 'webhook') return await webhook(req, deps);
    const { userId, householdId } = await caller(req, deps);
    const body = await req.json().catch(() => ({}));
    let wrote = false;
    let extra: Record<string, unknown> = {};

    switch (body.action) {
      case 'status':
        break;

      case 'link-token': {
        // with a bank id: sign in again to a bank that is already connected
        let access_token: string | undefined;
        if (body.bankId) {
          const item = await deps.store.item(householdId, body.bankId);
          if (!item) throw new Refused(404, 'That bank is not connected.');
          access_token = item.access_token;
        }
        const made = await deps.plaid('/link/token/create', {
          client_name: 'House Budget', language: 'en', country_codes: ['US'],
          user: { client_user_id: householdId },
          ...(access_token ? { access_token } : { products: ['transactions'], webhook: deps.webhookUrl }),
        });
        return reply(200, { linkToken: made.link_token });
      }

      case 'connect': {
        if (typeof body.publicToken !== 'string') throw new Refused(400, 'Nothing to connect.');
        const got = await deps.plaid('/item/public_token/exchange', { public_token: body.publicToken });
        const saved = await deps.store.addItem({
          household_id: householdId, access_token: got.access_token, link_item: got.item_id,
          bank_name: maskDigits(body.bankName).slice(0, 80), created_by: userId,
        });
        await fetchItem(deps, saved, householdId);
        break;
      }

      case 'signed-in-again': {
        const item = await deps.store.item(householdId, body.bankId);
        if (!item) throw new Refused(404, 'That bank is not connected.');
        await fetchItem(deps, { ...item, needs_sign_in: true }, householdId);
        wrote = await applyTotal(deps, householdId, body.appAccountId);
        break;
      }

      case 'set-counts':
        await deps.store.setCounts(householdId, body.accountId, body.counts === true);
        wrote = await applyTotal(deps, householdId, body.appAccountId);
        break;

      case 'set-sync-charges':
        // the balance is not touched: it goes by the tick alone
        await deps.store.setSyncCharges(householdId, body.accountId, body.sync === true);
        break;

      case 'refresh':
        await refresh(deps, householdId, body.force === true);
        wrote = await applyTotal(deps, householdId, body.appAccountId);
        if (body.purchases === true) {
          // a bank that will not give purchases must not stop the balance
          try { extra = { purchases: await purchases(deps, householdId) }; } catch (err) { extra = { purchaseError: maskDigits((err as Error).message) }; }
        }
        break;

      case 'disconnect': {
        const item = await deps.store.item(householdId, body.bankId);
        if (!item) throw new Refused(404, 'That bank is not connected.');
        // tell the bank link service to forget the connection, then forget it here
        try { await deps.plaid('/item/remove', { access_token: item.access_token }); } catch { /* already gone there */ }
        await deps.store.removeItem(item.id);
        break;
      }

      default:
        throw new Refused(400, 'Unknown request.');
    }
    return reply(200, { ...(await status(deps, householdId)), wrote, ...extra });
  } catch (err) {
    const code = err instanceof Refused ? err.status : 500;
    return reply(code, { error: maskDigits((err as Error).message) });
  }
}
