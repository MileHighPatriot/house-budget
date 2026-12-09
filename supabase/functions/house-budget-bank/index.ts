// House Budget's bank function. The only code that ever talks to the bank link
// service (Plaid) or reads the bank_* tables.
//
// Who can call it: a signed-in member of a household, for their own household only.
// What comes back: bank names, account labels with every digit masked, kinds,
// balances and times, and (when asked) recent card purchases from the ticked
// accounts. Never a token, never an id from the bank link service.
//
// Keys: PLAID_CLIENT_ID and PLAID_SECRET are function secrets, set in the
// Supabase dashboard. They are not in this repo and never reach a browser.
//
// The project is shared with another app: this function reads and writes the
// house_budget schema only.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  balanceCents, denverWall, dueForRefresh, maskDigits, PURCHASE_DAYS, shouldWrite, toPurchase, totalCents, uniquePurchases,
  type Purchase, type ReportedAccount, type ReportedPurchase,
} from './logic.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

class Refused extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function keyFrom(dictionary: string | undefined, legacy: string | undefined): string {
  try {
    const found = dictionary ? JSON.parse(dictionary).default : undefined;
    if (typeof found === 'string' && found) return found;
  } catch { /* fall through to the older variable */ }
  if (!legacy) throw new Refused(500, 'The function is missing its project keys.');
  return legacy;
}

const projectUrl = Deno.env.get('SUPABASE_URL')!;
const publicKey = () => keyFrom(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), Deno.env.get('SUPABASE_ANON_KEY'));
const serverKey = () => keyFrom(Deno.env.get('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
const options = { db: { schema: 'house_budget' }, auth: { persistSession: false, autoRefreshToken: false } };

// deno-lint-ignore no-explicit-any
type Db = any;

async function plaid(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client_id = Deno.env.get('PLAID_CLIENT_ID');
  const secret = Deno.env.get('PLAID_SECRET');
  if (!client_id || !secret) throw new Refused(500, 'The bank link keys are not set on the server yet.');
  const host = `https://${Deno.env.get('PLAID_ENV') ?? 'production'}.plaid.com`;
  const res = await fetch(host + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id, secret, ...body }),
  });
  const json = await res.json();
  if (!res.ok) {
    const err = new Refused(502, maskDigits(json.error_message ?? 'The bank link service said no.'));
    (err as Refused & { code?: string }).code = String(json.error_code ?? '');
    throw err;
  }
  return json;
}

const check = (error: { message: string } | null) => { if (error) throw new Refused(500, error.message); };

/** Who is calling, and which household they belong to. */
async function caller(req: Request): Promise<{ userId: string; householdId: string; db: Db }> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) throw new Refused(401, 'Sign in first.');
  const { data, error } = await createClient(projectUrl, publicKey(), options).auth.getUser(token);
  if (error || !data.user) throw new Refused(401, 'Sign in first.');
  const db = createClient(projectUrl, serverKey(), options);
  const found = await db.from('household_members').select('household_id').eq('user_id', data.user.id).limit(1);
  check(found.error);
  if (!found.data?.length) throw new Refused(403, 'This sign-in is not in a household.');
  return { userId: data.user.id, householdId: found.data[0].household_id, db };
}

/** What the app is allowed to see. Our own row ids only. */
async function status(db: Db, householdId: string) {
  const [items, accounts, state] = await Promise.all([
    db.from('bank_items').select('id, bank_name, needs_sign_in, created_at').eq('household_id', householdId).order('created_at'),
    db.from('bank_accounts').select('id, item_id, label, kind, counts, last_cents, last_at').eq('household_id', householdId).order('label'),
    db.from('bank_state').select('refreshed_at, last_error').eq('household_id', householdId).maybeSingle(),
  ]);
  check(items.error); check(accounts.error); check(state.error);
  return {
    banks: (items.data ?? []).map((item: Db) => ({
      id: item.id, name: item.bank_name, needsSignIn: item.needs_sign_in,
      accounts: (accounts.data ?? []).filter((a: Db) => a.item_id === item.id).map((a: Db) => ({
        id: a.id, label: a.label, kind: a.kind, counts: a.counts, cents: a.last_cents, at: a.last_at,
      })),
    })),
    refreshedAt: state.data?.refreshed_at ?? null,
    lastError: state.data?.last_error ?? '',
  };
}

/** Ask one bank for its balances and store them. */
async function fetchItem(db: Db, item: Db, householdId: string): Promise<void> {
  let reported: ReportedAccount[] & { account_id?: string }[];
  try {
    reported = (await plaid('/accounts/balance/get', { access_token: item.access_token })).accounts as typeof reported;
  } catch (err) {
    if ((err as { code?: string }).code === 'ITEM_LOGIN_REQUIRED') {
      check((await db.from('bank_items').update({ needs_sign_in: true }).eq('id', item.id)).error);
    }
    throw err;
  }
  const now = new Date().toISOString();
  for (const account of reported as (ReportedAccount & { account_id: string })[]) {
    const row = {
      item_id: item.id, household_id: householdId, link_account: account.account_id,
      label: maskDigits(account.name), kind: maskDigits(account.subtype ?? account.type ?? ''),
      last_cents: balanceCents(account), last_at: now,
    };
    // "counts" is left out, so a ticked account stays ticked
    check((await db.from('bank_accounts').upsert(row, { onConflict: 'item_id,link_account' })).error);
  }
  if (item.needs_sign_in) check((await db.from('bank_items').update({ needs_sign_in: false }).eq('id', item.id)).error);
}

/** Put the total of the ticked accounts into the app's balance, when it says something new. */
async function applyTotal(db: Db, householdId: string, appAccountId: unknown): Promise<boolean> {
  if (typeof appAccountId !== 'string') return false;
  const ticked = await db.from('bank_accounts').select('counts, last_cents').eq('household_id', householdId);
  check(ticked.error);
  const total = totalCents((ticked.data ?? []).map((a: Db) => ({ counts: a.counts, cents: a.last_cents })));
  if (total === null) return false;
  const found = await db.from('accounts').select('id, balance_cents, balance_as_of, updated_at')
    .eq('id', appAccountId).eq('household_id', householdId).is('deleted_at', null).maybeSingle();
  check(found.error);
  if (!found.data) return false;
  const now = new Date();
  const wall = denverWall(now);
  if (!shouldWrite(Number(found.data.balance_cents), String(found.data.balance_as_of), total, wall)) return false;
  // never older than the stored edit, or the database would keep the stored one
  const stamp = new Date(Math.max(now.getTime(), Date.parse(found.data.updated_at) + 1)).toISOString();
  check((await db.from('accounts')
    .update({ balance_cents: total, balance_as_of: wall, updated_at: stamp, updated_by: null })
    .eq('id', appAccountId).eq('household_id', householdId)).error);
  return true;
}

async function refresh(db: Db, householdId: string, force: boolean): Promise<void> {
  const state = await db.from('bank_state').select('refreshed_at').eq('household_id', householdId).maybeSingle();
  check(state.error);
  if (!dueForRefresh(state.data?.refreshed_at, new Date(), force)) return;
  const items = await db.from('bank_items').select('id, access_token, needs_sign_in').eq('household_id', householdId);
  check(items.error);
  if (!items.data?.length) return;
  const problems: string[] = [];
  for (const item of items.data) {
    try { await fetchItem(db, item, householdId); } catch (err) { problems.push(maskDigits((err as Error).message)); }
  }
  check((await db.from('bank_state').upsert({
    household_id: householdId, refreshed_at: new Date().toISOString(), last_error: problems.join(' · '),
  })).error);
}

/**
 * Recent money out of the ticked accounts, pending included. Nothing is stored
 * here: the app keeps the purchases it wants. Throws when a bank cannot be read,
 * so the app never takes a short list for the whole list.
 */
async function purchases(db: Db, householdId: string): Promise<{ since: string; rows: Purchase[] }> {
  const [items, accounts] = await Promise.all([
    db.from('bank_items').select('id, access_token').eq('household_id', householdId),
    db.from('bank_accounts').select('item_id, link_account, label').eq('household_id', householdId).eq('counts', true),
  ]);
  check(items.error); check(accounts.error);
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const since = denverWall(new Date(now - PURCHASE_DAYS * day)).slice(0, 10);
  const until = denverWall(new Date(now + day)).slice(0, 10);
  const found: Purchase[] = [];
  for (const item of items.data ?? []) {
    const mine = (accounts.data ?? []).filter((a: Db) => a.item_id === item.id);
    if (!mine.length) continue;
    const labels = new Map<string, string>(mine.map((a: Db) => [a.link_account, a.label]));
    for (let offset = 0, total = 1; offset < total;) {
      const page = await plaid('/transactions/get', {
        access_token: item.access_token, start_date: since, end_date: until,
        options: { account_ids: [...labels.keys()], count: 500, offset },
      });
      const list = (page.transactions ?? []) as ReportedPurchase[];
      total = Number(page.total_transactions ?? 0);
      for (const tx of list) {
        const purchase = await toPurchase(householdId, tx, labels.get(String(tx.account_id)) ?? '');
        if (purchase) found.push(purchase);
      }
      if (!list.length) break;
      offset += list.length;
    }
  }
  return { since, rows: uniquePurchases(found) };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new Refused(405, 'POST only.');
    const { userId, householdId, db } = await caller(req);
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
          const item = await db.from('bank_items').select('access_token').eq('id', body.bankId).eq('household_id', householdId).maybeSingle();
          check(item.error);
          if (!item.data) throw new Refused(404, 'That bank is not connected.');
          access_token = item.data.access_token;
        }
        const made = await plaid('/link/token/create', {
          client_name: 'House Budget', language: 'en', country_codes: ['US'],
          user: { client_user_id: householdId },
          ...(access_token ? { access_token } : { products: ['transactions'] }),
        });
        return reply(200, { linkToken: made.link_token });
      }

      case 'connect': {
        if (typeof body.publicToken !== 'string') throw new Refused(400, 'Nothing to connect.');
        const got = await plaid('/item/public_token/exchange', { public_token: body.publicToken });
        const saved = await db.from('bank_items').insert({
          household_id: householdId, access_token: got.access_token, link_item: got.item_id,
          bank_name: maskDigits(body.bankName).slice(0, 80), created_by: userId,
        }).select('id, access_token, needs_sign_in').single();
        check(saved.error);
        await fetchItem(db, saved.data, householdId);
        break;
      }

      case 'signed-in-again': {
        const item = await db.from('bank_items').select('id, access_token, needs_sign_in').eq('id', body.bankId).eq('household_id', householdId).maybeSingle();
        check(item.error);
        if (!item.data) throw new Refused(404, 'That bank is not connected.');
        await fetchItem(db, { ...item.data, needs_sign_in: true }, householdId);
        wrote = await applyTotal(db, householdId, body.appAccountId);
        break;
      }

      case 'set-counts': {
        check((await db.from('bank_accounts').update({ counts: body.counts === true })
          .eq('id', body.accountId).eq('household_id', householdId)).error);
        wrote = await applyTotal(db, householdId, body.appAccountId);
        break;
      }

      case 'refresh':
        await refresh(db, householdId, body.force === true);
        wrote = await applyTotal(db, householdId, body.appAccountId);
        if (body.purchases === true) {
          // a bank that will not give purchases must not stop the balance
          try { extra = { purchases: await purchases(db, householdId) }; } catch (err) { extra = { purchaseError: maskDigits((err as Error).message) }; }
        }
        break;

      case 'disconnect': {
        const item = await db.from('bank_items').select('id, access_token').eq('id', body.bankId).eq('household_id', householdId).maybeSingle();
        check(item.error);
        if (!item.data) throw new Refused(404, 'That bank is not connected.');
        // tell the bank link service to forget the connection, then forget it here
        try { await plaid('/item/remove', { access_token: item.data.access_token }); } catch { /* already gone there */ }
        check((await db.from('bank_items').delete().eq('id', item.data.id)).error);
        break;
      }

      default:
        throw new Refused(400, 'Unknown request.');
    }
    return reply(200, { ...(await status(db, householdId)), wrote, ...extra });
  } catch (err) {
    const status = err instanceof Refused ? err.status : 500;
    return reply(status, { error: maskDigits((err as Error).message) });
  }
});
