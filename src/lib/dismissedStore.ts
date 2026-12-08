// Which warnings have been dismissed: kept on this device only, outside the
// synced data. Another phone or browser keeps its own list.

const KEY = 'house-budget.dismissed-warnings';

function read(): string[] {
  try {
    const text = globalThis.localStorage?.getItem(KEY);
    const value: unknown = text ? JSON.parse(text) : [];
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}
function write(ids: string[]): void {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(ids)); } catch { /* private window or full: remembered for this visit only */ }
}

let ids: string[] = read();
const listeners = new Set<() => void>();
const set = (next: string[]) => {
  ids = next;
  write(ids);
  for (const fn of listeners) fn();
};

export const dismissedStore = {
  get: (): string[] => ids,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  dismiss(id: string): void {
    if (!ids.includes(id)) set([...ids, id]);
  },
  /** Brings the given warnings back, or every one when no ids are given. */
  restore(only?: string[]): void {
    const next = only ? ids.filter((id) => !only.includes(id)) : [];
    if (next.length !== ids.length) set(next);
  },
};
