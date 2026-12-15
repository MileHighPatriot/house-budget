import { createContext, useContext } from 'react';
import type { SyncStatus } from '../lib/remote/syncer';
import type { Store } from '../lib/store';
import type { AppData, ISODate } from '../lib/types';
import type { ReactNode } from 'react';
import type { FormSpec } from './Form';

export type View = 'health' | 'home' | 'due' | 'estimate' | 'in' | 'out' | 'charts' | 'goals' | 'settings' | 'categories' | 'import' | 'entries';
export type QuickTab = 'expense' | 'income' | 'bill';

export interface Ctx {
  data: AppData;
  today: ISODate;
  store: Store;
  update: (change: (data: AppData) => AppData) => void;
  go: (view: View) => void;
  openForm: (spec: FormSpec) => void;
  /** Opens a sheet with any content. The content is rendered live, so it follows the data. */
  openSheet: (title: string, render: () => ReactNode) => void;
  openQuick: (tab?: QuickTab) => void;
  close: () => void;
  toast: (message: string) => void;
  /** True when this build signs in and syncs with the database. */
  signedIn: boolean;
  /** Who is signed in and how the sync is going. Null in a build with no sign-in. */
  session: { email: string; status: SyncStatus; signOut: () => void } | null;
  /** Sync with the database now (does nothing when not signed in). */
  syncNow: () => void;
}

export const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = (): Ctx => useContext(AppCtx);
