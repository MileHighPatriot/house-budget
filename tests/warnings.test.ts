import { describe, expect, test } from 'vitest';
import { copyBillTo, patchOccurrence, removeOccurrence, upsert } from '../src/lib/actions';
import { dismissedStore } from '../src/lib/dismissedStore';
import { forecast } from '../src/lib/forecast';
import { splitDismissed, plainName, warnings, STALE_DAYS } from '../src/lib/warnings';
import type { AppData, Obligation } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const NAME = 'Phone plan (Sam)';
const kinds = (data: AppData, today = TODAY) => warnings(data, today).map((w) => w.kind);
const twin = (data: AppData, name: string, more: Partial<Obligation> = {}): AppData =>
  upsert(data, 'obligations', { ...bill(data, NAME), id: `twin-${name}`, name, ...more });

describe('bill warnings', () => {
  test('a clean month shows nothing', () => {
    expect(warnings(seed(), TODAY)).toEqual([]);
  });

  test('names are compared without case, brackets or punctuation', () => {
    expect(plainName('Car Tags, renewal (truck)')).toBe('car tags renewal');
    expect(plainName('Phone plan [Sam]')).toBe('phone plan');
  });

  test('two bills that look alike and are due in the same month are listed, first, and only once', () => {
    const once = { type: 'once' as const, date: '2026-12-31' };
    let data = upsert(seed(), 'obligations', { ...bill(seed(), NAME), id: 'tags-a', name: 'Road tags (car)', schedule: once, amountCents: 30000 });
    data = upsert(data, 'obligations', { ...bill(data, NAME), id: 'tags-b', name: 'Road tags (truck)', schedule: once, amountCents: 9000, amountStatus: 'confirm' });
    const list = warnings(data, TODAY);
    expect(list[0]).toMatchObject({ kind: 'duplicate', id: 'duplicate:tags-a:tags-b', target: { type: 'bill' } });
    expect(list[0].detail).toContain('Road tags (car)');
    expect(list[0].detail).toContain('Road tags (truck)');
    expect(list.filter((w) => w.kind === 'duplicate')).toHaveLength(1);
    // a third copy joins the same warning instead of adding two more
    const three = warnings(upsert(data, 'obligations', { ...bill(data, 'Road tags (truck)'), id: 'tags-c', name: 'Road tags (van)' }), TODAY).filter((w) => w.kind === 'duplicate');
    expect(three).toHaveLength(1);
    expect(three[0]).toMatchObject({ id: 'duplicate:tags-a:tags-b:tags-c', title: '3 bills look alike' });
    // the same pair gives the same id on another day, so a dismissal sticks
    expect(warnings(data, '2026-12-05')[0].id).toBe(list[0].id);
    // different months, a different name, or one left out of the forecast: no warning
    expect(kinds(upsert(data, 'obligations', { ...bill(data, 'Road tags (truck)'), schedule: { type: 'once', date: '2027-01-15' } }))).not.toContain('duplicate');
    expect(kinds(upsert(data, 'obligations', { ...bill(data, 'Road tags (truck)'), name: 'Boat tags' }))).not.toContain('duplicate');
    expect(kinds(upsert(data, 'obligations', { ...bill(data, 'Road tags (truck)'), includeInForecast: false }))).not.toContain('duplicate');
  });

  test('a longer name that starts with the shorter one counts as alike', () => {
    expect(kinds(twin(seed(), 'Phone plan second line'))).toContain('duplicate');
    expect(kinds(twin(seed(), 'Phonebook'))).not.toContain('duplicate');
  });

  test('a due date set higher than its bill is listed; a lower one is not', () => {
    const start = seed();
    const ob = bill(start, NAME);
    const due = '2026-12-08';
    const high = patchOccurrence(start, ob.id, due, { amountCents: ob.amountCents + 5000 });
    const w = warnings(high, TODAY).find((x) => x.kind === 'override')!;
    expect(w).toMatchObject({ id: `override:${ob.id}:${due}`, severity: 'high', target: { type: 'occurrence', id: ob.id, dueDate: due } });
    expect(w.removable).toBeUndefined();
    // within the matching tolerance, lower, or already paid: nothing
    expect(kinds(patchOccurrence(start, ob.id, due, { amountCents: ob.amountCents + 100 }))).not.toContain('override');
    expect(kinds(patchOccurrence(start, ob.id, due, { amountCents: ob.amountCents - 5000 }))).not.toContain('override');
    expect(kinds(patchOccurrence(high, ob.id, due, { status: 'paid', paidCents: ob.amountCents + 5000, paidDate: due }))).not.toContain('override');
  });

  test('a copy on a day the bill is not due is listed and can be removed', () => {
    const start = seed();
    const ob = bill(start, NAME);
    const data = copyBillTo(start, ob.id, '2026-12-19', ob.amountCents);
    const w = warnings(data, TODAY).find((x) => x.kind === 'stray')!;
    expect(w).toMatchObject({ id: `stray:${ob.id}:2026-12-19`, removable: { obligationId: ob.id, dueDate: '2026-12-19' } });
    expect(kinds(data)).not.toContain('override');
    expect(warnings(removeOccurrence(data, w.removable!.obligationId, w.removable!.dueDate), TODAY)).toEqual([]);
  });

  test('same-name bills a week apart are a plan and are not listed; off any weekly pattern they are', () => {
    const part = (data: AppData, id: string, date: string): AppData =>
      upsert(data, 'obligations', { ...bill(data, NAME), id, name: 'Split payment', amountCents: 5000, schedule: { type: 'once', date } });
    const weekly = ['2027-01-08', '2027-01-15', '2027-01-22'].reduce((d, date, i) => part(d, `part-${i}`, date), seed());
    expect(kinds(weekly)).not.toContain('duplicate');
    // two of them on uneven days in one month
    const uneven = part(part(seed(), 'part-a', '2027-01-08'), 'part-b', '2027-01-19');
    expect(warnings(uneven, TODAY).filter((w) => w.kind === 'duplicate').map((w) => w.id)).toEqual(['duplicate:part-a:part-b']);
    // a weekly run with one more on a day that is already taken
    expect(kinds(part(weekly, 'part-x', '2027-01-15'))).toContain('duplicate');
    // two on the same day
    expect(kinds(part(part(seed(), 'part-a', '2027-01-08'), 'part-b', '2027-01-08'))).toContain('duplicate');
  });

  test('a paycheck that ends before it starts is reported, with the reason to leave it', () => {
    const start = seed();
    const two = start.streams.find((x) => x.cadence === 'biweekly')!;
    const data: AppData = {
      ...upsert(start, 'streams', { ...two, startDate: '2026-12-16', endDate: '2026-12-15' }),
      payOverrides: [
        ...start.payOverrides,
        { id: 'k1', streamId: two.id, datedDate: '2026-12-01', status: 'expected', actualCents: 50000 },
        { id: 'k2', streamId: two.id, datedDate: '2026-12-15', status: 'expected', actualCents: 50000 },
      ],
    };
    // checks entered one by one after the end date mean it is set up that way on purpose: nothing is listed
    const after = { id: 'k3', streamId: two.id, datedDate: '2027-01-01', status: 'expected' as const, actualCents: 50000 };
    expect(kinds({ ...data, payOverrides: [...data.payOverrides, after] })).not.toContain('stream-dates');
    expect(kinds({ ...data, payOverrides: [...data.payOverrides, { ...after, status: 'skipped' as const }] })).toContain('stream-dates');
    expect(kinds({ ...data, payOverrides: start.payOverrides })).toContain('stream-dates');
    const w = warnings(data, TODAY).find((x) => x.kind === 'stream-dates')!;
    expect(w).toMatchObject({ id: `stream-dates:${two.id}`, target: { type: 'stream', id: two.id } });
    expect(w.detail).toContain('2 checks');
    expect(w.detail).toMatch(/count this income twice/);
    expect(w.removable).toBeUndefined();
    // an ordinary end date, or an archived stream, is fine
    expect(kinds(upsert(start, 'streams', { ...two, endDate: '2027-06-30' }))).not.toContain('stream-dates');
    expect(kinds(upsert(data, 'streams', { ...data.streams.find((x) => x.id === two.id)!, archived: true }))).not.toContain('stream-dates');
  });

  test(`an estimate left alone for more than ${STALE_DAYS} days is listed, and any edit resets it`, () => {
    const start = seed();
    const est = start.obligations.find((o) => o.status === 'active' && o.includeInForecast && o.amountStatus === 'estimate')!;
    const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}`;
    // touched on Nov 28 (Denver): 14 days later is fine, 15 is listed
    expect(warnings(start, day(12)).filter((w) => w.kind === 'stale')).toEqual([]);
    const late = warnings(start, day(13)).filter((w) => w.kind === 'stale');
    const mine = late.find((w) => w.target.id === est.id)!;
    expect(mine.title).toBe('Not checked in 15 days');
    expect(mine.detail).toMatch(/Any edit to it resets this/);
    const edited = upsert(start, 'obligations', { ...est, updatedAt: '2026-12-10T18:00:00.000Z' });
    expect(warnings(edited, day(13)).some((w) => w.kind === 'stale' && w.target.id === est.id)).toBe(false);
    // a confirmed bill is never listed
    expect(late.some((w) => w.target.id === bill(start, 'Fiber Internet').id)).toBe(false);
    // the oldest come first, after the other kinds
    const mixed = warnings(twin(start, 'Phone plan second line'), day(13));
    expect(mixed[0].kind).toBe('duplicate');
  });

  test('dismissing hides a warning and restoring brings it back', () => {
    const data = twin(copyBillTo(seed(), bill(seed(), NAME).id, '2026-12-19', 1000), 'Phone plan second line');
    const list = warnings(data, TODAY);
    expect(list.length).toBeGreaterThanOrEqual(2);
    dismissedStore.restore();
    let calls = 0;
    const stop = dismissedStore.subscribe(() => { calls += 1; });
    dismissedStore.dismiss(list[0].id);
    dismissedStore.dismiss(list[0].id);
    expect(calls).toBe(1);
    let split = splitDismissed(list, dismissedStore.get());
    expect(split.hidden.map((w) => w.id)).toEqual([list[0].id]);
    expect(split.showing).toHaveLength(list.length - 1);
    // the list is worked out again later: the dismissal still holds
    expect(splitDismissed(warnings(data, '2026-12-03'), dismissedStore.get()).hidden).toHaveLength(1);
    dismissedStore.restore();
    split = splitDismissed(list, dismissedStore.get());
    expect(split.hidden).toEqual([]);
    expect(split.showing).toHaveLength(list.length);
    expect(calls).toBe(2);
    stop();
  });

  test('working out the warnings never changes the data or the forecast', () => {
    const data = twin(copyBillTo(seed(), bill(seed(), NAME).id, '2026-12-19', 1000), 'Phone plan second line');
    const before = JSON.stringify(data);
    const days = JSON.stringify(forecast(data, TODAY));
    warnings(data, TODAY);
    warnings(data, '2026-12-20');
    expect(JSON.stringify(data)).toBe(before);
    expect(JSON.stringify(forecast(data, TODAY))).toBe(days);
  });
});
