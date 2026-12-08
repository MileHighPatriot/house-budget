import { useState } from 'react';
import { fmtDay, fmtWeekday, isDate } from '../lib/dates';
import { fmt } from '../lib/money';
import {
  addTip, editTip, removeTip, SHIFT_BUDGET_HIGH_CENTS, SHIFT_BUDGET_LOW_CENTS, SHIFT_TEXT, SHIFTS_PER_WEEK, tipSummary,
  WEEK_BUDGET_HIGH_CENTS, WEEK_BUDGET_LOW_CENTS, type TipLevel,
} from '../lib/tips';
import type { TipEntry } from '../lib/types';
import { useApp, type Ctx } from './ctx';
import { money, str, type FormSpec } from './Form';

const LEVEL: Record<TipLevel, string> = { below: 'below the budget', within: 'within the budget', above: 'above the budget' };
const REPEAT: Record<string, string> = { weekly: 'a week', 'two-weeks': 'every two weeks', monthly: 'a month', daily: 'a day' };

export function tipSpec(ctx: Ctx, entry?: TipEntry): FormSpec {
  return {
    title: entry ? 'Edit tips' : 'Add tips for a shift',
    note: 'Tips are logged here only. They are not counted as income anywhere else.',
    fields: [
      { key: 'date', label: 'Shift date', type: 'date' },
      { key: 'amount', label: 'Tips', type: 'money' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { date: entry?.workDate ?? ctx.today, amount: entry ? (entry.cents / 100).toFixed(2) : '', note: entry?.note ?? '' },
    submitLabel: entry ? 'Save' : 'Add tips',
    onSubmit: (v) => {
      const date = str(v.date);
      const cents = money(v.amount);
      if (!isDate(date)) return 'Shift date: pick a date.';
      if (cents < 0) return 'Tips: enter zero or more.';
      if (str(v.amount) === '') return 'Tips: enter an amount.';
      ctx.update((d) => (entry ? editTip(d, entry.id, { workDate: date, cents, note: str(v.note) }) : addTip(d, { workDate: date, cents, note: str(v.note) })));
      ctx.toast(entry ? 'Tips updated' : 'Tips added');
    },
    actions: entry
      ? [{ label: 'Delete', danger: true, run: () => { ctx.update((d) => removeTip(d, entry.id)); ctx.toast('Tips deleted'); } }]
      : [],
  };
}

/** Tips per shift, by pay week, against the cigar budget. */
export function TipsCard() {
  const ctx = useApp();
  const [all, setAll] = useState(false);
  const s = tipSummary(ctx.data, ctx.today);
  const weeks = all ? s.weeks : s.weeks.slice(0, 5);
  return (
    <section className="card" data-testid="tips-card" data-covered={s.coveredWeeks} data-weeks={s.recent.length} data-average={s.averageCents ?? ''}>
      <h2>Tips log</h2>
      <button type="button" className="btn primary block" data-testid="add-tips" onClick={() => ctx.openForm(tipSpec(ctx))}>Add tips for a shift</button>
      <p className="mid" style={{ marginTop: 10 }} data-testid="tips-line">{s.line}</p>
      <table className="data wraps">
        <tbody>
          <tr><th>Cigar budget a week</th><td className="n">{fmt(WEEK_BUDGET_LOW_CENTS)} to {fmt(WEEK_BUDGET_HIGH_CENTS)}</td></tr>
          <tr><th>{s.recent.length > 0 ? `${s.recent.length}-week average` : 'Average'}</th><td className="n">{s.averageCents === null ? 'not yet' : fmt(s.averageCents)}</td></tr>
          {s.bill && (
            <tr>
              <th>{s.bill.name} bill</th>
              <td className="n">
                {fmt(s.bill.cents)} {REPEAT[s.bill.schedule] ?? ''}
                {s.bill.next ? `, ${fmt(s.bill.next.cents)} from ${fmtDay(s.bill.next.from)}` : ''}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ul className="list" data-testid="tip-weeks">
        {weeks.map((w) => (
          <li key={w.start} data-week={w.start} data-cents={w.cents} data-level={w.level}>
            <div className="row between">
              <div className="grow">
                <div className="item-name">Week of {fmtDay(w.start)}{w.current ? ' (so far)' : ''}</div>
                <div className="sub">{fmtDay(w.start)} to {fmtDay(w.end)} · {w.shifts} of {SHIFTS_PER_WEEK} shifts · {LEVEL[w.level]}</div>
              </div>
              <span className={`amount${w.level === 'below' && !w.current ? ' neg' : ''}`}>{fmt(w.cents)}</span>
            </div>
            {w.entries.map((t) => (
              <button key={t.id} type="button" className="btn ghost block" style={{ textAlign: 'left' }} data-tip={t.workDate} onClick={() => ctx.openForm(tipSpec(ctx, t))}>
                {fmtWeekday(t.workDate)}: {fmt(t.cents)}{t.note ? ` · ${t.note}` : ''}
              </button>
            ))}
          </li>
        ))}
      </ul>
      {s.weeks.length > 5 && (
        <button type="button" className="btn ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `See all ${s.weeks.length} weeks`}</button>
      )}
      <p className="caption">
        Weeks run Friday to Thursday. The budget is {fmt(SHIFT_BUDGET_LOW_CENTS)} to {fmt(SHIFT_BUDGET_HIGH_CENTS)} a shift, {SHIFTS_PER_WEEK} shifts a week: {SHIFT_TEXT}{' '}
        A week counts as covered at {fmt(WEEK_BUDGET_LOW_CENTS)} or more. Tips here are a log only and are never counted as income.
      </p>
    </section>
  );
}
