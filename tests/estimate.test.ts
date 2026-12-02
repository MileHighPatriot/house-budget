import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, setPayDate } from '../src/lib/actions';
import { weekday } from '../src/lib/dates';
import {
  applyDraft, dayInWeek, draftChanges, emptyDraft, estimateWeeks, fillFromDue, maxWeeks, moveKey, moveTo, payWeekStart, place, placeable, reality,
  pruneDraft, setPlacement, unplace, type Draft,
} from '../src/lib/estimate';
import { forecast } from '../src/lib/forecast';
import { occurrences } from '../src/lib/schedule';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29'; // a Sunday
const NAME = 'Phone plan (Sam)';
const DUE = '2026-12-08';
const W1 = '2026-11-27';
const W2 = '2026-12-04';
const W3 = '2026-12-11';
const W4 = '2026-12-18';
/** The phone bill due Dec 8, as the worksheet sees it. */
const phone = (data: AppData, draft: Draft = emptyDraft()) =>
  placeable(data, draft, TODAY).find((b) => b.key === moveKey(bill(data, NAME).id, DUE))!;
const occOf = (data: AppData) => occurrences(data, DUE, DUE).find((o) => o.name.startsWith(NAME))!;
const lefts = (data: AppData, draft: Draft, count = 6) => estimateWeeks(data, draft, TODAY, count).map((w) => w.leftCents);

describe('the worksheet', () => {
  test('a week runs Friday to Thursday', () => {
    expect(payWeekStart('2026-11-27')).toBe('2026-11-27'); // Friday
    expect(payWeekStart('2026-11-29')).toBe('2026-11-27'); // Sunday
    expect(payWeekStart('2026-12-03')).toBe('2026-11-27'); // Thursday
    expect(payWeekStart('2026-12-04')).toBe('2026-12-04');
    for (const w of estimateWeeks(seed(), emptyDraft(), TODAY, 6)) expect([weekday(w.start), weekday(w.end)]).toEqual([5, 4]);
    expect(maxWeeks(seed(), TODAY)).toBeGreaterThanOrEqual(12);
  });

  test('it starts blank: paychecks only, no bills in any week', () => {
    const data = seed();
    const weeks = estimateWeeks(data, emptyDraft(), TODAY, 6);
    expect(weeks.every((w) => w.bills.length === 0)).toBe(true);
    expect(weeks.some((w) => w.ins.length > 0)).toBe(true);
    expect(weeks[0].startCents).toBe(data.accounts[0].balanceCents);
    for (const [i, w] of weeks.entries()) {
      expect(w.outCents).toBe(w.everydayCents);
      expect(w.leftCents).toBe(w.startCents + w.inCents - w.outCents);
      if (i > 0) expect(w.startCents).toBe(weeks[i - 1].leftCents);
    }
  });

  test('every unpaid bill in the forecast can be placed, with all of it left', () => {
    const data = seed();
    const list = placeable(data, emptyDraft(), TODAY);
    expect(list.length).toBeGreaterThan(10);
    expect(list.every((b) => b.placedCents === 0 && b.leftCents === b.owedCents && b.owedCents > 0 && b.occ.included)).toBe(true);
    expect(phone(data).owedCents).toBe(bill(data, NAME).amountCents);
  });

  test('placing a bill takes it out of that week and every week after', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    const before = lefts(data, emptyDraft());
    const draft = place(emptyDraft(), phone(data), W3, cents);
    const after = lefts(data, draft);
    expect(after.map((v, i) => before[i] - v)).toEqual([0, 0, cents, cents, cents, cents]);
    const line = estimateWeeks(data, draft, TODAY, 6)[2].bills[0];
    expect([line.bill.occ.name, line.cents, line.part, line.date]).toEqual([bill(data, NAME).name, cents, false, W3]);
    expect(phone(data, draft).leftCents).toBe(0);
    expect(data.occurrenceOverrides).toEqual(seed().occurrenceOverrides);
  });

  test('part of a bill can go in one week and the rest in another, never more than the bill', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    let draft = place(emptyDraft(), phone(data), W2, 10000);
    expect(phone(data, draft)).toMatchObject({ placedCents: 10000, leftCents: cents - 10000 });
    expect(estimateWeeks(data, draft, TODAY, 3)[1].bills[0]).toMatchObject({ cents: 10000, part: true });
    // asking for more than is left gives what is left
    draft = place(draft, phone(data, draft), W3, 999999);
    expect(draft.placed[phone(data).key]).toEqual([{ week: W2, cents: 10000 }, { week: W3, cents: cents - 10000 }]);
    // adding to a week that already has some tops it up, held to the bill
    draft = place(draft, phone(data, draft), W2, 500);
    expect(phone(data, draft).leftCents).toBe(0);
    // changing one week's amount frees the rest; taking it out frees it all
    draft = setPlacement(draft, phone(data, draft), W3, 2000);
    expect(phone(data, draft).leftCents).toBe(cents - 12000);
    draft = unplace(unplace(draft, phone(data, draft), W2), phone(data, draft), W3);
    expect(draft.placed).toEqual({});
  });

  test('a week with more bills than money is short, by the gap', () => {
    const data = seed();
    let draft = emptyDraft();
    for (const b of placeable(data, draft, TODAY)) draft = place(draft, b, W1, b.owedCents);
    const w = estimateWeeks(data, draft, TODAY, 2)[0];
    expect(w.short).toBe(true);
    expect(w.gapCents).toBe(data.settings.cushionCents - w.leftCents);
  });

  test('a paycheck guess changes the worksheet at once, and applying saves it as that payday\'s expected amount', () => {
    const data = seed();
    const plain = estimateWeeks(data, emptyDraft(), TODAY, 4);
    const pay = plain.flatMap((w) => w.ins).find((p) => !p.landed)!;
    const draft: Draft = { ...emptyDraft(), income: { [pay.key]: pay.cents + 10000 } };
    const guessed = estimateWeeks(data, draft, TODAY, 4);
    expect(guessed[3].leftCents).toBe(plain[3].leftCents + 10000);
    expect(guessed.flatMap((w) => w.ins).find((p) => p.key === pay.key)!.guessed).toBe(true);
    expect(data.payOverrides).toEqual(seed().payOverrides);
    const applied = applyDraft(data, draft, TODAY);
    // the forecast now uses the guess, so Home and the worksheet agree
    expect(forecast(applied, TODAY).at(-1)!.balanceCents).toBe(forecast(data, TODAY).at(-1)!.balanceCents + 10000);
    expect(estimateWeeks(applied, emptyDraft(), TODAY, 4)[3].leftCents).toBe(guessed[3].leftCents);
    expect(draftChanges(data, draft, TODAY).changes.map((c) => c.line)).toEqual([expect.stringMatching(/: expect \$[\d,.]+ \(was \$[\d,.]+\)$/)]);
    // a guess equal to what is already expected is nothing to save
    expect(applyDraft(data, { ...emptyDraft(), income: { [pay.key]: pay.cents } }, TODAY)).toBe(data);
    // a guess for a payday that is gone is dropped
    expect(pruneDraft(data, { ...emptyDraft(), income: { 'nobody|2026-12-04': 5 } }, TODAY).income).toEqual({});
  });

  test('a bill dropped in its own week keeps its due date; in another week it is paid that Friday', () => {
    expect(dayInWeek(DUE, payWeekStart(DUE), TODAY)).toBe(DUE);
    expect(dayInWeek(DUE, W1, TODAY)).toBe(TODAY); // a week already under way: today, not last Friday
    expect(dayInWeek(DUE, W4, TODAY)).toBe(W4);
  });
});

describe('applying the worksheet', () => {
  test('a whole bill in a later week is put off to that Friday; in an earlier week it is paid early', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const later = place(emptyDraft(), phone(data), W4, ob.amountCents);
    expect(applyDraft(data, later, TODAY)).toEqual(setPayDate(data, ob.id, DUE, 'put-off', W4));
    expect(draftChanges(data, later, TODAY).changes.map((c) => c.line)).toEqual([`${ob.name}, due Dec 8: put off to Dec 18`]);
    const earlier = place(emptyDraft(), phone(data), W1, ob.amountCents);
    expect(applyDraft(data, earlier, TODAY)).toEqual(setPayDate(data, ob.id, DUE, 'moved', TODAY));
  });

  test('a bill left in the week it is due changes nothing', () => {
    const data = seed();
    const draft = place(emptyDraft(), phone(data), W2, bill(data, NAME).amountCents);
    expect(applyDraft(data, draft, TODAY)).toBe(data);
    expect(draftChanges(data, draft, TODAY)).toEqual({ changes: [], stale: [] });
  });

  test('parts become a payment plan that adds up to the bill', () => {
    const data = seed();
    const ob = bill(data, NAME);
    let draft = place(emptyDraft(), phone(data), W2, 10000);
    draft = place(draft, phone(data, draft), W4, ob.amountCents - 10000);
    const occ = occOf(applyDraft(data, draft, TODAY));
    expect(occ.plan?.kind).toBe('plan');
    expect(occ.payments.map((p) => [p.date, p.cents])).toEqual([[DUE, 10000], [W4, ob.amountCents - 10000]]);
    expect(draftChanges(data, draft, TODAY).changes).toHaveLength(1);
  });

  test('what is not placed of a bill stays on the day it is paid now', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const draft = place(emptyDraft(), phone(data), W4, 6000);
    const occ = occOf(applyDraft(data, draft, TODAY));
    expect(occ.payments.map((p) => [p.date, p.cents])).toEqual([[DUE, ob.amountCents - 6000], [W4, 6000]]);
  });

  test('bills that were never placed are untouched', () => {
    const data = seed();
    const draft = place(emptyDraft(), phone(data), W4, bill(data, NAME).amountCents);
    const applied = applyDraft(data, draft, TODAY);
    expect(applied.occurrenceOverrides.filter((o) => o.obligationId !== bill(data, NAME).id)).toEqual(data.occurrenceOverrides);
    expect(applied.obligations).toEqual(data.obligations);
  });

  test('a bill that got paid meanwhile drops off the worksheet', () => {
    const data = seed();
    const ob = bill(data, NAME);
    const draft = place(emptyDraft(), phone(data), W4, ob.amountCents);
    const paid = setOccurrenceStatus(data, ob.id, DUE, 'paid', { cents: ob.amountCents, date: '2026-12-01' });
    expect(draftChanges(paid, draft, TODAY).stale).toEqual([moveKey(ob.id, DUE)]);
    expect(pruneDraft(paid, draft, TODAY).placed).toEqual({});
    expect(applyDraft(paid, draft, TODAY)).toBe(paid);
    expect(pruneDraft(data, draft, TODAY)).toBe(draft);
    expect(estimateWeeks(paid, draft, TODAY, 6).every((w) => w.bills.length === 0)).toBe(true);
  });
});

describe('fill from Due', () => {
  test('every bill lands where Due has it: each week ends where the forecast does, and applying changes nothing', () => {
    for (const data of [seed(), setPayDate(seed(), bill(seed(), NAME).id, DUE, 'put-off', '2026-12-19')]) {
      const draft = fillFromDue(data, TODAY);
      const days = new Map(forecast(data, TODAY).map((d) => [d.date, d.balanceCents]));
      for (const w of estimateWeeks(data, draft, TODAY, 8)) expect(w.leftCents).toBe(days.get(w.end));
      expect(placeable(data, draft, TODAY).every((b) => b.leftCents === 0)).toBe(true);
      expect(applyDraft(data, draft, TODAY)).toBe(data);
      expect(draftChanges(data, draft, TODAY).changes).toEqual([]);
    }
  });

  test('it keeps the paycheck guesses', () => {
    expect(fillFromDue(seed(), TODAY, { a: 5 }).income).toEqual({ a: 5 });
  });
});

describe('the Due tab\'s dates', () => {
  test('a bill that was moved is listed under the day it was moved to, and keeps that day in its week', () => {
    const start = seed();
    const ob = bill(start, NAME);
    const data = setPayDate(start, ob.id, DUE, 'put-off', '2026-12-16');
    const b = phone(data);
    expect([b.when, b.occ.dueDate]).toEqual(['2026-12-16', DUE]);
    // placed in the week Due already has it in: the same day, so nothing to apply
    const kept = place(emptyDraft(), b, W3, b.owedCents);
    expect(estimateWeeks(data, kept, TODAY, 4)[2].bills[0].date).toBe('2026-12-16');
    expect(applyDraft(data, kept, TODAY)).toBe(data);
    // placed back in the week it was first due: its due date again
    const back = place(emptyDraft(), b, W2, b.owedCents);
    expect(occOf(applyDraft(data, back, TODAY)).payDate).toBe(DUE);
    expect(draftChanges(data, back, TODAY).changes.map((c) => c.line)).toEqual([`${ob.name}, due Dec 8: back to its due date`]);
  });

  test('the list is in the Due tab\'s order', () => {
    const start = seed();
    const data = setPayDate(start, bill(start, NAME).id, DUE, 'put-off', '2027-01-20');
    const list = placeable(data, emptyDraft(), TODAY);
    expect(list.map((b) => b.when)).toEqual([...list.map((b) => b.when)].sort());
    expect(list.findIndex((b) => b.key === phone(data).key)).toBeGreaterThan(list.findIndex((b) => b.when > DUE));
  });
});

describe('moving a placed bill to another week', () => {
  test('the whole bill leaves one week and lands in the other', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    const before = lefts(data, emptyDraft());
    const placed = place(emptyDraft(), phone(data), W2, cents);
    const moved = moveTo(placed, phone(data, placed), W2, W4);
    expect(moved.placed[phone(data).key]).toEqual([{ week: W4, cents }]);
    expect(lefts(data, moved).map((v, i) => before[i] - v)).toEqual([0, 0, 0, cents, cents, cents]);
    expect(occOf(applyDraft(data, moved, TODAY)).payDate).toBe(W4);
    // moving it earlier works the same way
    const back = moveTo(moved, phone(data, moved), W4, W2);
    expect(back.placed).toEqual(placed.placed);
  });

  test('a part moves with its amount, joins what is already in the other week, and never passes the bill', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    let draft = place(emptyDraft(), phone(data), W2, 5000);
    draft = place(draft, phone(data, draft), W3, 3000);
    const joined = moveTo(draft, phone(data, draft), W2, W3);
    expect(joined.placed[phone(data).key]).toEqual([{ week: W3, cents: 8000 }]);
    const changed = moveTo(draft, phone(data, draft), W2, W4, 999999);
    expect(changed.placed[phone(data).key]).toEqual([{ week: W3, cents: 3000 }, { week: W4, cents: cents - 3000 }]);
    // the same week with a new amount is just a change of amount
    expect(moveTo(draft, phone(data, draft), W2, W2, 6000).placed[phone(data).key]).toEqual([{ week: W2, cents: 6000 }, { week: W3, cents: 3000 }]);
  });
});

describe('the whole picture, counting bills that are not on the worksheet', () => {
  test('a blank worksheet looks fine, but the real weeks are the forecast', () => {
    const data = seed();
    const real = reality(data, emptyDraft(), TODAY, 8);
    const days = new Map(forecast(data, TODAY).map((d) => [d.date, d.balanceCents]));
    for (const w of real.weeks) expect(w.leftCents).toBe(days.get(w.end));
    expect(real.looseCount).toBe(placeable(data, emptyDraft(), TODAY).length);
    expect(real.looseCents).toBe(placeable(data, emptyDraft(), TODAY).reduce((s, b) => s + b.owedCents, 0));
    // the worksheet itself has nothing going out
    expect(estimateWeeks(data, emptyDraft(), TODAY, 8).every((w) => w.bills.length === 0)).toBe(true);
  });

  test('a worksheet can be covered while Due is short: the real weeks say so', () => {
    const start = seed();
    const poor = { ...start, accounts: [{ ...start.accounts[0], balanceCents: -100000 }] };
    const draft = place(emptyDraft(), phone(poor), W4, bill(poor, NAME).amountCents);
    expect(estimateWeeks(poor, draft, TODAY, 8).slice(1).some((w) => !w.short)).toBe(true);
    const real = reality(poor, draft, TODAY, 8);
    expect(real.firstShort).toBeDefined();
    expect(real.looseCount).toBe(placeable(poor, draft, TODAY).length - 1);
  });

  test('the real weeks follow the worksheet: a bill moved later frees the earlier weeks for real', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    const before = reality(data, emptyDraft(), TODAY, 6).weeks.map((w) => w.leftCents);
    const after = reality(data, place(emptyDraft(), phone(data), W4, cents), TODAY, 6).weeks.map((w) => w.leftCents);
    expect(after.map((v, i) => v - before[i])).toEqual([0, cents, cents, 0, 0, 0]);
  });

  test('part of a bill on the worksheet leaves the rest counted as not placed', () => {
    const data = seed();
    const cents = bill(data, NAME).amountCents;
    const all = reality(data, emptyDraft(), TODAY, 6);
    const part = reality(data, place(emptyDraft(), phone(data), W2, 5000), TODAY, 6);
    expect(part.looseCount).toBe(all.looseCount);
    expect(part.looseCents).toBe(all.looseCents - 5000);
    expect(part.weeks.map((w) => w.leftCents)).toEqual(all.weeks.map((w) => w.leftCents));
    expect(cents).toBeGreaterThan(5000);
  });

  test('with everything placed, the worksheet and the real weeks agree', () => {
    const data = seed();
    const draft = fillFromDue(data, TODAY);
    const real = reality(data, draft, TODAY, 8);
    expect(real.looseCount).toBe(0);
    expect(real.weeks.map((w) => w.leftCents)).toEqual(estimateWeeks(data, draft, TODAY, 8).map((w) => w.leftCents));
  });

  test('paycheck guesses are part of the real weeks, because applying saves them', () => {
    const data = seed();
    const pay = estimateWeeks(data, emptyDraft(), TODAY, 4).flatMap((w) => w.ins).find((p) => !p.landed)!;
    const guessed: Draft = { ...emptyDraft(), income: { [pay.key]: pay.cents + 50000 } };
    const plain = reality(data, emptyDraft(), TODAY, 6).weeks.map((w) => w.leftCents);
    expect(reality(data, guessed, TODAY, 6).weeks.at(-1)!.leftCents).toBe(plain.at(-1)! + 50000);
  });
});
