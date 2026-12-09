import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { bankLine, countedCents, type BankStatus } from '../src/lib/bank';
import {
  balanceCents, denverWall, dueForRefresh, maskDigits, REFRESH_GAP_MS, shouldWrite, toCents, totalCents,
} from '../supabase/functions/house-budget-bank/logic';

describe('what the bank reports', () => {
  test('dollars become whole cents, with no drift', () => {
    expect(toCents(12.34)).toBe(1234);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(1.005)).toBe(100);
    expect(toCents(-45.5)).toBe(-4550);
    expect(toCents(null)).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
  });

  test('a cash account counts what is available, and falls back to the current balance', () => {
    expect(balanceCents({ type: 'depository', balances: { available: 80, current: 100 } })).toBe(8000);
    expect(balanceCents({ type: 'depository', balances: { available: null, current: 100 } })).toBe(10000);
    expect(balanceCents({ type: 'depository', balances: {} })).toBeNull();
    expect(balanceCents({ balances: { available: 5 } })).toBe(500);
  });

  test('a card or loan counts as money owed', () => {
    expect(balanceCents({ type: 'credit', balances: { available: 900, current: 100 } })).toBe(-10000);
    expect(balanceCents({ type: 'loan', balances: { current: 2500.5 } })).toBe(-250050);
    expect(balanceCents({ type: 'credit', balances: { available: 900 } })).toBeNull();
  });

  test('no digit of an account name is ever kept', () => {
    expect(maskDigits('Everyday Checking ...4321')).toBe('Everyday Checking ...••••');
    expect(maskDigits('  Spending  ')).toBe('Spending');
    expect(maskDigits(null)).toBe('');
    expect(maskDigits('Plan 360 x9')).not.toMatch(/\d/);
  });
});

describe('the total that becomes the balance', () => {
  test('only ticked accounts count', () => {
    expect(totalCents([{ counts: true, cents: 5000 }, { counts: false, cents: 99999 }, { counts: true, cents: -1200 }])).toBe(3800);
  });
  test('nothing ticked, or a ticked account with no figure: the balance is left alone', () => {
    expect(totalCents([{ counts: false, cents: 5000 }])).toBeNull();
    expect(totalCents([])).toBeNull();
    expect(totalCents([{ counts: true, cents: 5000 }, { counts: true, cents: null }])).toBeNull();
  });
  test('the app adds it up the same way', () => {
    const status: BankStatus = {
      refreshedAt: null, lastError: '',
      banks: [
        { id: 'a', name: 'First', needsSignIn: false, accounts: [{ id: 'x', label: 'Spending', kind: 'checking', counts: true, cents: 5000, at: null }] },
        { id: 'b', name: 'Second', needsSignIn: false, accounts: [{ id: 'y', label: 'Saving', kind: 'savings', counts: false, cents: 700, at: null }, { id: 'z', label: 'Card', kind: 'credit card', counts: true, cents: -1200, at: null }] },
      ],
    };
    expect(countedCents(status)).toBe(3800);
    expect(bankLine(status)).toBe('The balance comes from 2 bank accounts.');
    status.banks[1].accounts[1].counts = false;
    expect(bankLine(status)).toBe('The balance comes from 1 bank account.');
    status.banks[0].accounts[0].counts = false;
    expect(countedCents(status)).toBeNull();
    expect(bankLine(status)).toBe('Tick the accounts that make up your balance.');
    status.banks[0].needsSignIn = true;
    expect(bankLine(status)).toBe('A bank needs you to sign in again.');
    expect(bankLine({ banks: [], refreshedAt: null, lastError: '' })).toBe('');
    expect(bankLine(null)).toBe('');
  });
});

describe('when to fetch and when to write', () => {
  test('"balance as of" is Denver wall time, summer and winter', () => {
    expect(denverWall(new Date('2026-07-04T18:05:00Z'))).toBe('2026-07-04T12:05');
    expect(denverWall(new Date('2026-12-01T06:30:00Z'))).toBe('2026-11-30T23:30');
    expect(denverWall(new Date('2026-12-01T07:00:00Z'))).toBe('2026-12-01T00:00');
  });
  test('balances are fetched no more often than the gap, unless asked', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(dueForRefresh(null, now)).toBe(true);
    expect(dueForRefresh(new Date(now.getTime() - REFRESH_GAP_MS + 1000).toISOString(), now)).toBe(false);
    expect(dueForRefresh(new Date(now.getTime() - REFRESH_GAP_MS).toISOString(), now)).toBe(true);
    expect(dueForRefresh(now.toISOString(), now, true)).toBe(true);
  });
  test('the balance is written for a new amount or a new day, not otherwise', () => {
    expect(shouldWrite(5000, '2026-12-01T08:00', 5000, '2026-12-01T08:14')).toBe(false);
    // the same amount still gets a fresh "as of" once it is a quarter of an hour old
    expect(shouldWrite(5000, '2026-12-01T08:00', 5000, '2026-12-01T08:15')).toBe(true);
    expect(shouldWrite(5000, '2026-12-01T08:00', 4999, '2026-12-01T15:00')).toBe(true);
    expect(shouldWrite(5000, '2026-11-30T23:59:00', 5000, '2026-12-01T00:01')).toBe(true);
  });
});

describe('the server side keeps bank links out of reach', () => {
  const sql = readFileSync('supabase/sql/0002_bank_links.sql', 'utf8');
  const code = sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
  const fn = readFileSync('supabase/functions/house-budget-bank/index.ts', 'utf8');
  const serve = readFileSync('supabase/functions/house-budget-bank/serve.ts', 'utf8');

  test('the tables are locked: row level security on, no policy, nothing for signed-in people', () => {
    for (const table of ['bank_items', 'bank_accounts', 'bank_state']) {
      expect(code).toContain(`alter table house_budget.${table} enable row level security`);
      expect(code).toContain(`revoke all on table house_budget.${table} from anon, authenticated`);
    }
    expect(code).not.toMatch(/create policy/i);
    expect(code).not.toMatch(/\bto (anon|authenticated)\b/);
    expect(code).not.toMatch(/supabase_realtime/); // never broadcast
  });

  test('the script touches only our schema and is one transaction', () => {
    expect(code).not.toMatch(/\bpublic\./);
    expect(code).not.toMatch(/\b(drop|truncate|delete from|alter (function|policy|role|database|default|schema)|alter table (?!house_budget\.))\b/i);
    for (const m of code.matchAll(/\b(?:on|table|references) ([a-z_]+)\.[a-z_]+/g)) expect(m[1]).toBe('house_budget');
    expect(sql).toMatch(/\nbegin;\n[\s\S]*\ncommit;\s*$/);
  });

  test('the function answers with our own ids only, and holds no key', () => {
    // what the app is sent is built in one place: no token and no id from the bank link service in it
    const answer = /async function status\([\s\S]*?\n}\n/.exec(serve)![0];
    expect(answer).not.toMatch(/access_token|link_item|link_account/);
    expect(fn).toContain("schema: 'house_budget'");
    expect(fn).not.toMatch(/\.schema\(/); // never reaches into another schema
    expect(fn).toMatch(/Deno\.env\.get\('PLAID_SECRET'\)/);
    expect(fn + serve).not.toMatch(/sb_secret_|eyJ[A-Za-z0-9_-]{20,}/);
    // nothing is ever written to the log but the fixed lines in serve.ts
    expect(fn.match(/console\.\w+\(/g)).toEqual(['console.log(']);
    expect(serve).not.toMatch(/console\./);
  });

  test('the app takes nothing from the function folder, only the shared file, which imports nothing', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    for (const file of files('src')) expect(readFileSync(file, 'utf8'), file).not.toMatch(/functions\/house-budget-bank/);
    expect(readFileSync('supabase/functions/_shared/purchases.ts', 'utf8')).not.toMatch(/^\s*(import|export) .* from /m);
  });

  test('the app holds no bank key and stores nothing from the bank link', () => {
    const app = readFileSync('src/lib/bank.ts', 'utf8') + readFileSync('src/ui/BankCard.tsx', 'utf8');
    expect(app).not.toMatch(/secret|client_id|localStorage|indexedDB/i);
  });
});
