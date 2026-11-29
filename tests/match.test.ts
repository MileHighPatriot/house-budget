import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { markLanded, remove, upsert } from '../src/lib/actions';
import { parseBackup } from '../src/lib/backup';
import { buildRows, importRows, previewRows, readTable } from '../src/lib/csv';
import { forecast, monthSummary } from '../src/lib/forecast';
import {
  candidateRows, confirmMatch, isAmbiguous, matchId, needsMatching, rowsFor, setNoMatch, suggest, unmatch,
} from '../src/lib/match';
import { occurrences, payFor } from '../src/lib/schedule';
import { splitWeek } from '../src/lib/split';
import type { Store } from '../src/lib/store';
import { shared } from '../src/lib/sync';
import { SCHEMA_VERSION, SEED_STAMP, TRANSFER_ID, type AppData, type MatchTarget, type Obligation, type Transaction } from '../src/lib/types';
import { bill, seed, stream, seededStore } from './helpers';

const TODAY = '2026-12-10';
let n = 0;
const row = (date: string, dollars: number, description: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: `row${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + Math.floor(n++ / 26))}`,
  date, amountCents: Math.round(dollars * 100), note: '', description, source: 'import',
  accountNickname: 'Home Account', dedupeKey: `Home Account|${date}|${dollars}|${description}|0`, ...extra,
});
const withRows = (data: AppData, ...rows: Transaction[]): AppData => ({ ...data, transactions: [...data.transactions, ...rows] });
const billTarget = (data: AppData, name: string, dueDate: string): MatchTarget => ({ type: 'bill', obligationId: bill(data, name).id, dueDate });
const payTarget = (data: AppData, label: string, datedDate: string): MatchTarget => ({ type: 'pay', streamId: stream(data, label).id, datedDate });
const occ = (data: AppData, name: string, due: string) => occurrences(data, due, due).find((o) => o.name.startsWith(name))!;
const extraBill = (id: string, name: string, dollars: number, day: number, more: Partial<Obligation> = {}): Obligation => ({
  id, name, kind: 'bill', amountCents: Math.round(dollars * 100), amountStatus: 'confirmed', schedule: { type: 'monthly', day },
  includeInForecast: true, review: 'done', status: 'active', startDate: '2026-11-28', notes: '', ...more,
});

describe('bill suggestions', () => {
  test('an exact amount inside the window is suggested', () => {
    const r = row('2026-12-03', -1500, 'ACH MAPLE COURT');
    const data = withRows(seed(), r);
    const [top, ...rest] = suggest(data, r);
    expect(top).toMatchObject({ kind: 'exact', label: 'Rent, Maple Court, due Dec 1', wordHit: true, amountDiff: 0, dateDiff: 2 });
    expect(top.target).toEqual(billTarget(data, 'Rent', '2026-12-01'));
    expect(rest).toEqual([]);
  });
  test('tolerance is the larger of $1.00 or 2%', () => {
    const data = seed();
    // Studio Pro $90.00: 2% is $1.80
    expect(suggest(data, row('2026-12-05', -91.5, 'SUBSCRIPTION'))[0]).toMatchObject({ kind: 'exact', label: 'Studio Pro, due Dec 5' });
    expect(suggest(data, row('2026-12-05', -92.5, 'SUBSCRIPTION'))).toEqual([]);
    // Tune Family $18.75: 2% is 38 cents, so the $1.00 floor applies
    expect(suggest(data, row('2026-12-14', -19.7, 'MUSIC'))[0].label).toBe('Tune Family, due Dec 14');
    expect(suggest(data, row('2026-12-14', -19.9, 'MUSIC'))).toEqual([]);
    // a bill can set its own
    const loose = upsert(data, 'obligations', { ...bill(data, 'Studio Pro'), matchToleranceCents: 1000 });
    expect(suggest(loose, row('2026-12-05', -99, 'SUBSCRIPTION'))[0].label).toBe('Studio Pro, due Dec 5');
  });
  test('outside the window there is no suggestion', () => {
    const data = seed();
    // the phone plan is due Dec 8: 7 days before to 10 days after
    expect(suggest(data, row('2026-12-01', -180.4, 'CELL-CO'))).toHaveLength(1);
    expect(suggest(data, row('2026-11-30', -180.4, 'CELL-CO'))).toEqual([]);
    expect(suggest(data, row('2026-12-18', -180.4, 'CELL-CO'))).toHaveLength(1);
    expect(suggest(data, row('2026-12-19', -180.4, 'CELL-CO'))).toEqual([]);
    // rent is seeded with 20 days after
    expect(bill(data, 'Rent').matchDaysAfter).toBe(20);
    expect(suggest(data, row('2026-12-21', -1500, 'RENT'))[0].label).toBe('Rent, Maple Court, due Dec 1');
    expect(suggest(data, row('2026-12-22', -1500, 'RENT'))).toEqual([]);
  });
  test('the bill plus its late fee is suggested and labelled', () => {
    const [s] = suggest(seed(), row('2026-12-09', -1575, 'MAPLE COURT'));
    expect(s.kind).toBe('late-fee');
    expect(s.detail).toBe('$1,500.00, may include the $75.00 late fee');
  });
  test('match words outrank a closer amount', () => {
    let data = seed();
    data = upsert(data, 'obligations', extraBill('xa', 'Alpha Yoga', 100, 15, { matchWords: ['ALPHA'] }));
    data = upsert(data, 'obligations', extraBill('xb', 'Beta Water', 100.5, 15));
    const list = suggest(data, row('2026-12-15', -100.5, 'ALPHA FITNESS CLUB'));
    expect(list.map((s) => [s.label, s.wordHit, s.amountDiff])).toEqual([
      ['Alpha Yoga, due Dec 15', true, 50], ['Beta Water, due Dec 15', false, 0],
    ]);
    expect(isAmbiguous(list)).toBe(false);
    // without the word, the closer amount is first
    expect(suggest(data, row('2026-12-15', -100.5, 'SOMETHING ELSE'))[0].label).toBe('Beta Water, due Dec 15');
  });
  test('a tie shows both and neither is preferred', () => {
    // Drive One (17th) and Cloud Alex (19th) are both $1.49
    const list = suggest(seed(), row('2026-12-18', -1.49, 'DIGITAL SERVICE'));
    expect(list.slice(0, 2).map((s) => [s.label, s.amountDiff])).toEqual([['Cloud Alex, due Dec 19', 0], ['Drive One, due Dec 17', 0]]);
    expect(isAmbiguous(list)).toBe(true);
    expect(isAmbiguous(suggest(seed(), row('2026-12-18', -1.49, 'DRIVEONE STORAGE')))).toBe(false);
  });
  test('open items can be matched; paid and transfer rows cannot', () => {
    const data = seed();
    const r = row('2026-11-27', -480, 'VOLT MOTORS');
    expect(suggest(data, r)[0]).toMatchObject({ label: 'Volt Payment, due Nov 25', kind: 'exact' });
    expect(suggest(data, { ...r, categoryId: TRANSFER_ID })).toEqual([]);
    expect(suggest(data, { ...r, source: undefined })).toEqual([]); // hand entries are out of scope
  });
});

describe('confirming a bill match', () => {
  test('nothing is ever confirmed on its own', () => {
    const table = readTable('Date,Description,Amount\n12/03/2026,MAPLE COURT,-1500.00\n12/05/2026,STUDIOPRO,-90.00\n');
    const base = seed();
    const preview = previewRows(base, buildRows(table, { date: 'Date', description: 'Description', amount: 'Amount' }, 'Home Account'));
    const { data } = importRows(base, preview, 'Home Account');
    expect(data.matches).toEqual([]);
    expect(occ(data, 'Rent', '2026-12-01').status).toBe('unpaid');
    expect(needsMatching(data).map((p) => p.suggestions[0].label)).toEqual(['Rent, Maple Court, due Dec 1', 'Studio Pro, due Dec 5']);
  });
  test('confirm marks the bill paid, with the amount, date and linked rows', () => {
    const r = row('2026-12-03', -1498, 'MAPLE COURT');
    const before = withRows(seed(), r);
    const data = confirmMatch(before, r.id, billTarget(before, 'Rent', '2026-12-01'));
    expect(data.matches).toEqual([{ id: matchId(r.id), rowId: r.id, target: billTarget(before, 'Rent', '2026-12-01') }]);
    expect(occ(data, 'Rent', '2026-12-01')).toMatchObject({
      status: 'paid', paidCents: 149800, paidDate: '2026-12-03', matchedRowIds: [r.id], remainingCents: 0, storedStatus: 'unpaid',
    });
    expect(needsMatching(data)).toEqual([]);
    // a paid bill drops out of the forecast
    const day = (d: AppData) => forecast(d, '2026-11-28').find((x) => x.date === '2026-12-01')!;
    expect(day(data).outs.map((o) => o.label)).toEqual([]);
    expect(day(data).balanceCents - day(before).balanceCents).toBe(150000);
    // the bill keeps its own flags: a match never confirms an estimate
    const loan = row('2026-12-14', -410.25, 'NORTHWIND FINANCIAL');
    const withNorthwind = confirmMatch(withRows(data, loan), loan.id, billTarget(data, 'Northwind', '2026-12-14'));
    expect(bill(withNorthwind, 'Northwind').amountStatus).toBe('estimate');
    expect(occ(withNorthwind, 'Northwind', '2026-12-14')).toMatchObject({ status: 'paid', amountStatus: 'estimate' });
  });
  test('part payments: "partly paid" until the rows reach the amount', () => {
    const a = row('2026-12-02', -700, 'MAPLE COURT PART');
    const b = row('2026-12-06', -800, 'MAPLE COURT REST');
    const base = withRows(seed(), a, b);
    expect(suggest(base, a)[0]).toMatchObject({ kind: 'partial', detail: '$1,500.00, this would be a part payment' });
    expect(suggest(base, row('2026-12-02', -700, 'NO WORDS HERE'))).toEqual([]);
    const one = confirmMatch(base, a.id, billTarget(base, 'Rent', '2026-12-01'));
    expect(occ(one, 'Rent', '2026-12-01')).toMatchObject({ status: 'unpaid', partlyPaidCents: 70000, remainingCents: 80000 });
    expect(forecast(one, '2026-11-28').find((d) => d.date === '2026-12-01')!.outs).toMatchObject([{ label: 'Rent, Maple Court (rest)', cents: 80000 }]);
    // the second row is now an exact match for what is left
    expect(suggest(one, b)[0]).toMatchObject({ kind: 'exact', detail: '$800.00 left of $1,500.00' });
    const two = confirmMatch(one, b.id, billTarget(base, 'Rent', '2026-12-01'));
    expect(occ(two, 'Rent', '2026-12-01')).toMatchObject({ status: 'paid', paidCents: 150000, paidDate: '2026-12-06' });
    expect(rowsFor(two, billTarget(base, 'Rent', '2026-12-01')).map((t) => t.id)).toEqual([a.id, b.id]);
  });
  test('unmatch restores the bill exactly, including an open item', () => {
    const r = row('2026-11-27', -480, 'VOLT MOTORS');
    const before = withRows(seed(), r);
    const target = billTarget(before, 'Volt Payment', '2026-11-25');
    const matched = confirmMatch(before, r.id, target);
    expect(occ(matched, 'Volt Payment', '2026-11-25')).toMatchObject({ status: 'paid', storedStatus: 'open' });
    expect(matched.occurrenceOverrides).toBe(before.occurrenceOverrides); // the stored bill is never rewritten
    const undone = unmatch(matched, r.id);
    expect(undone).toEqual(before);
    expect(occ(undone, 'Volt Payment', '2026-11-25')).toEqual(occ(before, 'Volt Payment', '2026-11-25'));
  });
  test('"not a match" stops the row asking; "Find match" lists rows for a bill', () => {
    const r = row('2026-12-05', -90, 'STUDIOPRO.APP');
    const data = withRows(seed(), r);
    expect(candidateRows(data, billTarget(data, 'Studio Pro', '2026-12-05')).map((c) => c.row.id)).toEqual([r.id]);
    expect(candidateRows(data, billTarget(data, 'Rent', '2026-12-01'))).toEqual([]);
    expect(needsMatching(setNoMatch(data, r.id, true))).toEqual([]);
    expect(needsMatching(setNoMatch(setNoMatch(data, r.id, true), r.id, false))).toHaveLength(1);
    // deleting a row removes its match
    const matched = confirmMatch(data, r.id, billTarget(data, 'Studio Pro', '2026-12-05'));
    expect(remove(matched, 'transactions', r.id).matches).toEqual([]);
  });
});

describe('paycheck matching', () => {
  test('Sam: within 3 days of the expected land date, whatever the amount', () => {
    const data = seed();
    // dated Dec 4, expected Dec 2
    expect(suggest(data, row('2026-12-02', 2500, 'DIRECT DEPOSIT'))[0]).toMatchObject({
      kind: 'pay', label: 'Sam paycheck, dated Dec 4', detail: 'planned $2,150.00 (estimate)', dateDiff: 0,
    });
    expect(suggest(data, row('2026-12-05', 1900, 'DIRECT DEPOSIT')).some((s) => s.label.startsWith('Sam'))).toBe(true);
    expect(suggest(data, row('2026-12-06', 1900, 'DIRECT DEPOSIT')).some((s) => s.label.startsWith('Sam'))).toBe(false);
  });
  test('club pay: any day in the Friday to Thursday week; check and tips are both offered', () => {
    const data = seed();
    const list = suggest(data, row('2026-12-09', 250, 'ATM DEPOSIT'));
    expect(list.map((s) => s.label)).toEqual(['Alex club cash tips, dated Dec 4', 'Alex club check, dated Dec 4']);
    expect(isAmbiguous(list)).toBe(true);
    expect(suggest(data, row('2026-12-11', 250, 'ATM DEPOSIT')).map((s) => s.label)).toEqual([
      'Alex club cash tips, dated Dec 11', 'Alex club check, dated Dec 11',
    ]);
    // a match word settles it
    const worded = upsert(data, 'streams', { ...stream(data, 'club check'), matchWords: ['CHECK DEPOSIT'] });
    const picked = suggest(worded, row('2026-12-09', 250, 'ATM CHECK DEPOSIT'));
    expect(picked[0].label).toBe('Alex club check, dated Dec 4');
    expect(isAmbiguous(picked)).toBe(false);
  });
  test('several deposits on one payday add up to its actual', () => {
    const a = row('2026-12-04', 300, 'ATM CHECK DEPOSIT');
    const b = row('2026-12-07', 250.5, 'ATM CHECK DEPOSIT');
    const base = withRows(seed(), a, b);
    const target = payTarget(base, 'club check', '2026-12-04');
    const data = confirmMatch(confirmMatch(base, a.id, target), b.id, target);
    const [pay] = payFor(data, stream(data, 'club check'), '2026-12-01', '2026-12-10');
    expect(pay).toMatchObject({ status: 'landed', cents: 55050, landDate: '2026-12-07', matchedRows: 2, matchedCents: 55050, plannedCents: 31000 });
    // the stream's planning amount stays an estimate
    expect(stream(data, 'club check').amountStatus).toBe('estimate');
    // unmatch one piece: the actual is the other piece
    expect(payFor(unmatch(data, b.id), stream(data, 'club check'), '2026-12-01', '2026-12-10')[0]).toMatchObject({ cents: 30000, matchedRows: 1 });
    expect(payFor(unmatch(unmatch(data, a.id), b.id), stream(data, 'club check'), '2026-12-01', '2026-12-10')[0]).toMatchObject({ status: 'expected', cents: 31000 });
  });
  test('a payday with a hand-entered actual asks which to use; either way it counts once', () => {
    const sam = stream(seed(), 'Sam');
    const manual = markLanded(seed(), sam.id, '2026-12-04', 250000, '2026-12-02');
    const r = row('2026-12-02', 2480, 'DIRECT DEPOSIT');
    const data = withRows(manual, r);
    const [s] = suggest(data, r);
    expect(s).toMatchObject({ manualCents: 250000, detail: 'already entered by hand as $2,500.00' });
    const before = monthSummary(manual, '2026-12', TODAY).inCents;
    // unmatched, the deposit is counted on top of the payday
    expect(monthSummary(data, '2026-12', TODAY).inCents).toBe(before + 248000);
    const keep = confirmMatch(data, r.id, s.target, true);
    expect(monthSummary(keep, '2026-12', TODAY).inCents).toBe(before);
    expect(payFor(keep, sam, '2026-12-01', '2026-12-05')[0]).toMatchObject({ cents: 250000, keepManual: true, matchedRows: 1 });
    const use = confirmMatch(data, r.id, s.target, false);
    expect(monthSummary(use, '2026-12', TODAY).inCents).toBe(before - 250000 + 248000);
    expect(payFor(use, sam, '2026-12-01', '2026-12-05')[0]).toMatchObject({ cents: 248000, keepManual: false });
    // unmatch: the hand-entered actual is back, untouched
    expect(unmatch(use, r.id)).toEqual(data);
    expect(payFor(unmatch(use, r.id), sam, '2026-12-01', '2026-12-05')[0]).toMatchObject({ cents: 250000, matchedRows: 0 });
  });
  test('a split week keeps its split when its hand-entered amounts are kept', () => {
    const base = splitWeek(seed(), '2026-11-06', 78000) as AppData;
    const r = row('2026-11-06', 780, 'ATM CHECK DEPOSIT');
    const data = withRows(base, r);
    const hit = suggest(data, r).find((s) => s.label === 'Alex club check, dated Nov 6')!;
    expect(hit.manualCents).toBe(78000);
    const nov = (d: AppData) => monthSummary(d, '2026-11', TODAY).inCents;
    expect(nov(confirmMatch(data, r.id, hit.target, true))).toBe(nov(base));
  });
});

describe('the counting rule', () => {
  const rent = row('2026-12-03', -1500, 'MAPLE COURT');
  const studio = row('2026-12-05', -91.5, 'STUDIOPRO.APP SUBSCRIPTION');
  const deposit = row('2026-12-02', 2500, 'DIRECT DEPOSIT');
  const coffee = row('2026-12-04', -6.5, 'PEAK COFFEE');
  const transfer = row('2026-12-06', -300, 'TRANSFER TO SAVINGS', { categoryId: TRANSFER_ID });
  const base = seed();
  const imported = withRows(base, rent, studio, deposit, coffee, transfer);
  const sum = (d: AppData) => monthSummary(d, '2026-12', TODAY);

  test('unmatched rows count on their own (this is the double count)', () => {
    expect(sum(imported).outCents - sum(base).outCents).toBe(150000 + 9150 + 650);
    expect(sum(imported).inCents - sum(base).inCents).toBe(250000);
  });
  test('a matched pair counts once, at the row’s amount; nothing is dropped', () => {
    let data = confirmMatch(imported, rent.id, billTarget(base, 'Rent', '2026-12-01'));
    data = confirmMatch(data, studio.id, billTarget(base, 'Studio Pro', '2026-12-05'));
    data = confirmMatch(data, deposit.id, payTarget(base, 'Sam', '2026-12-04'));
    // out: scheduled rent and Studio Pro are replaced by their rows; coffee is new; the transfer never counts
    expect(sum(data).outCents).toBe(sum(base).outCents - 150000 - 9000 + 150000 + 9150 + 650);
    // in: the planned check is replaced by the deposit
    expect(sum(data).inCents).toBe(sum(base).inCents - 215000 + 250000);
    expect(sum(data).billsCents).toBe(sum(base).billsCents - 150000 - 9000);
    expect(sum(data).spendingCents).toBe(150000 + 9150 + 650);
    // unmatch one pair: the totals move by exactly that pair
    const undone = unmatch(data, studio.id);
    expect(sum(undone).outCents - sum(data).outCents).toBe(9000);
  });
  test('a part payment counts the row plus what is still owed', () => {
    const part = row('2026-12-02', -700, 'MAPLE COURT');
    const data = confirmMatch(withRows(base, part), part.id, billTarget(base, 'Rent', '2026-12-01'));
    expect(sum(data).outCents).toBe(sum(base).outCents);
    expect(sum(data).billsCents).toBe(sum(base).billsCents - 70000);
  });
});

describe('matches sync between devices', () => {
  async function phone(name: string, clock: { t: number }) {
    const { store } = await seededStore(() => new Date(clock.t++ * 1000 + Date.parse('2026-12-10T16:00:00.000Z')).toISOString());
    store.updateDevice((d) => ({ ...d, device: { ...d.device, name } }));
    return store;
  }
  const send = (from: Store, to: Store) => {
    const preview = to.preview(from.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    return to.merge(preview.file);
  };
  test('a match made on one device arrives on the other', async () => {
    const clock = { t: 0 };
    const a = await phone('A', clock);
    const b = await phone('B', clock);
    const r = row('2026-12-03', -1500, 'MAPLE COURT');
    a.update((d) => withRows(d, r));
    a.update((d) => confirmMatch(d, r.id, billTarget(d, 'Rent', '2026-12-01')));
    expect(a.get()!.matches[0]).toMatchObject({ updatedBy: a.get()!.device.id });
    send(a, b);
    expect(occ(b.get()!, 'Rent', '2026-12-01').status).toBe('paid');
    // unmatch on B travels back as a delete
    b.update((d) => unmatch(d, r.id));
    send(b, a);
    expect(a.get()!.matches).toEqual([]);
    expect(occ(a.get()!, 'Rent', '2026-12-01').status).toBe('unpaid');
    expect(shared(a.get()!)).toEqual(shared(b.get()!));
  });
  test('the same row matched to different things on two devices is a conflict', async () => {
    const clock = { t: 0 };
    const a = await phone('A', clock);
    const b = await phone('B', clock);
    const r = row('2026-12-18', -1.49, 'DIGITAL SERVICE');
    a.update((d) => withRows(d, r));
    send(a, b);
    a.update((d) => confirmMatch(d, r.id, billTarget(d, 'Drive One', '2026-12-17')));
    b.update((d) => confirmMatch(d, r.id, billTarget(d, 'Cloud Alex', '2026-12-19')));
    const result = send(a, b);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({ collection: 'matches', id: matchId(r.id), kept: 'mine' });
    expect(result.conflicts[0].label).toBe('Match: DIGITAL SERVICE, Dec 18');
    expect(b.get()!.matches).toHaveLength(1); // one row, one match
    send(b, a);
    expect(shared(a.get()!)).toEqual(shared(b.get()!));
    expect(occ(a.get()!, 'Cloud Alex', '2026-12-19').status).toBe('paid');
    expect(occ(a.get()!, 'Drive One', '2026-12-17').status).toBe('unpaid');
  });
});

describe('older data', () => {
  test('a v3 backup (schema 6) imports with matching ready and nothing marked changed', async () => {
    const text = readFileSync('tests/fixtures/v3-export.json', 'utf8');
    expect(JSON.parse(text).schemaVersion).toBe(6);
    const parsed = parseBackup(text, seed());
    if (!parsed.ok) throw new Error(parsed.error);
    const d = parsed.file.data;
    expect(d.schemaVersion).toBe(SCHEMA_VERSION);
    expect(d.matches).toEqual([]);
    expect(bill(d, 'Rent')).toMatchObject({ matchDaysAfter: 20, matchWords: ['MAPLE', 'COURT'], updatedAt: SEED_STAMP });
    expect(d.importMappings[0]).toMatchObject({ name: 'Home Account', bankNickname: 'Home Account', uses: 0, headers: ['Date', 'Description', 'Debit', 'Credit', 'Status'] });
    expect(d.transactions.filter((t) => t.source === 'import')).toHaveLength(7);
    // merge into a fresh device: only the file's own additions arrive
    const { store } = await seededStore();
    const preview = store.preview(text);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.result.counts).toEqual({ added: 9, changed: 0, deleted: 0, conflicts: 0 });
    store.merge(preview.file);
    expect(store.get()!.obligations).toHaveLength(seed().obligations.length);
    // and it can replace
    const { store: other } = await seededStore();
    other.replace(preview.file);
    expect(shared(other.get()!)).toEqual(shared(d));
  });
  test('a v2-era backup (schema 1) still gets the match settings', () => {
    const parsed = parseBackup(readFileSync('tests/fixtures/v1-export.json', 'utf8'), seed());
    if (!parsed.ok) throw new Error(parsed.error);
    expect(bill(parsed.file.data, 'Rent')).toMatchObject({ matchDaysAfter: 20, updatedAt: SEED_STAMP });
    expect(parsed.file.data.obligations.map((o) => o.matchWords)).toEqual(seed().obligations.map((o) => o.matchWords));
    expect(parsed.file.data.matches).toEqual([]);
  });
});
