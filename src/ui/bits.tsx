import { useRef, type ReactNode } from 'react';
import { setOccurrenceStatus, setPartPaid } from '../lib/actions';
import { fmtDay, fmtWeekday } from '../lib/dates';
import { GOAL_RULE, goalPlan, goalStatus, sortedGoals, type GoalState } from '../lib/goals';
import { fmt } from '../lib/money';
import { flagsFor, type Occurrence } from '../lib/schedule';
import type { AmountStatus } from '../lib/types';
import { useApp } from './ctx';
import { partLabel, planLine, type SplitPart } from '../lib/plan';
import { occurrenceSpec } from './forms';
import { openTargetMatch } from './MatchSheets';
import { TabRow } from './TabSheet';

export const Estimate = () => <span className="badge badge-estimate">estimate</span>;
export const Confirm = () => <span className="badge badge-confirm">confirm</span>;
export const StatusBadge = ({ status }: { status: AmountStatus }) =>
  status === 'estimate' ? <Estimate /> : status === 'confirm' ? <Confirm /> : null;

export function SeedCaption({ children }: { children?: ReactNode }) {
  const { data } = useApp();
  return (
    <p className="caption" data-testid="seed-caption">
      {children}
      {children ? ' ' : ''}
      Figures {data.snapshot.label}.
    </p>
  );
}

/** Runs after a press held for about half a second. */
function useLongPress(run: () => void) {
  const timer = useRef<number | undefined>(undefined);
  const stop = () => window.clearTimeout(timer.current);
  return {
    onPointerDown: () => { stop(); timer.current = window.setTimeout(run, 550); },
    onPointerUp: stop, onPointerLeave: stop, onPointerMove: stop, onPointerCancel: stop,
    onContextMenu: (e: { preventDefault: () => void }) => { e.preventDefault(); stop(); run(); },
  };
}

const STATUS_TEXT: Record<string, string> = {
  paid: 'paid', 'paid-elsewhere': 'paid elsewhere', skipped: 'skipped', open: 'open item',
};

/** With part set, the badges are for one payment of a split: its own paid or overdue state, and no plan line. */
export function OccurrenceBadges({ occ, part }: { occ: Occurrence; part?: { done: boolean; overdue: boolean; lead: boolean } }) {
  const { today } = useApp();
  if (part) {
    const f = part.lead ? flagsFor(occ, today) : undefined;
    return (
      <div className="badges">
        {part.done && <span className="badge badge-paid">paid</span>}
        {part.overdue && <span className="badge badge-overdue">overdue</span>}
        {f?.feeAccepted && <span className="badge badge-estimate" data-fee-accepted>fee accepted, in the amount</span>}
        {f?.lateFeeLikely && <span className="badge badge-overdue">late fee likely +{fmt(f.lateFeeLikely.feeCents)}</span>}
        {f?.lateFeeComing && (
          <span className="badge badge-late">late fee after {fmtDay(f.lateFeeComing.date)} (+{fmt(f.lateFeeComing.feeCents)})</span>
        )}
        {f?.confirm && <Confirm />}
        {f?.estimate && <Estimate />}
      </div>
    );
  }
  const f = flagsFor(occ, today);
  const planned = occ.status === 'unpaid' ? planLine(occ) : '';
  const any = occ.extra || !!planned || f.overdue || f.feeAccepted || f.lateFeeComing || f.lateFeeLikely || f.confirm || f.estimate || occ.status !== 'unpaid' || occ.matchedRowIds.length > 0;
  if (!any) return null;
  return (
    <div className="badges">
      {occ.extra && <span className="badge badge-estimate" data-extra>copy</span>}
      {occ.status !== 'unpaid' && <span className="badge badge-paid">{STATUS_TEXT[occ.status]}</span>}
      {occ.partlyPaidCents !== undefined && (
        <span className="badge badge-late">partly paid {fmt(occ.partlyPaidCents)} of {fmt(occ.amountCents)}</span>
      )}
      {occ.matchedRowIds.length > 0 && <span className="badge badge-paid">matched to {occ.matchedRowIds.length === 1 ? 'an imported row' : `${occ.matchedRowIds.length} imported rows`}</span>}
      {planned && <span className="badge badge-late" data-plan={occ.plan?.kind}>{planned}</span>}
      {f.overdue && <span className="badge badge-overdue">overdue</span>}
      {f.feeAccepted && <span className="badge badge-estimate" data-fee-accepted>fee accepted, in the amount</span>}
      {f.lateFeeLikely && (
        <span className="badge badge-overdue">late fee likely +{fmt(f.lateFeeLikely.feeCents)}</span>
      )}
      {f.lateFeeComing && (
        <span className="badge badge-late">
          late fee after {fmtDay(f.lateFeeComing.date)} (+{fmt(f.lateFeeComing.feeCents)})
        </span>
      )}
      {f.confirm && <Confirm />}
      {f.estimate && <Estimate />}
    </div>
  );
}

export const amountText = (occ: Occurrence): string =>
  occ.amountUnknown ? 'enter amount' : fmt(occ.status === 'paid' ? (occ.paidCents ?? occ.amountCents) : occ.amountCents);

/** One due date on a list. A week of a running tab has its own row: charges are logged against it. */
export function BillRow({ occ, showNote = false }: { occ: Occurrence; showNote?: boolean }) {
  return occ.tab ? <TabRow occ={occ} /> : <PlainBillRow occ={occ} showNote={showNote} />;
}

/** One due date: tap the circle to mark paid, hold or use the menu for the rest. */
function PlainBillRow({ occ, showNote = false }: { occ: Occurrence; showNote?: boolean }) {
  const ctx = useApp();
  const menu = () => ctx.openForm(occurrenceSpec(ctx, occ));
  const press = useLongPress(menu);
  const done = occ.status !== 'unpaid' && occ.status !== 'open';
  const matched = occ.matchedRowIds.length > 0;
  const toggle = () =>
    // a bill paid by matched rows is changed by unmatching, never by a blind toggle
    matched
      ? openTargetMatch(ctx, { type: 'bill', obligationId: occ.obligationId, dueDate: occ.dueDate })
      : ctx.update((d) =>
      occ.status === 'unpaid'
        ? setOccurrenceStatus(d, occ.obligationId, occ.dueDate, 'paid', { cents: occ.amountCents, date: ctx.today })
        : setOccurrenceStatus(d, occ.obligationId, occ.dueDate, 'unpaid'),
    );
  return (
    <li className="row" data-bill={occ.name} data-due={occ.dueDate} data-status={occ.status} data-partly={occ.partlyPaidCents ?? ''}>
      <button
        type="button" className="check" aria-pressed={done} onClick={toggle}
        aria-label={`${occ.name}, due ${fmtDay(occ.dueDate)}: ${done ? 'mark unpaid' : 'mark paid'}`}
      >
        <span>✓</span>
      </button>
      <div className={`grow${occ.included ? '' : ' dim'}`} {...press} style={{ touchAction: 'pan-y', userSelect: 'none', WebkitUserSelect: 'none' }}>
        <div className="item-name">{occ.name}</div>
        <div className="sub">
          {occ.plan && occ.status === 'unpaid' ? `due ${fmtWeekday(occ.dueDate)}` : fmtWeekday(occ.dueDate)}
          {occ.status === 'paid' && occ.paidDate ? ` · paid ${fmtDay(occ.paidDate)}` : ''}
          {occ.included ? '' : ' · not in forecast'}
        </div>
        <OccurrenceBadges occ={occ} />
        {showNote && occ.confirmNote && <div className="sub">{occ.confirmNote}</div>}
        {showNote && occ.plan?.note && occ.status === 'unpaid' && <div className="sub">{occ.plan.note}</div>}
      </div>
      <div className="amount">{amountText(occ)}</div>
      <button type="button" className="more" aria-label={`More for ${occ.name}, due ${fmtDay(occ.dueDate)}`} onClick={menu}>
        ⋯
      </button>
    </li>
  );
}

/** One payment of a split bill: tap the circle to mark that payment paid, or to take it back. */
export function PartRow({ occ, part, lead }: { occ: Occurrence; part: SplitPart; lead: boolean }) {
  const ctx = useApp();
  const menu = () => ctx.openForm(occurrenceSpec(ctx, occ));
  const press = useLongPress(menu);
  const toggle = () =>
    // a payment covered by matched rows is changed by unmatching, never by a blind toggle
    part.done && !part.ticked
      ? openTargetMatch(ctx, { type: 'bill', obligationId: occ.obligationId, dueDate: occ.dueDate })
      : ctx.update((d) => setPartPaid(d, occ.obligationId, occ.dueDate, part.index - 1, !part.ticked, ctx.today));
  const which = `${occ.name}, payment ${part.index} of ${part.of}, due ${fmtDay(occ.dueDate)}`;
  return (
    <li
      className="row" data-bill={occ.name} data-due={occ.dueDate} data-pay-part={part.index} data-of={part.of} data-date={part.date}
      data-status={part.done ? 'paid' : 'unpaid'} data-cents={part.done ? part.amountCents : part.owedCents}
    >
      <button type="button" className="check" aria-pressed={part.done} onClick={toggle} aria-label={`${which}: ${part.done ? 'mark unpaid' : 'mark paid'}`}>
        <span>✓</span>
      </button>
      <div className={`grow${occ.included ? '' : ' dim'}`} {...press} style={{ touchAction: 'pan-y', userSelect: 'none', WebkitUserSelect: 'none' }}>
        <div className="item-name">{occ.name}</div>
        <div className="sub" data-testid="part-label">
          {partLabel(part)}
          {occ.included ? '' : ' · not in forecast'}
        </div>
        <OccurrenceBadges occ={occ} part={{ done: part.done, overdue: !part.done && part.date < ctx.today, lead }} />
        {lead && occ.confirmNote && <div className="sub">{occ.confirmNote}</div>}
        {lead && occ.plan?.note && <div className="sub">{occ.plan.note}</div>}
      </div>
      <div className="amount">{fmt(part.done ? part.amountCents : part.owedCents)}</div>
      <button type="button" className="more" aria-label={`More for ${which}`} onClick={menu}>
        ⋯
      </button>
    </li>
  );
}

const STATE_TEXT: Record<GoalState, string> = { done: 'done', behind: 'behind', 'on-track': 'on track' };
export const GoalBadge = ({ state }: { state: GoalState }) => (
  <span className={`badge ${state === 'behind' ? 'badge-overdue' : 'badge-paid'}`} data-goal-state={state}>{STATE_TEXT[state]}</span>
);
export const GoalRule = () => <p className="caption" data-testid="goal-rule">{GOAL_RULE}</p>;

/** Goal progress bars, always in the fixed goal order. */
export function GoalBars() {
  const { data, today } = useApp();
  return (
    <>
    <ul className="list" data-testid="goal-bars">
      {sortedGoals(data).map((g) => {
        const plan = goalPlan(g, data, today);
        const percent = Math.round(plan.progress * 100);
        const status = goalStatus(g, data, today);
        return (
          <li key={g.id} data-goal={g.tag} data-percent={percent}>
            <div className="row between">
              <span className="item-name">
                {g.tag}. {g.name} <GoalBadge state={status.state} /> <StatusBadge status={g.amountStatus} />
              </span>
              <span className="amount">{percent}%</span>
            </div>
            <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={`${g.name} progress`}>
              <i style={{ width: `${percent}%` }} />
            </div>
            <div className="sub">
              {fmt(g.savedCents)} of {fmt(g.targetCents)} by {fmtDay(g.targetDate)}
            </div>
            <div className="sub" data-testid="goal-reason">{status.reason}</div>
          </li>
        );
      })}
    </ul>
    <GoalRule />
    </>
  );
}
