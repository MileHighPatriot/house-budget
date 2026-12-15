import { IncomePlan } from './IncomePlan';
import { Planning } from './Planning';
import { capture, housing, business, reserves } from '../lib/health';
import { useState, useEffect } from 'react';
import { useApp } from '../ui/ctx';
import { fmt } from '../lib/money';
import { monthKey, addDays, weekStart, monthStart, monthEnd } from '../lib/dates';
import { beforeDeposits, forecast, monthSummary, type Scenario } from '../lib/forecast';
import { safeToSpend } from '../lib/safeToSpend';
import { occurrences } from '../lib/schedule';

export function Health() {
  const { data, today, go, update } = useApp();
  const [values, set] = useState([10, 10, 2, 0]);
  const [cut, rise, delay, shock] = values;
  const account = data.accounts[0],
    month = monthKey(today),
    summary = monthSummary(data, month, today);
  const safe = safeToSpend(data, today),
    floor = data.settings.cushionCents;
  const bills = occurrences(data, addDays(today, -800), monthEnd(month), today).filter(
    (o) => o.status === 'unpaid',
  );
  const total = (list: typeof bills) => list.reduce((s, o) => s + o.remainingCents, 0);
  const overdue = total(bills.filter((o) => o.dueDate < today)),
    deferred = total(bills.filter((o) => o.plan?.kind === 'put-off'));
  const net = summary.inCents - summary.outCents;
  const week = weekStart(today),
    weeks = data.settings.health?.weeks ?? {};
  const { held, emergency, rent } = reserves(data);
  const subscriptions = occurrences(data, monthStart(month), monthEnd(month), today)
    .filter(
      (o) =>
        o.obligation.kind === 'subscription' || data.settings.health?.roles?.[o.obligationId] === 'Subscription',
    )
    .reduce(
      (sum, o) => sum + (o.status === 'paid' ? (o.paidCents ?? o.amountCents) : (o.partlyPaidCents ?? 0)),
      0,
    );
  const metrics = {
    Cash: account.balanceCents - held,
    Emergency: emergency,
    'Next rent gap': Math.max(0, housing(data, today).next - rent),
    Overdue: overdue,
    Deferred: deferred,
    'Monthly net': net,
    'Secondary net': business(data, month).confirmed,
    'Subscriptions paid': subscriptions,
    Minimum: safe.horizonLow.cents - held,
  };
  useEffect(() => {
    if (!weeks[week]) update((d) => capture(d, week, metrics));
  }, [week, data]);
  const cases: [string, Scenario][] = [
    ['Expected', {}],
    ['Conservative', { cut, rise }],
    ['Stress test', { delay, shock: shock * 100 }],
  ];
  return (
    <div className="health">
      <section className="card">
        <div className="row between">
          Available balance <strong>{fmt(account.balanceCents)}</strong>
        </div>
        <p>
          As of {account.balanceAsOf.replace('T', ' ')}{' '}
          {account.balanceAsOf.slice(0, 10) < today && ' · Refresh balance'}
        </p>
        <p>Before reserves · {fmt(safe.cents)} safe to spend</p>
        <h2>{fmt(Math.max(0, safe.cents - reserves(data).held))} safe to spend after reserves</h2>
        <p>Next pay · {safe.payday ? safe.payday.label + ' ' + safe.payday.date : 'None in forecast'}</p>
        <p>
          {month} projected net {fmt(net)} ({fmt(summary.inCents)} in / {fmt(summary.outCents)} out)
        </p>
        <button className="btn" onClick={() => go('due')}>
          Overdue {fmt(overdue)} · Deferred {fmt(deferred)}
        </button>
      </section>
      <section className="card">
        <h2>Cash outlook</h2>
        <p>Floor {fmt(floor)} · Low and end exclude reserves. Same-day low assumes withdrawals clear first.</p>
        <details>
          <summary>Adjust assumptions</summary>
          {[
            'Estimated pay cut %',
            'Estimated expenses increase %',
            'Pay delay (days)',
            'Unexpected expense today ($)',
          ].map((label, i) => (
            <label key={label}>
              {label}
              <input
                type="number"
                min="0"
                value={values[i]}
                onChange={(e) =>
                  set(
                    values.map((v, j) =>
                      j === i ? Math.max(0, Math.min([100, 500, 90, 1000000][i], Math.round(+e.target.value))) : v,
                    ),
                  )
                }
              />
            </label>
          ))}
        </details>
        {cases.map(([name, opts]) => {
          const days = forecast(data, today, opts).filter((d) => d.date >= today);
          const low = (d: (typeof days)[number]) => beforeDeposits(d) - held;
          const first = days.find((d) => low(d) < floor);
          return (
            <article key={name}>
              <h3>{name}</h3>
              <p>
                Low {fmt(Math.min(...days.map(low)))} · End {fmt(days[days.length - 1].balanceCents - held)}
              </p>
              {first ? (
                <strong>
                  Below floor {first.date} · Recovery{' '}
                  {days.find((d) => d.date >= first.date && d.balanceCents - held >= floor)?.date ??
                    'beyond forecast'}
                </strong>
              ) : (
                'Above or at floor'
              )}
              <details>
                <summary>Bank closing balances</summary>
                {days.map((d) => (
                  <p key={d.date}>
                    {d.date} · {fmt(d.balanceCents)}
                    <br />
                    {[
                      ...d.ins.map((p) => p.label + ' ' + p.kind + ' ' + fmt(p.cents)),
                      ...d.outs.map((o) => o.label + ' ' + (o.kind ?? '') + ' −' + fmt(o.cents)),
                      d.everydayCents ? 'Daily −' + fmt(d.everydayCents) : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ))}
              </details>
            </article>
          );
        })}
      </section>
      <Planning />
      <IncomePlan />
      <section className="card">
        <h2>Weekly progress</h2>
        <p>First visit each week · Change from previous Sunday’s week</p>
        {Object.keys(weeks)
          .sort()
          .reverse()
          .map((k) => (
            <details open={k === week} key={k}>
              <summary>Week of {k}</summary>
              {Object.entries(weeks[k]).map(([name, n]) => {
                const prev = weeks[addDays(k, -7)]?.[name];
                return (
                  <p key={name}>
                    {name} · {fmt(n)} {prev !== undefined && ' · Δ ' + fmt(n - prev)}
                  </p>
                );
              })}
            </details>
          ))}
      </section>
    </div>
  );
}
