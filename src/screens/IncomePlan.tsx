import { useState } from 'react';
import { useApp } from '../ui/ctx';
import { usePlan } from './Planning';
import { addDays, monthKey, isDate } from '../lib/dates';
import { payFor, datedPaydays } from '../lib/schedule';
import { business } from '../lib/health';
import { fmt } from '../lib/money';
import type { IncomeStream } from '../lib/types';
export function Payroll({ stream: s }: { stream: IncomeStream }) {
  const { data, today, update } = useApp();
  const [rule, set] = useState<NonNullable<IncomeStream['semi']>>(
    s.semi ?? { from: today, days: [15, 31], shift: 0, holidays: [], tips: 0 },
  );
  const proposed = { ...s, semi: rule };
  const valid =
    isDate(rule.from) &&
    rule.days.every((n) => Number.isInteger(n) && n >= 1 && n <= 31) &&
    rule.days[0] < rule.days[1] &&
    rule.days[0] < 28 &&
    rule.holidays.filter(Boolean).every(isDate) &&
    rule.tips >= 0;
  const keys = [
    ...data.payOverrides.filter((p) => p.streamId === s.id).map((p) => p.datedDate),
    ...data.matches.flatMap((m) =>
      m.target.type === 'pay' && m.target.streamId === s.id ? [m.target.datedDate] : [],
    ),
  ];
  const conflicts = valid ? keys.filter((d) => d >= rule.from && !datedPaydays(proposed, d, d).length) : [];
  const preview = (stream: IncomeStream) =>
    payFor(data, stream, rule.from, addDays(rule.from, 62))
      .map((p) => p.landDate + ' ' + fmt(p.cents))
      .join(' · ');
  return (
    <details>
      <summary>
        {s.label} · {s.semi ? 'Twice monthly' : 'Set two paydays'}
      </summary>
      <p>
        Base {fmt(s.plannedCents)}. Overrides replace the full check. Use separate streams for independently landed
        tips.
      </p>
      <label>
        Effective dated payday
        <input
          type="date"
          disabled={!!s.semi}
          min={today}
          value={rule.from}
          onChange={(e) => set({ ...rule, from: e.target.value })}
        />
      </label>
      {rule.days.map((n, i) => (
        <label key={i}>
          Day {i + 1}
          <input
            type="number"
            value={n}
            onChange={(e) => {
              const days: [number, number] = [...rule.days];
              days[i] = +e.target.value;
              set({ ...rule, days });
            }}
          />
        </label>
      ))}
      <label>
        Variable tips estimate ($ per check)
        <input
          type="number"
          step=".01"
          value={rule.tips / 100}
          onChange={(e) => set({ ...rule, tips: Math.round(+e.target.value * 100) })}
        />
      </label>
      <label>
        Weekends and holidays
        <select value={rule.shift} onChange={(e) => set({ ...rule, shift: +e.target.value })}>
          <option value="0">No shift</option>
          <option value="-1">Previous business day</option>
          <option value="1">Next business day</option>
        </select>
      </label>
      <label>
        Holiday dates (YYYY-MM-DD, comma separated)
        <input
          value={rule.holidays.join(',')}
          onChange={(e) => set({ ...rule, holidays: e.target.value.split(',') })}
        />
      </label>
      {valid ? (
        <>
          <p>Before · {preview(s)}</p>
          <p>After · {preview(proposed)}</p>
          {conflicts.length ? (
            <p>Resolve off-schedule manual dates first · {conflicts.join(', ')}</p>
          ) : (
            <button
              className="btn"
              onClick={() => {
                if (confirm('Apply the previewed schedule and keep existing overrides?'))
                  update((d) => ({
                    ...d,
                    streams: d.streams.map((x) => (x.id === s.id ? { ...x, semi: rule } : x)),
                  }));
              }}
            >
              Confirm schedule
            </button>
          )}
        </>
      ) : (
        <p>Enter valid dates and ascending days, first day under 28.</p>
      )}
    </details>
  );
}
export function IncomePlan() {
  const { data, today } = useApp(),
    { plan, save } = usePlan();
  const month = monthKey(today),
    b = business(data, month);
  return (
    <section className="card">
      <h2>Secondary income · {month}</h2>
      <p>
        Confirmed net {fmt(b.confirmed)} / {fmt(plan.target ?? 0)} · Additional projected {fmt(b.projected)} ·
        Transferred {fmt(b.transferred)}
      </p>
      <details>
        <summary>Track business income</summary>
        <p>Memo only. Link one existing household deposit per entry. Categorize internal transfers as Transfer.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget),
              money = (key: string) => Math.round(Number(f.get(key)) * 100);
            const projected = f.get('status') === 'Projected';
            save({
              business: [
                ...(plan.business ?? []),
                {
                  month,
                  name: String(f.get('name')),
                  gross: money('Gross'),
                  expenses: money('Expenses'),
                  tax: money('Tax reserve'),
                  projected,
                  row: projected ? '' : String(f.get('row')),
                },
              ],
            });
            e.currentTarget.reset();
          }}
        >
          <label>
            Monthly net target ($)
            <input
              type="number"
              step=".01"
              defaultValue={(plan.target ?? 0) / 100}
              onBlur={(e) => save({ target: Math.max(0, Math.round(+e.target.value * 100)) })}
            />
          </label>
          <label>
            Client or business
            <input required name="name" />
          </label>
          {['Gross', 'Expenses', 'Tax reserve'].map((k) => (
            <label key={k}>
              {k} ($)
              <input type="number" min="0" step=".01" required name={k} />
            </label>
          ))}
          <label>
            Status
            <select name="status">
              <option>Projected</option>
              <option>Confirmed</option>
            </select>
          </label>
          <label>
            Confirmed transfer
            <select name="row">
              <option value="">None</option>
              {data.transactions
                .filter(
                  (t) => t.amountCents > 0 && monthKey(t.date) === month && !b.entries.some((e) => e.row === t.id),
                )
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.date} {t.note} {fmt(t.amountCents)}
                  </option>
                ))}
            </select>
          </label>
          <button className="btn">Add entry</button>
        </form>
        {b.entries.map((e, i) => (
          <p key={i}>
            {e.name} · {e.projected ? 'Projected' : 'Confirmed'} · Gross {fmt(e.gross)} − expenses{' '}
            {fmt(e.expenses)} − tax {fmt(e.tax)}{' '}
            <button className="btn" onClick={() => save({ business: plan.business?.filter((x) => x !== e) })}>
              Remove
            </button>
          </p>
        ))}
      </details>
      <h2>Payroll</h2>
      {data.streams
        .filter((s) => !s.archived && !s.role)
        .map((s) => (
          <Payroll key={s.id} stream={s} />
        ))}
    </section>
  );
}
