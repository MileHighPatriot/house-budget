// The skyline: the forecast balance drawn as a mountain range. Paydays rise
// into peaks and bills cut valleys because that is what the line already does.
// It reads forecast days and draws them; lib/skyline.ts holds the math.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { fmtDay, fmtWeekday } from '../lib/dates';
import type { ForecastDay } from '../lib/forecast';
import { fmt } from '../lib/money';
import { fromForecast, nearestIndex, skyline, skylineSummary, weekly, type SkyMark } from '../lib/skyline';
import type { ISODate } from '../lib/types';

interface Props {
  days: ForecastDay[];
  /** Drawn as a faint dotted line when it is above zero. */
  cushionCents?: number;
  /** compact: a card on a phone. full: Charts and the desktop centerpiece. */
  variant?: 'compact' | 'full';
  /** The day to show when nothing is under the pointer. */
  picked?: ISODate | null;
  onPick?: (date: ISODate) => void;
  /** Say so under the drawing when today is a payday. */
  paydayLine?: boolean;
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => { if (el.clientWidth > 0) setWidth(el.clientWidth); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** A small trailhead sign on a post. */
function Sign({ mark, text, width, top, low = false }: { mark: SkyMark; text: string; width: number; top: number; low?: boolean }) {
  const w = Math.min(width, text.length * 7.4 + 18);
  const x = Math.max(1, Math.min(width - w - 1, mark.x - w / 2));
  return (
    <g>
      <line className="sky-sign-post" x1={mark.x} x2={mark.x} y1={top + 22} y2={mark.y} />
      <rect className={`sky-sign${low ? ' low' : ''}`} x={x} y={top} width={w} height={22} rx={4} />
      <text className={`sky-sign-text${low ? ' low' : ''}`} x={x + w / 2} y={top + 16} textAnchor="middle">{text}</text>
    </g>
  );
}

const what = (day: ForecastDay): string => {
  const parts = [
    ...day.ins.map((i) => `${i.label} +${fmt(i.cents)}`),
    ...day.outs.map((o) => `${o.label} -${fmt(o.cents)}`),
    ...(day.everydayCents > 0 ? [`Everyday spending -${fmt(day.everydayCents)}`] : []),
  ];
  return parts.length ? `${day.ins.length ? 'Payday. ' : ''}${parts.join(', ')}` : 'Nothing in or out.';
};

export function Skyline({ days, cushionCents = 0, variant = 'full', picked = null, onPick, paydayLine = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const width = useWidth(box);
  const [hover, setHover] = useState<number | null>(null);
  const height = variant === 'compact' ? (width >= 900 ? 300 : 190) : width >= 900 ? 360 : 280;
  const points = useMemo(() => fromForecast(days), [days]);
  const sky = useMemo(
    () => skyline(points, { width: Math.max(width, 1), height, padTop: 36, padBottom: 26, padLeft: 2, padRight: 2 }),
    [points, width, height],
  );
  const summary = useMemo(() => skylineSummary(points), [points]);
  const pickedIndex = picked ? days.findIndex((d) => d.date === picked) : -1;
  const shown = hover ?? (pickedIndex >= 0 ? pickedIndex : null);
  const day = shown === null ? undefined : days[shown];

  const at = (clientX: number): number | null => {
    const el = box.current;
    if (!el || sky.empty) return null;
    return nearestIndex(sky.xs, clientX - el.getBoundingClientRect().left);
  };
  // the cushion sits on the same scale as the mountain above the ground
  const peak = sky.peak;
  const cushionY = !sky.empty && peak && cushionCents > 0 && peak.cents > cushionCents
    ? sky.groundY - (cushionCents / peak.cents) * (sky.groundY - peak.y)
    : null;
  const dense = !sky.empty && sky.xs.length > 1 && sky.xs[1] - sky.xs[0] < 5;

  return (
    <div className="sky-wrap" data-testid="skyline" data-variant={variant}>
      <div
        ref={box} className="sky"
        onPointerMove={(e) => setHover(at(e.clientX))}
        onPointerDown={(e) => setHover(at(e.clientX))}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }}
        onClick={(e) => { const i = at(e.clientX); if (i !== null && onPick) onPick(days[i].date); }}
      >
        {width > 0 && (
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summary}>
            <defs>
              <linearGradient id={`${id}fill`} x1="0" x2="0" y1="0" y2="1">
                <stop className="sky-stop-top" offset="0" />
                <stop className="sky-stop-mid" offset="0.55" />
                <stop className="sky-stop-low" offset="1" />
              </linearGradient>
              <clipPath id={`${id}clip`}><path d={sky.mountain} /></clipPath>
            </defs>
            <g className="sky-in">
              <path d={sky.mountain} fill={`url(#${id}fill)`} />
              {/* contour lines: the ridge line again, stepped down the slope */}
              <g clipPath={`url(#${id}clip)`}>
                {[16, 34, 54, 78].map((dy) => <path key={dy} className="sky-topo" d={sky.ridge} transform={`translate(0 ${dy})`} />)}
              </g>
              {sky.cuts.map((c) => <path key={c.from} className="sky-cut" d={c.path} />)}
              <path className="sky-ridge" d={sky.ridge} />
              {!dense && sky.paydays.filter((m) => m.cents > 0).map((m) => (
                <path key={m.index} className="sky-pay" d={`M${m.x} ${m.y - 1}L${m.x - 4} ${m.y + 5}L${m.x - 1.5} ${m.y + 3.5}L${m.x + 1} ${m.y + 6}L${m.x + 4} ${m.y + 5}Z`} />
              ))}
            </g>
            {cushionY !== null && <line className="sky-cushion" x1={0} x2={width} y1={cushionY} y2={cushionY} />}
            <line className="sky-ground" x1={0} x2={width} y1={sky.groundY} y2={sky.groundY} />
            {sky.empty ? (
              <text className="sky-empty" x={width / 2} y={height * 0.42} textAnchor="middle">Not enough data yet.</text>
            ) : (
              <>
                <text className="sky-axis" x={2} y={height - 6}>Today</text>
                {sky.months.filter((m) => m.x > 64 && m.x < width - 24).map((m) => (
                  <g key={m.date}>
                    <line className="sky-tick" x1={m.x} x2={m.x} y1={sky.groundY} y2={sky.groundY + 6} />
                    <text className="sky-axis" x={m.x} y={height - 6} textAnchor="middle">{fmtDay(m.date).split(' ')[0]}</text>
                  </g>
                ))}
                {peak && <Sign mark={peak} text={`Peak: ${fmt(peak.cents)}, ${fmtDay(peak.date)}`} width={width} top={Math.max(2, peak.y - 32)} />}
                {sky.low && <Sign mark={sky.low} text={`Low: ${fmt(sky.low.cents)}, ${fmtDay(sky.low.date)}`} width={width} top={sky.groundY - 34} low />}
                {shown !== null && (
                  <>
                    <line className="sky-cross" x1={sky.xs[shown]} x2={sky.xs[shown]} y1={8} y2={height - 24} />
                    <circle className="sky-cross-dot" cx={sky.xs[shown]} cy={sky.ys[shown]} r={5} />
                  </>
                )}
              </>
            )}
          </svg>
        )}
      </div>
      {!sky.empty && (
        <div className="sky-read" aria-live="off" data-testid="skyline-read" data-date={day?.date ?? ''}>
          {day ? (
            <>
              <span>{fmtWeekday(day.date)}</span>
              <b className={day.balanceCents < 0 ? 'neg' : ''}>{fmt(day.balanceCents)}</b>
              <span className="sky-read-what">{what(day)}</span>
            </>
          ) : (
            <span>Tap or hover a day to see its balance.</span>
          )}
        </div>
      )}
      {paydayLine && peak && days[0]?.ins.length > 0 && (
        <p className="sky-payday" data-testid="payday-line">Payday. New peak: {fmt(peak.cents)}.</p>
      )}
      <table className="sr-only">
        <caption>Balance, one day a week</caption>
        <thead><tr><th scope="col">Day</th><th scope="col">Balance</th></tr></thead>
        <tbody>
          {weekly(points).map((p) => <tr key={p.date}><th scope="row">{fmtDay(p.date)}</th><td>{fmt(p.cents)}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}
