import type { ChartConfiguration } from 'chart.js';
import { fmtDay } from '../lib/dates';
import type { ForecastDay } from '../lib/forecast';
import { fmt, fmtWhole } from '../lib/money';
import { alpha, ChartBox, type Colors } from './Chart';

export const BIG_BILL_CENTS = 50000;
export const isBigBillDay = (d: ForecastDay) => d.outs.reduce((s, o) => s + o.cents, 0) >= BIG_BILL_CENTS;

interface Props {
  days: ForecastDay[];
  /** The balance at its as-of time, before that day's bills. The line starts here. */
  startCents: number;
  cushionCents: number;
  mini?: boolean;
  onPick?: (index: number) => void;
}

/** Projected balance by day. Shortfall days are red; paydays and big bills are marked. */
export function BalanceChart({ days, startCents, cushionCents, mini = false, onPick }: Props) {
  const build = (c: Colors): ChartConfiguration => {
    const dollars = (d: ForecastDay) => d.balanceCents / 100;
    // every series gets one extra leading point: the starting balance
    const lead = <T,>(first: T, rest: T[]): T[] => [first, ...rest];
    const ring = { pointBorderColor: c.surface, pointBorderWidth: mini ? 0 : 2 };
    return {
      type: 'line',
      data: {
        labels: lead(`${fmtDay(days[0].date)} start`, days.map((d) => fmtDay(d.date))),
        datasets: [
          {
            label: 'Projected balance', data: lead(startCents / 100, days.map(dollars)), order: 4,
            borderColor: c.s1, borderWidth: 2, stepped: true, pointRadius: 0, pointHitRadius: 14,
            fill: { target: { value: cushionCents / 100 }, above: 'transparent', below: alpha(c.critical, 0.16) },
          },
          {
            label: 'Shortfall day', data: lead(null, days.map((d) => (d.shortfall ? dollars(d) : null))), order: 3,
            showLine: false, pointRadius: mini ? 1.5 : 3, pointBackgroundColor: c.critical,
            pointBorderColor: c.critical, pointBorderWidth: 0, pointHitRadius: 0,
          },
          ...(mini
            ? []
            : [
                {
                  label: 'Payday', data: lead(null, days.map((d) => (d.ins.length ? dollars(d) : null))), order: 1,
                  showLine: false, pointStyle: 'triangle' as const, pointRadius: 6, pointBackgroundColor: c.s3,
                  pointHitRadius: 0, ...ring,
                },
                {
                  label: 'Big bill', data: lead(null, days.map((d) => (isBigBillDay(d) ? dollars(d) : null))), order: 2,
                  showLine: false, pointStyle: 'rect' as const, pointRadius: 5, pointBackgroundColor: c.s2,
                  pointHitRadius: 0, ...ring,
                },
              ]),
          ...(cushionCents > 0
            ? [{
                label: 'Cushion', data: lead(cushionCents / 100, days.map(() => cushionCents / 100)), order: 5,
                borderColor: c.neutral, borderWidth: 1, borderDash: [4, 4], pointRadius: 0, pointHitRadius: 0,
              }]
            : []),
        ],
      },
      options: {
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 8, right: 8 } },
        scales: {
          x: {
            grid: { display: false },
            border: { color: c.axis },
            ticks: { color: c['text-2'], maxRotation: 0, autoSkip: true, maxTicksLimit: mini ? 4 : 7 },
          },
          y: {
            border: { display: false },
            grid: {
              color: (ctx) => (ctx.tick.value === 0 ? c.axis : c.grid),
              lineWidth: (ctx) => (ctx.tick.value === 0 ? 2 : 1),
            },
            ticks: { color: c['text-2'], maxTicksLimit: mini ? 4 : 7, callback: (v) => fmtWhole(Number(v) * 100) },
          },
        },
        plugins: {
          tooltip: {
            enabled: !mini,
            filter: (item) => item.datasetIndex === 0,
            callbacks: { label: (item) => `Balance ${fmt(Math.round(Number(item.parsed.y) * 100))}` },
          },
        },
      },
    };
  };
  return (
    <ChartBox
      build={build}
      deps={[JSON.stringify(days.map((d) => [d.balanceCents, d.ins.length, d.outs.length])), startCents, cushionCents, mini]}
      height={mini ? 130 : 300}
      label="Projected account balance by day"
      onPick={onPick ? (i) => onPick(Math.max(0, i - 1)) : undefined}
    />
  );
}
