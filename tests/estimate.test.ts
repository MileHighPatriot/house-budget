import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, setPayDate } from '../src/lib/actions';
import { weekday } from '../src/lib/dates';
import {
  applyDraft, dayInWeek, defaultMust, draftChanges, emptyDraft, estimateWeeks, maxWeeks, moveKey, payWeekStart, pruneDraft, type Draft,
} from '../src/lib/estimate';
import { forecast } from '../src/lib/forecast';
import { evenParts } from '../src/lib/plan';
import { occurrences } from '../src/lib/schedule';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29'; // a Sunday
const NAME = 'Phone plan (Sam)';
const DUE = '2026-12-08';
const withMove = (key: string, move: Draft['moves'][string]): Draft => ({ ...emptyDraft(), moves: { [key]: move } });

describe('estimate weeks', () => {
  test('a week runs Friday to Thursday', () => {
    expect(payWeekStart('2026-11-27')).toBe('2026-11-27'); // Friday
    expect(payWeekStart('2026-11-29')).toBe('2026-11-27'); // Sunday
    expect(payWeekStart('2026-12-03')).toBe('2026-11-27'); // Thursday
    expect(payWeekStart('2026-12-04')).toBe('2026-12-04');
    const weeks = estimateWeeks(seed(), emptyDraft(), TODAY, 6);
    expect(weeks).toHaveLength(6);
    for (const w of weeks) expect([weekday(w.start), weekday(w.end)]).toEqual([5, 4]);
  });

  test('week 1 starts from the account balance and each week carries what is left', () => {
    const data = seed();
    const weeks = estimateWeeks(data, emptyDraft(), TODAY, 6);
    expect(weeks[0].startCents).toBe(data.accounts[0].balanceCents);
    for (const [i, w] of weeks.entries()) {
      expect(w.leftCents).toBe(w.startCents + w.inCents - w.outCents);
      if (i > 0) expect(w.startCents).toBe(weeks[i - 1].leftCents);
    }
  });

  test('the end of each week matches the forecast for that Thursday', () => {
    const data = seed();
    const days = new Map(forecast(data, TODAY).map((d) => [d.date, d.balanceCents]));
    for (const w of estimateWeeks(data, emptyDraft(), TODAY, 8)) expect(w.leftCents).toBe(days.get(w.end));
  });

  test('a week below the cushion is short, by the gap', () => {
    const data = seed();
    const poor = { ...data, accounts: [{ ...data.accounts[0], balanceCents: -500000 }] };
    const w = estimateWeeks(poor, emptyDraft(), TODAY, 2)[0];
    expect(w.short).toBe(true);
    expect(w.gapCents).toBe(poor.settings.cushionCents - w.leftCents);
  });

  test('moving a bill takes it out of one week and puts it in another; the data is untouched', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const key = moveKey(ob.id, DUE);
    const before = estimateWeeks(data, emptyDraft(), TODAY, 6);
    const from = before.findIndex((w) => w.bills.some((b) => b.key === key));
    const target = before[from + 2].start;
    const draft = withMove(key, { kind: 'day', date: dayInWeek(DUE, target, TODAY) });
    const after = estimateWeeks(data, draft, TODAY, 6);
    expect(after[from].bills.some((b) => b.key === key)).toBe(false);
    const moved = after[from + 2].bills.find((b) => b.key === key)!;
    expect([moved.date, moved.changed, moved.cents]).toEqual([target, true, ob.amountCents]);
    expect(after[from].leftCents).toBe(before[from].leftCents + ob.amountCents);
    expect(after[from + 2].leftCents).toBe(before[from + 2].leftCents);
    expect(data.occurrenceOverrides).toEqual(seed().occurrenceOverrides);
  });

  test('a bill dropped on its own week goes back to its due date', () => {
    expect(dayInWeek(DUE, payWeekStart(DUE), TODAY)).toBe(DUE);
    expect(dayInWeek(DUE, '2026-11-27', TODAY)).toBe(TODAY); // a week already under way: today, not last Friday
    expect(dayInWeek(DUE, '2026-12-18', TODAY)).toBe('2026-12-18');
  });

  test('a split spreads the bill over weeks and still adds up', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const key = moveKey(ob.id, DUE);
    const draft = withMove(key, { kind: 'split', parts: evenParts(ob.amountCents, 3, '2026-12-04', 'week') });
    const parts = estimateWeeks(data, draft, TODAY, 6).flatMap((w) => w.bills.filter((b) => b.key === key));
    expect(parts.map((p) => p.date)).toEqual(['2026-12-04', '2026-12-11', '2026-12-18']);
    expect(parts.reduce((s, p) => s + p.cents, 0)).toBe(ob.amountCents);
  });

  test('a paycheck guess changes the totals but never the data', () => {
    const data = seed();
    const plain = estimateWeeks(data, emptyDraft(), TODAY, 4);
    const pay = plain.flatMap((w) => w.ins).find((p) => !p.landed)!;
    const draft: Draft = { ...emptyDraft(), income: { [pay.key]: pay.cents + 10000 } };
    const guessed = estimateWeeks(data, draft, TODAY, 4);
    expect(guessed[3].leftCents).toBe(plain[3].leftCents + 10000);
    expect(guessed.flatMap((w) => w.ins).find((p) => p.key === pay.key)!.guessed).toBe(true);
    expect(applyDraft(data, draft, TODAY)).toBe(data);
    expect(draftChanges(data, draft, TODAY).changes).toEqual([]);
  });

  test('applying the draft is the same edit as "Change when I pay"', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const later = withMove(moveKey(ob.id, DUE), { kind: 'day', date: '2026-12-18' });
    expect(applyDraft(data, later, TODAY)).toEqual(setPayDate(data, ob.id, DUE, 'put-off', '2026-12-18'));
    const earlier = withMove(moveKey(ob.id, DUE), { kind: 'day', date: '2026-12-04' });
    expect(applyDraft(data, earlier, TODAY)).toEqual(setPayDate(data, ob.id, DUE, 'moved', '2026-12-04'));
    expect(draftChanges(data, later, TODAY).changes.map((c) => c.line)).toEqual([`${ob.name}, due Dec 8: put off to Dec 18`]);
    expect(draftChanges(data, earlier, TODAY).changes.map((c) => c.line)).toEqual([`${ob.name}, due Dec 8: pay Dec 4`]);
    const applied = applyDraft(data, later, TODAY);
    expect(occurrences(applied, DUE, DUE).find((o) => o.obligationId === ob.id)!.payDate).toBe('2026-12-18');
  });

  test('a move for a bill that got paid meanwhile is dropped', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const draft = withMove(moveKey(ob.id, DUE), { kind: 'day', date: '2026-12-18' });
    const paid = setOccurrenceStatus(data, ob.id, DUE, 'paid', { cents: ob.amountCents, date: '2026-12-01' });
    expect(draftChanges(paid, draft, TODAY).stale).toEqual([moveKey(ob.id, DUE)]);
    expect(pruneDraft(paid, draft, TODAY).moves).toEqual({});
    expect(applyDraft(paid, draft, TODAY)).toBe(paid);
    expect(pruneDraft(data, draft, TODAY)).toBe(draft);
  });

  test('bills and loans have to be paid by default; cards and subscriptions are wants', () => {
    const data = seed();
    for (const ob of data.obligations) {
      expect(defaultMust(ob)).toBe(ob.kind === 'bill' || ob.kind === 'loan' || !!ob.lateFeeCents);
    }
    expect(maxWeeks(data, TODAY)).toBeGreaterThanOrEqual(12);
  });
});
