// The bank function, run without a network: a stand-in database, a stand-in
// bank link service and a fixed clock. Every name, word, id and amount is made up.

import { beforeEach, describe, expect, it } from 'vitest';
import { randomId, setOccurrenceStatus, upsert } from '../src/lib/actions';
import { takePurchases } from '../src/lib/bankPurchases';
import { toRow } from '../src/lib/remote/rows';
import type { AppData, Obligation } from '../src/lib/types';
import {
  BANK_BATCH, PENDING_BATCH, firstRuleWeek, mayAskBank, ruleWeekStart, verifyWebhook, weekKey,
  type BankRecord, type TabRule, type WebhookKey,
} from '../supabase/functions/house-budget-bank/logic';
import { isManualKey, purchaseIdOf } from '../supabase/functions/house-budget-bank/logic';
import {
  forgetKeys, handle, KEY_CACHE_MAX, Refused, UNKNOWN_KEY_MS, WEBHOOK_MAX_BYTES, type AccountRow, type Deps, type ItemRow, type KeptRow, type Store,
  syncsCharges,
} from '../supabase/functions/house-budget-bank/serve';
import { firstTabWeek, tabWeekStart } from '../src/lib/tabs';
import { cents, seed } from './helpers';

const URL_ = 'https://example.test/functions/v1/house-budget-bank';
const HOOK = `${URL_}?action=webhook`;
const HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FRI = '2026-12-04';
const NOW = new Date('2026-12-08T18:00:00Z'); // 11:00 in Denver

// --- signing, as the bank link service does it ---

const b64url = (bytes: Uint8Array | string): string =>
  btoa(typeof bytes === 'string' ? bytes : String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function signer() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const key: WebhookKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, alg: 'ES256', expired_at: null };
  const sign = async (body: string, over: { alg?: string; iat?: number; hash?: string; kid?: string } = {}): Promise<string> => {
    const head = b64url(JSON.stringify({ alg: over.alg ?? 'ES256', kid: over.kid ?? 'key-1', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({ iat: over.iat ?? Math.floor(NOW.getTime() / 1000) - 10, request_body_sha256: over.hash ?? (await sha(body)) }));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(`${head}.${claims}`)));
    return `${head}.${claims}.${b64url(sig)}`;
  };
  return { key, sign };
}

// --- a stand-in database ---

interface World {
  members: Record<string, string>;
  items: (ItemRow & { household_id: string; link_item: string })[];
  accounts: (AccountRow & { household_id: string })[];
  state: Record<string, { refreshed_at: string | null; last_error: string }>;
  appAccounts: { id: string; household_id: string; balance_cents: number; balance_as_of: string; updated_at: string }[];
  rules: TabRule[];
  settled: string[];
  rows: (BankRecord & { updatedAt: string; deleted?: boolean })[];
  droppedMatches: string[];
  /** Entries that are matched to something. */
  matchedRows: string[];
  /** The bills each dropped match was limited to. */
  droppedFor: string[][];
}

function world(): World {
  return {
    members: { 'user-1': HOME },
    items: [{ id: 'bank-1', household_id: HOME, link_item: 'item-abc', access_token: 'tok-1', needs_sign_in: false, bank_name: 'Sample Bank', created_at: '2026-11-01T00:00:00Z' }],
    accounts: [{ id: 'acct-row', household_id: HOME, item_id: 'bank-1', link_account: 'acct-1', label: 'Checking', kind: 'checking', counts: true, last_cents: 50000, last_at: null }],
    state: {},
    appAccounts: [{ id: 'app-1', household_id: HOME, balance_cents: 50000, balance_as_of: '2026-12-08T08:00', updated_at: '2026-12-08T15:00:00.000Z' }],
    rules: [{ id: 'bill-snacks', categoryId: 'cat-1', words: ['CORNER SHOP'], anchor: FRI, startDate: FRI, tabFrom: FRI }],
    settled: [],
    rows: [],
    droppedMatches: [],
    droppedFor: [],
    matchedRows: [],
  };
}

function storeOf(w: World): Store {
  return {
    householdOf: async (userId) => w.members[userId] ?? null,
    householdOfItem: async (linkItem) => w.items.find((i) => i.link_item === linkItem)?.household_id ?? null,
    items: async (hid) => w.items.filter((i) => i.household_id === hid),
    item: async (hid, id) => w.items.find((i) => i.household_id === hid && i.id === id) ?? null,
    addItem: async (row) => {
      const item = { id: `bank-${w.items.length + 1}`, household_id: row.household_id, link_item: String(row.link_item), access_token: String(row.access_token), needs_sign_in: false, bank_name: row.bank_name };
      w.items.push(item);
      return item;
    },
    removeItem: async (id) => { w.items = w.items.filter((i) => i.id !== id); },
    setNeedsSignIn: async (id, needs) => { w.items.find((i) => i.id === id)!.needs_sign_in = needs; },
    accounts: async (hid) => w.accounts.filter((a) => a.household_id === hid),
    saveAccount: async (row) => {
      const had = w.accounts.find((a) => a.item_id === row.item_id && a.link_account === row.link_account);
      if (had) Object.assign(had, row); else w.accounts.push({ id: `acct-${w.accounts.length + 1}`, counts: false, ...row });
    },
    setCounts: async (hid, id, counts) => { const a = w.accounts.find((x) => x.household_id === hid && x.id === id); if (a) a.counts = counts; },
    setSyncCharges: async (hid, id, sync) => { const a = w.accounts.find((x) => x.household_id === hid && x.id === id); if (a) a.sync_charges = sync; },
    state: async (hid) => w.state[hid] ?? null,
    saveState: async (hid, refreshed_at, last_error) => { w.state[hid] = { refreshed_at, last_error }; },
    // checked and set in one step, as the database does it
    claimAsk: async (hid, nowIso, olderThanIso) => {
      const had = w.state[hid]?.refreshed_at;
      if (had && had >= olderThanIso) return false;
      w.state[hid] = { refreshed_at: nowIso, last_error: w.state[hid]?.last_error ?? '' };
      return true;
    },
    appAccount: async (hid, id) => w.appAccounts.find((a) => a.household_id === hid && a.id === id) ?? null,
    appAccountIds: async (hid) => w.appAccounts.filter((a) => a.household_id === hid).map((a) => a.id),
    saveBalance: async (hid, id, balance_cents, balance_as_of, updated_at) => {
      Object.assign(w.appAccounts.find((a) => a.household_id === hid && a.id === id)!, { balance_cents, balance_as_of, updated_at });
    },
    tabRules: async () => w.rules,
    settledWeeks: async () => w.settled,
    keptRows: async (_hid, ids, since): Promise<KeptRow[]> =>
      w.rows.filter((r) => ids.includes(r.id) || ids.includes(purchaseIdOf(r)) || (!r.deleted && r.batch === PENDING_BATCH && r.date >= since))
        .map((r) => ({
          id: purchaseIdOf(r), ...(purchaseIdOf(r) !== r.id ? { rowId: r.id } : {}), date: r.date, amountCents: r.amountCents, batch: r.batch,
          boughtAt: r.boughtAt, deleted: r.deleted, updatedAt: r.updatedAt, matched: w.matchedRows.includes(r.id), account: r.accountNickname, text: r.description,
        })),
    manualRows: async () => w.rows.filter((r) => !r.deleted && isManualKey(r.dedupeKey))
      .map((r) => ({ id: r.id, date: r.date, amountCents: r.amountCents, text: r.description || r.note })),
    adoptRow: async (_hid, { rowId, ...bank }, stamp) => {
      const row = w.rows.find((r) => r.id === rowId && !r.deleted && isManualKey(r.dedupeKey));
      if (row) Object.assign(row, bank, { updatedAt: stamp });
    },
    addRows: async (_hid, rows, stamp) => { for (const r of rows) if (!w.rows.some((x) => x.id === r.id)) w.rows.push({ ...r, updatedAt: stamp }); },
    changeRow: async (_hid, id, patch, stamp) => { Object.assign(w.rows.find((r) => r.id === id && !r.deleted)!, patch, { updatedAt: stamp }); },
    removeRow: async (_hid, id, stamp) => { Object.assign(w.rows.find((r) => r.id === id)!, { deleted: true, updatedAt: stamp }); },
    dropMatch: async (_hid, rowId, _stamp, billIds) => { w.droppedMatches.push(rowId); w.droppedFor.push(billIds); },
  };
}

// --- a stand-in bank link service ---

interface Reported { transaction_id: string; pending_transaction_id?: string; account_id: string; amount: number; date: string; name: string; pending?: boolean; authorized_datetime?: string }
interface Bank {
  calls: { path: string; body: Record<string, unknown> }[];
  transactions: Reported[];
  webhook: string | null;
  key: WebhookKey | null;
  refuse: Record<string, string>;
  /** The service ignores which accounts were asked for. */
  unfiltered?: boolean;
}
const bank = (): Bank => ({ calls: [], transactions: [], webhook: null, key: null, refuse: {} });

function plaidOf(b: Bank): Deps['plaid'] {
  return async (path, body) => {
    b.calls.push({ path, body });
    if (b.refuse[path]) throw new Refused(502, 'The bank link service said no.', b.refuse[path]);
    switch (path) {
      case '/accounts/balance/get': return { accounts: [{ account_id: 'acct-1', name: 'Checking', type: 'depository', subtype: 'checking', balances: { available: 432.1, current: 440 } }] };
      case '/transactions/get': {
        const asked = (body.options as { account_ids?: string[] } | undefined)?.account_ids;
        const list = b.unfiltered || !asked ? b.transactions : b.transactions.filter((t) => asked.includes(t.account_id));
        return { transactions: list, total_transactions: list.length };
      }
      case '/transactions/refresh': return { request_id: 'r' };
      case '/item/get': return { item: { webhook: b.webhook } };
      case '/item/webhook/update': b.webhook = String(body.webhook); return { item: { webhook: b.webhook } };
      case '/webhook_verification_key/get': return { key: b.key };
      case '/link/token/create': return { link_token: 'link-token' };
      case '/item/public_token/exchange': return { access_token: 'tok-new', item_id: 'item-new' };
      case '/item/remove': return {};
      default: throw new Error(`unexpected call ${path}`);
    }
  };
}

function setup(now: Date = NOW) {
  const w = world();
  const b = bank();
  const work: Promise<unknown>[] = [];
  const logs: string[] = [];
  const clock = { now };
  const deps: Deps = {
    store: storeOf(w), plaid: plaidOf(b), userOf: async (token) => (token === 'good' ? 'user-1' : token === 'stranger' ? 'user-9' : null),
    now: () => clock.now, webhookUrl: HOOK, background: (p) => { work.push(p); }, log: (line) => { logs.push(line); },
  };
  const call = async (body: Record<string, unknown>, token: string | null = 'good') => {
    const res = await handle(new Request(URL_, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }), deps);
    await Promise.all(work);
    return { status: res.status, json: await res.json() };
  };
  const hook = async (raw: string, token: string | null) => {
    const res = await handle(new Request(HOOK, { method: 'POST', headers: token ? { 'Plaid-Verification': token } : {}, body: raw }), deps);
    await Promise.all(work);
    return { status: res.status, json: await res.json() };
  };
  const paths = () => b.calls.map((c) => c.path);
  return { w, b, deps, logs, clock, call, hook, paths };
}

const update = (code = 'DEFAULT_UPDATE', item = 'item-abc', type = 'TRANSACTIONS') =>
  JSON.stringify({ webhook_type: type, webhook_code: code, item_id: item, new_transactions: 1 }, null, 2);
const buy = (id: string, date: string, dollars: number, name: string, extra: Partial<Reported> = {}): Reported =>
  ({ transaction_id: id, account_id: 'acct-1', amount: dollars, date, name, ...extra });

beforeEach(() => forgetKeys());

describe('a webhook is believed only with the service signature', () => {
  it('accepts a body signed by the service in the last five minutes', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const raw = update();
    expect((await t.hook(raw, await sign(raw))).status).toBe(200);
    expect(t.paths()).toContain('/transactions/get');
  });

  it('refuses a missing, forged, re-used or altered one, and does no work for it', async () => {
    const { key, sign } = await signer();
    const other = await signer();
    const raw = update();
    const stale = Math.floor(NOW.getTime() / 1000) - 301;
    const refused: [string, string | null][] = [
      ['no header', null],
      ['not a token', 'abc'],
      ['signed with another key', await other.sign(raw)],
      ['the wrong algorithm', await sign(raw, { alg: 'HS256' })],
      ['no algorithm', await sign(raw, { alg: 'none' })],
      ['older than five minutes', await sign(raw, { iat: stale })],
      ['a body that is not the one signed', await sign(`${raw} `)],
      ['a hash of something else', await sign(raw, { hash: await sha('other') })],
    ];
    for (const [why, token] of refused) {
      const t = setup();
      t.b.key = key;
      const res = await t.hook(raw, token);
      expect(res.status, why).toBe(401);
      expect(res.json, why).toEqual({ error: 'Not verified.' });
      expect(t.paths().filter((p) => p !== '/webhook_verification_key/get'), why).toEqual([]);
      expect(t.w.rows, why).toEqual([]);
    }
    // a signature that was right for the body is wrong once the body changes
    const t = setup();
    t.b.key = key;
    expect((await t.hook(update('DEFAULT_UPDATE', 'item-other'), await sign(raw))).status).toBe(401);
  });

  it('refuses a key the service has retired, or cannot find', async () => {
    const { key, sign } = await signer();
    const raw = update();
    const token = await sign(raw);
    expect(await verifyWebhook(token, raw, async () => key, NOW)).toBe(true);
    expect(await verifyWebhook(token, raw, async () => ({ ...key, expired_at: 17e8 }), NOW)).toBe(false);
    expect(await verifyWebhook(token, raw, async () => null, NOW)).toBe(false);
    expect(await verifyWebhook(token, raw, async () => { throw new Error('down'); }, NOW)).toBe(false);
    // five minutes exactly is still fine; a token from the future is not
    expect(await verifyWebhook(await sign(raw, { iat: NOW.getTime() / 1000 - 300 }), raw, async () => key, NOW)).toBe(true);
    expect(await verifyWebhook(await sign(raw, { iat: NOW.getTime() / 1000 + 600 }), raw, async () => key, NOW)).toBe(false);
  });

  it('asks for a signing key once, then remembers it', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const raw = update('PENDING_EXPIRATION', 'item-abc', 'ITEM');
    await t.hook(raw, await sign(raw));
    await t.hook(raw, await sign(raw));
    expect(t.paths().filter((p) => p === '/webhook_verification_key/get')).toHaveLength(1);
  });

  it('does not ask twice about a key id the service does not know', async () => {
    const { key, sign } = await signer();
    const t = setup();
    const raw = update();
    // a flood with one made-up key id: one lookup, then refused from memory
    for (let i = 0; i < 20; i++) expect((await t.hook(raw, await sign(raw, { kid: 'made-up' }))).status).toBe(401);
    expect(t.paths()).toEqual(['/webhook_verification_key/get']);
    // the same when the service answers with a refusal instead of no key
    t.b.calls.length = 0;
    t.b.refuse = { '/webhook_verification_key/get': 'INVALID_WEBHOOK_VERIFICATION_KEY_ID' };
    for (let i = 0; i < 5; i++) expect((await t.hook(raw, await sign(raw, { kid: 'refused' }))).status).toBe(401);
    expect(t.paths()).toEqual(['/webhook_verification_key/get']);
    // a real key still works alongside
    t.b.refuse = {};
    t.b.key = key;
    expect((await t.hook(raw, await sign(raw, { kid: 'real' }))).status).toBe(200);
    // after five minutes an unknown id may be asked about once more
    t.b.calls.length = 0;
    t.clock.now = new Date(NOW.getTime() + UNKNOWN_KEY_MS + 1000);
    t.b.key = null;
    await t.hook(raw, await sign(raw, { kid: 'made-up', iat: Math.floor(t.clock.now.getTime() / 1000) }));
    await t.hook(raw, await sign(raw, { kid: 'made-up', iat: Math.floor(t.clock.now.getTime() / 1000) }));
    expect(t.paths()).toEqual(['/webhook_verification_key/get']);
  });

  it('remembers only so many key ids, known or not', async () => {
    const { sign } = await signer();
    const t = setup();
    const raw = update();
    for (let i = 0; i < KEY_CACHE_MAX + 10; i++) await t.hook(raw, await sign(raw, { kid: `flood-${i}` }));
    expect(t.paths()).toHaveLength(KEY_CACHE_MAX + 10);
    // the newest are still remembered; the oldest were dropped and would be asked about again
    t.b.calls.length = 0;
    await t.hook(raw, await sign(raw, { kid: `flood-${KEY_CACHE_MAX + 9}` }));
    expect(t.paths()).toEqual([]);
    await t.hook(raw, await sign(raw, { kid: 'flood-0' }));
    expect(t.paths()).toEqual(['/webhook_verification_key/get']);
  });

  it('refuses a body over the cap before reading, hashing or looking up a key', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const big = JSON.stringify({ webhook_type: 'TRANSACTIONS', webhook_code: 'DEFAULT_UPDATE', item_id: 'item-abc', pad: 'x'.repeat(WEBHOOK_MAX_BYTES) });
    // properly signed, and still refused
    expect(await t.hook(big, await sign(big))).toEqual({ status: 413, json: { error: 'Too large.' } });
    expect(t.paths()).toEqual([]);
    // a body that lies about its length, or gives none, is cut off as it streams in
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { sent += 1; controller.enqueue(new Uint8Array(16 * 1024).fill(32)); if (sent > 50) controller.close(); },
    });
    const res = await handle(new Request(HOOK, { method: 'POST', headers: { 'Plaid-Verification': await sign(big) }, body: stream, duplex: 'half' } as RequestInit), t.deps);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(10);
    expect(t.paths()).toEqual([]);
    // right at the cap is read as usual
    const edge = ' '.repeat(WEBHOOK_MAX_BYTES);
    expect((await t.hook(edge, await sign(edge))).status).toBe(200);
  });

  it('acknowledges other webhooks and does nothing', async () => {
    const { key, sign } = await signer();
    for (const raw of [update('PENDING_EXPIRATION', 'item-abc', 'ITEM'), update('INITIAL_UPDATE'), '{"webhook_type":"TRANSACTIONS"}', 'not json']) {
      forgetKeys();
      const t = setup();
      t.b.key = key;
      t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
      const res = await t.hook(raw, await sign(raw));
      expect(res).toEqual({ status: 200, json: { ok: true } });
      expect(t.paths()).toEqual(['/webhook_verification_key/get']);
      expect(t.w.rows).toEqual([]);
    }
  });

  it('handles a bank it does not know without touching anything', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const raw = update('DEFAULT_UPDATE', 'item-nobody');
    expect((await t.hook(raw, await sign(raw))).status).toBe(200);
    expect(t.paths()).toEqual(['/webhook_verification_key/get']);
    expect(t.logs).toEqual(['webhook: no such bank here']);
  });
});

describe('what a purchase webhook does', () => {
  it('keeps only purchases a spending tab counts, marked posted or pending, and writes the balance', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.b.transactions = [
      buy('t1', '2026-12-05', 6.5, 'CORNER SHOP 123456'),
      buy('t2', '2026-12-07', 4, 'CORNER SHOP', { pending: true, authorized_datetime: '2026-12-07T20:15:00Z' }),
      buy('t3', '2026-12-06', 80, 'BIG GROCER'),
      buy('t4', '2026-12-03', 5, 'CORNER SHOP'), // before the tab began
      buy('t5', '2026-12-06', -20, 'CORNER SHOP REFUND'), // money in
    ];
    for (const code of ['DEFAULT_UPDATE', 'SYNC_UPDATES_AVAILABLE']) {
      const raw = update(code);
      expect((await t.hook(raw, await sign(raw))).status).toBe(200);
    }
    expect(t.w.rows.map((r) => [r.date, r.amountCents, r.description, r.batch, r.categoryId, r.boughtAt])).toEqual([
      ['2026-12-05', -650, 'CORNER SHOP ####', BANK_BATCH, 'cat-1', undefined],
      ['2026-12-07', -400, 'CORNER SHOP', PENDING_BATCH, 'cat-1', '2026-12-07T20:15:00.000Z'],
    ]);
    expect(t.w.rows.every((r) => r.source === 'import' && r.accountNickname === 'Checking' && r.dedupeKey === `bank:${r.id}`)).toBe(true);
    expect(JSON.stringify(t.w.rows)).not.toMatch(/t1|t2|acct-1|tok-1|item-abc/);
    // the balance comes with the purchases
    expect(t.w.appAccounts[0]).toMatchObject({ balance_cents: 43210, balance_as_of: '2026-12-08T11:00' });
    expect(Date.parse(t.w.appAccounts[0].updated_at)).toBeGreaterThan(Date.parse('2026-12-08T15:00:00.000Z'));
    // the webhook itself never nudges the bank again
    expect(t.paths()).not.toContain('/transactions/refresh');
    expect(t.logs.join('\n')).not.toMatch(/tok-1|item-abc|acct-1|CORNER/);
  });

  it('keeps one entry when a pending purchase posts, and follows a new amount', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const raw = update();
    t.b.transactions = [buy('p1', '2026-12-05', 20, 'CORNER SHOP', { pending: true })];
    await t.hook(raw, await sign(raw));
    const id = t.w.rows[0].id;
    t.b.transactions = [buy('t9', '2026-12-05', 23.5, 'CORNER SHOP', { pending_transaction_id: 'p1' })];
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0]).toMatchObject({ id, amountCents: -2350, batch: BANK_BATCH });
    // the amount changed, so the app places it on its week again
    expect(t.w.droppedMatches).toEqual([id]);
    // nothing new: nothing is written
    const stamp = t.w.rows[0].updatedAt;
    await t.hook(raw, await sign(raw));
    expect(t.w.rows[0].updatedAt).toBe(stamp);
  });

  it('takes out a pending purchase the bank dropped, leaves a deleted one deleted, and skips a settled week', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    const raw = update();
    t.b.transactions = [buy('p1', '2026-12-05', 1, 'CORNER SHOP', { pending: true }), buy('t2', '2026-12-06', 6.5, 'CORNER SHOP')];
    await t.hook(raw, await sign(raw));
    const [hold, real] = t.w.rows.map((r) => r.id);
    t.b.transactions = [buy('t2', '2026-12-06', 6.5, 'CORNER SHOP')];
    await t.hook(raw, await sign(raw));
    expect(t.w.rows.map((r) => [r.id, !!r.deleted])).toEqual([[hold, true], [real, false]]);
    // someone deleted the real one in the app: it does not come back
    t.w.rows[1].deleted = true;
    await t.hook(raw, await sign(raw));
    expect(t.w.rows.filter((r) => !r.deleted)).toEqual([]);
    // a week marked paid by hand is not a tab week
    const s = setup();
    s.b.key = key;
    s.w.settled = [weekKey('bill-snacks', FRI)];
    s.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
    await s.hook(raw, await sign(raw));
    expect(s.w.rows).toEqual([]);
  });

  it('writes no balance when the household has more than one account in the app', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.w.appAccounts.push({ ...t.w.appAccounts[0], id: 'app-2' });
    const raw = update();
    await t.hook(raw, await sign(raw));
    expect(t.w.appAccounts.map((a) => a.balance_cents)).toEqual([50000, 50000]);
  });
});

describe('the phone and the server make the same entries', () => {
  const snacks: Obligation = {
    id: randomId(), name: 'Snacks', kind: 'expense', amountCents: cents(40), amountStatus: 'estimate',
    schedule: { type: 'weekly', date: FRI }, includeInForecast: true, review: 'done', status: 'active',
    startDate: '2026-11-20', notes: '', tabFrom: '2026-12-06', matchWords: ['CORNER SHOP', 'shop'], categoryId: randomId(),
  };
  const power: Obligation = { ...snacks, id: randomId(), name: 'Car power', matchWords: ['VOLT FASTCHARGE'], categoryId: undefined, tabFrom: FRI, startDate: FRI };
  // a bill as the server reads it: through the same row the app writes
  const ruleOf = (ob: Obligation): TabRule => {
    const row = toRow('obligations', ob as never, HOME);
    return { id: ob.id, categoryId: row.category_id as string | null, words: row.match_words as string[], anchor: row.schedule_date as string, startDate: row.start_date as string, tabFrom: row.tab_from as string };
  };

  it('for the same purchases: same ids, same rows', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.w.rules = [ruleOf(snacks), ruleOf(power)];
    let app: AppData = [snacks, power].reduce((d, b) => upsert(d, 'obligations', b), seed());
    app = setOccurrenceStatus(app, power.id, FRI, 'paid');
    t.w.settled = [weekKey(power.id, FRI)];
    t.b.transactions = [
      buy('a', '2026-12-05', 6.5, 'CORNER SHOP 99999 TOWN', { authorized_datetime: '2026-12-05T19:01:02Z' }),
      buy('b', '2026-12-07', 12, 'THE SHOPPE', { pending: true }),
      buy('c', '2026-12-06', 9, 'VOLT FASTCHARGE'), // its week was marked paid by hand
      buy('d', '2026-12-08', 30, 'VOLT MOTORS LOAN'),
      buy('e', '2026-11-28', 3, 'CORNER SHOP'), // before the tab's first week
      buy('f', '2026-12-08', 2.25, 'corner shop', { authorized_datetime: '2026-12-08T00:00:00Z' }), // a date with no real time
    ];
    // the phone asks and gets the list
    const asked = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    const phone = takePurchases(app, asked.json.purchases, '2026-12-08');
    // the server is told, and reads the same list
    const raw = update();
    await t.hook(raw, await sign(raw));
    const strip = ({ updatedAt: _a, updatedBy: _b, ...rest }: Record<string, unknown>) => rest;
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    const fromPhone = phone.data.transactions.map((r) => strip(r as never)).sort(byId as never);
    const fromServer = t.w.rows.map((r) => strip(r as never)).sort(byId as never);
    // the server keeps the purchases a tab counts; the phone keeps those the same way, and every other charge too
    const kept = new Set(fromServer.map((r) => r.id));
    expect(fromPhone.filter((r) => kept.has(r.id as string))).toEqual(fromServer);
    expect(fromServer.map((r) => r.description).sort()).toEqual(['CORNER SHOP #### TOWN', 'THE SHOPPE', 'corner shop']);
    expect(fromPhone).toHaveLength(6);
    // whoever is second finds nothing to do
    expect(takePurchases({ ...app, transactions: t.w.rows.map(({ updatedAt: _u, deleted: _d, ...r }) => r) as never }, asked.json.purchases, '2026-12-08'))
      .toMatchObject({ added: 3, changed: 0, removed: 0 });
  });

  it('agree on where a tab begins and which week a day is in', () => {
    for (const ob of [snacks, power, { ...snacks, tabFrom: '2026-11-01' }, { ...snacks, startDate: '2026-12-09', tabFrom: FRI }]) {
      expect(firstRuleWeek(ruleOf(ob))).toBe(firstTabWeek(ob));
      for (const day of ['2026-11-27', '2026-12-03', '2026-12-04', '2026-12-10', '2026-12-11']) {
        expect(ruleWeekStart(ruleOf(ob).anchor, day)).toBe(tabWeekStart(ob, day));
      }
    }
  });
});

describe('every request but the webhook needs a sign-in and a household', () => {
  const actions = [
    { action: 'status' }, { action: 'link-token' }, { action: 'link-token', bankId: 'bank-1' }, { action: 'connect', publicToken: 'public' },
    { action: 'signed-in-again', bankId: 'bank-1', appAccountId: 'app-1' }, { action: 'set-counts', accountId: 'acct-row', counts: false, appAccountId: 'app-1' },
    { action: 'set-sync-charges', accountId: 'acct-row', sync: false },
    { action: 'refresh', force: true, appAccountId: 'app-1', purchases: true }, { action: 'disconnect', bankId: 'bank-1' },
    { action: 'webhook' }, { action: 'nonsense' }, {},
  ];

  it('refuses no sign-in, a bad sign-in and someone outside a household, before doing anything', async () => {
    for (const body of actions) {
      for (const [token, status] of [[null, 401], ['', 401], ['forged', 401], ['stranger', 403]] as const) {
        const t = setup();
        const before = JSON.stringify(t.w);
        const res = await t.call(body, token);
        expect(res.status, `${JSON.stringify(body)} with ${token}`).toBe(status);
        expect(Object.keys(res.json)).toEqual(['error']);
        expect(t.paths()).toEqual([]);
        expect(JSON.stringify(t.w)).toBe(before);
      }
    }
  });

  it('does not take "webhook" in the body for the webhook', async () => {
    const t = setup();
    expect((await t.call({ action: 'webhook', webhook_type: 'TRANSACTIONS', webhook_code: 'DEFAULT_UPDATE', item_id: 'item-abc' })).status).toBe(400);
    expect((await t.call({ action: 'webhook', webhook_type: 'TRANSACTIONS', webhook_code: 'DEFAULT_UPDATE', item_id: 'item-abc' }, null)).status).toBe(401);
  });

  it('still answers a signed-in member, with no token or service id in the answer', async () => {
    const t = setup();
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.status).toBe(200);
    expect(res.json.banks[0]).toMatchObject({ id: 'bank-1', name: 'Sample Bank' });
    expect(res.json.wrote).toBe(true);
    expect(JSON.stringify(res.json)).not.toMatch(/tok-1|item-abc|acct-1/);
  });
});

describe('asking the bank to look now', () => {
  it('asks before reading, points the webhook here, and does it once per five minutes', async () => {
    const t = setup();
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    const first = t.paths();
    expect(first.indexOf('/transactions/refresh')).toBeGreaterThanOrEqual(0);
    expect(first.indexOf('/transactions/refresh')).toBeLessThan(first.indexOf('/transactions/get'));
    expect(t.b.webhook).toBe(HOOK);
    expect(t.logs).toContain('webhook: now points at this function');
    expect(t.logs).toContain('ask bank: ok');
    // a second tap a minute later still reads, but does not ask again
    t.b.calls.length = 0;
    t.clock.now = new Date(NOW.getTime() + 60 * 1000);
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(t.paths()).toEqual(['/accounts/balance/get', '/transactions/get']);
    // five minutes after that read, it asks again; the webhook is already right, so it is left alone
    t.b.calls.length = 0;
    t.clock.now = new Date(NOW.getTime() + 6 * 60 * 1000 + 1000);
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1' });
    expect(t.paths()).toEqual(['/transactions/refresh', '/item/get', '/accounts/balance/get']);
    expect(mayAskBank('2026-12-08T17:55:00Z', NOW)).toBe(true);
    expect(mayAskBank('2026-12-08T17:55:01Z', NOW)).toBe(false);
    expect(mayAskBank(null, NOW)).toBe(true);
  });

  it('asks once when several requests arrive together', async () => {
    const t = setup();
    const body = { action: 'refresh', force: true, appAccountId: 'app-1', purchases: true };
    const post = () => handle(new Request(URL_, { method: 'POST', headers: { Authorization: 'Bearer good' }, body: JSON.stringify(body) }), t.deps);
    const answers = await Promise.all([post(), post(), post()]);
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
    // every one of them still read the balance and the purchases
    expect(t.paths().filter((p) => p === '/transactions/get')).toHaveLength(3);
    // but the bank was asked to look once, and the webhook was checked once
    expect(t.paths().filter((p) => p === '/transactions/refresh')).toHaveLength(1);
    expect(t.paths().filter((p) => p === '/item/get')).toHaveLength(1);
  });

  it('takes the turn before it asks, so a slow or failing ask is not repeated', async () => {
    const t = setup();
    const order: string[] = [];
    const claim = t.deps.store.claimAsk;
    t.deps.store.claimAsk = async (...args) => { const won = await claim(...args); order.push(`claim ${won}`); return won; };
    const plaid = t.deps.plaid;
    t.deps.plaid = async (path, body) => { order.push(path); return plaid(path, body); };
    t.b.refuse = { '/transactions/refresh': 'TRANSACTIONS_LIMIT' };
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1' });
    expect(order.slice(0, 2)).toEqual(['claim true', '/transactions/refresh']);
    // the refused ask still used up the turn: a retry a minute later does not ask again
    order.length = 0;
    t.clock.now = new Date(NOW.getTime() + 60 * 1000);
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1' });
    expect(order).toEqual(['/accounts/balance/get']);
  });

  it('carries on when the bank link service refuses to look, and notes only the code', async () => {
    const t = setup();
    t.b.refuse = { '/transactions/refresh': 'INVALID_PRODUCT', '/item/get': 'ITEM_NOT_FOUND' };
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.status).toBe(200);
    expect(res.json.purchases.rows).toHaveLength(1);
    expect(res.json.wrote).toBe(true);
    expect(res.json.lastError).toBe('');
    // the pull's own count line is checked on its own, further down
    expect(t.logs.filter((l) => !l.startsWith('charges: '))).toEqual(['webhook: could not be set, ITEM_NOT_FOUND', 'ask bank: INVALID_PRODUCT']);
  });

  it('tells a new bank where to send webhooks when it is connected', async () => {
    const t = setup();
    await t.call({ action: 'link-token' });
    expect(t.b.calls[0].body).toMatchObject({ webhook: HOOK, products: ['transactions'] });
    // signing in again to a bank changes nothing about its webhook
    t.b.calls.length = 0;
    await t.call({ action: 'link-token', bankId: 'bank-1' });
    expect(t.b.calls[0].body.webhook).toBeUndefined();
  });
});

describe('the list of charges a phone gets', () => {
  it('holds charges and deposits of the ticked accounts only, and nothing the bank link service calls them by', async () => {
    const t = setup();
    t.w.accounts.push({ id: 'acct-row-2', household_id: HOME, item_id: 'bank-1', link_account: 'acct-2', label: 'Savings', kind: 'savings', counts: false, last_cents: 900, last_at: null });
    t.b.unfiltered = true; // even if the service sends everything
    t.b.transactions = [
      buy('t1', '2026-12-05', 6.5, 'CORNER SHOP 123456'),
      buy('t2', '2026-12-06', -250, 'PAY DAY CO'),
      buy('t3', '2026-12-07', 4, 'BEAN HUT', { pending: true }),
      { ...buy('t4', '2026-12-06', 99, 'FROM THE OTHER ACCOUNT'), account_id: 'acct-2' },
      { ...buy('t5', '2026-12-06', 12, 'RAW FIELDS'), mask: '7777', account_owner: 'someone', payment_meta: { reference_number: 'ref' }, location: { address: 'a street' } } as never,
    ];
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.status).toBe(200);
    const rows = res.json.purchases.rows as Record<string, unknown>[];
    expect(rows.map((r) => [r.date, r.cents, r.description, r.pending, r.account])).toEqual([
      ['2026-12-05', 650, 'CORNER SHOP ####', false, 'Checking'],
      ['2026-12-06', -25000, 'PAY DAY CO', false, 'Checking'],
      ['2026-12-06', 1200, 'RAW FIELDS', false, 'Checking'],
      ['2026-12-07', 400, 'BEAN HUT', true, 'Checking'],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0])) || 0));
    for (const row of rows) expect(Object.keys(row).every((k) => ['id', 'date', 'cents', 'description', 'pending', 'account', 'at'].includes(k))).toBe(true);
    expect(JSON.stringify(res.json)).not.toMatch(/tok-1|item-abc|acct-1|acct-2|"t[1-5]"|7777|mask|someone|reference|street|transaction_id|account_id/);
    // the service was asked for the ticked account only
    expect(t.b.calls.find((c) => c.path === '/transactions/get')!.body.options).toMatchObject({ account_ids: ['acct-1'] });
  });

  it('still answers, with the list, when asked again inside the gap between bank checks', async () => {
    const t = setup();
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
    const first = await t.call({ action: 'refresh', appAccountId: 'app-1', purchases: true });
    t.clock.now = new Date(NOW.getTime() + 60 * 1000);
    const second = await t.call({ action: 'refresh', appAccountId: 'app-1', purchases: true });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.json.purchases.rows).toEqual(first.json.purchases.rows);
    // the bank was nudged once, and balances were fetched once
    expect(t.paths().filter((p) => p === '/transactions/refresh')).toHaveLength(1);
    expect(t.paths().filter((p) => p === '/accounts/balance/get')).toHaveLength(1);
  });

  it('answers without a list, and still writes the balance, when the charges cannot be read', async () => {
    const t = setup();
    t.b.refuse['/transactions/get'] = 'PRODUCT_NOT_READY';
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.status).toBe(200);
    expect(res.json.purchases).toBeUndefined();
    expect(typeof res.json.purchaseError).toBe('string');
    expect(res.json.wrote).toBe(true);
    expect(t.w.rows).toEqual([]);
  });

  it('keeps a match to a bill when a tab purchase it never placed changes, and drops only tab matches', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP', { pending: true })];
    let raw = update();
    await t.hook(raw, await sign(raw));
    t.b.transactions = [buy('t9', '2026-12-05', 7.25, 'CORNER SHOP', { pending_transaction_id: 't1' })];
    raw = update();
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0]).toMatchObject({ amountCents: -725, batch: BANK_BATCH });
    expect(t.w.droppedFor).toEqual([['bill-snacks']]);
  });
});

describe('a charge that was typed in by hand before the bank reported it', () => {
  const typed = (id: string, date: string, dollars: number, n: number) => ({
    id, date, amountCents: -Math.round(dollars * 100), note: '', description: 'Corner Shop', source: 'import' as const, accountNickname: '',
    dedupeKey: `manual:${date}-corner-shop-${n}`, batch: 'Manual, pending', categoryId: 'cat-hand', updatedAt: '2026-12-07T12:00:00.000Z',
  });

  it('is replaced in place by the server, once, and followed when it posts', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.w.rows.push(typed('row-hand', '2026-12-06', 6.5, 1));
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP 123456', { pending: true })];
    let raw = update();
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0]).toMatchObject({ id: 'row-hand', date: '2026-12-05', amountCents: -650, description: 'CORNER SHOP ####', batch: PENDING_BATCH, categoryId: 'cat-hand' });
    expect(t.w.rows[0].dedupeKey).toMatch(/^bank:[0-9a-f-]{36}$/);
    // told again: nothing more
    raw = update('SYNC_UPDATES_AVAILABLE');
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    // it posts with a tip: the same entry follows
    t.b.transactions = [buy('t9', '2026-12-05', 7.5, 'CORNER SHOP 123456', { pending_transaction_id: 't1' })];
    raw = update();
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0]).toMatchObject({ id: 'row-hand', amountCents: -750, batch: BANK_BATCH, categoryId: 'cat-hand' });
    expect(t.logs.join('\n')).toMatch(/1 typed in before/);
  });

  it('takes over a bank entry that was already kept when it was typed in, unless that entry is matched', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP 123456')];
    let raw = update();
    await t.hook(raw, await sign(raw));
    const bankId = t.w.rows[0].id;
    // matched (it is on its tab week): typing it in again changes nothing
    t.w.matchedRows = [bankId];
    t.w.rows.push(typed('row-hand', '2026-12-06', 6.5, 1));
    raw = update('SYNC_UPDATES_AVAILABLE');
    await t.hook(raw, await sign(raw));
    expect(t.w.rows.filter((r) => !r.deleted).map((r) => r.id).sort()).toEqual([bankId, 'row-hand'].sort());
    // matched to nothing: the hand-entered entry takes the purchase and the bank's own entry goes
    t.w.matchedRows = [];
    raw = update();
    await t.hook(raw, await sign(raw));
    const live = t.w.rows.filter((r) => !r.deleted);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ id: 'row-hand', date: '2026-12-05', description: 'CORNER SHOP ####', dedupeKey: `bank:${bankId}`, batch: BANK_BATCH, categoryId: 'cat-hand' });
    // told again: still one
    raw = update('SYNC_UPDATES_AVAILABLE');
    await t.hook(raw, await sign(raw));
    expect(t.w.rows.filter((r) => !r.deleted)).toHaveLength(1);
  });

  it('agrees with the phone: whoever is second finds nothing to do', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.w.rows.push(typed('row-hand', '2026-12-06', 6.5, 1));
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
    const asked = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    const raw = update();
    await t.hook(raw, await sign(raw));
    const app: AppData = { ...seed(), transactions: t.w.rows.map(({ updatedAt: _u, deleted: _d, ...r }) => r) as never };
    expect(takePurchases(app, asked.json.purchases, '2026-12-08')).toMatchObject({ added: 0, changed: 0, removed: 0, replaced: 0 });
  });
});

describe('what a pull came to, in the log', () => {
  it('says, per ticked account, how many came back, how many were pending, how many were kept and why the rest were not', async () => {
    const t = setup();
    t.w.accounts.push({ id: 'acct-row-2', household_id: HOME, item_id: 'bank-1', link_account: 'acct-2', label: 'Spare 123456 Account', kind: 'checking', counts: true, last_cents: 900, last_at: null });
    t.w.accounts.push({ id: 'acct-row-3', household_id: HOME, item_id: 'bank-1', link_account: 'acct-3', label: 'Not Ticked', kind: 'checking', counts: false, last_cents: 900, last_at: null });
    t.b.transactions = [
      buy('tx-secret-1', '2026-12-05', 61.23, 'CORNER SHOP 123456'),
      buy('tx-secret-2', '2026-12-06', 47.89, 'BEAN HUT', { pending: true }),
      buy('tx-secret-3', '2026-12-06', 47.89, 'BEAN HUT', { pending_transaction_id: 'tx-secret-2' }),
      buy('tx-secret-4', '2026-12-06', 0, 'NOTHING'),
      { ...buy('tx-secret-5', '2026-12-06', 12, 'NO DAY'), date: '', authorized_date: null } as never,
      { ...buy('tx-secret-6', '2026-12-07', 33.33, 'OTHER PLACE', { pending: true }), account_id: 'acct-2' },
    ];
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.status).toBe(200);
    const lines = t.logs.filter((l) => l.startsWith('charges: '));
    expect(lines).toEqual([
      'charges: Checking: 5 returned, 1 pending, 2 kept, 3 dropped (zero amount 1, no date 1, pending copy of a posted one 1)',
      'charges: Spare •••••• Account: 1 returned, 1 pending, 1 kept, 0 dropped',
    ]);
    // nicknames and counts only: no ids, no account numbers, no amounts, no descriptions
    const text = lines.join('\n');
    expect(text).not.toMatch(/tx-secret|acct-|tok|\d{4,}|\d\.\d|61|47|33|CORNER|BEAN|OTHER/);
    expect(text).not.toMatch(/Not Ticked/);
  });

  it('logs a ticked account that had nothing, and never anything about one that is not ticked', async () => {
    const t = setup();
    await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(t.logs.filter((l) => l.startsWith('charges: '))).toEqual(['charges: Checking: 0 returned, 0 pending, 0 kept, 0 dropped']);
  });
});

describe('an account whose charges are switched off', () => {
  const second = { id: 'acct-row-2', household_id: HOME, item_id: 'bank-1', link_account: 'acct-2', label: 'Spare', kind: 'checking', counts: true, last_cents: 900, last_at: null };
  const both = () => [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP'), { ...buy('t2', '2026-12-06', 9, 'BEAN HUT'), account_id: 'acct-2' }];

  it('says each ticked account syncs until it is switched off: empty behaves like on', async () => {
    const t = setup();
    t.w.accounts.push({ ...second });
    t.b.transactions = both();
    const first = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(first.json.banks[0].accounts.map((a: { label: string; syncCharges: boolean }) => [a.label, a.syncCharges])).toEqual([['Checking', true], ['Spare', true]]);
    expect(first.json.purchases.rows.map((r: { account: string }) => r.account).sort()).toEqual(['Checking', 'Spare']);
    // true is the same as empty
    await t.call({ action: 'set-sync-charges', accountId: 'acct-row-2', sync: true });
    const on = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(on.json.purchases.rows).toHaveLength(2);
  });

  it('is skipped: nothing is asked for, read, logged or kept for it, while its balance still counts', async () => {
    const t = setup();
    t.w.accounts.push({ ...second });
    t.b.transactions = both();
    const off = await t.call({ action: 'set-sync-charges', accountId: 'acct-row-2', sync: false });
    expect(off.status).toBe(200);
    expect(off.json.banks[0].accounts.map((a: { label: string; counts: boolean; syncCharges: boolean }) => [a.label, a.counts, a.syncCharges])).toEqual([['Checking', true, true], ['Spare', true, false]]);
    t.b.unfiltered = true; // even if the service sent everything
    t.logs.length = 0;
    const res = await t.call({ action: 'refresh', force: true, appAccountId: 'app-1', purchases: true });
    expect(res.json.purchases.rows.map((r: { account: string }) => r.account)).toEqual(['Checking']);
    const asked = t.b.calls.filter((c) => c.path === '/transactions/get').map((c) => (c.body.options as { account_ids: string[] }).account_ids);
    expect(asked.every((ids) => ids.length === 1 && ids[0] === 'acct-1')).toBe(true);
    expect(t.logs.filter((l) => l.startsWith('charges: '))).toEqual(['charges: Checking: 1 returned, 0 pending, 1 kept, 0 dropped']);
    // the balance goes by the tick alone: the account is still ticked and still refreshed
    expect(t.w.accounts.find((a) => a.id === 'acct-row-2')).toMatchObject({ counts: true, sync_charges: false });
    expect(t.b.calls.some((c) => c.path === '/accounts/balance/get')).toBe(true);
    expect(res.json.banks[0].accounts.find((a: { label: string }) => a.label === 'Spare').counts).toBe(true);
  });

  it('switching it off touches only that account, and never its tick', async () => {
    const t = setup();
    t.w.accounts.push({ ...second });
    const before = JSON.stringify(t.w.accounts[0]);
    await t.call({ action: 'set-sync-charges', accountId: 'acct-row-2', sync: false });
    expect(JSON.stringify(t.w.accounts[0])).toBe(before);
    expect(syncsCharges({ counts: true, sync_charges: null })).toBe(true);
    expect(syncsCharges({ counts: true })).toBe(true);
    expect(syncsCharges({ counts: true, sync_charges: false })).toBe(false);
    expect(syncsCharges({ counts: false, sync_charges: true })).toBe(false);
  });

  it('a purchase that was deleted here is never kept again by the server', async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.b.transactions = [buy('t1', '2026-12-05', 6.5, 'CORNER SHOP')];
    let raw = update();
    await t.hook(raw, await sign(raw));
    expect(t.w.rows.filter((r) => !r.deleted)).toHaveLength(1);
    t.w.rows[0].deleted = true;
    raw = update('SYNC_UPDATES_AVAILABLE');
    await t.hook(raw, await sign(raw));
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0].deleted).toBe(true);
  });
});

describe('a pending purchase on the server', () => {
  const ready = async () => {
    const { key, sign } = await signer();
    const t = setup();
    t.b.key = key;
    t.w.rules = [{ id: 'bill-snacks', categoryId: 'cat-snacks', words: ['CORNER SHOP'], anchor: FRI, startDate: FRI, tabFrom: FRI }];
    const news = async (list: Reported[]) => {
      t.b.transactions = list;
      const raw = update();
      await t.hook(raw, await sign(raw));
    };
    return { t, news };
  };
  const live = (t: { w: World }) => t.w.rows.filter((r) => !r.deleted);

  it('is kept once, and posts in place when the posted one comes with a new id and no link', async () => {
    const { t, news } = await ready();
    await news([buy('p1', '2026-12-05', 6.5, 'CORNER SHOP', { pending: true })]);
    await news([buy('p1', '2026-12-05', 6.5, 'CORNER SHOP', { pending: true })]);
    expect(live(t)).toHaveLength(1);
    const { id } = live(t)[0];
    expect(live(t)[0]).toMatchObject({ batch: PENDING_BATCH, dedupeKey: `bank:${id}`, categoryId: 'cat-snacks' });
    t.w.rows[0].categoryId = 'cat-hand';
    await news([buy('t9', '2026-12-06', 7, 'CORNER SHOP')]);
    expect(t.w.rows).toHaveLength(1);
    expect(t.w.rows[0]).toMatchObject({ id, date: '2026-12-06', amountCents: -700, batch: BANK_BATCH, categoryId: 'cat-hand' });
    expect(t.w.rows[0].dedupeKey).not.toBe(`bank:${id}`);
    expect(t.w.rows[0].dedupeKey.startsWith('bank:')).toBe(true);
    // its day and amount changed: it is placed on its week again
    expect(t.w.droppedMatches).toEqual([id]);
    // the next news finds it by its key
    const before = JSON.stringify(t.w.rows);
    await news([buy('t9', '2026-12-06', 7, 'CORNER SHOP')]);
    expect(JSON.stringify(t.w.rows)).toBe(before);
  });

  it('a dropped hold is taken out on a good pull, and left alone on an empty or failed one', async () => {
    const { t, news } = await ready();
    await news([buy('p1', '2026-12-05', 1, 'CORNER SHOP', { pending: true })]);
    expect(live(t)).toHaveLength(1);
    // the bank answers with nothing at all
    await news([]);
    expect(live(t)).toHaveLength(1);
    // the bank cannot be read
    t.b.refuse['/transactions/get'] = 'ITEM_LOGIN_REQUIRED';
    await news([buy('t2', '2026-12-06', 30, 'HARDWARE BARN')]);
    expect(live(t)).toHaveLength(1);
    delete t.b.refuse['/transactions/get'];
    // a good pull with the account's other purchases, and the hold not among them
    await news([buy('t2', '2026-12-06', 30, 'HARDWARE BARN')]);
    expect(live(t)).toHaveLength(0);
    expect(t.w.rows).toHaveLength(1);
    // reported again later: it stays deleted
    await news([buy('p1', '2026-12-05', 1, 'CORNER SHOP', { pending: true }), buy('t2', '2026-12-06', 30, 'HARDWARE BARN')]);
    expect(live(t)).toHaveLength(0);
    expect(t.w.rows).toHaveLength(1);
  });

  it('logs nicknames and counts only: no ids, no amounts, no descriptions', async () => {
    const { t, news } = await ready();
    await news([buy('tx-secret-1', '2026-12-05', 47.89, 'CORNER SHOP', { pending: true })]);
    await news([buy('tx-secret-2', '2026-12-06', 51.23, 'CORNER SHOP')]);
    expect(t.logs.length).toBeGreaterThan(3);
    for (const line of t.logs) {
      expect(line).not.toMatch(/secret|CORNER|47|51|89|23|acct-|item-|tok/);
      expect(line).toMatch(/^(charges: Checking: \d+ returned, \d+ pending, \d+ kept, \d+ dropped|webhook: \d+ added, \d+ changed, \d+ removed, \d+ typed in before, balance (written|as it was))$/);
    }
  });
});
