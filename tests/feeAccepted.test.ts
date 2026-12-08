import { describe, expect, test } from 'vitest';
import { patchOccurrence, setFeeAccepted, setOccurrenceStatus, setPayDate } from '../src/lib/actions';
import { parseBackup, serializeBackup } from '../src/lib/backup';
import { forecast, monthSummary } from '../src/lib/forecast';
import { FEE_ACCEPTED_TEXT, lateView } from '../src/lib/lateFees';
import { suggest } from '../src/lib/match';
import { migrate } from '../src/lib/migrate';
import { fromRow, toRow, type Rec, type Row } from '../src/lib/remote/rows';
import { flagsFor, isLateWithFee, occurrences } from '../src/lib/schedule';
import { sameContent } from '../src/lib/sync';
import type { AppData, Transaction } from '../src/lib/types';
import { bill, seed } from './helpers';

const RENT = 'Rent, Maple Court';
const DUE = '2026-12-01';
const NEXT = '2027-01-01';
const TODAY = '2026-12-09';
const row = (data: AppData, due = DUE, today = TODAY) => lateView(data, today).rows.find((r) => r.name === RENT && r.dueDate === due)!;
const occ = (data: AppData, due = DUE) => occurrences(data, due, due).find((o) => o.name === RENT)!;
/** December rent planned for after its late day. */
const late = (): AppData => setPayDate(seed(), bill(seed(), RENT).id, DUE, 'put-off', '2026-12-11');
const accepted = (data: AppData = late()): AppData => setFeeAccepted(data, bill(data, RENT).id, DUE, true);

describe('late fee accepted for one due date', () => {
  test('without the flag a late due date is red and counted', () => {
    const data = late();
    expect(row(data)).toMatchObject({ level: 'red', feeAccepted: false, plannedLate: true });
    expect(lateView(data, TODAY).redCount).toBe(1);
    expect(flagsFor(occ(data), TODAY).lateFeeLikely).toBeTruthy();
    expect(flagsFor(occ(data), TODAY).feeAccepted).toBeUndefined();
  });

  test('with the flag it is grey, not counted, and carries the accepted text', () => {
    const data = accepted();
    expect(row(data)).toMatchObject({ level: 'accepted', feeAccepted: true, plannedLate: true });
    expect(lateView(data, TODAY).redCount).toBe(0);
    expect(lateView(data, TODAY).rows.filter((r) => r.level === 'red')).toEqual([]);
    expect(FEE_ACCEPTED_TEXT).toBe('Fee accepted, included in amount');
    const flags = flagsFor(occ(data), TODAY);
    expect([flags.feeAccepted, flags.lateFeeLikely, flags.lateFeeComing]).toEqual([true, undefined, undefined]);
    // also once the late day has passed with no plan at all
    const bare = setFeeAccepted(seed(), bill(seed(), RENT).id, DUE, true);
    expect(row(seed())).toMatchObject({ level: 'red' });
    expect(row(bare)).toMatchObject({ level: 'accepted' });
  });

  test('the next month of the same bill, and other bills, warn as before', () => {
    const data = accepted();
    const plain = late();
    // January, planned late too: still red and still counted
    const both = setPayDate(data, bill(data, RENT).id, NEXT, 'put-off', '2027-01-12');
    expect(row(both, NEXT)).toMatchObject({ level: 'red', feeAccepted: false });
    expect(row(both)).toMatchObject({ level: 'accepted' });
    expect(lateView(both, TODAY).redCount).toBe(1);
    // an untouched January is exactly what it was
    expect(row(data, NEXT)).toEqual(row(plain, NEXT));
    const others = (d: AppData) => lateView(d, TODAY).rows.filter((r) => !(r.name === RENT && r.dueDate === DUE));
    expect(others(data)).toEqual(others(plain));
  });

  test('switching it off brings the warning back and leaves the plan alone', () => {
    const off = setFeeAccepted(accepted(), bill(seed(), RENT).id, DUE, false);
    expect(row(off)).toMatchObject({ level: 'red', feeAccepted: false, payDate: '2026-12-11' });
    expect(off.occurrenceOverrides).toEqual(late().occurrenceOverrides);
    // an override that held only the flag is dropped again
    const start = seed();
    const only = setFeeAccepted(start, bill(start, RENT).id, DUE, true);
    expect(only.occurrenceOverrides.length).toBe(start.occurrenceOverrides.length + 1);
    expect(setFeeAccepted(only, bill(start, RENT).id, DUE, false).occurrenceOverrides).toEqual(start.occurrenceOverrides);
  });

  test('the toggle is offered only where a late fee is in play', () => {
    expect(isLateWithFee(occ(late()), '2026-11-29')).toBe(true); // planned after the late day
    expect(isLateWithFee(occ(seed()), '2026-12-08')).toBe(false); // the last day itself
    expect(isLateWithFee(occ(seed()), '2026-12-09')).toBe(true); // unpaid and past it
    const rent = bill(seed(), RENT);
    expect(isLateWithFee(occ(setOccurrenceStatus(seed(), rent.id, DUE, 'paid', { cents: 1, date: '2026-12-10' })), TODAY)).toBe(true);
    expect(isLateWithFee(occ(setOccurrenceStatus(seed(), rent.id, DUE, 'paid', { cents: 1, date: '2026-12-08' })), TODAY)).toBe(false);
    const noFee = occurrences(seed(), '2026-12-01', '2026-12-31').find((o) => !o.lateFeeCents && o.status === 'unpaid')!;
    expect(isLateWithFee(noFee, '2027-06-01')).toBe(false);
  });

  test('amounts and the forecast do not change', () => {
    const before = late();
    const after = accepted();
    expect(forecast(after, TODAY)).toEqual(forecast(before, TODAY));
    for (const month of ['2026-12', '2027-01']) expect(monthSummary(after, month, TODAY)).toEqual(monthSummary(before, month, TODAY));
    expect(occ(after).amountCents).toBe(occ(before).amountCents);
    expect(occ(after).lateFeeCents).toBe(occ(before).lateFeeCents);
    expect(bill(after, RENT)).toEqual(bill(before, RENT));
  });

  test('a bank row is no longer guessed to be the amount plus the fee', () => {
    const fee = bill(seed(), RENT).lateFeeCents!;
    const amount = bill(seed(), RENT).amountCents;
    const r: Transaction = { id: 'fee-row', date: '2026-12-10', amountCents: -(amount + fee), note: '', description: 'MAPLE COURT', source: 'import', accountNickname: 'Home Account', dedupeKey: 'k' };
    const kinds = (d: AppData) => suggest({ ...d, transactions: [...d.transactions, r] }, r).filter((s) => s.label.includes('Dec 1')).map((s) => s.kind);
    expect(kinds(late())).toEqual(['late-fee']);
    expect(kinds(accepted())).toEqual([]);
  });

  test('the flag survives the trip to a database row and back, and every other row says false', () => {
    const data = accepted();
    const mine = data.occurrenceOverrides.find((o) => o.dueDate === DUE && o.feeAccepted)! as unknown as Rec;
    const sent = toRow('occurrenceOverrides', mine, 'h');
    expect(sent.fee_accepted).toBe(true);
    const back = fromRow('occurrenceOverrides', { ...sent, server_updated_at: '2027-01-01T00:00:00+00:00' } as Row).record!;
    expect(back.feeAccepted).toBe(true);
    expect(sameContent(back, mine)).toBe(true);
    // a record without the flag is written as false (the column is never empty) and reads back without it
    const plain = late().occurrenceOverrides.find((o) => o.dueDate === DUE)! as unknown as Rec;
    const plainRow = toRow('occurrenceOverrides', plain, 'h');
    expect(plainRow.fee_accepted).toBe(false);
    const plainBack = fromRow('occurrenceOverrides', { ...plainRow, server_updated_at: '2027-01-01T00:00:00+00:00' } as Row).record!;
    expect('feeAccepted' in plainBack).toBe(false);
    expect(sameContent(plainBack, plain)).toBe(true);
  });

  test('the flag survives a backup and restore, and old data without the field reads as false', () => {
    const data = accepted();
    const back = parseBackup(serializeBackup(data, '2026-12-09T20:00:00.000Z'));
    expect(back.ok).toBe(true);
    if (back.ok) {
      expect(row(back.file.data)).toMatchObject({ level: 'accepted', feeAccepted: true });
      expect(back.file.data.occurrenceOverrides.filter((o) => o.feeAccepted)).toHaveLength(1);
    }
    // data saved before the field existed
    const old = migrate({ ...late(), schemaVersion: 8 }, { stamp: '' });
    expect(old.occurrenceOverrides.every((o) => o.feeAccepted === undefined)).toBe(true);
    expect(occ(old).feeAccepted).toBe(false);
    expect(row(old)).toMatchObject({ level: 'red', feeAccepted: false });
    // a stored false behaves like a missing field
    const stored = patchOccurrence(late(), bill(seed(), RENT).id, DUE, { feeAccepted: false });
    expect(row(stored)).toMatchObject({ level: 'red', feeAccepted: false });
  });
});
