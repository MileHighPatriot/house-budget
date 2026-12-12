import { useSyncExternalStore } from 'react';
import { retryCharges } from '../lib/bank';
import { chargeSync, chargeSyncLine, watchChargeSync } from '../lib/chargeSync';
import { fmtInstant } from '../lib/sync';

/** When charges were last read from the bank, or that the last try failed, with a way to try again. Nothing when no bank was ever read. */
export function ChargesSynced() {
  const state = useSyncExternalStore(watchChargeSync, chargeSync, chargeSync);
  const line = chargeSyncLine(state, fmtInstant);
  if (!line) return null;
  return (
    <div className="sub charges-synced" data-testid="charges-synced" data-failed={state.failed} role={state.failed ? 'alert' : undefined}>
      <span>{line}</span>
      {state.failed && <button type="button" className="btn ghost" onClick={retryCharges}>Try again</button>}
    </div>
  );
}
