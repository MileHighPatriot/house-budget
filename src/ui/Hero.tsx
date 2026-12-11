// The one big number, sitting on the ridge. "Unallocated Funds" is a label
// only: the figure is what safeToSpend returns, to the cent, as it always was.

import { fmt } from '../lib/money';
import { safeToSpend } from '../lib/safeToSpend';
import type { AppData, ISODate } from '../lib/types';

export const HERO_LABEL = 'Unallocated Funds';

export function Hero({ data, today }: { data: AppData; today: ISODate }) {
  const safe = safeToSpend(data, today);
  return (
    <div className="hero" data-testid="hero" data-cents={safe.cents}>
      <div className="hero-label">{HERO_LABEL}</div>
      <div className="hero-num" data-testid="safe">{fmt(safe.cents)}</div>
    </div>
  );
}
