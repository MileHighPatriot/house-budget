import { fmtDay, fmtFull } from '../lib/dates';
import { fmt } from '../lib/money';
import { daysText, otherDebts, payoff, payoffs, type PayoffSource } from '../lib/payoff';
import type { Goal } from '../lib/types';
import { StatusBadge } from './bits';
import { useApp } from './ctx';

const SOURCE: Record<PayoffSource, string> = { goal: 'from the goal', bill: 'from a bill', note: 'from a note' };

/** Under a payoff goal: what is left, every date and where it comes from. */
export function PayoffCard({ goal }: { goal: Goal }) {
  const { data, today } = useApp();
  const p = payoff(data, goal, today);
  return (
    <div data-testid="payoff" data-balance={p.balanceCents} data-scheduled={p.scheduledCents} data-paid={p.paidCents} style={{ marginTop: 12 }}>
      <h3>Payoff tracker</h3>
      <div className="row between">
        <span className="strong">Balance left <StatusBadge status={p.amountStatus} /></span>
        <span className="amount">{fmt(p.balanceCents)}</span>
      </div>
      <p className="sub">Target {fmt(p.targetCents)} less {fmt(p.savedCents)} saved. An extension buys time. It does not lower this.</p>
      <ul className="list" data-testid="payoff-timeline">
        {p.timeline.map((t, i) => (
          <li key={i} className="row between" data-date={t.date} data-source={t.source} data-days={t.daysLeft}>
            <div className={`grow${t.daysLeft < 0 || t.paid ? ' dim' : ''}`}>
              <div className="item-name">{fmtFull(t.date)}</div>
              <div className="sub">{t.label} · {SOURCE[t.source]} · {t.paid ? 'paid' : daysText(t.daysLeft)}</div>
            </div>
            {t.cents !== undefined && (
              <div className="right">
                <div className="amount">{fmt(t.cents)}</div>
                {t.amountStatus && <StatusBadge status={t.amountStatus} />}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="caption">These dates do not all agree. They are all shown, with where each one comes from. Confirm the real one with the lender.</p>
      <table className="data wraps">
        <tbody>
          <tr><th>Extensions scheduled ({p.scheduled.length})</th><td className="n">{fmt(p.scheduledCents)}</td></tr>
          <tr><th>Extensions paid ({p.paid.length})</th><td className="n">{fmt(p.paidCents)}</td></tr>
          {p.oneMoreCents !== null && (
            <tr>
              <th>One more month costs {p.oneMoreStatus && <StatusBadge status={p.oneMoreStatus} />}</th>
              <td className="n">{fmt(p.oneMoreCents)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="caption">Extensions are a cost on top of the balance. No ticket or loan number is kept here.</p>
    </div>
  );
}

/** Loans and cards: only the monthly amount is known. */
export function DebtsCard() {
  const { data, today } = useApp();
  const debts = otherDebts(data, today);
  if (debts.length === 0) return null;
  return (
    <section className="card" data-testid="debts-card">
      <h2>Loans and cards</h2>
      <ul className="list">
        {debts.map((d) => (
          <li key={d.obligationId} className="row between" data-debt={d.name}>
            <div className="grow">
              <div className="item-name">{d.name}</div>
              <div className="sub">Balance not tracked</div>
            </div>
            <div className="right">
              <div className="amount">{fmt(d.monthlyCents)} a month</div>
              <StatusBadge status={d.amountStatus} />
            </div>
          </li>
        ))}
      </ul>
      <p className="caption">The app keeps no balance for these, only what goes out each month.</p>
    </section>
  );
}

/** One line for Home per payoff. Nothing when there is none. */
export function PayoffLine() {
  const ctx = useApp();
  const list = payoffs(ctx.data, ctx.today).filter((p) => p.balanceCents > 0);
  if (list.length === 0) return null;
  return (
    <section className="card tight" data-testid="payoff-line">
      {list.map((p) => (
        <div key={p.goalId} className="row between">
          <div className="grow">
            <div className="strong">{p.name}: {fmt(p.balanceCents)} left</div>
            <div className="sub">
              {p.next ? `Next date ${fmtDay(p.next.date)}, ${daysText(p.next.daysLeft)} (${SOURCE[p.next.source]}).` : 'Every date has passed.'}
            </div>
          </div>
          <button type="button" className="btn ghost" onClick={() => ctx.go('goals')}>See it</button>
        </div>
      ))}
    </section>
  );
}
