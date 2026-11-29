// Keeps a signed-in device in step with the database: syncs when something
// is waiting, when another device changes something, when the app comes back
// to the front, when the network returns, and again after a failure.

import type { Store } from '../store';
import { nowInstant } from '../sync';
import { waitingCount } from './engine';
import { supabaseRemote, watchHousehold, type BudgetClient } from './supabase';
import { Syncer } from './syncer';

const RETRY_MS = [5000, 15000, 30000, 60000];

export class SyncController {
  readonly syncer: Syncer;
  private stops: (() => void)[] = [];
  private timer: number | undefined;
  private failures = 0;
  private lastWaiting = 0;

  constructor(store: Store, client: BudgetClient, householdId: string) {
    this.syncer = new Syncer(
      { get: () => store.get()!, apply: (change) => store.applyRemote(change) },
      supabaseRemote(client, householdId),
      nowInstant,
    );
    const soon = () => this.schedule(300);
    this.stops.push(watchHousehold(client, householdId, soon));
    this.stops.push(store.subscribe(() => {
      // a new local edit: send it
      const waiting = waitingCount(store.get()!);
      if (waiting > this.lastWaiting) this.schedule(400);
      this.lastWaiting = waiting;
    }));
    this.stops.push(this.syncer.subscribe(() => {
      const { phase } = this.syncer.getStatus();
      if (phase === 'offline' || phase === 'error') {
        this.schedule(RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)]);
        this.failures += 1;
      } else if (phase === 'idle') this.failures = 0;
    }));
    const onVisible = () => { if (document.visibilityState === 'visible') soon(); };
    window.addEventListener('online', soon);
    window.addEventListener('focus', soon);
    document.addEventListener('visibilitychange', onVisible);
    this.stops.push(() => {
      window.removeEventListener('online', soon);
      window.removeEventListener('focus', soon);
      document.removeEventListener('visibilitychange', onVisible);
    });
    this.lastWaiting = waitingCount(store.get()!);
  }

  /** Sync now. */
  now(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    return this.syncer.sync();
  }

  private schedule(ms: number): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { void this.now(); }, ms);
  }

  stop(): void {
    window.clearTimeout(this.timer);
    for (const stop of this.stops) stop();
    this.stops = [];
  }
}
