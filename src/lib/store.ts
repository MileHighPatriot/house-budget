// One in-memory copy of the data, saved to the device after every change.

import { randomId } from './actions';
import { backupFileName, parseBackup, serializeBackup } from './backup';
import { emptyData } from './empty';
import { migrate } from './migrate';
import { enqueueChanges } from './remote/engine';
import { countChanges, markBackedUp, snooze } from './reminder';
import type { Storage } from './storage';
import { merge, nowInstant, replaceWith, stampChanges, type IncomingFile, type MergeResult } from './sync';
import type { AppData } from './types';

export interface OutgoingBackup { text: string; fileName: string }

export class Store {
  private data: AppData | null = null;
  private listeners = new Set<() => void>();
  private pending: Promise<void> = Promise.resolve();
  saveError: unknown = null;

  constructor(private storage: Storage, private now: () => string = nowInstant) {}

  /** Loads saved data. A device with nothing saved starts empty: no names, no amounts. */
  async init(): Promise<{ fresh: boolean }> {
    const saved = await this.storage.load();
    if (saved) {
      // older saved data is brought up to date, then saved in the new shape
      const current = migrate(saved, { stamp: this.now() });
      this.data = current;
      if (current !== saved) await this.storage.save(current);
      this.emit();
      return { fresh: false };
    }
    // the backup reminder counts from the day the app was set up
    this.data = emptyData(randomId(), this.now());
    await this.storage.save(this.data);
    this.emit();
    return { fresh: true };
  }

  get = (): AppData | null => this.data;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** An edit made on this device. Changed records are stamped; removed ones leave a tombstone. */
  update(change: (data: AppData) => AppData): void {
    if (!this.data) return;
    const { data, changes } = stampChanges(this.data, change(this.data), this.now());
    this.set(enqueueChanges(this.data, changes > 0 ? countChanges(data, changes) : data));
  }

  /** Changes that are about this device only (its name, its reminder), not records. */
  updateDevice(change: (data: AppData) => AppData): void {
    if (!this.data) return;
    let next = change(this.data);
    if (next.device.name !== this.data.device.name) next = { ...next, device: { ...next.device, updatedAt: this.now() } };
    this.set(enqueueChanges(this.data, next));
  }

  /** A change that came from the database, or about the database: saved as is, never stamped or queued. */
  applyRemote(change: (data: AppData) => AppData): void {
    if (!this.data) return;
    const next = change(this.data);
    if (next !== this.data) this.set(next);
  }

  /** The file to send to the other phone, or to keep as a backup. */
  makeBackup(): OutgoingBackup {
    const at = this.now();
    return { text: serializeBackup(this.data!, at), fileName: backupFileName(this.data!.device.name, at) };
  }

  /** A backup was sent or exported: the reminder starts counting again. */
  backedUp(): void {
    if (this.data) this.set(markBackedUp(this.data, this.now()));
  }

  /** "Later" on the reminder: quiet for a day. */
  snoozeReminder(): void {
    if (this.data) this.set(snooze(this.data, this.now()));
  }

  /** Reads a received file and works out what a merge would do. Nothing changes yet. */
  preview(text: string): { ok: true; file: IncomingFile; result: MergeResult } | { ok: false; error: string } {
    const parsed = parseBackup(text, this.data ?? undefined);
    if (!parsed.ok) return parsed;
    return { ok: true, file: parsed.file, result: merge(this.data!, parsed.file, this.now()) };
  }

  /** Merge: newer wins per record. Returns the conflicts to show. */
  merge(file: IncomingFile): MergeResult {
    const result = merge(this.data!, file, this.now());
    this.set(enqueueChanges(this.data!, result.data));
    return result;
  }

  /** Replace: this device becomes a copy of the file. Returns a backup of what was here, to undo with. */
  replace(file: IncomingFile): OutgoingBackup {
    const undo = this.makeBackup();
    this.set(enqueueChanges(this.data!, replaceWith(this.data!, file, this.now())));
    return undo;
  }

  /** Resolves when every change so far is on the device. */
  flush(): Promise<void> {
    return this.pending;
  }

  private set(next: AppData): void {
    this.data = next;
    this.emit();
    // hand the save to the device now; saves are written in the order they are made
    const saved = this.storage.save(next).catch((err) => { this.saveError = err; });
    this.pending = this.pending.then(() => saved);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
