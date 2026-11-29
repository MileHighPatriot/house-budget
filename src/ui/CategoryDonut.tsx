import type { ChartConfiguration } from 'chart.js';
import { fmt, pct } from '../lib/money';
import { ChartBox, slotColor, type Colors } from './Chart';

export interface Slice { name: string; cents: number; color: string; edited?: boolean }

/** Spending by category, with the exact numbers in a table underneath. */
export function CategoryDonut({ slices, testId }: { slices: Slice[]; testId: string }) {
  const total = slices.reduce((s, x) => s + x.cents, 0);
  const shown = slices.filter((s) => s.cents > 0);
  const build = (c: Colors): ChartConfiguration => ({
    type: 'doughnut',
    data: {
      labels: shown.map((s) => s.name),
      datasets: [{
        data: shown.map((s) => s.cents / 100),
        backgroundColor: shown.map((s) => slotColor(c, s.color)),
        borderColor: c.surface, borderWidth: 2,
      }],
    },
    options: {
      cutout: '62%',
      plugins: {
        tooltip: {
          callbacks: {
            label: (item) => `${fmt(Math.round(Number(item.parsed) * 100))} (${pct(Number(item.parsed) * 100, total).toFixed(1)}%)`,
          },
        },
      },
    } as ChartConfiguration['options'],
  });
  return (
    <div data-testid={testId} data-total={total}>
      {total > 0 ? (
        <ChartBox build={build} deps={[JSON.stringify(shown)]} height={220} label="Spending by category" />
      ) : (
        <p className="sub" style={{ padding: '24px 0' }}>Nothing entered yet this month. Use the + button to add spending.</p>
      )}
      <table className="data">
        <thead><tr><th>Category</th><th className="n">Amount</th><th className="n">Share</th></tr></thead>
        <tbody>
          {slices.map((s) => (
            <tr key={s.name} data-slice={s.name} data-cents={s.cents}>
              <td><i className="dot" style={{ background: `var(--${s.color})`, marginRight: 6 }} />{s.name}{s.edited && <> <span className="badge badge-edited">edited</span></>}</td>
              <td className="n">{fmt(s.cents)}</td>
              <td className="n">{pct(s.cents, total).toFixed(1)}%</td>
            </tr>
          ))}
          <tr data-slice="Total" data-cents={total}>
            <td className="strong">Total</td><td className="n strong">{fmt(total)}</td><td className="n">100%</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
