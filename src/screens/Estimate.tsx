import { useState, useSyncExternalStore } from 'react';
import { addDays, fmtDay, fmtWeekday } from '../lib/dates';
import {
  applyDraft, draftChanges, estimateWeeks, fillFromDue, isEmptyDraft, maxWeeks, payWeekStart, place, placeable,
  moveTo, pruneDraft, reality, unplace, type Placeable, type Week, type WeekBill, type WeekPay,
} from '../lib/estimate';
import { estimateStore } from '../lib/estimateStore';
import { fmt, fmtWhole, parseMoney, toInput } from '../lib/money';
import type { ISODate } from '../lib/types';
import { Estimate as EstimateBadge } from '../ui/bits';
import { useApp } from '../ui/ctx';
import { money, str, type FormSpec } from '../ui/Form';

const useDraft = () => useSyncExternalStore(estimateStore.subscribe, estimateStore.get);
const weekRange = (w: { start: ISODate; end: ISODate }) => `${fmtDay(w.start)} to ${fmtDay(w.end)}`;

/** The date the Due tab shows for a bill; when it was moved there, the original due date too. */
const whenText = (b: Placeable): string =>
  b.when === b.occ.dueDate ? `due ${fmtDay(b.when)}` : `${fmtDay(b.when)} on Due (was due ${fmtDay(b.occ.dueDate)})`;

/** A paycheck guess: this estimate only. */
function guessSpec(pay: WeekPay): FormSpec {
  return {
    title: `${pay.label}, ${fmtDay(pay.date)}`,
    note: `Planned ${fmt(pay.plannedCents)}. A guess typed here is used on the worksheet now, and saved as this payday's expected amount when you apply.`,
    fields: [{ key: 'amount', label: 'My guess for this check', type: 'money' }],
    values: { amount: toInput(pay.cents) },
    submitLabel: 'Use this amount',
    onSubmit: (v) => {
      if (str(v.amount) === '') return 'Enter an amount.';
      const cents = Math.abs(money(v.amount));
      estimateStore.set((d) => ({ ...d, income: { ...d.income, [pay.key]: cents } }));
    },
    actions: pay.guessed
      ? [{
          label: 'Back to the planned amount',
          run: () => estimateStore.set((d) => {
            const income = { ...d.income };
            delete income[pay.key];
            return { ...d, income };
          }),
        }]
      : [],
  };
}

/** Move a placed bill to another week, change how much of it is in the week, or take it out. */
function placedSpec(line: WeekBill, week: Week, weeks: Week[], today: ISODate, say: (text: string) => void): FormSpec {
  const { bill } = line;
  const room = bill.leftCents + line.cents;
  const name = (w: Week) => (w.start === payWeekStart(today) ? `This week (${weekRange(w)})` : weekRange(w));
  return {
    title: bill.occ.name,
    note: bill.wholeOnly
      ? `${fmt(bill.owedCents)} is still owed on this bill. Part of it is already paid, so it goes in whole.`
      : `The bill is ${fmt(bill.owedCents)}, ${whenText(bill)}. Up to ${fmt(room)} can go in one week.`,
    fields: [
      { key: 'week', label: 'Pay it in the week of', type: 'select', options: weeks.map((w) => ({ value: w.start, label: `${name(w)} · ${fmt(w.leftCents)} left` })) },
      ...(bill.wholeOnly ? [] : [{ key: 'amount', label: 'Amount', type: 'money' as const }]),
    ],
    values: { week: week.start, amount: toInput(line.cents) },
    onSubmit: (v) => {
      const cents = bill.wholeOnly ? line.cents : Math.abs(money(v.amount));
      if (cents === 0) return 'Enter an amount above zero, or use “Take out of this week”.';
      if (cents > room) return `That is more than is left of this bill (${fmt(room)}).`;
      const to = str(v.week);
      estimateStore.set((d) => moveTo(d, bill, week.start, to, cents));
      const target = weeks.find((w) => w.start === to);
      if (target && to !== week.start) say(`${bill.occ.name} moved to ${weekRange(target)}`);
    },
    actions: [{ label: 'Take out of this week', danger: true, run: () => estimateStore.set((d) => unplace(d, bill, week.start)) }],
  };
}

/** The list of what Apply will change, with the button that does it. */
function Review() {
  const ctx = useApp();
  const { data, today } = ctx;
  const draft = useDraft();
  const { changes } = draftChanges(data, draft, today);
  const guesses = Object.keys(draft.income).length;
  const real = reality(data, draft, today, maxWeeks(data, today));
  const apply = () => {
    ctx.update((d) => applyDraft(d, draft, today));
    estimateStore.clearKeepingCopy();
    ctx.toast(`${changes.length === 1 ? '1 change' : `${changes.length} changes`} saved`);
    ctx.close();
  };
  return (
    <div data-testid="estimate-review">
      {changes.length === 0
        ? <p className="note">Nothing here differs from Due yet. Put a bill in a different week, split one, or change a paycheck first.</p>
        : (
          <>
            <p className="note">These will be saved for both of you (pay dates on Due, paycheck amounts on In):</p>
            <ul className="list" style={{ marginBottom: 12 }}>
              {changes.map((c) => <li key={c.key} data-change={c.key}>{c.line}</li>)}
            </ul>
          </>
        )}
      {real.looseCount > 0 && (
        <p className="note" data-testid="review-loose">
          <strong>{real.looseCount === 1 ? '1 bill is' : `${real.looseCount} bills are`} not on the worksheet ({fmt(real.looseCents)}).</strong>{' '}
          They stay on Due where they are and still come out of the account.
        </p>
      )}
      {real.firstShort
        ? (
          <p className="error" role="alert" data-testid="review-short">
            Counting everything on Due, the week of {fmtDay(real.firstShort.start)} ends short by {fmt(real.firstShort.gapCents)}.
          </p>
        )
        : <p className="note">Counting everything on Due, every week is covered.</p>}
      <p className="note">
        {guesses > 0 ? 'Your paycheck guesses are saved as the expected amounts for those paydays. ' : ''}The worksheet is cleared when you apply; a copy is kept, and “Bring back the last worksheet” puts it back.
      </p>
      <button type="button" className="btn primary block" disabled={changes.length === 0} onClick={apply}>Confirm</button>
    </div>
  );
}

const billLabel = (b: Placeable): string =>
  `${b.occ.name} · ${b.placedCents > 0 ? `${fmt(b.leftCents)} left of ${fmt(b.owedCents)}` : fmt(b.owedCents)} · ${fmtDay(b.when)}${b.when === b.occ.dueDate ? '' : ' (moved)'}`;

/** Pick a bill and an amount, and put it in the week on screen. */
function AddBill({ week, bills }: { week: Week; bills: Placeable[] }) {
  const loose = bills.filter((b) => b.leftCents > 0);
  const groups = [
    // grouped by the day the Due tab has each bill on, not its original due date
    { label: 'Due this week', list: loose.filter((b) => b.when >= week.start && b.when <= week.end) },
    { label: 'Due earlier, not paid', list: loose.filter((b) => b.when < week.start) },
    { label: 'Due in the next four weeks', list: loose.filter((b) => b.when > week.end && b.when <= addDays(week.end, 28)) },
  ].filter((g) => g.list.length > 0);
  const options = groups.flatMap((g) => g.list);
  const [picked, setPicked] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [error, setError] = useState('');
  // the choice follows the list: once a bill is fully placed, or the week changes, fall to the first one left
  const bill = options.find((b) => b.key === picked) ?? options[0];
  const shown = amount !== '' && bill?.key === picked ? amount : bill ? toInput(bill.leftCents) : '';

  if (!bill) return <p className="sub" data-testid="add-none">Every bill due up to four weeks past this one is placed.</p>;
  const pick = (key: string) => { setPicked(key); setAmount(''); setError(''); };
  const add = () => {
    const cents = Math.abs(parseMoney(shown) ?? 0);
    if (cents === 0) return setError('Amount: enter more than zero.');
    if (cents > bill.leftCents) return setError(`Only ${fmt(bill.leftCents)} of this bill is left to place.`);
    if (bill.wholeOnly && cents !== bill.leftCents) return setError(`Part of this bill is already paid, so the rest (${fmt(bill.leftCents)}) goes in whole.`);
    setError('');
    setAmount('');
    estimateStore.set((d) => place(d, bill, week.start, cents));
  };
  return (
    <div className="est-add" data-testid="add-bill">
      <label className="field">
        <span>Bill</span>
        <select name="bill" value={bill.key} onChange={(e) => pick(e.target.value)}>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.list.map((b) => <option key={b.key} value={b.key}>{billLabel(b)}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <label className="field grow">
          <span>Amount to pay this week</span>
          <input
            name="amount" inputMode="decimal" autoComplete="off" value={shown} disabled={bill.wholeOnly}
            onChange={(e) => { setPicked(bill.key); setAmount(e.target.value); }}
          />
        </label>
        <button type="button" className="btn primary" style={{ marginBottom: 10 }} onClick={add}>Add</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

export function Estimate() {
  const ctx = useApp();
  const { data, today } = ctx;
  const stored = useDraft();
  const draft = pruneDraft(data, stored, today);
  const weeks = estimateWeeks(data, draft, today, maxWeeks(data, today));
  const [pickedWeek, setPickedWeek] = useState<ISODate>(payWeekStart(today));
  const week = weeks.find((w) => w.start === pickedWeek) ?? weeks[0];
  const index = weeks.indexOf(week);
  const bills = placeable(data, draft, today);
  const { changes } = draftChanges(data, draft, today);
  const firstShort = weeks.find((w) => w.short);
  const placedCount = Object.keys(draft.placed).length;
  // the whole picture: what Due does once this is applied, with the bills not on the worksheet counted too
  const real = reality(data, draft, today, weeks.length);
  const realOf = (w: Week) => real.weeks.find((r) => r.start === w.start) ?? w;
  const realWeek = realOf(week);
  const hidden = !firstShort && !!real.firstShort; // fine on the worksheet, short for real
  const kept = estimateStore.last();
  // what is still loose by the end of the week on screen
  const loose = bills.filter((b) => b.leftCents > 0 && b.when <= week.end);
  const looseCents = loose.reduce((s, b) => s + b.leftCents, 0);
  const title = (w: Week) => (w.start === payWeekStart(today) ? `This week (${weekRange(w)})` : weekRange(w));

  return (
    <div className="stack" data-view="estimate">
      <section className={`card ${firstShort || hidden ? 'alert' : 'ok'}`} data-testid="estimate-summary" data-real-short={real.firstShort?.start ?? ''}>
        <h2>
          {firstShort
            ? `${title(firstShort)} is short by ${fmt(firstShort.gapCents)}`
            : placedCount === 0 ? 'A blank worksheet: pick a week, then add bills to it'
            : hidden ? `Covered on the worksheet, but not once every bill is counted`
            : 'Every week is covered'}
        </h2>
        <p className="sub">
          Each week starts with only the paychecks. Add the bills you plan to pay that week and watch what is left. Nothing on Due changes until you apply it.
        </p>
        <div className="btns" style={{ marginTop: 10 }}>
          <button
            type="button" className="btn primary" disabled={changes.length === 0}
            onClick={() => ctx.openSheet('Apply to Due', () => <Review />)}
          >
            Apply to Due{changes.length ? ` (${changes.length})` : ''}
          </button>
          <button
            type="button" className="btn" disabled={isEmptyDraft(draft)}
            onClick={() => { estimateStore.clearKeepingCopy(); ctx.toast('Worksheet cleared. A copy is kept.'); }}
          >
            Start over
          </button>
          <button
            type="button" className="btn ghost"
            onClick={() => { estimateStore.set((d) => fillFromDue(data, today, d.income)); ctx.toast('Every bill placed where Due has it'); }}
          >
            Fill from Due
          </button>
          {kept && isEmptyDraft(draft) && (
            <button
              type="button" className="btn ghost" data-testid="restore-last"
              onClick={() => { estimateStore.restoreLast(); ctx.toast('Last worksheet brought back'); }}
            >
              Bring back the last worksheet
            </button>
          )}
        </div>
        {placedCount > 0 && real.looseCount > 0 && (
          <p className={hidden ? 'error' : 'caption'} data-testid="loose-note" data-count={real.looseCount} data-cents={real.looseCents} style={{ marginTop: 10, marginBottom: 0 }}>
            {real.looseCount === 1 ? '1 bill is' : `${real.looseCount} bills are`} not on the worksheet yet ({fmt(real.looseCents)}). They are still on Due and still come out of the account.
            {real.firstShort
              ? ` Counting them, the week of ${fmtDay(real.firstShort.start)} ends short by ${fmt(real.firstShort.gapCents)}.`
              : ' Counting them, every week is still covered.'}
          </p>
        )}
      </section>

      <section className="card tight">
        <label className="field" style={{ marginBottom: 8 }}>
          <span>Week (Friday to Thursday)</span>
          <select name="week" value={week.start} onChange={(e) => setPickedWeek(e.target.value)}>
            {weeks.map((w) => <option key={w.start} value={w.start}>{title(w)}{w.short ? ' · short' : ''}</option>)}
          </select>
        </label>
        <div className="chips" data-testid="week-strip">
          {weeks.map((w) => (
            <button
              key={w.start} type="button" className={`btn est-chip${w.short ? ' short' : ''}`} aria-pressed={w.start === week.start}
              data-chip={w.start} data-left={w.leftCents} data-real={realOf(w).leftCents} onClick={() => setPickedWeek(w.start)}
            >
              <span>{fmtDay(w.start)}</span>
              <span className="num">{fmtWhole(w.leftCents)}</span>
              {placedCount > 0 && realOf(w).leftCents !== w.leftCents && (
                <span className={`est-real${realOf(w).short ? ' neg' : ''}`}>all bills {fmtWhole(realOf(w).leftCents)}</span>
              )}
            </button>
          ))}
        </div>
      </section>

      <section className={`card est-week${week.short ? ' short' : ''}`} data-week={week.start} data-left={week.leftCents}>
        <div className="card-head">
          <h2>{index === 0 ? 'This week' : `Week of ${fmtDay(week.start)}`}</h2>
          <span className="sub">{weekRange(week)}</span>
        </div>
        <div className="row between est-line">
          <span className="sub">{index === 0 ? 'In the account' : 'Carried over'}</span>
          <span className="amount">{fmt(week.startCents)}</span>
        </div>

        <h3 className="est-group">Coming in</h3>
        <ul className="list">
          {week.ins.map((p) => (
            <li key={p.key}>
              <button type="button" className="est-body" disabled={p.landed} data-pay-line={p.label} onClick={() => ctx.openForm(guessSpec(p))}>
                <span className="grow">
                  <span className="item-name">{p.label}</span>
                  <span className="sub">{fmtWeekday(p.date)}</span>
                  <span className="badges">
                    {p.landed && <span className="badge badge-paid">landed</span>}
                    {p.guessed && <span className="badge badge-confirm">my guess</span>}
                    {!p.guessed && p.estimate && <EstimateBadge />}
                  </span>
                </span>
                <span className="amount pos">+{fmt(p.cents)}</span>
              </button>
            </li>
          ))}
          {week.ins.length === 0 && <li className="sub">No paycheck this week.</li>}
        </ul>

        <h3 className="est-group">Bills in this week</h3>
        <ul className="list" data-testid="placed">
          {week.bills.map((line) => (
            <li key={line.bill.key} className="row" data-est-bill={line.bill.occ.name} data-due={line.bill.occ.dueDate} data-when={line.bill.when} data-cents={line.cents}>
              <button type="button" className="est-body" onClick={() => ctx.openForm(placedSpec(line, week, weeks, today, ctx.toast))}>
                <span className="grow">
                  <span className="item-name">{line.bill.occ.name}</span>
                  <span className="sub">
                    {whenText(line.bill)}{line.part ? ` · part of ${fmt(line.bill.owedCents)}` : ''}
                  </span>
                  <span className="badges">
                    {line.bill.occ.lateDate && line.bill.occ.lateFeeCents && line.date > line.bill.occ.lateDate && (
                      <span className="badge badge-late">late fee after {fmtDay(line.bill.occ.lateDate)}</span>
                    )}
                    {line.part && line.bill.leftCents > 0 && <span className="badge badge-late" data-left-to-place>{fmt(line.bill.leftCents)} still to place</span>}
                  </span>
                </span>
                <span className="amount">{fmt(line.cents)}</span>
              </button>
              <button
                type="button" className="btn" aria-label={`Move ${line.bill.occ.name} to another week`}
                onClick={() => ctx.openForm(placedSpec(line, week, weeks, today, ctx.toast))}
              >
                Move
              </button>
              <button
                type="button" className="more" aria-label={`Take ${line.bill.occ.name} out of this week`}
                onClick={() => estimateStore.set((d) => unplace(d, line.bill, week.start))}
              >
                ×
              </button>
            </li>
          ))}
          {week.bills.length === 0 && <li className="sub">None yet. Add one below.</li>}
        </ul>

        <h3 className="est-group">Add a bill</h3>
        <AddBill key={week.start} week={week} bills={bills} />

        {week.everydayCents > 0 && (
          <div className="row between est-line"><span className="sub">Everyday spending (estimate)</span><span className="amount">{fmt(week.everydayCents)}</span></div>
        )}
        <div className="est-foot" data-testid="week-foot">
          <div className="row between"><span className="sub">In</span><span className="num">+{fmt(week.inCents)}</span></div>
          <div className="row between"><span className="sub">Out</span><span className="num">{fmt(week.outCents)}</span></div>
          <div className="row between">
            <span className="strong">Left over</span>
            <span className={`mid ${week.short ? 'neg' : 'pos'}`}>{fmt(week.leftCents)}</span>
          </div>
          {week.short && <p className="error" style={{ margin: '4px 0 0' }}>Short by {fmt(week.gapCents)}</p>}
          {realWeek.leftCents !== week.leftCents && (
            <div className="row between" data-testid="real-left" data-cents={realWeek.leftCents}>
              <span className="sub">Counting every bill on Due, placed or not</span>
              <span className={`num strong ${realWeek.short ? 'neg' : ''}`}>{fmt(realWeek.leftCents)}</span>
            </div>
          )}
        </div>
        <div className="btns" style={{ marginTop: 10 }}>
          <button type="button" className="btn grow" disabled={index === 0} onClick={() => setPickedWeek(weeks[index - 1].start)}>‹ Week before</button>
          <button type="button" className="btn grow" disabled={index === weeks.length - 1} onClick={() => setPickedWeek(weeks[index + 1].start)}>Week after ›</button>
        </div>
      </section>

      <section className="card tight" data-testid="not-placed" data-count={loose.length} data-cents={looseCents}>
        <details>
          <summary>
            Not placed yet, due by {fmtDay(week.end)}: {loose.length === 1 ? '1 bill' : `${loose.length} bills`}, {fmt(looseCents)}
          </summary>
          <ul className="list">
            {loose.map((b) => (
              <li key={b.key} className="row between" data-loose={b.occ.name} data-due={b.occ.dueDate} data-when={b.when}>
                <div className="grow">
                  <div className="item-name">{b.occ.name}</div>
                  <div className="sub">
                    {whenText(b)}{b.placedCents > 0 ? ` · ${fmt(b.leftCents)} left of ${fmt(b.owedCents)}` : ''}
                    {b.occ.amountStatus === 'estimate' ? ' · estimate' : ''}
                  </div>
                </div>
                <span className="amount">{fmt(b.leftCents)}</span>
                <button type="button" className="btn" onClick={() => estimateStore.set((d) => place(d, b, week.start, b.leftCents))}>Add</button>
              </li>
            ))}
            {loose.length === 0 && <li className="sub">Nothing: every bill due by then is in a week.</li>}
          </ul>
        </details>
      </section>
    </div>
  );
}
