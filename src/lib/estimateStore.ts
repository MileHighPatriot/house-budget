// Where the Estimate tab keeps its draft: on this device only, outside the
// synced data. Nothing here reaches the database or a backup file.

import { emptyDraft, type Draft } from './estimate';

const DRAFT_KEY = 'house-budget.estimate.draft';
const MUST_KEY = 'house-budget.estimate.must';

export interface EstimateState {
  draft: Draft;
  /** Have-to (true) or want-to (false), by bill id. A bill not listed uses the default. */
  must: Record<string, boolean>;
}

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
const isDraft = (v: unknown): boolean => isObject(v) && v.v === 1 && isObject(v.moves) && isObject(v.income);

let state: EstimateState = {
  draft: read<Draft>(DRAFT_KEY, emptyDraft(), isDraft),
  must: read<Record<string, boolean>>(MUST_KEY, {}, isObject),
};
const listeners = new Set<() => void>();
const emit = () => { for (const fn of listeners) fn(); };

export const estimateStore = {
  get: (): EstimateState => state,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  setDraft(change: (draft: Draft) => Draft): void {
    const draft = change(state.draft);
    if (draft === state.draft) return;
    state = { ...state, draft };
    write(DRAFT_KEY, draft);
    emit();
  },
  setMust(obligationId: string, must: boolean): void {
    state = { ...state, must: { ...state.must, [obligationId]: must } };
    write(MUST_KEY, state.must);
    emit();
  },
};
