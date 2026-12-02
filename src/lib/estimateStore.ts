// Where the Estimate tab keeps its draft: on this device only, outside the
// synced data. Nothing here reaches the database or a backup file.

import { emptyDraft, type Draft } from './estimate';

const DRAFT_KEY = 'house-budget.estimate.draft';

function read<T>(key: string, fallback: T, ok: (v: unknown) => boolean): T {
  try {
    const text = globalThis.localStorage?.getItem(key);
    if (!text) return fallback;
    const value: unknown = JSON.parse(text);
    return ok(value) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* private window or full: the draft lives for this visit only */ }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Only the current kind of draft is read: an older one (bills moved, not placed) starts again blank. */
const isDraft = (v: unknown): boolean => isObject(v) && v.v === 2 && isObject(v.placed) && isObject(v.income);

let draft: Draft = read<Draft>(DRAFT_KEY, emptyDraft(), isDraft);
const listeners = new Set<() => void>();

export const estimateStore = {
  get: (): Draft => draft,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  set(change: (draft: Draft) => Draft): void {
    const next = change(draft);
    if (next === draft) return;
    draft = next;
    write(DRAFT_KEY, draft);
    for (const fn of listeners) fn();
  },
};
