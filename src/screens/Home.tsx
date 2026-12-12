import { useSyncExternalStore } from 'react';
import { removeOccurrence } from '../lib/actions';
import { dismissedStore } from '../lib/dismissedStore';
import { addDays, fmtAsOf, fmtDay, fmtFull, fmtWeekday } from '../lib/dates';
import { firstShortfall, forecast, horizonEnd } from '../lib/forecast';
import { fmt, fmtSigned } from '../lib/money';
import { occurrences, showDate } from '../lib/schedule';
import { Skyline } from '../ui/Skyline';
import { averageIncomeByOwner, averageSpending, averageWindow, spendTotal } from '../lib/spending';
import { BillRow, Estimate, GoalBars } from '../ui/bits';
import { useApp } from '../ui/ctx';
import { safeToSpend } from '../lib/safeToSpend';
import { HERO_LABEL } from '../ui/Hero';
import { splitDismissed, warnings, type Warning } from '../lib/warnings';
import { PayoffLine } from '../ui/PayoffCard';
import { LateLine } from '../ui/LateCard';
import { TabAlerts, TabCards } from '../ui/TabSheet';
import { NeedsMatching } from '../ui/MatchSheets';
import { ChargesSynced } from '../ui/ChargesSynced';
import { LastSynced } from '../ui/SyncCards';
import { balanceSpec, confirmSpec, nextPaydays } from '../ui/forms';
import { MissionBoard, useMission } from '../mission/Mission';

export function ShortfallCard() {
  const { data, today } = useApp();
  const days = forecast(data, today);
  const short = firstShortfall(days, data.settings.cushionCents);
  const account = data.accounts[0];
  const basis = (
    <p className="caption">
      From the {account.nickname} balance as of {fmtAsOf(account.balanceAsOf)}.{' '}
      {data.settings.includeEveryday ? (
        <>
          Includes everyday spending of {fmt(data.settings.everydayDailyCents)} a day{' '}
          {data.settings.everydayStatus === 'estimate' && <Estimate />}
        </>
      ) : (
        'Everyday spending is not included.'
      )}
    </p>
  );
  if (!short) {
    return (
      <section className="card tight ok" data-testid="shortfall-card">
        <div className="label">No shortfall in the forecast</div>
        <div className="mid">Covered through {fmtFull(days[days.length - 1].date)}</div>
        {basis}
      </section>
    );
  }
  const causes = short.causes.map((c) => `${c.label} (${fmt(c.cents)})`).join(', ');
  return (
    <section className="card tight alert" data-testid="shortfall-card" data-date={short.date} data-gap={short.gapCents}>
      <div className="label">First shortfall: {fmtWeekday(short.date)}</div>
      <div className="mid">Short by {fmt(short.gapCents)}</div>
      <p className="sub" style={{ color: 'var(--text)' }}>
        {causes ? `Caused by ${causes}.` : 'Caused by everyday spending.'}{' '}
        <strong>{short.outlook[0].toUpperCase() + short.outlook.slice(1)}.</strong>
      </p>
      {basis}
    </section>
  );
}

/**
 * What stands behind the big number on the ridge: what can go out today without going short
 * before the next paycheck. The number itself is shown once, in the header.
 */
export function SafeCard() {
  const { data, today } = useApp();
  const safe = safeToSpend(data, today);
  const account = data.accounts[0];
  return (
    <section
      className={`card tight${safe.short ? ' alert' : ''}`} data-testid="safe-card"
      data-cents={safe.cents} data-limit={safe.horizonLow.date} data-window-low={safe.limitCents} data-window-date={safe.limitDate}
      data-to={safe.windowTo} data-short={safe.short ? safe.short.date : ''}
    >
      <div className="label">{HERO_LABEL}</div>
      {safe.short ? (
        <p className="sub" style={{ color: 'var(--text)' }}>
          Short by {fmt(safe.short.gapCents)} on {fmtWeekday(safe.short.date)}
          {safe.short.causes.length > 0 ? `: ${safe.short.causes.join(', ')}` : ''}.
        </p>
      ) : (
        <p className="sub" data-testid="safe-ahead">
          Lowest ahead: {fmtDay(safe.horizonLow.date)}
          {safe.cushionCents > 0 ? `, keeping ${fmt(safe.cushionCents)} back` : ''}
        </p>
      )}
      <p className="sub" data-testid="safe-window">
        {safe.payday ? 'Lowest before next payday' : 'Lowest in the forecast'}: {fmt(safe.limitCents)} ({fmtDay(safe.limitDate)})
      </p>
      <p className="caption" data-testid="safe-low">
        {safe.payday ? `Next payday is ${fmtWeekday(safe.payday.date)} (${safe.payday.label}). ` : 'No paycheck is expected. '}
        {safe.short ? '' : `Spending this today keeps every day through ${fmtFull(horizonEnd(data, today))} at or above ${safe.cushionCents > 0 ? 'your cushion' : 'zero'}.`}
        {safe.asOfAfterToday ? ` The balance is dated after today, so it starts ${fmtDay(safe.windowFrom)}.` : ''}{' '}
        From the {account.nickname} balance as of {fmtAsOf(account.balanceAsOf)}.
      </p>
    </section>
  );
}

const URGENCY: Record<Warning['severity'], number> = { high: 0, medium: 1, low: 2 };
/** The most urgent first. Warnings of the same weight keep the order they came in. */
export const byUrgency = (list: Warning[]): Warning[] =>
  list.map((w, i) => ({ w, i })).sort((a, b) => URGENCY[a.w.severity] - URGENCY[b.w.severity] || a.i - b.i).map((x) => x.w);

/** Things on the plan worth a second look, each on its own card. Each one can be dismissed; that is remembered on this device. */
export function WarningsCard() {
  const ctx = useApp();
  const { data, today } = ctx;
  const dismissed = useSyncExternalStore(dismissedStore.subscribe, dismissedStore.get, dismissedStore.get);
  const { showing, hidden } = splitDismissed(warnings(data, today), dismissed);
  if (showing.length === 0 && hidden.length === 0) return null;
  return (
    <section className="warn-group" data-testid="warnings-card" data-count={showing.length}>
      <h2>Worth a look{showing.length > 0 ? ` (${showing.length})` : ''}</h2>
      {showing.length === 0 && <p className="sub">Nothing new. Dismissed warnings stay hidden.</p>}
      {byUrgency(showing).map((w) => (
        <article key={w.id} className="card tight alert warn-item" data-warning={w.kind} data-id={w.id} data-severity={w.severity}>
          <div className="item-name">{w.title}</div>
          <div className="sub">{w.detail}</div>
          <div className="btns" style={{ marginTop: 4 }}>
            {w.removable && (
              <button
                type="button" className="btn"
                onClick={() => {
                  const { obligationId, dueDate } = w.removable!;
                  ctx.openForm(confirmSpec('Remove this copy?', `${w.detail} The bill and its regular due dates stay.`, 'Remove this copy', () => {
                    ctx.update((d) => removeOccurrence(d, obligationId, dueDate));
                    ctx.toast('Copy removed');
                  }));
                }}
              >
                Remove this copy
              </button>
            )}
            <button type="button" className="btn ghost" aria-label={`Dismiss: ${w.title}`} onClick={() => dismissedStore.dismiss(w.id)}>Dismiss</button>
          </div>
        </article>
      ))}
      {hidden.length > 0 && (
        <div className="btns">
          <button type="button" className="btn ghost" data-testid="show-dismissed" onClick={() => dismissedStore.restore(hidden.map((w) => w.id))}>
            Show dismissed ({hidden.length})
          </button>
        </div>
      )}
      <p className="caption">Warnings only: nothing changes unless you change it. Dismissing is remembered on this device.</p>
    </section>
  );
}

export function Home() {
  const ctx = useApp();
  const { data, today } = ctx;
  const account = data.accounts[0];
  const days = forecast(data, today);
  const low = days.reduce((a, b) => (b.balanceCents < a.balanceCents ? b : a));
  const end = days[days.length - 1];
  const bills = occurrences(data, addDays(today, -800), addDays(today, 60), today)
    .filter((o) => o.included && o.status === 'unpaid')
    .sort((a, b) => showDate(a).localeCompare(showDate(b)))
    .slice(0, 5);
  // the typical month is worked out from the budget itself, not from the starting snapshot
  const income = averageIncomeByOwner(data, today);
  const outgo = averageSpending(data, today);
  const typicalIn = income.reduce((s, o) => s + o.cents, 0);
  const typicalOut = spendTotal(outgo);
  const basis = averageWindow(today);
  const mission = useMission(data, today);
  const safe = safeToSpend(data, today);
  const short = firstShortfall(days, data.settings.cushionCents);
  const dueThisWeek = occurrences(data, today, addDays(today, 6), today).some((o) => o.included && o.status === 'unpaid');
  return (
    <div className="home">
      <section className="card" data-testid="skyline-card">
        <div className="card-head">
          <h2>Next {data.settings.horizonDays} days</h2>
          <button type="button" className="btn ghost" onClick={() => ctx.go('charts')}>Charts</button>
        </div>
        <Skyline days={days} cushionCents={data.settings.cushionCents} variant="compact" paydayLine />
        <p className="caption">
          Projected balance. Lowest {fmt(low.balanceCents)} on {fmtDay(low.date)}; {fmt(end.balanceCents)} on{' '}
          {fmtDay(end.date)}. Starts from {fmt(account.balanceCents)} as of {fmtAsOf(account.balanceAsOf)}.
        </p>
      </section>

      {/* every warning, the most urgent first. Nothing here is folded away. */}
      <div className="warn-stack" data-testid="warn-stack">
        {short && <ShortfallCard />}
        {safe.short && <SafeCard />}
        <LateLine />
        <TabAlerts />
        <WarningsCard />
        <p className="clear-skies" data-testid="clear-skies">Clear skies.{dueThisWeek ? '' : ' Nothing due this week.'}</p>
      </div>

      <div className="home-cards">
        <div className="home-col">
          {!safe.short && <SafeCard />}
          <section className="card tight" data-testid="balance-card">
            <div className="row between">
              <div className="grow">
                <div className="label">{account.nickname}</div>
                <div className={`big num${account.balanceCents < 0 ? ' neg' : ''}`} data-testid="balance">
                  {fmt(account.balanceCents)}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => ctx.openForm(balanceSpec(ctx))}>
                Update balance
              </button>
            </div>
            <div className="sub">as of {fmtAsOf(account.balanceAsOf)}</div>
            <ChargesSynced />
            <LastSynced />
          </section>
          {!short && <ShortfallCard />}
          <TabCards />
          <PayoffLine />
          <section className="card tight" data-testid="next-pay">
            <h2>Next paychecks</h2>
            <ul className="list">
              {nextPaydays(data, today).map((p) => (
                <li key={p.owner} className="row between" data-owner={p.owner}>
                  <div className="grow">
                    <div className="item-name">{p.owner}</div>
                    <div className="sub">
                      {p.landDate
                        ? `${fmtWeekday(p.landDate)}${p.datedDate !== p.landDate ? ` (dated ${fmtDay(p.datedDate!)})` : ''}${p.parts > 1 ? ' · check + tips' : ''}`
                        : 'None expected'}
                    </div>
                  </div>
                  {p.landDate && (
                    <div className="right">
                      <div className="amount">{fmt(p.cents)}</div>
                      {p.estimate && <Estimate />}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="home-col">
          <NeedsMatching />
          <section className="card">
            <div className="card-head">
              <h2>Next 5 bills</h2>
              <button type="button" className="btn ghost" onClick={() => ctx.go('due')}>All bills</button>
            </div>
            <ul className="list" data-testid="next-bills">
              {bills.map((o) => <BillRow key={o.obligationId + o.dueDate} occ={o} />)}
              {bills.length === 0 && <li className="sub">Nothing unpaid in the next 60 days.</li>}
            </ul>
          </section>
          <section className="card">
            <div className="card-head">
              <h2>Goals</h2>
              <button type="button" className="btn ghost" onClick={() => ctx.go('goals')}>Goals</button>
            </div>
            <GoalBars />
          </section>
        </div>

        <div className="home-col">
      <section className="card" data-testid="typical-card" data-in={typicalIn} data-out={typicalOut}>
        <h2>Typical month</h2>
        <ul className="list">
          {income.map((o) => (
            <li key={o.owner} className="row between"><span className="sub">In: {o.owner}</span><span className="num">{fmt(o.cents)}</span></li>
          ))}
          <li className="row between"><span>In</span><span className="amount">{fmt(typicalIn)}</span></li>
          {outgo.map((g) => (
            <li key={g.id} className="row between"><span className="sub">Out: {g.name}</span><span className="num">{fmt(g.cents)}</span></li>
          ))}
          <li className="row between"><span>Out</span><span className="amount">{fmt(typicalOut)}</span></li>
          <li className="row between">
            <span className="strong">Net</span>
            <span className={`amount ${typicalIn - typicalOut < 0 ? 'neg' : 'pos'}`}>{fmtSigned(typicalIn - typicalOut)}</span>
          </li>
        </ul>
        <p className="caption">
          From the budget as it is now: the pay expected over the next year, and every bill in the forecast at what it costs a month. It changes when a bill or a paycheck changes.{' '}
          <span data-testid="typical-window">Income based on {fmtFull(basis.from)} to {fmtFull(basis.to)}.</span>
        </p>
      </section>
        </div>
      </div>

      <MissionBoard model={mission} />
    </div>
  );
}
