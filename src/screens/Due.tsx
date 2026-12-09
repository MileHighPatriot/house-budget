import { useState } from 'react';
import { paidElsewhere, stillOwed, upsert } from '../lib/actions';
import {
  addDays, addMonths, daysInMonth, fmtDay, fmtFull, fmtMonth, fmtWeekday, makeDate, monthEnd, monthKey,
  monthStart, weekday,
} from '../lib/dates';
import { payWeekStart } from '../lib/estimate';
import { horizonEnd } from '../lib/forecast';
import { fmt, fmtWhole } from '../lib/money';
import { flagsFor, nextOpenDue, occurrences, scheduleText, showDate, showDates, type Occurrence } from '../lib/schedule';
import type { Obligation } from '../lib/types';
import { BillRow, Confirm, Estimate } from '../ui/bits';
import { useApp } from '../ui/ctx';
import { billSpec, occurrenceSpec } from '../ui/forms';
import { LateCard } from '../ui/LateCard';
import { NeedsMatching } from '../ui/MatchSheets';
import { PaydayView } from '../ui/PaydayView';
import { openPlan } from '../ui/PlanSheet';

type Filter = 'all' | 'unpaid' | 'overdue' | 'confirm';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'unpaid', label: 'Unpaid' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'confirm', label: 'Confirm' },
];

const billAmount = (o: Obligation) => (o.amountUnknown ? 'enter amount' : fmt(o.amountCents));

function OpenItems({ open, pending }: { open: Occurrence[]; pending: Obligation[] }) {
  const ctx = useApp();
  if (open.length === 0 && pending.length === 0) return null;
  return (
    <section className="card" data-testid="open-items">
      <h2>Open items to confirm</h2>
      <p className="note">
        Not counted in the forecast until you choose. “Still owed” puts it in; “Paid elsewhere” keeps it out.
      </p>
      <ul className="list">
        {open.map((o) => (
          <li key={o.obligationId + o.dueDate} data-open={o.name} data-due={o.dueDate}>
            <div className="row between top-align">
              <div className="grow">
                <div className="item-name">{o.name}</div>
                <div className="sub">Due {fmtFull(o.dueDate)}</div>
                <div className="badges">
                  <Confirm />
                  {o.amountStatus === 'estimate' && <Estimate />}
                </div>
                {o.confirmNote && <div className="sub">{o.confirmNote}</div>}
              </div>
              <div className="amount">{o.amountUnknown ? 'amount unknown' : fmt(o.amountCents)}</div>
            </div>
            <div className="btns" style={{ marginTop: 6 }}>
              <button type="button" className="btn" onClick={() => ctx.update((d) => stillOwed(d, o.obligationId, o.dueDate))}>
                Still owed
              </button>
              <button type="button" className="btn" onClick={() => ctx.update((d) => paidElsewhere(d, o.obligationId, o.dueDate))}>
                Paid elsewhere
              </button>
              <button type="button" className="btn" onClick={() => openPlan(ctx, o)}>Change when I pay</button>
              <button type="button" className="btn ghost" onClick={() => ctx.openForm(occurrenceSpec(ctx, o))}>Edit</button>
            </div>
          </li>
        ))}
      </ul>
      {pending.length > 0 && (
        <details data-testid="confirm-list">
          <summary>Bills left out until confirmed ({pending.length})</summary>
          <ul className="list">
            {pending.map((o) => (
              <li key={o.id} data-pending={o.name}>
                <div className="row between top-align">
                  <div className="grow">
                    <div className="item-name">{o.name}</div>
                    <div className="sub">{scheduleText(o.schedule)}</div>
                    <div className="badges"><Confirm /></div>
                    {o.notes && <div className="sub">{o.notes}</div>}
                  </div>
                  <div className="amount">{billAmount(o)}</div>
                </div>
                <div className="btns" style={{ marginTop: 6 }}>
                  <button
                    type="button" className="btn"
                    onClick={() => ctx.update((d) => upsert(d, 'obligations', { ...o, includeInForecast: true, review: 'done' }))}
                  >
                    Still owed
                  </button>
                  <button
                    type="button" className="btn"
                    onClick={() => ctx.update((d) => upsert(d, 'obligations', { ...o, review: 'done' }))}
                  >
                    Paid elsewhere
                  </button>
                  {nextOpenDue(ctx.data, o.id, ctx.today) && (
                    <button type="button" className="btn" onClick={() => openPlan(ctx, nextOpenDue(ctx.data, o.id, ctx.today)!)}>Change when I pay</button>
                  )}
                  <button type="button" className="btn ghost" onClick={() => ctx.openForm(billSpec(ctx, o))}>Edit</button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Timeline({ list }: { list: Occurrence[] }) {
  const { today } = useApp();
  const groups = new Map<string, Occurrence[]>();
  for (const o of list) {
    // a bill with a plan is listed under the day it will be paid
    const key = o.status === 'unpaid' && !o.tab && showDate(o) < today ? 'overdue' : payWeekStart(showDate(o));
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === 'overdue' ? -1 : b === 'overdue' ? 1 : a.localeCompare(b)));
  if (keys.length === 0) return <p className="sub" style={{ padding: 12 }}>Nothing matches this filter.</p>;
  // the same Friday-to-Thursday weeks as the Estimate tab
  const thisWeek = payWeekStart(today);
  return (
    <div data-testid="timeline">
      {keys.map((key) => {
        const rows = [...groups.get(key)!].sort((a, b) => showDate(a).localeCompare(showDate(b)));
        // a running tab counts what is left to spend, not the whole week
        const unpaid = rows.filter((o) => o.status === 'unpaid' && o.included).reduce((s, o) => s + (o.tab ? o.remainingCents : o.amountCents), 0);
        const title =
          key === 'overdue' ? 'Overdue' : `${key === thisWeek ? 'This week' : `Week of ${fmtDay(key)}`} · ${fmtDay(key)} to ${fmtDay(addDays(key, 6))}`;
        return (
          <section key={key}>
            <div className="week row between">
              <span>{title}</span>
              <span className="num">{unpaid > 0 ? `${fmt(unpaid)} unpaid` : ''}</span>
            </div>
            <div className="card tight">
              <ul className="list">
                {rows.map((o) => <BillRow key={o.obligationId + o.dueDate} occ={o} showNote />)}
              </ul>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Month({ list }: { list: Occurrence[] }) {
  const { today } = useApp();
  const [month, setMonth] = useState(monthKey(today));
  const [picked, setPicked] = useState(today);
  const [y, m] = month.split('-').map(Number);
  const lead = weekday(monthStart(month));
  const days = Array.from({ length: daysInMonth(y, m) }, (_, i) => makeDate(y, m, i + 1));
  const on = (d: string) => list.filter((o) => showDates(o).includes(d));
  // what leaves the account that day: one payment of a plan, not the whole bill
  const owedOn = (o: Occurrence, d: string) => {
    const due = o.payments.filter((p) => p.date === d).reduce((s, p) => s + p.cents, 0);
    return due || o.amountCents;
  };
  const pickedRows = on(picked);
  const move = (n: number) => {
    const next = addMonths(month, n);
    setMonth(next);
    setPicked(next === monthKey(today) ? today : monthStart(next));
  };
  return (
    <div data-testid="month">
      <div className="row between" style={{ margin: '10px 0' }}>
        <button type="button" className="btn" aria-label="Previous month" onClick={() => move(-1)}>‹</button>
        <strong>{fmtMonth(month)}</strong>
        <button type="button" className="btn" aria-label="Next month" onClick={() => move(1)}>›</button>
      </div>
      <div className="cal">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <div key={i} className="dow">{d}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`e${i}`} className="empty" />)}
        {days.map((d) => {
          const rows = on(d);
          const unpaid = rows.filter((o) => o.status === 'unpaid').reduce((s, o) => s + owedOn(o, d), 0);
          const overdue = rows.some((o) => flagsFor(o, today).overdue);
          return (
            <button
              key={d} type="button" aria-pressed={picked === d} onClick={() => setPicked(d)}
              className={`${d === today ? 'today' : ''}${overdue ? ' has-overdue' : ''}`}
              aria-label={`${fmtWeekday(d)}: ${rows.length} due`}
            >
              <span>{Number(d.slice(8))}</span>
              {rows.length > 0 && <small>{unpaid > 0 ? fmtWhole(unpaid) : `${rows.length} ✓`}</small>}
            </button>
          );
        })}
      </div>
      <div className="week">{fmtWeekday(picked)}</div>
      <div className="card tight">
        <ul className="list">
          {pickedRows.map((o) => <BillRow key={o.obligationId + o.dueDate} occ={o} showNote />)}
          {pickedRows.length === 0 && <li className="sub">Nothing due.</li>}
        </ul>
      </div>
      <p className="caption">
        Month total still unpaid:{' '}
        {fmt(list.filter((o) => o.dueDate >= monthStart(month) && o.dueDate <= monthEnd(month) && o.status === 'unpaid' && o.included).reduce((s, o) => s + (o.tab ? o.remainingCents : o.amountCents), 0))}
      </p>
    </div>
  );
}

export function Due() {
  const ctx = useApp();
  const { data, today } = ctx;
  const [mode, setMode] = useState<'timeline' | 'month' | 'payday'>('timeline');
  const [filter, setFilter] = useState<Filter>('all');

  const all = occurrences(data, addDays(today, -800), addDays(horizonEnd(data, today), 300), today);
  const open = all.filter((o) => o.status === 'open');
  const pending = data.obligations.filter((o) => o.status === 'active' && !o.includeInForecast && o.review === 'pending');
  const leftOut = data.obligations.filter((o) => o.status === 'active' && !o.includeInForecast && o.review === 'done');
  const cancelled = data.obligations.filter((o) => o.status === 'cancelled');

  const matches = (o: Occurrence) => {
    const f = flagsFor(o, today);
    return filter === 'all' || (filter === 'unpaid' && o.status === 'unpaid') ||
      (filter === 'overdue' && f.overdue) || (filter === 'confirm' && f.confirm);
  };
  // Bills in the forecast, plus one-time items even while they are left out.
  const shown = all.filter((o) => o.status !== 'open' && (o.included || o.obligation.schedule.type === 'once') && matches(o));
  const end = horizonEnd(data, today);
  // a tab week stays listed until its last day has passed, whatever day of the week it starts on
  const timeline = shown.filter((o) => showDate(o) <= end && (showDate(o) >= payWeekStart(today) || o.status === 'unpaid' || (!!o.tab && !o.tab.ended)));

  return (
    <div className="grid two">
      <div className="stack">
        <NeedsMatching />
        <LateCard />
        <OpenItems open={open} pending={pending} />
        {(leftOut.length > 0 || cancelled.length > 0) && (
          <section className="card tight">
            {leftOut.length > 0 && (
              <details>
                <summary>Not in the forecast ({leftOut.length})</summary>
                <ul className="list">
                  {leftOut.map((o) => (
                    <li key={o.id} className="row between">
                      <div className="grow"><div className="item-name">{o.name}</div><div className="sub">{scheduleText(o.schedule)}</div></div>
                      <span className="amount">{billAmount(o)}</span>
                      <button type="button" className="btn ghost" onClick={() => ctx.openForm(billSpec(ctx, o))}>Edit</button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {cancelled.length > 0 && (
              <details data-testid="cancelled">
                <summary>Cancelled ({cancelled.length})</summary>
                <ul className="list">
                  {cancelled.map((o) => (
                    <li key={o.id} className="row between">
                      <span className="item-name grow">{o.name}</span>
                      <button type="button" className="btn ghost" onClick={() => ctx.openForm(billSpec(ctx, o))}>Edit</button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        )}
      </div>

      <div>
        <div className="seg">
          <button type="button" aria-pressed={mode === 'timeline'} onClick={() => setMode('timeline')}>Timeline</button>
          <button type="button" aria-pressed={mode === 'month'} onClick={() => setMode('month')}>Month</button>
          <button type="button" aria-pressed={mode === 'payday'} onClick={() => setMode('payday')}>By paycheck</button>
        </div>
        <div className="chips" role="group" aria-label="Filter">
          {mode !== 'payday' && FILTERS.map((f) => (
            <button key={f.key} type="button" className="btn" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label}
            </button>
          ))}
          <button type="button" className="btn ghost" onClick={() => ctx.openQuick('bill')}>Add bill</button>
        </div>
        {mode === 'timeline' ? <Timeline list={timeline} /> : mode === 'month' ? <Month list={shown} /> : <PaydayView />}
      </div>
    </div>
  );
}
