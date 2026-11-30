// Runs the sync: send what is waiting, then pull what changed. One run at a
// time; a request made during a run starts another one right after.

import type { AppData } from '../types';
import { conflictCount, flushOutbox, pullChanges, waitingCount, type DataIO } from './engine';
import type { Remote } from './rows';

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'error';
export interface SyncStatus {
  phase: SyncPhase;
  /** Why the last run stopped, in plain words. */
  error?: string;
  /** When this device last finished a full run. */
  lastSyncedAt?: string;
}

const MAX_ROUNDS = 4;
const isNetworkError = (err: unknown): boolean =>
  err instanceof TypeError || /fetch|network|offline|timed? ?out/i.test(String((err as Error)?.message ?? err));

export class Syncer {
  private status: SyncStatus = { phase: 'idle' };
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private again = false;

  constructor(private io: DataIO, private remote: Remote, private now: () => string) {}

  getStatus = (): SyncStatus => this.status;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(status: SyncStatus): void {
    this.status = status;
    for (const fn of this.listeners) fn();
  }

  /** Sends and pulls. Never throws: a failure is kept in the status and the edits stay queued. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.run();
      } while (this.again && this.status.phase === 'idle');
      this.running = null;
    })();
    return this.running;
  }

  private async run(): Promise<void> {
    this.set({ ...this.status, phase: 'syncing', error: undefined });
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (!(await flushOutbox(this.io, this.remote, this.now))) break;
      }
      await pullChanges(this.io, this.remote);
      // anything the pull left for the outbox (edited here and there) is settled now
      if (waitingCount(this.io.get()) > 0) await flushOutbox(this.io, this.remote, this.now);
      this.set({ phase: 'idle', lastSyncedAt: this.now() });
    } catch (err) {
      this.set({
        ...this.status,
        phase: isNetworkError(err) ? 'offline' : 'error',
        error: String((err as Error)?.message ?? err),
      });
    }
  }
}

/** How long a change may sit in the queue before the app mentions it. */
export const QUIET_WAIT_MS = 4000;

/**
 * True while the only thing to say is "changes waiting" and sending is going fine.
 * Every edit passes through this for a moment, so the app holds the message back
 * unless it lasts. Offline, a sync problem or a choice to make is never held back.
 */
export function isRoutineWait(data: AppData, status: SyncStatus): boolean {
  if (status.phase === 'offline' || status.phase === 'error') return false;
  return waitingCount(data) > 0 && conflictCount(data) === 0;
}

/** "3 changes waiting to sync", and so on. Empty when there is nothing to say. */
export function statusLine(data: AppData, status: SyncStatus): string {
  const waiting = waitingCount(data);
  const held = conflictCount(data);
  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting to sync`);
  if (held > 0) parts.push(`${held} ${held === 1 ? 'change needs' : 'changes need'} your choice`);
  if (status.phase === 'offline') parts.unshift('Offline');
  if (status.phase === 'error') parts.unshift('Sync problem');
  return parts.join(' · ');
}
