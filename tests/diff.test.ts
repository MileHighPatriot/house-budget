import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, upsert } from '../src/lib/actions';
import { changedFields, fieldDiff, fmtShortDate } from '../src/lib/diff';
import type { Store } from '../src/lib/store';
import { applyChoices, conflictKey, shared, type Choice, type Conflict } from '../src/lib/sync';
import type { AppData } from '../src/lib/types';
import { bill, seed, seededStore } from './helpers';

describe('field diff', () => {
  const data = seed();
  const rent = bill(data, 'Rent');
  test('lists every field and marks the ones that differ', () => {
    const theirs = { ...rent, amountCents: 225000, notes: 'new lease', includeInForecast: false };
    const rows = fieldDiff(data, rent, theirs);
    expect(changedFields(rows)).toEqual(['amountCents', 'includeInForecast', 'notes']);
    expect(rows.find((r) => r.key === 'amountCents')).toEqual({ key: 'amountCents', label: 'Amount', mine: '$1,500.00', theirs: '$2,250.00', changed: true });
    expect(rows.find((r) => r.key === 'includeInForecast')).toMatchObject({ label: 'In the forecast', mine: 'Yes', theirs: 'No' });
    expect(rows.find((r) => r.key === 'name')).toMatchObject({ mine: 'Rent, Maple Court', changed: false });
    // changed fields come first; ids and stamps are never listed
    expect(rows.slice(0, 3).every((r) => r.changed)).toBe(true);
    expect(rows.some((r) => ['id', 'updatedAt', 'updatedBy'].includes(r.key))).toBe(false);
  });
  test('nested values are compared field by field', () => {
    const theirs = { ...rent, schedule: { type: 'monthly' as const, day: 3 }, lateAfterDay: 10, matchWords: ['MAPLE'] };
    const rows = fieldDiff(data, rent, theirs);
    expect(changedFields(rows)).toEqual(['schedule.day', 'lateAfterDay', 'matchWords']);
    expect(rows.find((r) => r.key === 'schedule.day')).toMatchObject({ label: 'Schedule day', mine: '1', theirs: '3' });
    expect(rows.find((r) => r.key === 'schedule.type')!.changed).toBe(false);
    expect(rows.find((r) => r.key === 'matchWords')).toMatchObject({ mine: 'MAPLE, COURT', theirs: 'MAPLE' });
  });
  test('money is dollars, dates are "Sun Nov 29", links are names: never cents or ids', () => {
    expect(fmtShortDate('2026-11-29')).toBe('Sun Nov 29');
    const mine = { id: 'seedaaaa.2026-12-01', obligationId: rent.id, dueDate: '2026-12-01', status: 'paid', paidCents: 150000, paidDate: '2026-12-01' };
    const theirs = { id: 'seedaaaa.2026-12-01', obligationId: rent.id, dueDate: '2026-12-01', status: 'paid-elsewhere' };
    const rows = fieldDiff(data, mine, theirs);
    expect(rows.find((r) => r.key === 'obligationId')).toMatchObject({ label: 'Bill', mine: 'Rent, Maple Court', changed: false });
    expect(rows.find((r) => r.key === 'dueDate')!.mine).toBe('Tue Dec 1');
    expect(rows.find((r) => r.key === 'paidCents')).toMatchObject({ label: 'Paid amount', mine: '$1,500.00', theirs: 'not set', changed: true });
    expect(rows.find((r) => r.key === 'paidDate')).toMatchObject({ mine: 'Tue Dec 1', theirs: 'not set' });
    const text = JSON.stringify(rows.map((r) => [r.mine, r.theirs]));
    expect(text).not.toContain('150000');
    expect(text).not.toContain(rent.id);
    const account = fieldDiff(data, data.accounts[0], { ...data.accounts[0], balanceCents: 50000, balanceAsOf: '2026-11-29T18:00' });
    expect(account.find((r) => r.key === 'balanceAsOf')).toMatchObject({ mine: 'Nov 28, 2026, 10:47 PM MST', theirs: 'Nov 29, 2026, 6:00 PM MST' });
  });
  test('a deleted side reads "deleted" on every field', () => {
    const rows = fieldDiff(data, rent, null);
    expect(rows.every((r) => r.changed && r.theirs === 'deleted')).toBe(true);
  });
});

describe('choosing versions after a merge', () => {
  async function pair() {
    const clock = { t: 0 };
    const make = async (name: string) => {
      const { store } = await seededStore(() => new Date(clock.t++ * 1000 + Date.parse('2026-11-29T16:00:00.000Z')).toISOString());
      store.updateDevice((d) => ({ ...d, device: { ...d.device, name } }));
      return store;
    };
    const a = await make('Alex’s iPhone');
    const b = await make('Sam’s iPhone');
    // two bills changed differently on both phones
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'A rent' }));
    a.update((d) => setOccurrenceStatus(d, bill(d, 'Studio Pro').id, '2026-12-05', 'paid', { cents: 20000, date: '2026-12-05' }));
    b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'B rent' }));
    b.update((d) => setOccurrenceStatus(d, bill(d, 'Studio Pro').id, '2026-12-05', 'skipped'));
    return { a, b };
  }
  const send = (from: Store, to: Store) => {
    const preview = to.preview(from.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    return to.merge(preview.file);
  };
  const notes = (s: Store) => bill(s.get()!, 'Rent').notes;
  const studio = (s: Store) => s.get()!.occurrenceOverrides.find((o) => o.dueDate === '2026-12-05')!.status;
  const all = (conflicts: Conflict[], choice: Choice) => Object.fromEntries(conflicts.map((c) => [conflictKey(c), choice]));

  test('a conflict carries both versions, their devices and their times', async () => {
    const { a, b } = await pair();
    const { conflicts } = send(a, b);
    expect(conflicts).toHaveLength(2);
    const rent = conflicts.find((c) => c.collection === 'obligations')!;
    expect(rent).toMatchObject({ mineDevice: 'Sam’s iPhone', theirsDevice: 'Alex’s iPhone', kept: 'mine' });
    expect([(rent.mine as unknown as { notes: string }).notes, (rent.theirs as unknown as { notes: string }).notes]).toEqual(['B rent', 'A rent']);
    expect(rent.mineAt > rent.theirsAt).toBe(true);
    expect(changedFields(fieldDiff(b.get()!, rent.mine, rent.theirs))).toEqual(['notes']);
  });
  test('keep mine changes nothing; keep theirs switches that one item', async () => {
    const { a, b } = await pair();
    const { conflicts } = send(a, b);
    const before = b.get()!;
    expect(applyChoices(before, conflicts, all(conflicts, 'mine'))).toBe(before);
    const rent = conflicts.find((c) => c.collection === 'obligations')!;
    b.update((d) => applyChoices(d, conflicts, { [conflictKey(rent)]: 'theirs' }));
    expect(notes(b)).toBe('A rent');
    expect(studio(b)).toBe('skipped'); // the other conflict keeps this device's version
  });
  test('keep all theirs switches every conflict', async () => {
    const { a, b } = await pair();
    const { conflicts } = send(a, b);
    b.update((d) => applyChoices(d, conflicts, all(conflicts, 'theirs')));
    expect([notes(b), studio(b)]).toEqual(['A rent', 'paid']);
  });
  test('an applied choice is recorded: the next sync does not raise it again, both ways', async () => {
    const { a, b } = await pair();
    const first = send(a, b);
    b.update((d) => applyChoices(d, first.conflicts, all(first.conflicts, 'theirs')));
    // the same phone sends again without having changed anything
    expect(send(a, b).conflicts).toEqual([]);
    expect([notes(b), studio(b)]).toEqual(['A rent', 'paid']);
    // and back the other way
    expect(send(b, a).conflicts).toEqual([]);
    expect(shared(a.get()!)).toEqual(shared(b.get()!));
    expect(send(a, b).conflicts).toEqual([]);
  });
  test('keeping this device’s version is also settled after one round', async () => {
    const { a, b } = await pair();
    const first = send(a, b);
    b.update((d: AppData) => applyChoices(d, first.conflicts, all(first.conflicts, 'mine')));
    expect(send(a, b).conflicts).toEqual([]);
    expect(send(b, a).conflicts).toEqual([]);
    expect([notes(a), studio(a)]).toEqual(['B rent', 'skipped']);
    expect(shared(a.get()!)).toEqual(shared(b.get()!));
  });
});
