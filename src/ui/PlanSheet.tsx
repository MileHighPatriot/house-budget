import { useState } from 'react';
import { clearPlan, countAsOwed, setPayDate, setPaymentPlan } from '../lib/actions';
import { addDays, fmtDay, fmtWeekday, isDate } from '../lib/dates';
import { fmt, parseMoney } from '../lib/money';
import { evenParts, MAX_PARTS, MIN_PARTS, PLAN_GAPS, planProblem, type PlanGap } from '../lib/plan';
import { allPay, occurrences, type Occurrence } from '../lib/schedule';
import type { ISODate, PlanPart } from '../lib/types';
import { useApp, type Ctx } from './ctx';

type Tab = 'moved' | 'put-off' | 'plan';
const TABS: { key: Tab; label: string }[] = [
  { key: 'moved', label: 'Different day' },
  { key: 'put-off', label: 'Put off' },
  { key: 'plan', label: 'Payment plan' },
];
const INTRO: Record<Tab, string> = {
  moved: 'Pay this one on another day. The due date stays where it is.',
  'put-off': 'You are choosing to pay this one late. It stays on your list, and the forecast takes the money out on the day you pick.',
  plan: 'Split this one into several payments. The forecast takes each payment out on its own day.',
};

interface Row { date: string; amount: string; paid: boolean }
const toRows = (parts: PlanPart[]): Row[] =>
  parts.map((p) => ({ date: p.date, amount: (p.amountCents / 100).toFixed(2), paid: !!p.paid }));

/** Change how one due date gets paid: another day, put off, or a payment plan. */
function PlanSheet({ obligationId, dueDate }: { obligationId: string; dueDate: ISODate }) {
  const ctx = useApp();
  const { data, today } = ctx;
  // always the stored state, so ticking a payment shows straight away
  const occ = occurrences(data, dueDate, dueDate).find((o) => o.obligationId === obligationId);
  const [tab, setTab] = useState<Tab>(occ?.plan?.kind ?? 'moved');
  const [day, setDay] = useState<string>(occ?.plan?.payDate ?? (dueDate > today ? dueDate : today));
  const [note, setNote] = useState(occ?.plan?.note ?? '');
  const [count, setCount] = useState(String(occ?.plan?.parts?.length ?? 3));
  const [first, setFirst] = useState<string>(occ?.plan?.parts?.[0]?.date ?? (dueDate > today ? dueDate : today));
  const [gap, setGap] = useState<PlanGap>('two-weeks');
  const [rows, setRows] = useState<Row[]>(() => (occ?.plan?.parts ? toRows(occ.plan.parts) : []));
  const [error, setError] = useState('');
  const [include, setInclude] = useState(true);
  if (!occ) return <p className="note">This due date is no longer on the list.</p>;

  const amountCents = occ.amountCents;
  const nextPayday = allPay(data, addDays(today, 1), addDays(today, 45), true).find((p) => p.status !== 'skipped')?.landDate;
  const late = occ.lateDate && occ.lateFeeCents ? { date: occ.lateDate, feeCents: occ.lateFeeCents } : null;
  const lastDay = tab === 'plan' ? rows.map((r) => r.date).filter(isDate).sort().pop() : day;
  const parts: PlanPart[] = rows.map((r) => ({
    date: r.date, amountCents: Math.abs(parseMoney(r.amount) ?? 0), ...(r.paid ? { paid: true } : {}),
  }));
  const total = parts.reduce((sum, p) => sum + p.amountCents, 0);
  const setRow = (i: number, patch: Partial<Row>) => setRows((list) => list.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  const split = () => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < MIN_PARTS || n > MAX_PARTS) return setError(`Payments: enter ${MIN_PARTS} to ${MAX_PARTS}.`);
    if (!isDate(first)) return setError('First payment: pick a date.');
    setError('');
    setRows(toRows(evenParts(amountCents, n, first, gap)));
  };

  const save = () => {
    if (occ.amountUnknown || amountCents === 0) return setError('Enter the amount for this due date first.');
    if (tab === 'plan') {
      const problem = rows.length ? planProblem(parts, amountCents) : 'Tap “Split evenly” to make the payments, then adjust them.';
      if (problem) return setError(problem);
      ctx.update((d) => setPaymentPlan(countAsOwed(d, obligationId, dueDate, include), obligationId, dueDate, parts, note, today));
      ctx.toast('Payment plan saved');
    } else {
      if (!isDate(day)) return setError('Pick a date.');
      if (tab === 'put-off' && day <= dueDate) return setError(`Putting it off means a day after ${fmtDay(dueDate)}. Use “Different day” to pay earlier.`);
      if (day === dueDate) return setError('That is the due date already. Pick another day, or use “Back to the due date”.');
      ctx.update((d) => setPayDate(countAsOwed(d, obligationId, dueDate, include), obligationId, dueDate, tab, day, note));
      ctx.toast(tab === 'put-off' ? `Put off to ${fmtDay(day)}` : `Paying ${fmtDay(day)}`);
    }
    ctx.close();
  };

  return (
    <div data-testid="plan-sheet">
      <p className="note">
        {occ.name}: {occ.amountUnknown ? 'amount not entered' : fmt(amountCents)}, due {fmtWeekday(dueDate)}.
      </p>
      <div className="seg" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { setTab(t.key); setError(''); }}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="note">{INTRO[tab]}</p>

      {tab !== 'plan' && (
        <>
          <label className="field">
            <span>{tab === 'put-off' ? 'Put off until' : 'I will pay on'}</span>
            <input type="date" name="payDate" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <div className="chips" style={{ marginBottom: 10 }}>
            {nextPayday && nextPayday !== dueDate && (
              <button type="button" className="btn" onClick={() => setDay(nextPayday)}>Next payday ({fmtDay(nextPayday)})</button>
            )}
            {tab === 'put-off' && (
              <>
                <button type="button" className="btn" onClick={() => setDay(addDays(dueDate, 7))}>One week</button>
                <button type="button" className="btn" onClick={() => setDay(addDays(dueDate, 14))}>Two weeks</button>
              </>
            )}
          </div>
        </>
      )}

      {tab === 'plan' && (
        <>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
            <label className="field grow">
              <span>Payments</span>
              <input name="count" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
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
          <button type="button" className="btn block" style={{ marginBottom: 12 }} onClick={split}>
            {rows.length ? 'Split evenly again' : 'Split evenly'}
          </button>
          {rows.map((r, i) => (
            <div key={i} className="row" style={{ gap: 8, alignItems: 'flex-end' }} data-part={i + 1}>
              <label className="field grow">
                <span>Payment {i + 1}</span>
                <input type="date" value={r.date} onChange={(e) => setRow(i, { date: e.target.value })} />
              </label>
              <label className="field" style={{ width: 110 }}>
                <span>Amount</span>
                <input inputMode="decimal" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} />
              </label>
              <button
                type="button" className="check" aria-pressed={r.paid} style={{ marginBottom: 12 }}
                aria-label={`Payment ${i + 1}: ${r.paid ? 'mark not paid' : 'mark paid'}`}
                onClick={() => setRow(i, { paid: !r.paid })}
              >
                <span>✓</span>
              </button>
            </div>
          ))}
          {rows.length > 0 && (
            <p className="caption" data-testid="plan-total" style={{ marginBottom: 10 }}>
              Adds up to {fmt(total)} of {fmt(amountCents)}. Tick a payment when it is paid.
            </p>
          )}
        </>
      )}

      <label className="field">
        <span>Note (optional)</span>
        <input name="planNote" value={note} placeholder="Why, or who you spoke to" autoComplete="off" onChange={(e) => setNote(e.target.value)} />
      </label>
      {late && lastDay && isDate(lastDay) && lastDay > late.date && (
        <p className="note" data-testid="plan-late">
          This bill has a late fee of {fmt(late.feeCents)} after {fmtDay(late.date)}. The forecast does not add it for you.
        </p>
      )}
      {occ.status === 'open' && (
        <p className="note" data-testid="plan-open">This is an open item. Saving a plan counts it as still owed.</p>
      )}
      {!occ.included && (
        <button type="button" role="switch" className="switch" aria-checked={include} onClick={() => setInclude(!include)} data-testid="plan-include">
          This bill is not in the forecast. Put it in when I save.
          <i />
        </button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" className="btn primary block" onClick={save}>Save</button>
      {occ.plan && (
        <div className="btns" style={{ marginTop: 10 }}>
          <button
            type="button" className="btn"
            onClick={() => { ctx.update((d) => clearPlan(d, obligationId, dueDate)); ctx.toast('Back to the due date'); ctx.close(); }}
          >
            Back to the due date
          </button>
        </div>
      )}
    </div>
  );
}

export const openPlan = (ctx: Ctx, occ: Occurrence) =>
  ctx.openSheet('Change when I pay', () => <PlanSheet obligationId={occ.obligationId} dueDate={occ.dueDate} />);
