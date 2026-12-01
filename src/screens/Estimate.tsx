import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { addDays, fmtDay, fmtWeekday, isDate } from '../lib/dates';
import {
  applyDraft, dayInWeek, defaultMust, draftChanges, emptyDraft, estimateWeeks, isEmptyDraft, maxWeeks,
  payWeekStart, pruneDraft, type Draft, type Move, type Week, type WeekBill, type WeekPay,
} from '../lib/estimate';
import { estimateStore } from '../lib/estimateStore';
import { horizonEnd } from '../lib/forecast';
import { fmt, toInput } from '../lib/money';
import { evenParts, MAX_PARTS, MIN_PARTS, PLAN_GAPS, type PlanGap } from '../lib/plan';
import type { ISODate, Obligation } from '../lib/types';
import { Estimate as EstimateBadge } from '../ui/bits';
import { useApp, type Ctx } from '../ui/ctx';
import { money, str } from '../ui/Form';

const START_WEEKS = 6;
const useEstimate = () => useSyncExternalStore(estimateStore.subscribe, estimateStore.get);
const isMust = (must: Record<string, boolean>, ob: Obligation): boolean => must[ob.id] ?? defaultMust(ob);
const setMove = (key: string, move: Move | null) =>
  estimateStore.setDraft((d) => {
    const moves = { ...d.moves };
    if (move) moves[key] = move; else delete moves[key];
    return { ...d, moves };
  });
const weekTitle = (w: Week, today: ISODate): string =>
  `${payWeekStart(today) === w.start ? 'This week' : `Week of ${fmtDay(w.start)}`}`;

/** Put a whole bill in the week that starts on weekStart. */
function moveToWeek(bill: WeekBill, weekStart: ISODate, today: ISODate): void {
  setMove(bill.key, { kind: 'day', date: dayInWeek(bill.occ.dueDate, weekStart, today) });
}

/** A paycheck guess: this estimate only. */
function guessSpec(pay: WeekPay) {
  return {
    title: `${pay.label}, ${fmtDay(pay.date)}`,
    note: `Planned ${fmt(pay.plannedCents)}. A guess typed here is used in this estimate only; it does not change the paycheck.`,
    fields: [{ key: 'amount', label: 'My guess for this check', type: 'money' as const }],
    values: { amount: toInput(pay.cents) },
    submitLabel: 'Use this amount',
    onSubmit: (v: Record<string, string | boolean>) => {
      const cents = Math.abs(money(v.amount));
      if (str(v.amount) === '') return 'Enter an amount.';
      estimateStore.setDraft((d) => ({ ...d, income: { ...d.income, [pay.key]: cents } }));
    },
    actions: pay.guessed
      ? [{
          label: 'Back to the planned amount',
          run: () => estimateStore.setDraft((d) => {
            const income = { ...d.income };
            delete income[pay.key];
            return { ...d, income };
          }),
        }]
      : [],
  };
}

/** Everything that can be done to one bill in the estimate. */
function BillSheet({ billKey }: { billKey: string }) {
  const ctx = useApp();
  const { data, today } = ctx;
  const { draft, must } = useEstimate();
  const count = maxWeeks(data, today);
  const weeks = estimateWeeks(data, draft, today, count);
  const mine = weeks.flatMap((w) => w.bills.filter((b) => b.key === billKey).map((b) => ({ week: w, bill: b })));
  const [day, setDay] = useState<string>(mine[0]?.bill.date ?? today);
  const [parts, setParts] = useState('2');
  const [first, setFirst] = useState<string>(mine[0]?.bill.date && mine[0].bill.date >= today ? mine[0].bill.date : today);
  const [gap, setGap] = useState<PlanGap>('week');
  const [error, setError] = useState('');
  if (mine.length === 0) return <p className="note">This bill is past the weeks in the estimate, or it has been paid.</p>;

  const { occ } = mine[0].bill;
  const whole = mine.length === 1 && !mine[0].bill.part;
  const at = mine[0].week.start;
  const earliest = payWeekStart(today);
  const latest = payWeekStart(horizonEnd(data, today));
  const hasMust = isMust(must, occ.obligation);
  const go = (weekStart: ISODate) => { setError(''); setMove(billKey, { kind: 'day', date: dayInWeek(occ.dueDate, weekStart, today) }); };
  const pick = () => {
    if (!isDate(day)) return setError('Pick a day.');
    setError('');
    setMove(billKey, { kind: 'day', date: day });
    ctx.close();
  };
  const split = () => {
    const n = Number(parts);
    if (!Number.isInteger(n) || n < MIN_PARTS || n > MAX_PARTS) return setError(`Payments: enter ${MIN_PARTS} to ${MAX_PARTS}.`);
    if (!isDate(first)) return setError('First payment: pick a date.');
    if (occ.amountUnknown || occ.amountCents === 0) return setError('This bill has no amount yet. Enter it on the Due screen first.');
    setError('');
    setMove(billKey, { kind: 'split', parts: evenParts(occ.amountCents, n, first, gap) });
    ctx.close();
  };

  return (
    <div data-testid="estimate-sheet">
      <p className="note">
        {fmt(occ.amountCents)}, due {fmtWeekday(occ.dueDate)}.{' '}
        {whole
          ? `In this estimate: paid ${fmtWeekday(mine[0].bill.date)}.`
          : `In this estimate: ${mine.map((m) => `${fmt(m.bill.cents)} ${fmtDay(m.bill.date)}`).join(', ')}.`}
      </p>
      <div className="btns" style={{ marginBottom: 12 }}>
        <button type="button" className="btn grow" disabled={at <= earliest} onClick={() => go(addDays(at, -7))}>‹ Earlier week</button>
        <button type="button" className="btn grow" disabled={at >= latest} onClick={() => go(addDays(at, 7))}>Later week ›</button>
      </div>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <label className="field grow">
          <span>Pick a day</span>
          <input type="date" name="day" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <button type="button" className="btn" style={{ marginBottom: 10 }} onClick={pick}>Set day</button>
      </div>
      <details>
        <summary>Split into payments</summary>
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          <label className="field grow">
            <span>Payments</span>
            <input name="parts" inputMode="numeric" value={parts} onChange={(e) => setParts(e.target.value)} />
          </label>
          <label className="field grow">
            <span>First payment</span>
            <input type="date" name="first" value={first} onChange={(e) => setFirst(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Then</span>
          <select name="gap" value={gap} onChange={(e) => setGap(e.target.value as PlanGap)}>
            {PLAN_GAPS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </select>
        </label>
        <button type="button" className="btn block" style={{ marginBottom: 12 }} onClick={split}>Split evenly</button>
      </details>
      <button
        type="button" role="switch" className="switch" aria-checked={hasMust}
        onClick={() => estimateStore.setMust(occ.obligationId, !hasMust)}
      >
        Has to be paid (off = would like to pay)
        <i />
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="btns">
        {billKey in draft.moves && (
          <button type="button" className="btn" onClick={() => { setMove(billKey, null); ctx.close(); }}>Undo this change</button>
        )}
        <button type="button" className="btn primary grow" onClick={ctx.close}>Done</button>
      </div>
    </div>
  );
}
const openBill = (ctx: Ctx, bill: WeekBill) => ctx.openSheet(bill.occ.name, () => <BillSheet billKey={bill.key} />);

/** The list of what Apply will change, with the button that does it. */
function Review() {
  const ctx = useApp();
  const { data, today } = ctx;
  const { draft } = useEstimate();
  const { changes } = draftChanges(data, draft, today);
  const guesses = Object.keys(draft.income).length;
  const apply = () => {
    ctx.update((d) => applyDraft(d, draft, today));
    estimateStore.setDraft(() => emptyDraft());
    ctx.toast(`${changes.length === 1 ? '1 bill' : `${changes.length} bills`} updated on Due`);
    ctx.close();
  };
  return (
    <div data-testid="estimate-review">
      {changes.length === 0
        ? <p className="note">Nothing to change on Due yet. Move a bill first.</p>
        : (
          <>
            <p className="note">These pay dates will be set on the Due screen, for both of you:</p>
            <ul className="list" style={{ marginBottom: 12 }}>
              {changes.map((c) => <li key={c.key} data-change={c.key}>{c.line}</li>)}
            </ul>
          </>
        )}
      {guesses > 0 && (
        <p className="note">Your paycheck guesses stay in this estimate only. They are cleared when you apply.</p>
      )}
      <button type="button" className="btn primary block" disabled={changes.length === 0} onClick={apply}>Confirm</button>
    </div>
  );
}

interface Drag { key: string; from: ISODate; dx: number; dy: number; over: ISODate | null }
const EDGE = 90;
const SPEED = 14;

export function Estimate() {
  const ctx = useApp();
  const { data, today } = ctx;
  const state = useEstimate();
  const draft: Draft = pruneDraft(data, state.draft, today);
  const most = maxWeeks(data, today);
  const [count, setCount] = useState(Math.min(START_WEEKS, most));
  const [drag, setDrag] = useState<Drag | null>(null);
  const liveDrag = useRef<Drag | null>(null);
  const board = useRef<HTMLDivElement>(null);

  const weeks = estimateWeeks(data, draft, today, Math.min(count, most));
  const { changes } = draftChanges(data, draft, today);
  const firstShort = weeks.find((w) => w.short);
  const waiting =
    data.obligations.filter((o) => o.status === 'active' && !o.includeInForecast && o.review === 'pending').length +
    data.occurrenceOverrides.filter((o) => o.status === 'open').length;

  const startDrag = (e: ReactPointerEvent<HTMLButtonElement>, bill: WeekBill, from: ISODate) => {
    if (e.button !== undefined && e.button > 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const scrollY0 = window.scrollY;
    const scrollX0 = board.current?.scrollLeft ?? 0;
    let x = startX;
    let y = startY;
    let frame = 0;
    const set = (d: Drag | null) => { liveDrag.current = d; setDrag(d); };
    const update = () => {
      let over: ISODate | null = null;
      for (const el of document.querySelectorAll<HTMLElement>('[data-week]')) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) over = el.dataset.week as ISODate;
      }
      set({
        key: bill.key, from, over,
        dx: x - startX + ((board.current?.scrollLeft ?? 0) - scrollX0),
        dy: y - startY + (window.scrollY - scrollY0),
      });
    };
    const tick = () => {
      if (y < EDGE) window.scrollBy(0, -SPEED);
      else if (y > window.innerHeight - EDGE) window.scrollBy(0, SPEED);
      const b = board.current;
      if (b && b.scrollWidth > b.clientWidth) {
        const r = b.getBoundingClientRect();
        if (x < r.left + EDGE) b.scrollLeft -= SPEED;
        else if (x > r.right - EDGE) b.scrollLeft += SPEED;
      }
      update();
      frame = requestAnimationFrame(tick);
    };
    const move = (ev: PointerEvent) => { x = ev.clientX; y = ev.clientY; update(); };
    const finish = (commit: boolean) => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      const end = liveDrag.current;
      set(null);
      if (commit && end?.over && end.over !== from) moveToWeek(bill, end.over, today);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    update();
    frame = requestAnimationFrame(tick);
  };

  const gripKey = (e: KeyboardEvent<HTMLButtonElement>, bill: WeekBill, index: number) => {
    const to = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? index - 1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? index + 1 : -1;
    if (to < 0 || to >= weeks.length) return;
    e.preventDefault();
    moveToWeek(bill, weeks[to].start, today);
  };

  const card = (bill: WeekBill, week: Week, index: number) => {
    const whole = !bill.part;
    const dragging = drag?.key === bill.key && whole;
    const lateAfter = bill.occ.lateDate && bill.occ.lateFeeCents && bill.date > bill.occ.lateDate ? bill.occ.lateDate : null;
    return (
      <li
        key={bill.key + bill.date + (bill.part?.index ?? '')}
        className={`est-bill${dragging ? ' dragging' : ''}`}
        data-est-bill={bill.occ.name} data-due={bill.occ.dueDate} data-pay={bill.date}
        style={dragging ? { transform: `translate(${drag!.dx}px, ${drag!.dy}px)` } : undefined}
      >
        {whole
          ? (
            <button
              type="button" className="handle"
              aria-label={`Move ${bill.occ.name} to another week: drag, or use the arrow keys`}
              onPointerDown={(e) => startDrag(e, bill, week.start)}
              onKeyDown={(e) => gripKey(e, bill, index)}
            >
              <span aria-hidden="true">⠿</span>
            </button>
          )
          : <span className="handle" aria-hidden="true" />}
        <button type="button" className="est-body" onClick={() => openBill(ctx, bill)}>
          <span className="grow">
            <span className="item-name">{bill.occ.name}</span>
            <span className="sub">
              {bill.date === bill.occ.dueDate ? `due ${fmtWeekday(bill.occ.dueDate)}` : `${fmtWeekday(bill.date)} · due ${fmtDay(bill.occ.dueDate)}`}
            </span>
            <span className="badges">
              {bill.part && <span className="badge badge-late">payment {bill.part.index} of {bill.part.of}</span>}
              {bill.changed && <span className="badge badge-confirm" data-changed>changed</span>}
              {!bill.changed && bill.occ.plan && !bill.part && <span className="badge badge-late">{bill.occ.plan.kind === 'put-off' ? 'put off' : 'moved'}</span>}
              {bill.overdue && <span className="badge badge-overdue">overdue</span>}
              {lateAfter && <span className="badge badge-late">late fee after {fmtDay(lateAfter)}</span>}
              {bill.occ.amountStatus === 'estimate' && <EstimateBadge />}
            </span>
          </span>
          <span className="amount">{bill.occ.amountUnknown ? 'no amount' : fmt(bill.cents)}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="stack" data-view="estimate">
      <section className={`card ${firstShort ? 'alert' : 'ok'}`} data-testid="estimate-summary">
        <h2>
          {firstShort
            ? `${weekTitle(firstShort, today)} is short by ${fmt(firstShort.gapCents)}`
            : `Every week is covered for the next ${weeks.length} weeks`}
        </h2>
        <p className="sub">
          Try things here: move a bill to another week, split it, or change a paycheck guess. Nothing on Due changes until you apply it.
          A week runs Friday to Thursday.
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
            onClick={() => { estimateStore.setDraft(() => emptyDraft()); ctx.toast('Estimate cleared'); }}
          >
            Start over
          </button>
        </div>
        {waiting > 0 && (
          <p className="caption">
            {waiting === 1 ? '1 item is' : `${waiting} items are`} waiting on the Due screen (“Open items to confirm”) and not counted here.{' '}
            <button type="button" className="linkish" onClick={() => ctx.go('due')}>Go to Due</button>
          </p>
        )}
      </section>

      <div className="est-board" ref={board} data-dragging={drag ? '' : undefined}>
        {weeks.map((w, index) => {
          const haveTo = w.bills.filter((b) => isMust(state.must, b.occ.obligation));
          const wantTo = w.bills.filter((b) => !isMust(state.must, b.occ.obligation));
          const target = drag && drag.over === w.start && drag.from !== w.start;
          return (
            <section
              key={w.start} className={`card est-week${w.short ? ' short' : ''}${target ? ' target' : ''}`}
              data-week={w.start} data-short={w.short ? '' : undefined} data-left={w.leftCents}
            >
              <div className="card-head">
                <h2>{weekTitle(w, today)}</h2>
                <span className="sub">{fmtDay(w.start)} to {fmtDay(w.end)}</span>
              </div>
              <div className="row between est-line"><span className="sub">{index === 0 ? 'In the account' : 'Carried over'}</span><span className="amount">{fmt(w.startCents)}</span></div>

              <h3 className="est-group">Coming in</h3>
              <ul className="list">
                {w.ins.map((p) => (
                  <li key={p.key}>
                    <button
                      type="button" className="est-body" disabled={p.landed} data-pay-line={p.label}
                      onClick={() => ctx.openForm(guessSpec(p))}
                    >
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
                {w.ins.length === 0 && <li className="sub">No paycheck this week.</li>}
              </ul>

              <h3 className="est-group">Have to pay</h3>
              <ul className="list">
                {haveTo.map((b) => card(b, w, index))}
                {haveTo.length === 0 && <li className="sub">Nothing.</li>}
              </ul>
              <h3 className="est-group">Want to pay</h3>
              <ul className="list">
                {wantTo.map((b) => card(b, w, index))}
                {wantTo.length === 0 && <li className="sub">Nothing.</li>}
              </ul>

              {w.everydayCents > 0 && (
                <div className="row between est-line"><span className="sub">Everyday spending (estimate)</span><span className="amount">{fmt(w.everydayCents)}</span></div>
              )}
              {w.done.length > 0 && (
                <details>
                  <summary>Already paid ({w.done.length})</summary>
                  <ul className="list">
                    {w.done.map((o) => (
                      <li key={o.obligationId + o.dueDate} className="row between dim">
                        <span className="item-name">{o.name}</span><span className="amount">{fmt(o.paidCents ?? o.amountCents)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="est-foot" data-testid="week-foot">
                <div className="row between"><span className="sub">In</span><span className="num">+{fmt(w.inCents)}</span></div>
                <div className="row between"><span className="sub">Out</span><span className="num">{fmt(w.outCents)}</span></div>
                <div className="row between">
                  <span className="strong">Left over</span>
                  <span className={`mid ${w.short ? 'neg' : 'pos'}`}>{fmt(w.leftCents)}</span>
                </div>
                {w.short && <p className="error" style={{ margin: '4px 0 0' }}>Short by {fmt(w.gapCents)}</p>}
              </div>
            </section>
          );
        })}
      </div>
      {count < most && (
        <button type="button" className="btn block" onClick={() => setCount(Math.min(most, count + 4))}>Show more weeks</button>
      )}
    </div>
  );
}
