import { useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import { addMonths, diffDays, fmtAsOf, fmtDay, fmtMonth, fmtMonthShort, fmtWeekday, monthEnd, monthKey } from '../lib/dates';
import { firstShortfall, forecast, monthSummary, type ForecastDay } from '../lib/forecast';
import { fmt, fmtWhole } from '../lib/money';
import { BalanceChart, isBigBillDay } from '../ui/BalanceChart';
import { Estimate, GoalBars } from '../ui/bits';
import { alpha, ChartBox, type Colors } from '../ui/Chart';
import { CategoryDonut } from '../ui/CategoryDonut';
import { useApp } from '../ui/ctx';
import { averageIncome, averageSpending, monthSpending, spendTotal } from '../lib/spending';
import { groupSlices } from './GoingOut';
import { lastMonth, monthBeforeStart, monthReview } from '../lib/monthReview';
import { fmtFull } from '../lib/dates';

function DayDetail({ day, estimate }: { day: ForecastDay; estimate: boolean }) {
  return (
    <div className="day-detail" data-testid="day-detail" data-date={day.date}>
      <div className="row between">
        <strong>{fmtWeekday(day.date)}</strong>
        <span className={`amount${day.shortfall ? ' neg' : ''}`}>{fmt(day.balanceCents)}</span>
      </div>
      <table className="data">
        <tbody>
          {day.ins.map((x, i) => (
            <tr key={`i${i}`}>
              <td>In: {x.label} {x.planned && <Estimate />}</td>
              <td className="n pos">+{fmt(x.cents)}</td>
            </tr>
          ))}
          {day.outs.map((x, i) => (
            <tr key={`o${i}`}>
              <td>Out: {x.label}{x.carried ? ` (was due ${fmtDay(x.dueDate)})` : ''}</td>
              <td className="n">-{fmt(x.cents)}</td>
            </tr>
          ))}
          {day.everydayCents > 0 && (
            <tr>
              <td>Out: everyday spending {estimate && <Estimate />}</td>
              <td className="n">-{fmt(day.everydayCents)}</td>
            </tr>
          )}
          {day.ins.length + day.outs.length === 0 && day.everydayCents === 0 && (
            <tr><td colSpan={2}>Nothing in or out.</td></tr>
          )}
        </tbody>
      </table>
      {day.shortfall && <p className="caption">Shortfall: {fmt(day.gapCents)} below the cushion.</p>}
    </div>
  );
}

function BalanceCard() {
  const { data, today } = useApp();
  const days = forecast(data, today);
  const short = firstShortfall(days, data.settings.cushionCents);
  const [picked, setPicked] = useState<string | null>(null);
  const day = days.find((d) => d.date === (picked ?? short?.date ?? days[0].date)) ?? days[0];
  const low = days.reduce((a, b) => (b.balanceCents < a.balanceCents ? b : a));
  const end = days[days.length - 1];
  const shortDays = days.filter((d) => d.shortfall).length;
  const account = data.accounts[0];
  return (
    <section className="card wide" data-testid="balance-chart">
      <h2>Projected {account.nickname} balance, {data.settings.horizonDays} days</h2>
      <div className="legend">
        <span><i className="dot" style={{ background: 'var(--text)', height: 3 }} />Balance</span>
        <span><i className="dot" style={{ background: 'var(--critical)', borderRadius: 5 }} />Shortfall day</span>
        <span><i className="dot" style={{ background: 'var(--s3)', clipPath: 'polygon(50% 0, 100% 100%, 0 100%)', borderRadius: 0 }} />Payday</span>
        <span><i className="dot" style={{ background: 'var(--s2)', borderRadius: 0 }} />Big bill ({fmtWhole(50000)}+)</span>
      </div>
      <BalanceChart
        days={days} startCents={account.balanceCents} cushionCents={data.settings.cushionCents}
        onPick={(i) => setPicked(days[i]?.date ?? null)}
      />
      <p className="caption">Tap the chart to see a day’s ins and outs.</p>
      <DayDetail day={day} estimate={data.settings.everydayStatus === 'estimate'} />
      <p className="caption" data-testid="balance-summary">
        Starts at {fmt(account.balanceCents)} as of {fmtAsOf(account.balanceAsOf)}.{' '}
        {short
          ? `First shortfall ${fmtDay(short.date)}: short by ${fmt(short.gapCents)}, ${short.outlook}. ${shortDays} of ${days.length} days are below the cushion.`
          : 'No shortfall days.'}{' '}
        Lowest {fmt(low.balanceCents)} on {fmtDay(low.date)}. Ends at {fmt(end.balanceCents)} on {fmtDay(end.date)}.{' '}
        {data.settings.includeEveryday
          ? `Includes everyday spending of ${fmt(data.settings.everydayDailyCents)} a day${data.settings.everydayStatus === 'estimate' ? ' (estimate)' : ''}.`
          : 'Everyday spending is not included.'}{' '}
        Pay amounts are planning estimates until marked landed.
      </p>
      <details>
        <summary>Every day as a table</summary>
        <div className="scroll-y">
          <table className="data" data-testid="balance-table">
            <thead><tr><th>Day</th><th className="n">In</th><th className="n">Out</th><th className="n">Balance</th><th>Marks</th></tr></thead>
            <tbody>
              <tr data-date="start" data-cents={account.balanceCents}>
                <td>{fmtDay(days[0].date)} start</td>
                <td className="n" />
                <td className="n" />
                <td className="n">{fmt(account.balanceCents)}</td>
                <td>as of balance</td>
              </tr>
              {days.map((d) => (
                <tr key={d.date} data-date={d.date} data-cents={d.balanceCents} data-shortfall={d.shortfall}>
                  <td>{fmtDay(d.date)}</td>
                  <td className="n">{d.ins.length ? fmt(d.ins.reduce((s, x) => s + x.cents, 0)) : ''}</td>
                  <td className="n">{fmt(d.outs.reduce((s, x) => s + x.cents, 0) + d.everydayCents)}</td>
                  <td className={`n${d.shortfall ? ' neg' : ''}`}>{fmt(d.balanceCents)}</td>
                  <td>{[d.shortfall && 'short', d.ins.length > 0 && 'payday', isBigBillDay(d) && 'big bill'].filter(Boolean).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function InOutCard() {
  const { data, today } = useApp();
  // Three months, starting with this one unless it is nearly over.
  const current = monthKey(today);
  const first = diffDays(monthEnd(current), today) < 7 ? addMonths(current, 1) : current;
  const months = [0, 1, 2].map((n) => monthSummary(data, addMonths(first, n), today));
  const rows = [
    { key: 'average', label: 'Average month', inCents: averageIncome(data, today), outCents: spendTotal(averageSpending(data, today)), projected: false },
    ...months.map((m) => ({ key: m.month, label: fmtMonthShort(m.month), inCents: m.inCents, outCents: m.outCents, projected: m.projected })),
  ];
  const build = (c: Colors): ChartConfiguration => ({
    type: 'bar',
    data: {
      labels: rows.map((r) => (r.projected ? [r.label, 'projected'] : r.label)),
      datasets: [
        { label: 'In', data: rows.map((r) => r.inCents / 100), borderRadius: 1, backgroundColor: rows.map((r) => (r.projected ? alpha(c.good, 0.45) : c.good)) },
        { label: 'Out', data: rows.map((r) => r.outCents / 100), borderRadius: 1, backgroundColor: rows.map((r) => (r.projected ? alpha(c.s8, 0.45) : c.s8)) },
      ],
    },
    options: {
      scales: {
        x: { grid: { display: false }, border: { color: c.axis }, ticks: { color: c['text-2'], maxRotation: 0 } },
        y: {
          beginAtZero: true, border: { display: false }, grid: { color: c.grid },
          ticks: { color: c['text-2'], maxTicksLimit: 6, callback: (v) => fmtWhole(Number(v) * 100) },
        },
      },
      plugins: { tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${fmt(Math.round(Number(item.parsed.y) * 100))}` } } },
    },
  });
  return (
    <section className="card" data-testid="inout-chart">
      <h2>Monthly in vs out</h2>
      <div className="legend">
        <span><i className="dot" style={{ background: 'var(--good)' }} />In</span>
        <span><i className="dot" style={{ background: 'var(--s8)' }} />Out</span>
        <span>Lighter bars are projected</span>
      </div>
      <ChartBox build={build} deps={[JSON.stringify(rows)]} height={240} label="Monthly money in versus money out" />
      <table className="data">
        <thead><tr><th>Month</th><th className="n">In</th><th className="n">Out</th><th className="n">Net</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} data-month={r.key} data-in={r.inCents} data-out={r.outCents}>
              <td>{r.label}{r.projected && <> <span className="badge badge-estimate">projected</span></>}</td>
              <td className="n">{fmt(r.inCents)}</td>
              <td className="n">{fmt(r.outCents)}</td>
              <td className={`n ${r.inCents - r.outCents < 0 ? 'neg' : 'pos'}`}>{fmt(r.inCents - r.outCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="caption">
        Average month is the pay expected over the next year against the bills as they are now. Each month counts a bill when it is paid, so moving one moves its money. Projected months use planned pay, bills in the forecast and
        {data.settings.includeEveryday ? ' the everyday allowance.' : ' no everyday allowance.'}
      </p>
    </section>
  );
}

/** Last month: what each category was meant to cost against what it did. */
function LastMonthCard() {
  const { data, today } = useApp();
  const r = monthReview(data, lastMonth(today), today);
  const scale = Math.max(1, ...r.rows.map((x) => Math.max(x.plannedCents ?? 0, x.actualCents)));
  const diff = r.actualPlannedCents - r.plannedCents;
  return (
    <section className="card wide" data-testid="last-month" data-month={r.month} data-planned={r.plannedCents} data-actual={r.actualCents}>
      <h2>{fmtMonth(r.month)}: planned vs actual</h2>
      {r.startedOn && (
        <p className="note">
          {monthBeforeStart(r)
            ? `The budget starts ${fmtFull(r.startedOn)}, after this month, so there is nothing to compare yet.`
            : `The budget starts ${fmtFull(r.startedOn)}, so this month is only partly covered. Read it lightly.`}
        </p>
      )}
      <ul className="list">
        {r.rows.map((x) => (
          <li key={x.id} data-review={x.name} data-planned={x.plannedCents ?? ''} data-actual={x.actualCents} data-over={x.over ? 'yes' : ''}>
            <div className="row between">
              <span className="item-name grow">{x.name}</span>
              <span className={`amount${x.over ? ' neg' : ''}`}>{fmt(x.actualCents)}</span>
            </div>
            <div className="bar" aria-hidden="true">
              <i style={{ width: `${Math.round((x.actualCents / scale) * 100)}%`, ...(x.over ? { background: 'var(--critical)' } : {}) }} />
            </div>
            <div className="sub">
              {x.plannedCents === null
                ? 'No planned amount'
                : `Planned ${fmt(x.plannedCents)} · ${x.diffCents === 0 ? 'on plan' : x.over ? `${fmt(x.diffCents!)} over` : `${fmt(-x.diffCents!)} under`}`}
            </div>
          </li>
        ))}
        {r.rows.length === 0 && <li className="sub">Nothing was spent or planned.</li>}
      </ul>
      <table className="data">
        <tbody>
          <tr><th>Planned</th><td className="n">{fmt(r.plannedCents)}</td></tr>
          <tr><th>Actual in planned categories</th><td className={`n${diff > 0 ? ' neg' : ''}`}>{fmt(r.actualPlannedCents)}</td></tr>
          <tr><th>{diff > 0 ? 'Over plan' : 'Under plan'}</th><td className={`n ${diff > 0 ? 'neg' : 'pos'}`}>{fmt(Math.abs(diff))}</td></tr>
          <tr><th>No category yet</th><td className="n">{fmt(r.uncategorizedCents)}</td></tr>
          <tr><th>All spending</th><td className="n">{fmt(r.actualCents)}</td></tr>
        </tbody>
      </table>
      <p className="caption">Planned is each category's monthly amount. Actual is bills by the day they were paid, plus what was entered or imported. Red is over plan.</p>
    </section>
  );
}

export function Charts() {
  const { data, today } = useApp();
  const month = monthKey(today);
  return (
    <div className="grid two">
      <BalanceCard />
      <InOutCard />
      <section className="card">
        <h2>Going out by category, {fmtMonth(month)}</h2>
        <CategoryDonut slices={groupSlices(monthSpending(data, month, today))} testId="donut-live" />
        <p className="caption">Bills by the day they are paid, plus what has been entered or imported. The Out screen has next month and an average month.</p>
      </section>
      <LastMonthCard />
      <section className="card wide">
        <h2>Goal progress</h2>
        <GoalBars />
      </section>
    </div>
  );
}
