// Six months ahead: the month lights, the day-by-day skyline, the safety
// heatmap and the what-if switch. Look only: every figure comes from the
// model, and nothing here changes the household's data.

import { useMemo, useState, type ReactNode } from 'react';
import { daysInMonth, diffDays, fmtDay, fmtWeekday, monthKey, monthStart, parts, weekday } from '../lib/dates';
import type { ForecastDay } from '../lib/forecast';
import { fmt, fmtSigned, fmtWhole } from '../lib/money';
import type { AppData, ISODate } from '../lib/types';
import { build, heatOf, refundWhatIf, withWhatIf, type Light, type Model } from './model';
import { Skyline } from '../ui/Skyline';
import './mission.css';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mon = (key: string): string => MON[Number(key.slice(5, 7)) - 1];
const away = (n: number): string => (n === 0 ? 'Today' : n === 1 ? '1 day' : `${n} days`);

export const useMission = (data: AppData, today: ISODate): Model => useMemo(() => build(data, today), [data, today]);

export function Led({ light, label }: { light: Light; label?: string }) {
  return <span className={`mc-led ${light}`} role="img" aria-label={label ?? light} />;
}

function Panel({ title, meta, children, testId }: { title: string; meta?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="card flush" data-testid={testId}>
      <div className="card-head">
        <h2>{title}</h2>
        {meta && <div className="mc-meta">{meta}</div>}
      </div>
      {children}
    </section>
  );
}

function Months({ model, month, onMonth }: { model: Model; month: string | null; onMonth: (key: string) => void }) {
  return (
    <section className="mc-months" aria-label="Month status" data-testid="month-lights">
      {model.months.map((m) => (
        <button type="button" key={m.key} className="mc-month" aria-pressed={month === m.key} onClick={() => onMonth(m.key)} data-month={m.key} data-light={m.light}>
          <span className="mc-month-top">
            <Led light={m.light} label={m.light === 'red' ? 'below the cushion' : m.light === 'amber' ? 'tight' : 'clear'} />
            <span className="mc-month-name">{mon(m.key)}</span>
            <span className="mc-month-year">{m.key.slice(2, 4)}</span>
          </span>
          <span className={`mc-month-net ${m.netCents < 0 ? 'neg' : 'pos'}`}>{fmtSigned(m.netCents)}</span>
          <span className="mc-month-sub">Low {m.low ? fmtWhole(m.low.cents) : 'n/a'}</span>
        </button>
      ))}
    </section>
  );
}

const HEAT_WORDS = ['Below the cushion', 'Very close', 'Close', 'Some room', 'Good room', 'Comfortable'];

function HeatMap({ model, month, sel, onPick }: { model: Model; month: string | null; sel: ISODate; onPick: (d: ISODate) => void }) {
  return (
    <Panel title="Safety heatmap" meta={<>Room above the cushion</>} testId="mission-heat">
      <div className="mc-heat">
        {model.months.map((m) => {
          const { y, m: mo } = parts(monthStart(m.key));
          const blanks = weekday(monthStart(m.key));
          return (
            <div key={m.key} className={`mc-heat-month ${month && month !== m.key ? 'off' : ''}`}>
              <div className="mc-heat-name"><Led light={m.light} /> {mon(m.key)}</div>
              <div className="mc-heat-grid">
                {Array.from({ length: blanks }, (_, i) => <span key={`b${i}`} />)}
                {Array.from({ length: daysInMonth(y, mo) }, (_, i) => {
                  const date = `${m.key}-${String(i + 1).padStart(2, '0')}`;
                  const day = model.byDate.get(date);
                  if (!day) return <span key={date} className="mc-cell past" />;
                  const heat = heatOf(day, model);
                  return (
                    <button
                      type="button" key={date}
                      className={`mc-cell h${heat}${date === sel ? ' sel' : ''}${day.ins.length ? ' pay' : ''}${date === model.low.date ? ' lowest' : ''}`}
                      aria-label={`${fmtDay(date)}: ${fmt(day.balanceCents)}, ${HEAT_WORDS[heat].toLowerCase()}`}
                      aria-pressed={date === sel}
                      onClick={() => onPick(date)}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mc-legend heat">
        <span>Closer</span>
        {HEAT_WORDS.map((w, i) => <i key={w} className={`mc-cell h${i}`} title={w} />)}
        <span>Safer</span>
        <span className="mc-legend-note">
          Orange is below the {fmt(model.cushionCents)} cushion. Full green is {fmtWhole(model.comfortCents)} or more above it. A dot marks a payday.
        </span>
      </div>
    </Panel>
  );
}

function DayPanel({ model, sel }: { model: Model; sel: ISODate }) {
  const day: ForecastDay | undefined = model.byDate.get(sel);
  if (!day) return null;
  const room = day.balanceCents - model.cushionCents;
  const heat = heatOf(day, model);
  return (
    <Panel title={fmtWeekday(day.date)} meta={<>{away(diffDays(day.date, model.today))}</>} testId="mission-day">
      <div className="mc-day-top">
        <div>
          <div className="mc-label">End-of-day balance</div>
          <div className={`mc-mid ${day.shortfall ? 'neg' : ''}`}>{fmt(day.balanceCents)}</div>
        </div>
        <div>
          <div className="mc-label">Against the cushion</div>
          <div className={`mc-mid ${room < 0 ? 'neg' : ''}`}><i className={`mc-cell h${heat}`} /> {fmtSigned(room)}</div>
        </div>
      </div>
      <ul className="mc-rows">
        {day.ins.map((p, i) => (
          <li key={`i${i}`}><span className="mc-row-name">▲ {p.label}{p.planned ? '' : ' (landed)'}</span><span className="pos">{fmtSigned(p.cents)}</span></li>
        ))}
        {day.outs.map((o, i) => (
          <li key={`o${i}`}><span className="mc-row-name">▼ {o.label}{o.carried ? ' (still owed)' : ''}</span><span className="out">{fmt(-o.cents)}</span></li>
        ))}
        {day.everydayCents > 0 && (
          <li><span className="mc-row-name">▼ Everyday spending</span><span className="out">{fmt(-day.everydayCents)}</span></li>
        )}
        {day.ins.length + day.outs.length === 0 && day.everydayCents === 0 && <li className="mc-empty">Nothing lands or leaves this day.</li>}
      </ul>
    </Panel>
  );
}

/** The month lights, the chart, the heatmap and the picked day, working together. */
export function MissionBoard({ model: real }: { model: Model }) {
  // The what-if lives only in this switch: it starts off on every load and is never stored.
  const refund = useMemo(() => refundWhatIf(real), [real]);
  const [whatIf, setWhatIf] = useState(false);
  const on = whatIf && !!refund;
  const model = useMemo(() => (on && refund ? withWhatIf(real, refund) : real), [real, refund, on]);
  const [sel, setSel] = useState<ISODate>(model.from);
  const [month, setMonth] = useState<string | null>(null);
  const pick = (date: ISODate) => {
    setSel(date);
    if (month && monthKey(date) !== month) setMonth(null);
  };
  const pickMonth = (key: string) => {
    const next = month === key ? null : key;
    setMonth(next);
    const low = next && model.months.find((m) => m.key === next)?.low;
    if (low) setSel(low.date);
  };
  return (
    <div className={`mc-board${on ? ' whatif' : ''}`}>
      <h2 className="section-title">Six months ahead</h2>
      {refund && (
        <div className="mc-whatif" data-testid="mission-whatif">
          <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => setWhatIf(!on)}>
            <span>
              <span className="mc-whatif-tag">What-if</span>
              Expected tax refund: {fmtWhole(refund.cents)} on {fmtDay(refund.date)}
            </span>
            <i />
          </button>
          <p className="mc-whatif-note" role="status">
            {on
              ? <><b>Estimate, not your real forecast.</b> The month lights, chart and heatmap below add a {fmtWhole(refund.cents)} refund that is not in your data. Nothing is saved. Switch off to see the real forecast.</>
              : <>Off: this is the real forecast, exactly as the app computes it.</>}
          </p>
        </div>
      )}
      <Months model={model} month={month} onMonth={pickMonth} />
      <section className="card" data-testid="mission-chart">
        <div className="card-head">
          <h2>Balance, day by day</h2>
          <div className="mc-meta">Today to {fmtDay(model.end)}</div>
        </div>
        <Skyline days={model.days} cushionCents={model.cushionCents} picked={sel} onPick={pick} />
      </section>
      <div className="mc-side">
        <HeatMap model={model} month={month} sel={sel} onPick={pick} />
        <DayPanel model={model} sel={model.byDate.has(sel) ? sel : model.from} />
      </div>
    </div>
  );
}
