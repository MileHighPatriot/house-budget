import { fmtDay, fmtFull } from '../lib/dates';
import { goalPlan, goalStatus, moveGoal, sortedGoals } from '../lib/goals';
import { fmt } from '../lib/money';
import { GoalBadge, GoalRule, StatusBadge } from '../ui/bits';
import { moveGoalTo } from '../lib/order';
import { useApp } from '../ui/ctx';
import { SortableList } from '../ui/Sortable';
import { goalSpec, savedSpec } from '../ui/forms';
import { DebtsCard, PayoffCard } from '../ui/PayoffCard';
import { payoffGoals } from '../lib/payoff';


export function Goals() {
  const ctx = useApp();
  const { data, today } = ctx;
  const goals = sortedGoals(data);
  const archived = data.goals.filter((g) => g.archived);
  const tracked = new Set(payoffGoals(data).map((g) => g.id));
  return (
    <div className="grid two">
      <section className="card tight wide">
        <button type="button" className="btn primary block" onClick={() => ctx.openForm(goalSpec(ctx))}>Add goal</button>
        <h2 style={{ marginTop: 12 }}>Order</h2>
        <p className="sub">Drag the ⠿ handle to reorder, or use the arrows. The set-aside amounts follow the order.</p>
        <GoalRule />
        <SortableList
          testId="sort-goals"
          items={goals} idOf={(g) => g.id} nameOf={(g) => g.name}
          onMove={(id, to) => ctx.update((d) => moveGoalTo(d, id, to))}
          render={(g, handle, i) => (
            <div className="row" data-goal-order={g.name}>
              {handle}
              <span className="item-name grow">{g.tag}. {g.name}</span>
              <button type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${g.name} up`} onClick={() => ctx.update((d) => moveGoal(d, g.id, -1))}>↑</button>
              <button type="button" className="icon-btn" disabled={i === goals.length - 1} aria-label={`Move ${g.name} down`} onClick={() => ctx.update((d) => moveGoal(d, g.id, 1))}>↓</button>
            </div>
          )}
        />
        {archived.length > 0 && (
          <details data-testid="archived-goals">
            <summary>Archived goals ({archived.length})</summary>
            <ul className="list">
              {archived.map((g) => (
                <li key={g.id} className="row between">
                  <span className="item-name grow">{g.name}</span>
                  <button type="button" className="btn ghost" onClick={() => ctx.openForm(goalSpec(ctx, g))}>Edit</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      {goals.map((g) => {
        const plan = goalPlan(g, data, today);
        const percent = Math.round(plan.progress * 100);
        const n = plan.landDates.length;
        const status = goalStatus(g, data, today);
        return (
          <section key={g.id} className="card" data-goal={g.tag}>
            <div className="card-head">
              <h2>{g.tag}. {g.name} <GoalBadge state={status.state} /> <StatusBadge status={g.amountStatus} /></h2>
              <span className="amount">{percent}%</span>
            </div>
            <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={`${g.name} progress`}>
              <i style={{ width: `${percent}%` }} />
            </div>
            <p className="sub" data-testid="goal-reason" style={{ marginTop: 6 }}>{status.reason}</p>
            <table className="data wraps">
              <tbody>
                <tr><th>Target</th><td className="n">{fmt(g.targetCents)}</td></tr>
                <tr>
                  <th>By</th>
                  <td className="n">{fmtFull(g.targetDate)}{g.stretchDate ? ` (stretch to ${fmtDay(g.stretchDate)})` : ''}</td>
                </tr>
                {g.altTargetCents !== undefined && (
                  <tr>
                    <th>Or</th>
                    <td className="n">
                      {fmt(g.altTargetCents)} {g.altNote}{g.altDate ? `, ${fmtFull(g.altDate)}` : ''}
                    </td>
                  </tr>
                )}
                <tr><th>Saved so far</th><td className="n">{fmt(g.savedCents)}</td></tr>
                <tr><th>Still needed</th><td className="n">{fmt(plan.remainingCents)}</td></tr>
                <tr><th>Funded by</th><td className="n">{g.fundedBy === 'both' ? 'both of us' : g.fundedBy}</td></tr>
              </tbody>
            </table>
            <p className="mid" style={{ marginTop: 10 }} data-testid="set-aside">
              {plan.done
                ? (g.done ? 'Done' : 'Goal met')
                : plan.perPaycheckCents !== null
                  ? `Set aside ${fmt(plan.perPaycheckCents)} per paycheck`
                  : `Needed now: ${fmt(plan.neededNowCents ?? 0)}`}
            </p>
            {!plan.done && n > 0 && (
              <p className="sub">
                {n} {n === 1 ? 'payday' : 'paydays'} left before the date: {plan.landDates.map(fmtDay).join(', ')}.
              </p>
            )}
            {!plan.done && n === 0 && <p className="sub">No paydays are left before the target date.</p>}
            {g.confirmNote && <p className="sub">{g.confirmNote}</p>}
            {g.note && <p className="sub">{g.note}</p>}
            <div className="btns" style={{ marginTop: 10 }}>
              <button type="button" className="btn primary" onClick={() => ctx.openForm(savedSpec(ctx, g))}>Add money saved</button>
              <button type="button" className="btn" onClick={() => ctx.openForm(goalSpec(ctx, g))}>Edit</button>
            </div>
            {tracked.has(g.id) && <PayoffCard goal={g} />}
          </section>
        );
      })}
      <DebtsCard />
    </div>
  );
}
