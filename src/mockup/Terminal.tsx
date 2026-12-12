// The mission control screens. Look only: every figure comes from the model,
// and nothing here can change the household's data.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { daysInMonth, diffDays, fmtAsOf, fmtDay, fmtWeekday, monthKey, monthStart, parts, weekday, ZONE } from '../lib/dates';
import type { ForecastDay } from '../lib/forecast';
import { fmt, fmtSigned, fmtWhole } from '../lib/money';
import type { ISODate } from '../lib/types';
import { heatOf, type Light, type Model, type Move } from './model';

const TABS = [
  { id: 'desk', label: 'Desk' },
  { id: 'chart', label: 'Chart' },
  { id: 'heat', label: 'Heat' },
  { id: 'bills', label: 'Bills' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const isTab = (s: string): s is Tab => TABS.some((t) => t.id === s);

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const mon = (key: string): string => MON[Number(key.slice(5, 7)) - 1];
const away = (n: number): string => (n === 0 ? 'TODAY' : n === 1 ? '1 DAY' : `${n} DAYS`);
const sum = (list: { cents: number }[]): number => list.reduce((s, x) => s + x.cents, 0);
const wide = (): boolean => window.matchMedia('(min-width: 1000px)').matches;

function Led({ light, label }: { light: Light; label?: string }) {
  return <span className={`led ${light}`} role="img" aria-label={label ?? light} />;
}

function Panel({ pane, title, meta, children }: { pane: string; title: string; meta?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel" data-pane={pane}>
      <header className="panel-head">
        <h2>{title}</h2>
        {meta && <div className="panel-meta">{meta}</div>}
      </header>
      {children}
    </section>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(now);
  return <span className="clock">DEN {time}</span>;
}

function Ticker({ model, onPick }: { model: Model; onPick: (d: ISODate) => void }) {
  const soon = model.moves.filter((m) => m.away <= 45);
  const items = soon.length >= 8 ? soon : model.moves.slice(0, 8);
  const row = (copy: boolean) => (
    <div className="ticker-run" aria-hidden={copy || undefined}>
      {items.map((m, i) => (
        <button type="button" key={i} className={`tick t-${m.dir}`} tabIndex={copy ? -1 : 0} onClick={() => onPick(m.date)}>
          <span className="tick-date">{fmtDay(m.date)}</span>
          <span className="tick-name">{m.label}</span>
          <span className="tick-amt">{m.dir === 'in' ? '▲' : '▼'} {fmt(m.cents)}</span>
          <span className="tick-away">{m.carried ? 'STILL OWED' : away(m.away)}</span>
        </button>
      ))}
    </div>
  );
  return (
    <div className="ticker" aria-label="Upcoming bills and paychecks">
      <div className="ticker-tag">DUE</div>
      <div className="ticker-window">
        <div className="ticker-belt" style={{ animationDuration: `${Math.max(30, items.length * 3.4)}s` }}>
          {row(false)}
          {row(true)}
        </div>
      </div>
    </div>
  );
}

function Months({ model, month, onMonth }: { model: Model; month: string | null; onMonth: (key: string) => void }) {
  return (
    <section className="months" data-pane="desk" aria-label="Month status">
      {model.months.map((m) => (
        <button type="button" key={m.key} className="month" aria-pressed={month === m.key} onClick={() => onMonth(m.key)}>
          <span className="month-top">
            <Led light={m.light} label={m.light === 'red' ? 'below the cushion' : m.light === 'amber' ? 'tight' : 'clear'} />
            <span className="month-name">{mon(m.key)}</span>
            <span className="month-year">{m.key.slice(2, 4)}</span>
          </span>
          <span className={`month-net ${m.netCents < 0 ? 'neg' : 'pos'}`}>{fmtSigned(m.netCents)}</span>
          <span className="month-sub">LOW {m.low ? fmtWhole(m.low.cents) : 'n/a'}</span>
        </button>
      ))}
    </section>
  );
}

function Desk({ model, onPick }: { model: Model; onPick: (d: ISODate) => void }) {
  const { account, low, nextPay, safe, cushionCents } = model;
  const whole = fmt(account.balanceCents);
  const room = low.balanceCents - cushionCents;
  const todayEnd = model.days[0];
  return (
    <Panel pane="desk" title={`${account.nickname} balance`} meta={<>AS OF {fmtAsOf(account.balanceAsOf)}</>}>
      <div className={`big ${account.balanceCents < 0 ? 'neg' : ''}`}>
        {whole.slice(0, -3)}<span className="big-cents">{whole.slice(-3)}</span>
      </div>
      <dl className="stats">
        <div className="stat">
          <dt>End of {todayEnd.date === model.today ? 'today' : fmtDay(todayEnd.date)}</dt>
          <dd>{fmt(todayEnd.balanceCents)}</dd>
          <dd className="stat-sub">after what lands and leaves that day</dd>
        </div>
        <button type="button" className="stat stat-btn" onClick={() => onPick(low.date)}>
          <dt><Led light={room < 0 ? 'red' : room < model.comfortCents / 2 ? 'amber' : 'green'} /> Lowest ahead</dt>
          <dd className={room < 0 ? 'neg' : ''}>{fmt(low.balanceCents)}</dd>
          <dd className="stat-sub">
            {fmtWeekday(low.date)} · {away(diffDays(low.date, model.today))} ·{' '}
            {room < 0 ? `${fmt(-room)} under the cushion` : `${fmt(room)} over the cushion`}
          </dd>
        </button>
        {nextPay ? (
          <button type="button" className="stat stat-btn" onClick={() => onPick(nextPay.date)}>
            <dt>Next paycheck</dt>
            <dd className="pos">{fmtSigned(nextPay.cents)}</dd>
            <dd className="stat-sub">{fmtWeekday(nextPay.date)} · {away(nextPay.away)} · {nextPay.label}</dd>
          </button>
        ) : (
          <div className="stat"><dt>Next paycheck</dt><dd>None expected</dd></div>
        )}
        <div className="stat">
          <dt>Safe to spend today</dt>
          <dd>{fmt(safe.cents)}</dd>
          <dd className="stat-sub">the app's own figure, looking 90 days ahead</dd>
        </div>
        <div className="stat">
          <dt><span className="floor-key" /> Cushion</dt>
          <dd className="floor-text">{fmt(cushionCents)}</dd>
          <dd className="stat-sub">the floor the balance should stay above</dd>
        </div>
      </dl>
    </Panel>
  );
}

function Goals({ model }: { model: Model }) {
  if (model.goals.length === 0) return null;
  return (
    <Panel pane="desk" title="Goals" meta={<>{model.goals.length} OPEN</>}>
      <ul className="goals">
        {model.goals.map(({ goal, state }) => {
          const share = goal.targetCents > 0 ? Math.min(1, goal.savedCents / goal.targetCents) : 0;
          return (
            <li key={goal.id}>
              <div className="goal-top">
                <Led light={state === 'behind' ? 'amber' : 'green'} label={state} />
                <span className="goal-name">{goal.name}</span>
                <span className="goal-date">{fmtDay(goal.targetDate)}</span>
              </div>
              <div className="goal-bar"><span style={{ width: `${share * 100}%` }} /></div>
              <div className="goal-nums">
                <span>{fmtWhole(goal.savedCents)} / {fmtWhole(goal.targetCents)}</span>
                <span>{state === 'done' ? 'DONE' : state === 'behind' ? 'BEHIND' : 'ON TRACK'}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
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
      pane="chart" title="Balance, day by day"
      meta={month ? <button type="button" className="chip" onClick={onAll}>{mon(month)} ONLY · SHOW ALL</button> : <>TODAY TO {fmtDay(model.end)}</>}
    >
      <div className="readout" aria-live="off">
        {shown ? (
          <>
            <span className="readout-date">{fmtWeekday(shown.date)}</span>
            <span>BAL <b className={shown.shortfall ? 'neg' : ''}>{fmt(shown.balanceCents)}</b></span>
            <span>IN <b className="pos">{fmt(sum(shown.ins))}</b></span>
            <span>OUT <b className="out">{fmt(sum(shown.outs) + shown.everydayCents)}</b></span>
          </>
        ) : (
          <span className="readout-date">Point at the chart or tap a day</span>
        )}
      </div>
      <div className="chart" ref={box}>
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
                <line className="grid" x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} />
                <text className="axis" x={width - pad.r + 8} y={y(v) + 4}>{fmtWhole(v)}</text>
              </g>
            ))}
            {marks.map(({ d, i }) => (
              <g key={d.date}>
                <line className="grid" x1={x(i)} x2={x(i)} y1={pad.t} y2={H - pad.b} />
                <text className="axis" x={x(i) + 4} y={H - 5}>{n > 62 ? mon(d.date) : fmtDay(d.date)}</text>
              </g>
            ))}
            <path d={area} fill="url(#mc-area)" />
            {days.map((d, i) => d.shortfall && (
              <rect key={d.date} className="breach" x={x(i)} width={step} y={cy} height={Math.max(0, y(d.balanceCents) - cy)} />
            ))}
            <rect x={pad.l} width={width - pad.l - pad.r} y={cy - 26} height={26} fill="url(#mc-floor)" />
            <line className="floor-glow" x1={pad.l} x2={width - pad.r} y1={cy} y2={cy} />
            <line className="floor" x1={pad.l} x2={width - pad.r} y1={cy} y2={cy} />
            <text className="floor-label" x={pad.l + 6} y={cy - 7}>CUSHION {fmt(cushion)}</text>
            <path className="line" d={flat.join('')} />
            <path className="line low" d={flatLow.join('')} />
            <path className="tick-up" d={ups.join('')} />
            <path className="tick-down" d={downs.join('')} />
            <line className="grid" x1={pad.l} x2={width - pad.r} y1={volMid} y2={volMid} />
            {days.map((d, i) => {
              const inH = (sum(d.ins) / volMax) * (VOL / 2);
              const outH = ((sum(d.outs) + d.everydayCents) / volMax) * (VOL / 2);
              const bx = x(i) + (step - bar) / 2;
              return (
                <g key={d.date}>
                  {inH > 0 && <rect className="vol-in" x={bx} width={bar} y={volMid - Math.max(1.5, inH)} height={Math.max(1.5, inH)} />}
                  {outH > 0 && <rect className="vol-out" x={bx} width={bar} y={volMid} height={Math.max(1.5, outH)} />}
                </g>
              );
            })}
            <text className="axis" x={width - pad.r + 8} y={volMid - 8}>IN</text>
            <text className="axis" x={width - pad.r + 8} y={volMid + 15}>OUT</text>
            <circle className={`low-dot ${days[lowI].shortfall ? 'bad' : ''}`} cx={x(lowI) + step / 2} cy={y(bals[lowI])} r={4.5} />
            <text className="low-label" x={x(lowI) + step / 2 + (lowLeft ? -9 : 9)} y={y(bals[lowI]) + 15} textAnchor={lowLeft ? 'end' : 'start'}>
              LOW {fmtWhole(bals[lowI])} · {fmtDay(days[lowI].date)}
            </text>
            {selI >= 0 && <line className="sel-line" x1={x(selI) + step / 2} x2={x(selI) + step / 2} y1={pad.t} y2={H - pad.b} />}
            {hover !== null && (
              <>
                <line className="cross" x1={x(hover) + step / 2} x2={x(hover) + step / 2} y1={pad.t} y2={H - pad.b} />
                <circle className="cross-dot" cx={x(hover) + step / 2} cy={y(bals[hover])} r={3.5} />
              </>
            )}
          </svg>
        )}
      </div>
      <div className="legend">
        <span><i className="key key-up" /> payday up-tick</span>
        <span><i className="key key-down" /> bill dip</span>
        <span><i className="key key-floor" /> cushion floor</span>
        <span><i className="key key-breach" /> below the cushion</span>
      </div>
    </Panel>
  );
}

const HEAT_WORDS = ['Below the cushion', 'Very close', 'Close', 'Some room', 'Good room', 'Comfortable'];

function HeatMap({ model, month, sel, onPick }: { model: Model; month: string | null; sel: ISODate; onPick: (d: ISODate) => void }) {
  return (
    <Panel pane="heat" title="Safety heatmap" meta={<>ROOM ABOVE THE CUSHION, EVERY DAY</>}>
      <div className="heat">
        {model.months.map((m) => {
          const { y, m: mo } = parts(monthStart(m.key));
          const blanks = weekday(monthStart(m.key));
          return (
            <div key={m.key} className={`heat-month ${month && month !== m.key ? 'off' : ''}`}>
              <div className="heat-name"><Led light={m.light} /> {mon(m.key)}</div>
              <div className="heat-grid">
                {Array.from({ length: blanks }, (_, i) => <span key={`b${i}`} />)}
                {Array.from({ length: daysInMonth(y, mo) }, (_, i) => {
                  const date = `${m.key}-${String(i + 1).padStart(2, '0')}`;
                  const day = model.byDate.get(date);
                  if (!day) return <span key={date} className="cell past" />;
                  const heat = heatOf(day, model);
                  return (
                    <button
                      type="button" key={date}
                      className={`cell h${heat}${date === sel ? ' sel' : ''}${day.ins.length ? ' pay' : ''}${date === model.low.date ? ' lowest' : ''}`}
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
      <div className="legend heat-legend">
        <span>CLOSER</span>
        {HEAT_WORDS.map((w, i) => <i key={w} className={`cell h${i}`} title={w} />)}
        <span>SAFER</span>
        <span className="legend-note">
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
    <Panel pane="chart heat" title={fmtWeekday(day.date)} meta={<>{away(diffDays(day.date, model.today))}</>}>
      <div className="day-top">
        <div>
          <div className="label">End-of-day balance</div>
          <div className={`mid ${day.shortfall ? 'neg' : ''}`}>{fmt(day.balanceCents)}</div>
        </div>
        <div>
          <div className="label">Against the cushion</div>
          <div className={`mid ${room < 0 ? 'neg' : ''}`}><i className={`cell h${heat}`} /> {fmtSigned(room)}</div>
        </div>
      </div>
      <ul className="rows">
        {day.ins.map((p, i) => (
          <li key={`i${i}`}><span className="row-name">▲ {p.label}{p.planned ? '' : ' (landed)'}</span><span className="pos">{fmtSigned(p.cents)}</span></li>
        ))}
        {day.outs.map((o, i) => (
          <li key={`o${i}`}><span className="row-name">▼ {o.label}{o.carried ? ' (still owed)' : ''}</span><span className="out">{fmt(-o.cents)}</span></li>
        ))}
        {day.everydayCents > 0 && (
          <li><span className="row-name">▼ Everyday spending</span><span className="out">{fmt(-day.everydayCents)}</span></li>
        )}
        {day.ins.length + day.outs.length === 0 && day.everydayCents === 0 && <li className="quiet">Nothing lands or leaves this day.</li>}
      </ul>
    </Panel>
  );
}

function Blotter({ model, month, sel, onPick }: { model: Model; month: string | null; sel: ISODate; onPick: (d: ISODate) => void }) {
  const [dir, setDir] = useState<'all' | Move['dir']>('all');
  const scope = month ? model.moves.filter((m) => monthKey(m.date) === month) : model.moves.filter((m) => m.away <= 45);
  const list = scope.filter((m) => dir === 'all' || m.dir === dir);
  return (
    <Panel pane="bills" title="Bills and paychecks" meta={<>{month ? mon(month) : 'NEXT 45 DAYS'}</>}>
      <div className="seg" role="group" aria-label="Show">
        {(['all', 'out', 'in'] as const).map((d) => (
          <button type="button" key={d} aria-pressed={dir === d} onClick={() => setDir(d)}>
            {d === 'all' ? 'All' : d === 'out' ? 'Bills' : 'Pay'}
          </button>
        ))}
        <span className="seg-total">
          <span className="pos">{fmtSigned(sum(scope.filter((m) => m.dir === 'in')))}</span>
          <span className="out">{fmt(-sum(scope.filter((m) => m.dir === 'out')))}</span>
        </span>
      </div>
      <ul className="blotter">
        {list.map((m, i) => (
          <li key={i}>
            <button type="button" className={m.date === sel ? 'on' : ''} onClick={() => onPick(m.date)}>
              <span className="b-date">{fmtDay(m.date)}</span>
              <span className="b-name">{m.label}{m.carried ? ' (still owed)' : ''}</span>
              <span className={`b-amt ${m.dir === 'in' ? 'pos' : 'out'}`}>{m.dir === 'in' ? fmtSigned(m.cents) : fmt(-m.cents)}</span>
            </button>
          </li>
        ))}
        {list.length === 0 && <li className="quiet">Nothing in this view.</li>}
      </ul>
    </Panel>
  );
}

export function Terminal({ model }: { model: Model }) {
  const [tab, setTab] = useState<Tab>(() => {
    const h = window.location.hash.slice(1);
    return isTab(h) ? h : 'desk';
  });
  const [sel, setSel] = useState<ISODate>(model.from);
  const [month, setMonth] = useState<string | null>(null);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = (next: Tab) => {
    setTab(next);
    try { window.location.hash = next; } catch { /* a frame that will not take it */ }
  };
  const pick = (date: ISODate) => {
    setSel(date);
    if (month && monthKey(date) !== month) setMonth(null);
    // on a phone the day opens under the chart
    if (!wide() && (tab === 'desk' || tab === 'bills')) go('chart');
  };
  const pickMonth = (key: string) => {
    const next = month === key ? null : key;
    setMonth(next);
    if (next) {
      const low = model.months.find((m) => m.key === next)?.low;
      if (low) setSel(low.date);
      if (!wide()) go('chart');
    }
  };
  const short = model.days.find((d) => d.shortfall);

  return (
    <div className="app" data-tab={tab}>
      <header className="top">
        <div className="brand"><b>HOUSE BUDGET</b><span>MISSION CONTROL</span></div>
        <div className="top-status">
          <span className="status"><Led light={model.source === 'sample' ? 'amber' : 'green'} label="data" /> {model.source === 'sample' ? 'SAMPLE DATA' : 'HOUSEHOLD DATA'}</span>
          <span className="status"><Led light={short ? 'red' : 'green'} label="forecast" /> {short ? `SHORT ${fmtDay(short.date)}` : 'NO SHORTFALL'}</span>
          <span className="status wide-only">LOOK ONLY · NOTHING SAVES</span>
          <Clock />
        </div>
      </header>
      <Ticker model={model} onPick={pick} />
      <main className="board">
        <Months model={model} month={month} onMonth={pickMonth} />
        <div className="col col-left">
          <Desk model={model} onPick={pick} />
          <Goals model={model} />
        </div>
        <div className="col col-mid">
          <Chart model={model} month={month} sel={sel} onPick={pick} onAll={() => setMonth(null)} />
          <HeatMap model={model} month={month} sel={sel} onPick={pick} />
        </div>
        <div className="col col-right">
          <Blotter model={model} month={month} sel={sel} onPick={pick} />
          <DayPanel model={model} sel={sel} />
        </div>
      </main>
      <nav className="tabs" aria-label="Screens">
        {TABS.map((t) => (
          <button type="button" key={t.id} aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}>
            <span className="tab-led" />
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
