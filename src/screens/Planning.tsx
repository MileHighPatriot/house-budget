import { useState } from 'react';
import { useApp } from '../ui/ctx';
import { fmt } from '../lib/money';
import { forecast } from '../lib/forecast';
import { housing, reserves, simulation, type Plan } from '../lib/health';
export function usePlan() {
  const { data, update } = useApp();
  return {
    plan: data.settings.health ?? {},
    save: (patch: Plan) =>
      update((d) => ({ ...d, settings: { ...d.settings, health: { ...d.settings.health, ...patch } } })),
  };
}
export function Planning() {
  const { data, today, go, openQuick } = useApp();
  const { plan, save } = usePlan();
  const { emergency, rent, held } = reserves(data);
  const home = housing(data, today);
  const days = forecast(data, today);
  const [date, setDate] = useState(today);
  const [inputs, set] = useState(['', '', '', '', '', '', '', '']);
  const amounts = inputs.map((v) => Math.round(Number(v) * 100));
  const allocated = amounts.slice(3).reduce((a, b) => a + b, 0);
  function role(id: string, name: string, options: string[]) {
    return (
      <label key={id}>
        {name}
        <select
          value={plan.roles?.[id] ?? ''}
          onChange={(e) => save({ roles: { ...plan.roles, [id]: e.target.value } })}
        >
          <option value="">Unassigned</option>
          {options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <>
      <section className="card">
        <h2>Rent & savings</h2>
        <details open={!plan.roles}>
          <summary>Assign records</summary>
          <p>
            Choose the rent bill with a payment plan OR its Flex installments. Assign separate fees only when
            excluded from rent. Inside means saved dollars included in your bank balance.
          </p>
          {data.obligations.map((o) => role(o.id, o.name, ['Rent', 'Fee', 'Subscription']))}
          {data.goals
            .filter((g) => !g.archived)
            .map((g) =>
              role(g.id, g.name, [
                'Emergency inside',
                'Emergency outside',
                'Rent inside',
                'Rent outside',
                'Other inside',
              ]),
            )}
        </details>
        <p>
          This month {fmt(home.total)} including fees {fmt(home.fees)} · Paid {fmt(home.paid)}
        </p>
        {home.items.map((o) => (
          <article key={o.obligationId + o.dueDate}>
            {o.name} · {o.dueDate} · {fmt(o.amountCents)} · {o.status}
            {o.payments.map((p, i) => {
              const d = days.find((d) => d.date === p.date);
              return (
                <p key={i}>
                  {p.date} · {fmt(p.cents)} ·{' '}
                  {!d || !o.included
                    ? 'Coverage unknown'
                    : p.date > o.dueDate && o.plan?.kind !== 'plan'
                      ? 'After due date'
                      : d.balanceCents - held - d.ins.reduce((s, x) => s + x.cents, 0) < data.settings.cushionCents
                        ? 'At risk'
                        : 'Covered'}
                </p>
              );
            })}
          </article>
        ))}
        <p>
          Next month {fmt(home.next)} · Reserved {fmt(rent)}
        </p>
        <p>Emergency {fmt(emergency)}</p>
        {data.goals
          .filter((g) => !g.archived && plan.roles?.[g.id])
          .map((g) => (
            <p key={g.id}>
              {g.name} · {fmt(g.savedCents)} / {fmt(g.targetCents)}
            </p>
          ))}
        <p>
          After in-account reserves of {fmt(held)} · {fmt(data.accounts[0].balanceCents - held)}
        </p>
        <button className="btn" onClick={() => go('goals')}>
          Edit milestones
        </button>
      </section>
      <section className="card">
        <details>
          <summary>Hypothetical refund or windfall</summary>
          <label>
            Receipt date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          {['Low', 'Expected', 'High', 'Catch-up bills', 'Debt', 'Repairs', 'Emergency', 'Rent'].map((name, i) => (
            <label key={name}>
              {name} ($)
              <input
                type="number"
                step=".01"
                min="0"
                value={inputs[i]}
                onChange={(e) => set(inputs.map((v, j) => (i === j ? e.target.value : v)))}
              />
            </label>
          ))}
          <p>Allocate only costs outside the forecast. Total {fmt(allocated)}</p>
          {amounts.slice(0, 3).map((a, i) => {
            const result = simulation(data, today, date, a, allocated);
            return (
              <p key={i}>
                {['Low', 'Expected', 'High'][i]} · Free {fmt(result.free)} · Projected end{' '}
                {result.end === undefined ? 'Outside horizon' : fmt(result.end)}
              </p>
            );
          })}
          <p>
            Nothing saved. Once received, check imports first. Review and save only a missing receipt, then refresh
            the bank balance. Enter actual allocations separately.
          </p>
          <button className="btn" onClick={() => openQuick('income')}>
            Review received income
          </button>
        </details>
      </section>
    </>
  );
}
