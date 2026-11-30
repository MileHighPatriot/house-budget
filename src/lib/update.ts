// Picking up a new version of the app.
//
// The app is served from this device's own copy, so a new version is fetched
// in the background and used from the next load. A phone keeps an app open for
// days, so without this the "next load" may be a long way off.

export interface UpdateEnv {
  /** True when this page was already being served by an earlier version's worker. */
  hadWorker: boolean;
  /** Look for a new version now. */
  check: () => void;
  /** Calls back when a new version has taken over. */
  onNewVersion: (cb: () => void) => void;
  /** Calls back whenever the app comes to the front. */
  onVisible: (cb: () => void) => void;
  /** True while a sheet or form is open: reloading would lose what is being typed. */
  busy: () => boolean;
  reload: () => void;
}

/**
 * Looks for a new version each time the app comes to the front, and reloads
 * into it once: straight away when nothing is open, otherwise the next time
 * the app comes to the front with nothing open. Saved data is never at risk:
 * every edit is stored the moment it is made.
 */
export function watchForUpdate(env: UpdateEnv): void {
  let waiting = false;
  let done = false;
  const apply = () => {
    if (!waiting || done || env.busy()) return;
    done = true;
    env.reload();
  };
  env.onNewVersion(() => {
    if (!env.hadWorker) return; // first install: this page is already the new version
    waiting = true;
    apply();
  });
  env.onVisible(() => {
    apply();
    if (!done) env.check();
  });
}
