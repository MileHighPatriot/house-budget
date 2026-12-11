// The mission control pieces: the ticker, the status tape, the month lights,
// the day-by-day balance chart and the safety heatmap. Look only: every figure
// comes from the model, and nothing here changes the household's data.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { daysInMonth, diffDays, fmtDay, fmtWeekday, monthKey, monthStart, parts, weekday, ZONE } from '../lib/dates';
import type { ForecastDay } from '../lib/forecast';
import { fmt, fmtSigned, fmtWhole } from '../lib/money';
import type { AppData, ISODate } from '../lib/types';
import { build, heatOf, refundWhatIf, withWhatIf, type Light, type Model } from './model';
import './mission.css';

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const mon = (key: string): string => MON[Number(key.slice(5, 7)) - 1];
const away = (n: number): string => (n === 0 ? 'TODAY' : n === 1 ? '1 DAY' : `${n} DAYS`);
const sum = (list: { cents: number }[]): number => list.reduce((s, x) => s + x.cents, 0);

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

export function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(now);
  return <span className="mc-clock">DEN {time}</span>;
}

/** Upcoming bills and paychecks, scrolling. It pauses under the pointer. */
export function Ticker({ model, onPick }: { model: Model; onPick: (d: ISODate) => void }) {
  const soon = model.moves.filter((m) => m.away <= 45);
  const items = soon.length >= 8 ? soon : model.moves.slice(0, 8);
  if (items.length === 0) return null;
  const row = (copy: boolean) => (
    <div className="mc-ticker-run" aria-hidden={copy || undefined}>
      {items.map((m, i) => (
        <button type="button" key={i} className={`mc-tick ${m.dir}`} tabIndex={copy ? -1 : 0} onClick={() => onPick(m.date)}>
          <span className="mc-tick-date">{fmtDay(m.date)}</span>
          <span className="mc-tick-name">{m.label}</span>
          <span className="mc-tick-amt">{m.dir === 'in' ? '▲' : '▼'} {fmt(m.cents)}</span>
          <span className="mc-tick-away">{m.carried ? 'STILL OWED' : away(m.away)}</span>
        </button>
      ))}
    </div>
  );
  return (
    <div className="mc-ticker" aria-label="Upcoming bills and paychecks" data-testid="ticker">
      <div className="mc-ticker-tag">DUE</div>
      <div className="mc-ticker-window">
        <div className="mc-ticker-belt" style={{ animationDuration: `${Math.max(30, items.length * 3.4)}s` }}>
          {row(false)}
          {row(true)}
        </div>
      </div>
    </div>
  );
}

/** Four figures that stay in view on every screen. */
export function Tape({ model }: { model: Model }) {
  const { account, low, nextPay, safe, cushionCents } = model;
  const room = low.balanceCents - cushionCents;
  return (
    <div className="mc-tape" data-testid="tape">
      <div className="mc-tape-cell">
        <span className="mc-tape-label"><span className="mc-narrow">Bal</span><span className="mc-wide">{account.nickname}</span></span>
        <span className={`mc-tape-num${account.balanceCents < 0 ? ' neg' : ''}`}>{fmt(account.balanceCents)}</span>
      </div>
      <div className="mc-tape-cell">
        <span className="mc-tape-label">Safe<span className="mc-wide">&nbsp;today</span></span>
        <span className={`mc-tape-num${safe.short ? ' neg' : ''}`}>{fmt(safe.cents)}</span>
      </div>
      <div className="mc-tape-cell">
        <span className="mc-tape-label"><Led light={room < 0 ? 'red' : room < model.comfortCents / 2 ? 'amber' : 'green'} /> Low<span className="mc-wide">&nbsp;· {fmtDay(low.date)}</span></span>
        <span className={`mc-tape-num${room < 0 ? ' neg' : ''}`}>{fmt(low.balanceCents)}</span>
      </div>
      <div className="mc-tape-cell">
        <span className="mc-tape-label"><span className="mc-wide">Next&nbsp;</span>pay{nextPay && <span className="mc-wide">&nbsp;· {fmtDay(nextPay.date)}</span>}</span>
        <span className="mc-tape-num pos">{nextPay ? fmtSigned(nextPay.cents) : 'none'}</span>
      </div>
    </div>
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
          <span className="mc-month-sub">LOW {m.low ? fmtWhole(m.low.cents) : 'n/a'}</span>
        </button>
      ))}
    </section>
  );
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { if (el.clientWidth > 0) setWidth(el.clientWidth); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Round axis steps: 1, 2 or 5 times a power of ten. */
function axisTicks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

function Chart({ model, month, sel, onPick, onAll }: { model: Model; month: string | null; sel: ISODate; onPick: (d: ISODate) => void; onAll: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => (month ? model.days.filter((d) => monthKey(d.date) === month) : model.days), [model, month]);
  const cushion = model.cushionCents;

  const H = width < 560 ? 320 : 380;
  const pad = { l: 6, r: 62, t: 16, b: 20 };
  const VOL = 44;
  const plotB = H - pad.b - VOL - 12;
  const n = days.length;
  const step = (width - pad.l - pad.r) / Math.max(1, n);
  const x = (i: number) => pad.l + i * step;

  const bals = days.map((d) => d.balanceCents);
  const min = Math.min(...bals, cushion);
  const max = Math.max(...bals, cushion);
  const span = Math.max(1, max - min);
  const lo = min - span * 0.1;
  const hi = max + span * 0.08;
  const y = (cents: number) => pad.t + ((hi - cents) / (hi - lo)) * (plotB - pad.t);

  const flat: string[] = [];
  const flatLow: string[] = [];
  const ups: string[] = [];
  const downs: string[] = [];
  let area = `M${x(0)},${plotB}`;
  days.forEach((d, i) => {
    const seg = `M${x(i).toFixed(1)},${y(d.balanceCents).toFixed(1)}H${x(i + 1).toFixed(1)}`;
    (d.shortfall ? flatLow : flat).push(seg);
    area += `L${x(i).toFixed(1)},${y(d.balanceCents).toFixed(1)}H${x(i + 1).toFixed(1)}`;
    if (i > 0 && d.balanceCents !== bals[i - 1]) {
      (d.balanceCents > bals[i - 1] ? ups : downs).push(`M${x(i).toFixed(1)},${y(bals[i - 1]).toFixed(1)}V${y(d.balanceCents).toFixed(1)}`);
    }
  });
  area += `L${x(n)},${plotB}Z`;

  const volMax = Math.max(1, ...days.map((d) => Math.max(sum(d.ins), sum(d.outs) + d.everydayCents)));
  const volMid = plotB + 12 + VOL / 2;
  const bar = Math.max(1, Math.min(step - 1, 7));

  const lowI = bals.indexOf(Math.min(...bals));
  const selI = days.findIndex((d) => d.date === sel);
  const shownI = hover ?? (selI >= 0 ? selI : null);
  const shown = shownI !== null ? days[shownI] : null;
  const marks = days
    .map((d, i) => ({ d, i }))
    .filter(({ d, i }) => (n > 62 ? d.date.endsWith('-01') : i % 7 === 0) && i > 0);
  const lowLeft = x(lowI) > width - pad.r - 150;
  const cy = y(cushion);

  const at = (clientX: number): number => {
    const rect = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor((clientX - rect.left - pad.l) / step)));
  };

  return (
    <Panel
      title="Balance, day by day" testId="mission-chart"
      meta={month ? <button type="button" className="mc-chip" onClick={onAll}>{mon(month)} ONLY · SHOW ALL</button> : <>TODAY TO {fmtDay(model.end)}</>}
    >
      <div className="mc-readout">
        {shown ? (
          <>
            <span className="mc-readout-date">{fmtWeekday(shown.date)}</span>
            <span>BAL <b className={shown.shortfall ? 'neg' : ''}>{fmt(shown.balanceCents)}</b></span>
            <span>IN <b className="pos">{fmt(sum(shown.ins))}</b></span>
            <span>OUT <b className="out">{fmt(sum(shown.outs) + shown.everydayCents)}</b></span>
          </>
        ) : (
          <span className="mc-readout-date">Point at the chart or tap a day</span>
        )}
      </div>
      <div className="mc-chart" ref={box}>
        {width > 0 && (
          <svg
            width={width} height={H} role="img"
            aria-label={`Balance from ${fmtDay(days[0].date)} to ${fmtDay(days[n - 1].date)}. Lowest ${fmt(bals[lowI])} on ${fmtDay(days[lowI].date)}. Cushion ${fmt(cushion)}.`}
            onPointerMove={(e) => setHover(at(e.clientX))}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => onPick(days[at(e.clientX)].date)}
          >
            <defs>
              <linearGradient id="mc-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--text)" stopOpacity="0.13" />
                <stop offset="1" stopColor="var(--text)" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="mc-floor" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0" stopColor="var(--floor)" stopOpacity="0.22" />
                <stop offset="1" stopColor="var(--floor)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {axisTicks(lo, hi, 4).map((v) => (
              <g key={v}>
                <line className="mc-gridline" x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} />
                <text className="mc-axis" x={width - pad.r + 8} y={y(v) + 4}>{fmtWhole(v)}</text>
              </g>
            ))}
            {marks.map(({ d, i }) => (
              <g key={d.date}>
                <line className="mc-gridline" x1={x(i)} x2={x(i)} y1={pad.t} y2={H - pad.b} />
                <text className="mc-axis" x={x(i) + 4} y={H - 5}>{n > 62 ? mon(d.date) : fmtDay(d.date)}</text>
              </g>
            ))}
            <path d={area} fill="url(#mc-area)" />
            {days.map((d, i) => d.shortfall && (
              <rect key={d.date} className="mc-breach" x={x(i)} width={step} y={cy} height={Math.max(0, y(d.balanceCents) - cy)} />
            ))}
            <rect x={pad.l} width={width - pad.l - pad.r} y={cy - 26} height={26} fill="url(#mc-floor)" />
            <line className="mc-floor-glow" x1={pad.l} x2={width - pad.r} y1={cy} y2={cy} />
            <line className="mc-floor" x1={pad.l} x2={width - pad.r} y1={cy} y2={cy} />
            <path className="mc-line" d={flat.join('')} />
            <path className="mc-line low" d={flatLow.join('')} />
            <path className="mc-up" d={ups.join('')} />
            <path className="mc-down" d={downs.join('')} />
            <text className="mc-floor-label" x={pad.l + 6} y={cy - 7}>CUSHION {fmt(cushion)}</text>
            <line className="mc-gridline" x1={pad.l} x2={width - pad.r} y1={volMid} y2={volMid} />
            {days.map((d, i) => {
              const inH = (sum(d.ins) / volMax) * (VOL / 2);
              const outH = ((sum(d.outs) + d.everydayCents) / volMax) * (VOL / 2);
              const bx = x(i) + (step - bar) / 2;
              return (
                <g key={d.date}>
                  {inH > 0 && <rect className="mc-vol-in" x={bx} width={bar} y={volMid - Math.max(1.5, inH)} height={Math.max(1.5, inH)} />}
                  {outH > 0 && <rect className="mc-vol-out" x={bx} width={bar} y={volMid} height={Math.max(1.5, outH)} />}
                </g>
              );
            })}
            <text className="mc-axis" x={width - pad.r + 8} y={volMid - 8}>IN</text>
            <text className="mc-axis" x={width - pad.r + 8} y={volMid + 15}>OUT</text>
            <circle className={`mc-low-dot ${days[lowI].shortfall ? 'bad' : ''}`} cx={x(lowI) + step / 2} cy={y(bals[lowI])} r={4.5} />
            <text className="mc-low-label" x={x(lowI) + step / 2 + (lowLeft ? -9 : 9)} y={y(bals[lowI]) + 15} textAnchor={lowLeft ? 'end' : 'start'}>
              LOW {fmtWhole(bals[lowI])} · {fmtDay(days[lowI].date)}
            </text>
            {selI >= 0 && <line className="mc-sel-line" x1={x(selI) + step / 2} x2={x(selI) + step / 2} y1={pad.t} y2={H - pad.b} />}
            {hover !== null && (
              <>
                <line className="mc-cross" x1={x(hover) + step / 2} x2={x(hover) + step / 2} y1={pad.t} y2={H - pad.b} />
                <circle className="mc-cross-dot" cx={x(hover) + step / 2} cy={y(bals[hover])} r={3.5} />
              </>
            )}
          </svg>
        )}
      </div>
      <div className="mc-legend">
        <span><i className="mc-key up" /> payday up-tick</span>
        <span><i className="mc-key down" /> bill dip</span>
        <span><i className="mc-key floor" /> cushion floor</span>
        <span><i className="mc-key breach" /> below the cushion</span>
      </div>
    </Panel>
  );
}

const HEAT_WORDS = ['Below the cushion', 'Very close', 'Close', 'Some room', 'Good room', 'Comfortable'];

function HeatMap({ model, month, sel, onPick }: { model: Model; month: string | null; sel: ISODate; onPick: (d: ISODate) => void }) {
  return (
    <Panel title="Safety heatmap" meta={<>ROOM ABOVE THE CUSHION</>} testId="mission-heat">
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
        <span>CLOSER</span>
        {HEAT_WORDS.map((w, i) => <i key={w} className={`mc-cell h${i}`} title={w} />)}
        <span>SAFER</span>
        <span className="mc-legend-note">
          Red is below the {fmt(model.cushionCents)} cushion. Full green is {fmtWhole(model.comfortCents)} or more above it. A dot marks a payday.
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
      {refund && (
        <div className="mc-whatif" data-testid="mission-whatif">
          <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => setWhatIf(!on)}>
            <span>
              <span className="mc-whatif-tag">WHAT-IF</span>
              Expected tax refund: {fmtWhole(refund.cents)} on {fmtDay(refund.date)}
            </span>
            <i />
          </button>
          <p className="mc-whatif-note" role="status">
            {on
              ? <><b>ESTIMATE, NOT YOUR REAL FORECAST.</b> The month lights, chart and heatmap below add a {fmtWhole(refund.cents)} refund that is not in your data. Nothing is saved. Switch off to see the real forecast.</>
              : <>Off: this is the real forecast, exactly as the app computes it.</>}
          </p>
        </div>
      )}
      <Months model={model} month={month} onMonth={pickMonth} />
      <Chart model={model} month={month} sel={sel} onPick={pick} onAll={() => setMonth(null)} />
      <div className="mc-side">
        <HeatMap model={model} month={month} sel={sel} onPick={pick} />
        <DayPanel model={model} sel={model.byDate.has(sel) ? sel : model.from} />
      </div>
    </div>
  );
}
