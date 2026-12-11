import { fmtDay } from '../lib/dates';
import { FEE_ACCEPTED_TEXT, lateView, type LateRow } from '../lib/lateFees';
import { fmt } from '../lib/money';
import { useApp } from './ctx';

const daysText = (r: LateRow): string =>
  r.daysLeft < 0 ? `${-r.daysLeft} ${r.daysLeft === -1 ? 'day' : 'days'} past` : r.daysLeft === 0 ? 'last day today' : `${r.daysLeft} ${r.daysLeft === 1 ? 'day' : 'days'} left`;

/** Every unpaid bill with a late day: the last day to pay, the fee, and whether the plan is in time. */
export function LateCard() {
  const { data, today } = useApp();
  const view = lateView(data, today);
  if (view.rows.length === 0 && view.none.length === 0) return null;
  return (
    <section className="card" data-testid="late-card" data-red={view.redCount}>
      <h2>Late fees and grace days</h2>
      {view.rows.length === 0 && <p className="sub">No unpaid bill has a late day set.</p>}
      <ul className="list">
        {view.rows.map((r) => (
          <li key={r.obligationId + r.dueDate} className={`late-row late-${r.level}`} data-late={r.name} data-due={r.dueDate} data-level={r.level} data-days={r.daysLeft}>
            <div className="row between top-align">
              <div className="grow">
                <div className="item-name">{r.name}</div>
                <div className="sub">
                  Due {fmtDay(r.dueDate)} · late after {fmtDay(r.lateDate)}
                  {r.lateFeeCents ? ` · fee ${fmt(r.lateFeeCents)}` : ' · no fee amount set'}
                </div>
                <div className="sub">
                  Paying {fmtDay(r.payDate)}
                  {r.paidInFullDate !== r.payDate ? `, last payment ${fmtDay(r.paidInFullDate)}` : ''}
                </div>
                <div className="badges">
                  {r.feeAccepted && <span className="badge badge-estimate" data-fee-accepted>{FEE_ACCEPTED_TEXT}</span>}
                  {!r.feeAccepted && r.plannedLate && <span className="badge badge-overdue">planned after the late date</span>}
                  {!r.feeAccepted && !r.plannedLate && r.daysLeft < 0 && <span className="badge badge-overdue">late date passed</span>}
                  {r.level === 'amber' && <span className="badge badge-late">late date is close</span>}
                </div>
              </div>
              <div className="right">
                <div className={`amount${r.level === 'red' ? ' neg' : ''}`}>{daysText(r)}</div>
                <div className="sub">{fmt(r.owedCents)}</div>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {view.none.length > 0 && (
        <details data-testid="late-none">
          <summary>No late fee set ({view.none.length})</summary>
          <p className="sub">{view.none.map((n) => n.name).join(', ')}.</p>
        </details>
      )}
      <p className="caption">Orange means the bill is planned for after its late date, or the late date has passed. Gold means seven days or fewer are left. Grey means the fee for that one month is accepted and already in the amount. Set a late day and fee on a bill from its edit form.</p>
    </section>
  );
}

/** One line for Home, only when something is red. */
export function LateLine() {
  const ctx = useApp();
  const { redCount, rows } = lateView(ctx.data, ctx.today);
  if (redCount === 0) return null;
  const fees = rows.filter((r) => r.level === 'red').reduce((s, r) => s + (r.lateFeeCents ?? 0), 0);
  return (
    <section className="card tight alert" data-testid="late-line" data-red={redCount}>
      <div className="row between">
        <div className="grow strong">
          {redCount === 1 ? '1 bill is set to be paid late' : `${redCount} bills are set to be paid late`}
          {fees > 0 ? `: ${fmt(fees)} in late fees` : ''}
        </div>
        <button type="button" className="btn ghost" onClick={() => ctx.go('due')}>See them</button>
      </div>
    </section>
  );
}
