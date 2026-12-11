import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { today as todayNow } from './lib/dates';
import { isEmpty } from './lib/empty';
import { heldConflicts } from './lib/remote/engine';
import { refreshBalances } from './lib/bank';
import { takePurchases, wantsPurchases } from './lib/bankPurchases';
import { autoLog, autoLogText } from './lib/tabCharges';
import { isRoutineWait, QUIET_WAIT_MS, statusLine } from './lib/remote/syncer';
import { deviceStorage } from './lib/storage';
import { Store } from './lib/store';
import { Categories } from './screens/Categories';
import { Charts } from './screens/Charts';
import { ComingIn } from './screens/ComingIn';
import { Due } from './screens/Due';
import { Entries } from './screens/Entries';
import { Estimate } from './screens/Estimate';
import { Goals } from './screens/Goals';
import { GoingOut } from './screens/GoingOut';
import { Home } from './screens/Home';
import { ImportCsv } from './screens/ImportCsv';
import { Login } from './screens/Login';
import { Settings } from './screens/Settings';
import { LegacyData, Setup } from './screens/Setup';
import { AppCtx, type Ctx, type QuickTab, type View } from './ui/ctx';
import type { FormSpec } from './ui/Form';
import { FormSheet, QuickAdd, Sheet } from './ui/Sheet';
import { ConflictList, ReminderBanner } from './ui/SyncCards';
import { useSync } from './ui/useSync';
import { Clock, Led, Tape, Ticker, useMission } from './mission/Mission';
import type { AppData, ISODate } from './lib/types';

const store = new Store(deviceStorage);
const ready = store.init();

const TABS: { view: View; label: string; icon: string }[] = [
  { view: 'home', label: 'Home', icon: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { view: 'due', label: 'Due', icon: 'M5 4h14a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm-1 6h16M8 2v4m8-4v4' },
  { view: 'estimate', label: 'Estimate', icon: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v12h-4z' },
  { view: 'in', label: 'In', icon: 'M12 3v13m0 0l-5-5m5 5l5-5M4 21h16' },
  { view: 'out', label: 'Out', icon: 'M12 16V3m0 0L7 8m5-5l5 5M4 21h16' },
  { view: 'charts', label: 'Charts', icon: 'M4 20V4m0 16h16M8 16l4-5 3 3 5-7' },
];
const TITLES: Record<View, string> = {
  home: 'House Budget', due: 'Due', estimate: 'Estimate', in: 'Coming in', out: 'Going out', charts: 'Charts', goals: 'Goals', settings: 'Settings', categories: 'Categories', import: 'Import bank CSV', entries: 'Entries',
};
const VIEWS = Object.keys(TITLES) as View[];
const viewFromHash = (): View => {
  const v = window.location.hash.replace(/^#\/?/, '') as View;
  return VIEWS.includes(v) ? v : 'home';
};

type SheetState =
  | { kind: 'form'; spec: FormSpec }
  | { kind: 'quick'; tab: QuickTab }
  | { kind: 'custom'; title: string; render: () => ReactNode }
  | null;

/** The top of every screen: where you are, how the data is doing, and what is coming up. */
function Deck({ data, today, title, view, go, sync }: {
  data: AppData; today: ISODate; title: string; view: View; go: (v: View) => void;
  sync: { light: 'green' | 'amber' | 'red'; text: string };
}) {
  const model = useMission(data, today);
  const short = model.days.find((d) => d.shortfall);
  return (
    <>
      <header className="top">
        <div className="top-row">
          <span className="top-brand" aria-hidden="true">HOUSE BUDGET</span>
          <h1>{title}</h1>
          <button type="button" className="btn ghost" aria-current={view === 'goals' ? 'page' : undefined} onClick={() => go('goals')}>
            Goals
          </button>
          <button type="button" className="btn ghost" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => go('settings')}>
            Settings
          </button>
        </div>
        <div className="top-status">
          <span><Led light={sync.light} label="data" /> {sync.text}</span>
          <span><Led light={short ? 'red' : 'green'} label="forecast" /> {short ? `Short ${short.date.slice(5).replace('-', '/')}` : 'No shortfall'}</span>
          <Clock />
        </div>
      </header>
      <Ticker model={model} onPick={() => go('due')} />
      <Tape model={model} />
    </>
  );
}

export function App() {
  const data = useSyncExternalStore(store.subscribe, store.get);
  const [failed, setFailed] = useState('');
  const [view, setView] = useState<View>(viewFromHash);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [toast, setToast] = useState('');
  const [today, setToday] = useState(() => todayNow());
  const { gate, syncNow, signOut } = useSync(store, data);

  useEffect(() => { ready.catch((err) => setFailed(String(err?.message ?? err))); }, []);
  useEffect(() => {
    const onHash = () => { setView(viewFromHash()); window.scrollTo(0, 0); };
    const refresh = () => setToday(todayNow());
    window.addEventListener('hashchange', onHash);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  // every edit waits a moment before it is sent: only mention it when it lasts
  const routineWait = !!data && gate.kind === 'ready' && isRoutineWait(data, gate.status);
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    if (!routineWait) { setWaitedLong(false); return; }
    const t = window.setTimeout(() => setWaitedLong(true), QUIET_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [routineWait]);

  // a connected bank reports the balance: ask when the app opens or comes back to the front
  const mainAccountId = data?.accounts[0]?.id;
  const signedIn = gate.kind === 'ready';
  const wantsPurchasesNow = useRef(false);
  wantsPurchasesNow.current = !!data && wantsPurchases(data);
  useEffect(() => {
    if (!signedIn || !mainAccountId) return;
    const ask = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      void refreshBalances(mainAccountId, wantsPurchasesNow.current).then(({ wrote, purchases }) => {
        let moved = false;
        if (purchases) {
          let said = '';
          // purchases at a spending tab's stores go on the tab as the bank reports them
          store.update((d) => {
            const took = takePurchases(d, purchases, todayNow());
            moved = took.added + took.changed + took.removed + took.logged.length > 0;
            said = autoLogText(took.logged);
            return moved ? took.data : d;
          });
          if (said) setToast(said);
        }
        if (wrote || moved) syncNow();
      });
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, [signedIn, mainAccountId, syncNow]);

  // a purchase the server saved arrives by sync, not yet on a tab: put it on its week
  const loose = useMemo(() => (data && signedIn ? autoLog(data, today).logged.length : 0), [data, signedIn, today]);
  useEffect(() => {
    if (!loose) return;
    let said = '';
    store.update((d) => {
      const auto = autoLog(d, todayNow());
      said = autoLogText(auto.logged);
      return auto.logged.length ? auto.data : d;
    });
    if (said) setToast(said);
  }, [loose]);

  const go = useCallback((v: View) => { window.location.hash = `/${v}`; }, []);
  const close = useCallback(() => setSheet(null), []);
  const ctx = useMemo<Ctx | null>(
    () =>
      data && {
        data, today, store,
        update: (change) => store.update(change),
        go, close,
        openForm: (spec) => setSheet({ kind: 'form', spec }),
        openSheet: (title, render) => setSheet({ kind: 'custom', title, render }),
        openQuick: (tab = 'expense') => setSheet({ kind: 'quick', tab }),
        toast: setToast,
        signedIn: gate.kind === 'ready',
        session: gate.kind === 'ready' ? { email: gate.email, status: gate.status, signOut } : null,
        syncNow,
      },
    [data, today, go, close, gate, syncNow, signOut],
  );

  if (failed) {
    return (
      <main className="main">
        <section className="card alert">
          <h2>Could not open the saved data</h2>
          <p className="sub">{failed}</p>
        </section>
      </main>
    );
  }
  if (!ctx) return <main className="main" aria-busy="true" />;

  // signed out: the login and nothing else
  if (gate.kind === 'login') return <Login />;
  if (gate.kind === 'loading') {
    return <main className="main" aria-busy="true" data-view="loading"><p className="sub" style={{ textAlign: 'center', marginTop: '20vh' }}>{gate.message}</p></main>;
  }
  if (gate.kind === 'problem' || gate.kind === 'no-household') {
    return (
      <main className="main" data-view={gate.kind}>
        <section className="card alert" style={{ maxWidth: 480, margin: '10vh auto 0' }}>
          <h2>{gate.kind === 'problem' ? 'Could not get the data' : 'This sign-in is not in a household yet'}</h2>
          <p className="note">
            {gate.kind === 'problem'
              ? gate.message
              : `${gate.email} is signed in, but has not been added to the household. Add the member in the database (see the README), then try again.`}
          </p>
          <div className="btns">
            {gate.kind === 'problem' && <button type="button" className="btn primary" onClick={gate.retry}>Try again</button>}
            <button type="button" className="btn" onClick={signOut}>Sign out</button>
          </div>
        </section>
      </main>
    );
  }
  if (gate.kind === 'legacy') {
    return <LegacyData data={ctx.data} householdEmpty={gate.householdEmpty} onUpload={gate.upload} onDiscard={gate.discard} backup={() => store.makeBackup()} />;
  }
  if (isEmpty(ctx.data)) {
    return (
      <>
        <Setup store={store} signedIn={gate.kind === 'ready'} onDone={setToast} />
        {gate.kind === 'ready' && <p className="sub" style={{ textAlign: 'center' }}><button type="button" className="btn ghost" onClick={signOut}>Sign out</button></p>}
        {toast && <div className="toast" role="status">{toast}</div>}
      </>
    );
  }
  const syncLine = gate.kind === 'ready' && !(routineWait && !waitedLong) ? statusLine(ctx.data, gate.status) : '';
  const held = gate.kind === 'ready' ? heldConflicts(ctx.data) : [];

  return (
    <AppCtx.Provider value={ctx}>
      <Deck
        data={ctx.data} today={today} title={TITLES[view]} view={view} go={go}
        sync={
          gate.kind !== 'ready' ? { light: 'amber', text: 'On this device' }
          : held.length ? { light: 'red', text: 'Needs your choice' }
          : gate.status.phase === 'offline' ? { light: 'amber', text: 'Offline' }
          : gate.status.phase === 'error' ? { light: 'red', text: 'Sync problem' }
          : { light: 'green', text: 'Synced' }
        }
      />
      <main className="main" data-view={view}>
        {syncLine && (
          <section className={`card tight ${held.length ? 'banner' : 'quiet'}`} role="status" data-testid="sync-status">
            <div className="row between">
              <span className="strong">{syncLine}</span>
              {held.length > 0 && (
                <button
                  type="button" className="btn primary"
                  onClick={() => ctx.openSheet('Changed on two devices', () => <ConflictList held conflicts={heldConflicts(store.get()!)} onDone={close} />)}
                >
                  Review
                </button>
              )}
            </div>
          </section>
        )}
        <ReminderBanner />
        {view === 'home' && <Home />}
        {view === 'due' && <Due />}
        {view === 'estimate' && <Estimate />}
        {view === 'in' && <ComingIn />}
        {view === 'out' && <GoingOut />}
        {view === 'charts' && <Charts />}
        {view === 'goals' && <Goals />}
        {view === 'settings' && <Settings />}
        {view === 'categories' && <Categories />}
        {view === 'import' && <ImportCsv />}
        {view === 'entries' && <Entries />}
      </main>
      <button type="button" className="fab" aria-label="Quick add" onClick={() => ctx.openQuick()}>+</button>
      <nav className="tabbar" aria-label="Sections">
        {TABS.map((t) => (
          <button key={t.view} type="button" className="tab" aria-current={view === t.view ? 'page' : undefined} onClick={() => go(t.view)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={t.icon} />
            </svg>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      {sheet?.kind === 'form' && <FormSheet spec={sheet.spec} />}
      {sheet?.kind === 'quick' && <QuickAdd start={sheet.tab} />}
      {sheet?.kind === 'custom' && <Sheet title={sheet.title}>{sheet.render()}</Sheet>}
      {toast && <div className="toast" role="status">{toast}</div>}
    </AppCtx.Provider>
  );
}
