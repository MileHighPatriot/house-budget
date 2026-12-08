import { fmtDay, fmtWeekday } from '../lib/dates';
import { fmt, fmtSigned } from '../lib/money';
import { paydayGroups } from '../lib/paydayGroups';
import { Estimate } from './bits';
import { useApp } from './ctx';

/** The bills under the paycheck that pays them. */
export function PaydayView() {
  const { data, today } = useApp();
  const groups = paydayGroups(data, today);
  const account = data.accounts[0];
  return (
    <div data-testid="payday-view">
      {groups.map((g) => (
        <section key={g.key} data-group={g.key} data-in={g.inCents} data-bills={g.billsCents} data-left={g.leftCents} data-end={g.endBalanceCents}>
          <div className="week row between">
            <span>{g.landDate ? fmtWeekday(g.landDate) : 'Before the next check'}</span>
            <span className="num">{g.landDate ? fmt(g.inCents) : ''}</span>
          </div>
          <div className="card tight">
            <ul className="list">
              {g.landDate ? (
                g.checks.map((c, i) => (
                  <li key={i} className="row between" data-check={c.owner}>
                    <div className="grow">
                      <div className="item-name">{c.owner}</div>
                      <div className="sub">{c.label}{c.status === 'landed' ? ' · landed' : ''}</div>
                    </div>
                    <div className="right">
                      <div className="amount pos">{fmtSigned(c.cents)}</div>
                      {c.estimate && <Estimate />}
                    </div>
                  </li>
                ))
              ) : (
                <li className="row between">
                  <div className="grow"><div className="item-name">{account.nickname} balance</div></div>
                  <div className="amount">{fmt(g.inCents)}</div>
                </li>
              )}
              {g.bills.map((b, i) => (
                <li key={`${b.obligationId}${b.dueDate}${i}`} className="row between" data-pay-bill={b.name} data-date={b.date}>
                  <div className="grow">
                    <div className="item-name">{b.name}</div>
                    <div className="sub">
                      {fmtDay(b.date)}
                      {b.date !== b.dueDate ? ` · due ${fmtDay(b.dueDate)}` : ''}
                      {b.part ? ` · payment ${b.part}` : ''}
                    </div>
                  </div>
                  <div className="amount">{fmt(b.cents)}</div>
                </li>
              ))}
              {g.bills.length === 0 && <li className="sub">No bills here.</li>}
              <li className="row between"><span className="sub">Bills</span><span className="num">{fmt(g.billsCents)}</span></li>
              <li className="row between">
                <span className="strong">Left after bills</span>
                <span className={`amount ${g.leftCents < 0 ? 'neg' : 'pos'}`}>{fmtSigned(g.leftCents)}</span>
              </li>
              <li className="row between">
                <span className="sub">Balance on {fmtDay(g.endDate)}</span>
                <span className={`num${g.endBalanceCents < 0 ? ' neg' : ''}`}>{fmt(g.endBalanceCents)}</span>
              </li>
            </ul>
          </div>
        </section>
      ))}
      <p className="caption">
        Each bill sits under the last check that lands on or before the day it is paid. Left after bills is that check less its own bills. The balance line is the forecast on the last day before the next check.
      </p>
    </div>
  );
}
