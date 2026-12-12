// When charges were last read from the connected bank.
// Kept on this device only: the time the last list of charges arrived, and
// whether the try after it failed. Nothing is shown until a list has been
// asked for once, so a household with no bank never sees the line. Nothing
// the bank said is kept here: one time, and one yes or no.

export interface ChargeSync {
  /** When the last list of charges arrived. A UTC instant, or null when none has yet. */
  at: string | null;
  /** The newest try did not get a list. */
  failed: boolean;
}

export const CHARGES_KEY = 'house-budget-charges-synced';
const NO_CHARGES: ChargeSync = { at: null, failed: false };
let charges: ChargeSync | null = null;
const chargeWatchers = new Set<() => void>();

const keep = (): Storage | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

/** What was kept is only trusted when it is a real time and a yes or no. */
export function readChargeSync(text: string | null | undefined): ChargeSync {
  try {
    const found = JSON.parse(text ?? 'null') as { at?: unknown; failed?: unknown } | null;
    const at = typeof found?.at === 'string' && !Number.isNaN(Date.parse(found.at)) ? found.at : null;
    return at || found?.failed === true ? { at, failed: found?.failed === true } : NO_CHARGES;
  } catch {
    return NO_CHARGES;
  }
}

export function chargeSync(): ChargeSync {
  charges ??= readChargeSync(keep()?.getItem(CHARGES_KEY));
  return charges;
}
export function watchChargeSync(onChange: () => void): () => void {
  chargeWatchers.add(onChange);
  return () => { chargeWatchers.delete(onChange); };
}
/** A list of charges arrived (ok), or the try for one failed. A failure keeps the time of the last list. */
export function noteCharges(ok: boolean, now: Date = new Date()): void {
  charges = ok ? { at: now.toISOString(), failed: false } : { at: chargeSync().at, failed: true };
  try { keep()?.setItem(CHARGES_KEY, JSON.stringify(charges)); } catch { /* storage is full or off: the line still shows while the app is open */ }
  for (const tell of chargeWatchers) tell();
}
/** For tests. */
export const forgetChargeSync = (): void => { charges = null; };

/** "Charges synced Fri Dec 11, 9:02 AM", or why not. Empty when charges were never asked for. */
export function chargeSyncLine(state: ChargeSync, fmtTime: (instant: string) => string): string {
  if (state.failed) return `Couldn’t sync charges.${state.at ? ` Last synced ${fmtTime(state.at)}.` : ''}`;
  return state.at ? `Charges synced ${fmtTime(state.at)}` : '';
}
