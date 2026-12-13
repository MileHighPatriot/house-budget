import { useSyncExternalStore } from 'react';
import { bankCheckedAt, watchBankChecked } from '../lib/bank';
import { fmtDay, fmtWeekday, isDate } from '../lib/dates';
import { fmt, toInput } from '../lib/money';
import { occurrences, type Occurrence } from '../lib/schedule';
import { addCharge, editCharge, removeCharge } from '../lib/tabCharges';
import { carriedLine, freshLine, tabLine, tabsNow, tabsOver, tabWeek, tipsAdded, tipsLine, type TabCharge, type TabWeek } from '../lib/tabs';
import { releaseTips, tipsLeft, undoRelease } from '../lib/tips';
import type { ISODate, Obligation } from '../lib/types';
import { useApp, type Ctx } from './ctx';
import { money, str, type FormSpec } from './Form';
import { billSpec, occurrenceSpec } from './forms';
import { PendingTag } from './PendingTag';

export const CASH_NOTE = 'Cash purchases are not logged for you. Add those here.';

/** Add a charge to a tab, or change one typed in earlier. */
export function chargeSpec(ctx: Ctx, ob: Obligation, week: TabWeek, charge?: TabCharge): FormSpec {
  // an ended week takes late entries on its own days
  const day = charge?.date ?? (ctx.today > week.end ? week.end : ctx.today < week.start ? week.start : ctx.today);
  return {
    title: charge ? `Edit ${ob.name} charge` : `Add a ${ob.name} charge`,
    note: `${tabLine(week)}. Week of ${fmtDay(week.start)} to ${fmtDay(week.end)}.`,
    fields: [
      { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'date', label: 'Day', type: 'date' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { amount: charge ? toInput(charge.cents) : '', date: day, note: charge && charge.note !== ob.name ? charge.note : '' },
    submitLabel: charge ? 'Save' : 'Add charge',
    onSubmit: (v) => {
      const date = str(v.date);
      if (!isDate(date)) return 'Day: pick a date.';
      const input = { date, cents: Math.abs(money(v.amount)), note: str(v.note) };
      const next = charge ? editCharge(ctx.data, charge.id, input, ctx.today) : addCharge(ctx.data, ob.id, input, ctx.today);
      if (typeof next === 'string') return next;
      ctx.update((d) => {
        const again = charge ? editCharge(d, charge.id, input, ctx.today) : addCharge(d, ob.id, input, ctx.today);
        return typeof again === 'string' ? d : again;
      });
      ctx.toast(charge ? 'Charge saved' : `${fmt(input.cents)} logged on ${ob.name}`);
    },
    actions: charge
      ? [{ label: 'Delete', danger: true, run: () => { ctx.update((d) => removeCharge(d, charge.id)); ctx.toast('Charge deleted'); } }]
      : [],
  };
}

/** "Use tips elsewhere": take unspent tip money back out of a tab. Never more than the unspent tips. */
export function releaseSpec(ctx: Ctx, ob: Obligation, suggestCents?: number): FormSpec {
  const left = tipsLeft(ctx.data, ob.id, ctx.today);
  return {
    title: 'Use tips elsewhere',
    note: `${fmt(left)} of tips in ${ob.name} is not spent. What you release goes back to safe to spend. The week's own allowance is not touched. You can undo it.`,
    fields: [
      { key: 'amount', label: 'Amount to release', type: 'money' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { amount: toInput(Math.min(left, suggestCents ?? left)), note: '' },
    submitLabel: 'Release',
    onSubmit: (v) => {
      const cents = money(v.amount);
      if (cents <= 0) return 'Amount: enter more than zero.';
      if (cents > left) return `Amount: only ${fmt(left)} of tips is unspent.`;
      const next = releaseTips(ctx.data, ob.id, { cents, note: str(v.note) }, ctx.today);
      if (typeof next === 'string') return next;
      ctx.update((d) => {
        const again = releaseTips(d, ob.id, { cents, note: str(v.note) }, ctx.today);
        return typeof again === 'string' ? d : again;
      });
      ctx.toast(`${fmt(cents)} of tips released from ${ob.name}`);
    },
  };
}

/** The tips in a tab week: what is left of the base and of the tips, what was released (with undo), and what is still expected. */
export function TabTips({ ob, week }: { ob: Obligation; week: TabWeek }) {
  const ctx = useApp();
  const line = tipsLine(week);
  if (!line && week.releases.length === 0) return null;
  return (
    <div
      data-testid="tab-tips" data-base-left={week.baseLeftCents} data-tips-left={week.tipsLeftCents} data-tips-landed={week.tipsLandedCents}
      data-tips-released={week.tipsReleasedCents} data-tips-expected={week.tipsExpectedCents}
    >
      {line && <div className="sub" data-testid="tab-tips-line">{line}</div>}
      {week.tipsExpectedCents > 0 && (
        <div className="sub dim" data-testid="tab-tips-expected">{fmt(week.tipsExpectedCents)} of tips expected. Not counted until it arrives.</div>
      )}
      {week.releases.map((r) => (
        <div key={r.id} className="row between" data-release={r.id} data-cents={r.cents}>
          <span className="sub grow">Released {fmt(r.cents)} on {fmtDay(r.date)}{r.note ? ` · ${r.note}` : ''}</span>
          <button
            type="button" className="btn ghost" aria-label={`Undo the ${fmt(r.cents)} release on ${fmtDay(r.date)}`}
            onClick={() => { ctx.update((d) => undoRelease(d, r.id)); ctx.toast('Release undone. The tips are back in the tab.'); }}
          >
            Undo
          </button>
        </div>
      ))}
      {!week.ended && week.tipsLeftCents > 0 && (
        <button type="button" className="btn" data-testid="release-tips" onClick={() => ctx.openForm(releaseSpec(ctx, ob))}>Use tips elsewhere</button>
      )}
    </div>
  );
}

/** One week of a running tab: what is spent and left, every charge, and adding one. */
function TabSheet({ obligationId, weekStart }: { obligationId: string; weekStart: ISODate }) {
  const ctx = useApp();
  const { data, today } = ctx;
  const ob = data.obligations.find((o) => o.id === obligationId);
  const week = tabWeek(data, obligationId, weekStart, today);
  if (!ob || !week) return <p className="note">This week is no longer a spending tab.</p>;
  const carried = carriedLine(week);
  const occ = occurrences(data, weekStart, weekStart, today).find((o) => o.obligationId === obligationId);
  const words = (ob.matchWords ?? []).filter((w) => w.trim() !== '');
  return (
    <div data-testid="tab-sheet" data-spent={week.spentCents} data-left={week.leftCents} data-over={week.overCents} data-allowance={week.allowanceCents}>
      <p className="note">
        <strong>{ob.name}</strong>, {fmtDay(week.start)} to {fmtDay(week.end)}
        <br />
        <span className={week.overCents > 0 ? 'neg strong' : 'strong'} data-testid="tab-line">{tabLine(week)}</span>
        {carried && <><br /><span data-testid="tab-carried">{carried}</span></>}
        {tipsAdded(week) && <><br /><span data-testid="tab-tips-added">{tipsAdded(week)}</span></>}
      </p>
      <TabTips ob={ob} week={week} />
      <button type="button" className="btn primary block" data-testid="add-charge" onClick={() => ctx.openForm(chargeSpec(ctx, ob, week))}>
        Add a charge
      </button>
      <ul className="list" data-testid="tab-charges" style={{ marginTop: 10 }}>
        {week.charges.map((c) => (
          <li key={c.id} className="row between" data-charge={c.id} data-cents={c.cents} data-bank={c.fromBank ? 'yes' : 'no'}>
            <div className="grow">
              <div className="item-name">{fmtWeekday(c.date)}</div>
              <div className="sub">{c.note && c.note !== ob.name ? c.note : c.fromBank ? 'Card purchase' : 'Typed in'}</div>
              {c.fromBank && <div className="badges"><span className="badge badge-paid">from bank</span></div>}
            </div>
            <span className="amount">{fmt(c.cents)}<PendingTag pending={c.pending} /></span>
            {c.fromBank ? (
              <button
                type="button" className="btn ghost" aria-label={`Undo ${fmt(c.cents)} on ${fmtDay(c.date)}`}
                onClick={() => { ctx.update((d) => removeCharge(d, c.id)); ctx.toast('Taken off the tab. The bank row is still in your entries.'); }}
              >
                Undo
              </button>
            ) : (
              <button type="button" className="btn ghost" aria-label={`Edit ${fmt(c.cents)} on ${fmtDay(c.date)}`} onClick={() => ctx.openForm(chargeSpec(ctx, ob, week, c))}>
                Edit
              </button>
            )}
          </li>
        ))}
        {week.charges.length === 0 && <li className="sub">No charges logged this week.</li>}
      </ul>
      <p className="caption" data-testid="tab-help">
        {words.length > 0
          ? `Card purchases with ${words.map((w) => `"${w}"`).join(' or ')} in the bank description are counted when the bank reports them, or when you import a bank file. `
          : 'To count card purchases, add match words on the bill. '}
        {CASH_NOTE}{' '}
        {ob.tabRollover
          ? 'What is left when the week ends is added to next week. Going over is taken off next week.'
          : 'What is left when the week ends stays in the account.'}
      </p>
      <div className="btns" style={{ marginTop: 10 }}>
        {occ && <button type="button" className="btn" onClick={() => ctx.openForm(occurrenceSpec(ctx, occ))}>Change this week</button>}
        <button type="button" className="btn" onClick={() => ctx.openForm(billSpec(ctx, ob))}>Edit the bill itself</button>
      </div>
    </div>
  );
}

export const openTab = (ctx: Ctx, obligationId: string, weekStart: ISODate) =>
  ctx.openSheet('Spending tab', () => <TabSheet obligationId={obligationId} weekStart={weekStart} />);

/** One week of a running tab on a list of bills: tap + to log a charge, the rest opens the week. */
export function TabRow({ occ }: { occ: Occurrence }) {
  const ctx = useApp();
  const week = occ.tab!;
  const open = () => openTab(ctx, occ.obligationId, occ.dueDate);
  const carried = carriedLine(week);
  const over = week.overCents > 0;
  return (
    <li
      className="row" data-bill={occ.name} data-due={occ.dueDate} data-status={occ.status} data-tab={week.ended ? 'ended' : 'open'}
      data-spent={week.spentCents} data-left={week.leftCents} data-over={week.overCents} data-allowance={week.allowanceCents}
    >
      <button
        type="button" className="check" aria-label={`${occ.name}, week of ${fmtDay(week.start)}: add a charge`}
        onClick={() => ctx.openForm(chargeSpec(ctx, occ.obligation, week))}
      >
        <span>+</span>
      </button>
      <div className={`grow${occ.included ? '' : ' dim'}`} onClick={open} style={{ cursor: 'pointer' }}>
        <div className="item-name">{occ.name}</div>
        <div className="sub">
          {fmtDay(week.start)} to {fmtDay(week.end)}{occ.included ? '' : ' · not in forecast'}
        </div>
        <div className={`sub${over ? ' neg strong' : ''}`} data-testid="tab-row-line">{tabLine(week)}</div>
        {carried && <div className="sub">{carried}</div>}
      </div>
      <div className={`amount${over ? ' neg' : ''}`}>{over ? `${fmt(week.overCents)} over` : fmt(week.ended ? week.spentCents : week.leftCents)}</div>
      <button type="button" className="more" aria-label={`More for ${occ.name}, week of ${fmtDay(week.start)}`} onClick={open}>
        ⋯
      </button>
    </li>
  );
}

/** One line on Home for each tab that is over this week. It goes when the week ends. */
export function TabAlerts() {
  const ctx = useApp();
  const over = tabsOver(ctx.data, ctx.today);
  if (over.length === 0) return null;
  return (
    <section className="card tight alert" data-testid="tab-alerts" data-count={over.length}>
      {over.map((t) => (
        <div key={t.obligationId} className="row between" data-tab-over={t.name} data-cents={t.overCents}>
          <div className="grow strong">{t.name} is {fmt(t.overCents)} over this week</div>
          <button type="button" className="btn ghost" onClick={() => openTab(ctx, t.obligationId, t.weekStart)}>See it</button>
        </div>
      ))}
    </section>
  );
}

/** One card per spending tab, for the week holding today: the allowance, what is spent and left, and each charge. */
export function TabCards() {
  const ctx = useApp();
  const tabs = tabsNow(ctx.data, ctx.today);
  const checkedAt = useSyncExternalStore(watchBankChecked, bankCheckedAt);
  const fresh = freshLine(ctx.data, ctx.today, checkedAt);
  return (
    <>
      {tabs.map(({ obligation: ob, week }) => {
        const over = week.overCents > 0;
        const percent = week.allowanceCents > 0 ? Math.min(100, Math.round((week.spentCents / week.allowanceCents) * 100)) : week.spentCents > 0 ? 100 : 0;
        const carried = carriedLine(week);
        return (
          <section
            key={ob.id} className="card tight" data-testid="tab-card" data-tab-card={ob.name} data-allowance={week.allowanceCents}
            data-spent={week.spentCents} data-left={week.leftCents} data-over={week.overCents} data-carried={week.carriedInCents}
            data-base-left={week.baseLeftCents} data-tips-left={week.tipsLeftCents}
          >
            <div className="row between">
              <div className="grow">
                <div className="label">{ob.name} · {fmtDay(week.start)} to {fmtDay(week.end)}</div>
                <div className={`mid${over ? ' neg' : ''}`} data-testid="tab-card-line">{tabLine(week)}</div>
              </div>
              <button type="button" className="btn" aria-label={`Add a ${ob.name} charge`} onClick={() => ctx.openForm(chargeSpec(ctx, ob, week))}>Add</button>
            </div>
            <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={`${ob.name} spent this week`}>
              <i style={{ width: `${percent}%`, ...(over ? { background: 'var(--red-text)' } : {}) }} />
            </div>
            <div className="sub">
              {carried || `Allowance ${fmt(week.baseAllowanceCents)}`}
              {tipsAdded(week) ? ` ${tipsAdded(week)}` : ''}
              {ob.tabRollover ? ' · leftover rolls over' : ' · leftover goes back'}
            </div>
            <TabTips ob={ob} week={week} />
            {fresh && (ob.matchWords ?? []).some((w) => w.trim() !== '') && <div className="sub" data-testid="tab-fresh">{fresh}</div>}
            {week.charges.length > 0 && (
              <ul className="list" data-testid="tab-card-charges">
                {week.charges.map((c) => (
                  <li key={c.id} className="row between" data-charge={c.id}>
                    <span className="sub grow">
                      {fmtDay(c.date)} · {c.note && c.note !== ob.name ? c.note : c.fromBank ? c.description || 'card purchase' : 'typed in'}{c.fromBank ? ' · from bank' : ''}{c.pending ? ' · pending' : ''}
                    </span>
                    <span className="num">{fmt(c.cents)}</span>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="btn ghost" onClick={() => openTab(ctx, ob.id, week.start)}>Open this week</button>
          </section>
        );
      })}
    </>
  );
}
