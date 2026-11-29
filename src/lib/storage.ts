// All data lives on this device, in IndexedDB. Nothing is sent anywhere.

import type { AppData } from './types';

export interface Storage {
  load(): Promise<AppData | null>;
  save(data: AppData): Promise<void>;
}

const DB = 'house-budget';
const STORE = 'kv';
const KEY = 'data';

// One connection, opened once and kept. A save can then be handed to the
// browser right away, so closing the app straight after an edit does not lose it.
let connection: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      req.result.onclose = () => { connection = null; };
      resolve(req.result);
    };
    req.onerror = () => { connection = null; reject(req.error); };
  });
  return connection;
}

// A database write that is still in flight when the app is closed can be
// dropped by the browser. So each save is first written, synchronously, to a
// small journal in localStorage. It is removed once the database confirms the
// write, and replayed on the next start if the database missed it.
const JOURNAL = 'house-budget-journal';
const SEQ = 'seq';
let seq = 0;

function readJournal(): { seq: number; data: AppData } | null {
  try {
    const text = localStorage.getItem(JOURNAL);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export const deviceStorage: Storage = {
  async load() {
    const db = await open();
    const [data, stored] = await new Promise<[AppData | undefined, number | undefined]>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const a = tx.objectStore(STORE).get(KEY);
      const b = tx.objectStore(STORE).get(SEQ);
      tx.oncomplete = () => resolve([a.result, b.result]);
      tx.onerror = () => reject(tx.error);
    });
    seq = stored ?? 0;
    const journal = readJournal();
    if (journal && journal.seq > seq) {
      // the last save never reached the database: finish it now
      seq = journal.seq - 1;
      await deviceStorage.save(journal.data);
      return journal.data;
    }
    return data ?? null;
  },
  async save(data) {
    const mine = ++seq;
    try {
      localStorage.setItem(JOURNAL, JSON.stringify({ seq: mine, data }));
    } catch {
      // no room or no access: the database write below still happens
    }
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(data, KEY);
      tx.objectStore(STORE).put(mine, SEQ);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    try {
      if (readJournal()?.seq === mine) localStorage.removeItem(JOURNAL);
    } catch {
      // nothing to clean up
    }
  },
};

/** For tests. */
export function memoryStorage(initial: AppData | null = null): Storage & { saved: AppData | null; saves: number } {
  const box = {
    saved: initial,
    saves: 0,
    load: async () => (box.saved ? structuredClone(box.saved) : null),
    save: async (data: AppData) => { box.saved = structuredClone(data); box.saves += 1; },
  };
  return box;
}
