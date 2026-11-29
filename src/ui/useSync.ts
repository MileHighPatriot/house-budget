// Decides what a signed-in build shows: the login, a "getting your data"
// pause, a first-time choice, or the app. Also owns the running sync.

import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { emptyData, isEmpty } from '../lib/empty';
import { SyncController } from '../lib/remote/controller';
import { enqueueAll, householdIsEmpty, linkHousehold } from '../lib/remote/engine';
import { configured, findHousehold, supabase, supabaseRemote } from '../lib/remote/supabase';
import type { SyncStatus } from '../lib/remote/syncer';
import type { Store } from '../lib/store';
import { nowInstant } from '../lib/sync';
import type { AppData } from '../lib/types';

export type Gate =
  /** No sign-in in this build: everything stays on the device. */
  | { kind: 'local' }
  | { kind: 'loading'; message: string }
  | { kind: 'login' }
  | { kind: 'problem'; message: string; retry: () => void }
  | { kind: 'no-household'; email: string }
  /** The device holds data from before sign-in; a choice is needed before it joins. */
  | { kind: 'legacy'; householdEmpty: boolean; upload: () => void; discard: () => void }
  | { kind: 'ready'; email: string; status: SyncStatus };

const IDLE: SyncStatus = { phase: 'idle' };

export function useSync(store: Store, data: AppData | null): { gate: Gate; syncNow: () => void; signOut: () => void } {
  const [session, setSession] = useState<Session | null | undefined>(configured ? undefined : null);
  const [household, setHousehold] = useState<{ id: string } | 'none' | { error: string } | null>(null);
  const [legacy, setLegacy] = useState<{ householdEmpty: boolean } | null>(null);
  const [controller, setController] = useState<SyncController | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loaded = data !== null;
  const userId = session?.user.id;
  const linkedTo = data?.remote.householdId;
  const linkedRef = useRef(linkedTo);
  linkedRef.current = linkedTo;

  // who is signed in
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data: found }) => setSession(found.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => sub.subscription.unsubscribe();
  }, []);

  // which household they belong to (the cached one will do when offline)
  useEffect(() => {
    if (!supabase || !userId || !loaded) { setHousehold(null); return; }
    let cancelled = false;
    findHousehold(supabase, userId)
      .then((id) => { if (!cancelled) setHousehold(id ? { id } : 'none'); })
      .catch((err) => {
        if (cancelled) return;
        setHousehold(linkedRef.current ? { id: linkedRef.current } : { error: String(err?.message ?? err) });
      });
    return () => { cancelled = true; };
  }, [userId, loaded, attempt]);

  // join it, or stop and ask when this device holds data from before sign-in
  const householdId = household && typeof household === 'object' && 'id' in household ? household.id : null;
  useEffect(() => {
    if (!supabase || !householdId || !loaded) return;
    const current = store.get()!;
    const linked = current.remote.householdId;
    if (linked === householdId) { setLegacy(null); return; }
    if (linked || isEmpty(current)) {
      // another household's cache is never shown to this one
      store.applyRemote((d) => linkHousehold(linked ? { ...emptyData(d.device.id, nowInstant()), device: d.device } : d, householdId));
      return;
    }
    let cancelled = false;
    householdIsEmpty(supabaseRemote(supabase, householdId))
      .then((empty) => { if (!cancelled) setLegacy({ householdEmpty: empty }); })
      .catch(() => { if (!cancelled) setHousehold({ error: 'Could not reach the server.' }); });
    return () => { cancelled = true; };
  }, [householdId, loaded, linkedTo, store]);

  // run the sync while signed in and linked
  const live = Boolean(supabase && householdId && linkedTo === householdId);
  useEffect(() => {
    if (!live) return;
    const c = new SyncController(store, supabase!, householdId!);
    setController(c);
    void c.now();
    return () => { c.stop(); setController(null); };
  }, [live, householdId, store]);

  const status = useSyncExternalStore(
    useCallback((fn: () => void) => controller?.syncer.subscribe(fn) ?? (() => undefined), [controller]),
    () => controller?.syncer.getStatus() ?? IDLE,
  );

  const syncNow = useCallback(() => { void controller?.now(); }, [controller]);
  const signOut = useCallback(() => { void supabase?.auth.signOut(); }, []);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  let gate: Gate;
  if (!configured) gate = { kind: 'local' };
  else if (session === undefined || !loaded) gate = { kind: 'loading', message: '' };
  else if (session === null) gate = { kind: 'login' };
  else if (household === null) gate = { kind: 'loading', message: 'Signing in…' };
  else if (household === 'none') gate = { kind: 'no-household', email: session.user.email ?? '' };
  else if ('error' in household) gate = { kind: 'problem', message: 'Could not reach the server. Check the connection and try again.', retry };
  else if (linkedTo !== household.id) {
    gate = legacy
      ? {
          kind: 'legacy', householdEmpty: legacy.householdEmpty,
          upload: () => store.applyRemote((d) => enqueueAll(linkHousehold(d, household.id))),
          discard: () => store.applyRemote((d) => linkHousehold({ ...emptyData(d.device.id, nowInstant()), device: d.device }, household.id)),
        }
      : { kind: 'loading', message: 'Checking the household…' };
  } else if (isEmpty(data!) && !status.lastSyncedAt && status.phase !== 'offline' && status.phase !== 'error') {
    gate = { kind: 'loading', message: 'Getting the household’s data…' };
  } else if (isEmpty(data!) && !status.lastSyncedAt) {
    gate = { kind: 'problem', message: 'This device has no copy of the data yet and could not reach the server. Connect to the internet once and try again.', retry: syncNow };
  } else gate = { kind: 'ready', email: session.user.email ?? '', status };

  return { gate, syncNow, signOut };
}
