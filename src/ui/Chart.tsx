import { useEffect, useRef, useState } from 'react';
import {
  ArcElement, BarController, BarElement, CategoryScale, Chart, DoughnutController, Filler,
  LinearScale, LineController, LineElement, PointElement, Tooltip,
  type ChartConfiguration,
} from 'chart.js';

Chart.register(
  ArcElement, BarController, BarElement, CategoryScale, DoughnutController, Filler,
  LinearScale, LineController, LineElement, PointElement, Tooltip,
);
Chart.defaults.animation = false;
Chart.defaults.responsive = true;
Chart.defaults.maintainAspectRatio = false;
Chart.defaults.font.family = "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
Chart.defaults.font.size = 10.5;

const NAMES = [
  'surface', 'text', 'text-2', 'grid', 'axis', 'neutral', 'good', 'warning', 'critical', 'accent',
  's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8',
] as const;
export type Colors = Record<(typeof NAMES)[number], string>;

/** Chart colors come from the page's CSS variables, so light and dark stay in one place. */
export function readColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const out = {} as Colors;
  for (const name of NAMES) out[name] = style.getPropertyValue(`--${name}`).trim() || '#888888';
  return out;
}
export const slotColor = (c: Colors, slot: string): string => (c as Record<string, string>)[slot] ?? c.neutral;
/** "#rrggbb" plus alpha. */
export const alpha = (hex: string, a: number): string =>
  hex + Math.round(a * 255).toString(16).padStart(2, '0');

function useThemeTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const bump = () => setTick((t) => t + 1);
    mq.addEventListener('change', bump);
    return () => mq.removeEventListener('change', bump);
  }, []);
  return tick;
}

export function useColors(): Colors {
  const tick = useThemeTick();
  const [colors, setColors] = useState(readColors);
  useEffect(() => setColors(readColors()), [tick]);
  return colors;
}

interface Props {
  /** Builds the chart. Re-run whenever anything in `deps` changes. */
  build: (c: Colors) => ChartConfiguration;
  deps: unknown[];
  height: number;
  label: string;
  /** Called with the data index the reader tapped. */
  onPick?: (index: number) => void;
}

export function ChartBox({ build, deps, height, label, onPick }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const tick = useThemeTick();
  useEffect(() => {
    if (!ref.current) return;
    const config = build(readColors());
    const chart = new Chart(ref.current, {
      ...config,
      options: {
        ...config.options,
        onClick: (event) => {
          if (!pick.current) return;
          const hit = chart.getElementsAtEventForMode(
            event.native as Event, 'index', { intersect: false }, false,
          );
          if (hit.length) pick.current(hit[0].index);
        },
      },
    } as ChartConfiguration);
    return () => chart.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return (
    <div className="chart" style={{ height }}>
      <canvas ref={ref} role="img" aria-label={label} />
    </div>
  );
}
