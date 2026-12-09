import { useState } from 'react';
import { upsert } from '../lib/actions';
import { toInput } from '../lib/money';
import { waitingCount } from '../lib/remote/engine';
import { statusLine } from '../lib/remote/syncer';
import { fmtInstant } from '../lib/sync';
import { setTipsTarget, tipsTarget, tipTabs } from '../lib/tips';
import { BankCard } from '../ui/BankCard';
import { SyncCards } from '../ui/SyncCards';
import { useApp } from '../ui/ctx';
import { FormBody, money, str, type FormSpec } from '../ui/Form';
import { confirmSpec, snapshotSpec } from '../ui/forms';

export function Settings() {
  const ctx = useApp();
  const { data } = ctx;
  // the first paycheck that is not a weekly check-and-tips pair: the one whose money lands before its dated day
  const early = data.streams.find((s) => !s.archived && !s.role);
  const [formKey, setFormKey] = useState(0);

  const forecastSpec: FormSpec = {
    title: 'Forecast',
    fields: [
      { key: 'horizon', label: 'Forecast horizon (days)', type: 'number' },
      { key: 'cushion', label: 'Warning cushion (warn when the balance drops below this)', type: 'money' },
      ...(early ? [{ key: 'offset', label: `${early.label}: lands this many days before the dated payday`, type: 'number' as const }] : []),
      { key: 'everyday', label: 'Include everyday spending in forecast', type: 'toggle' },
      { key: 'daily', label: 'Everyday spending a day', type: 'money' },
      {
        key: 'dailyStatus', label: 'The daily amount is', type: 'select',
        options: [{ value: 'estimate', label: 'Estimate' }, { value: 'confirmed', label: 'Confirmed (I checked it)' }],
      },
    ],
    values: {
      horizon: String(data.settings.horizonDays), cushion: toInput(data.settings.cushionCents),
      offset: String(early?.landOffsetDays ?? 0), everyday: data.settings.includeEveryday,
      daily: toInput(data.settings.everydayDailyCents), dailyStatus: data.settings.everydayStatus,
    },
    submitLabel: 'Save forecast settings',
    onSubmit: (v) => {
      const horizon = Number(str(v.horizon));
      const offset = Number(str(v.offset) || '0');
      if (horizon < 14 || horizon > 365) return 'Horizon: enter 14 to 365 days.';
      if (offset < 0 || offset > 6) return 'Days before: enter 0 to 6.';
      ctx.update((d) => {
        const next = {
          ...d,
          settings: {
            ...d.settings, horizonDays: horizon, cushionCents: Math.abs(money(v.cushion)),
            includeEveryday: v.everyday === true, everydayDailyCents: Math.abs(money(v.daily)),
            everydayStatus: str(v.dailyStatus) as 'estimate' | 'confirmed',
          },
        };
        return early ? upsert(next, 'streams', { ...early, landOffsetDays: offset }) : next;
      });
      ctx.toast('Forecast settings saved');
    },
  };

  const tabs = tipTabs(data);
  const tipsSpec: FormSpec = {
    title: 'Tips',
    fields: [{
      key: 'tab', label: 'New tips go to', type: 'select', optional: true,
      options: [{ value: '', label: 'Nowhere: a log only' }, ...tabs.map((t) => ({ value: t.id, label: `${t.name} spending tab` }))],
    }],
    values: { tab: tipsTarget(data)?.id ?? '' },
    submitLabel: 'Save',
    onSubmit: (v) => {
      ctx.update((d) => setTipsTarget(d, str(v.tab) || undefined));
      ctx.toast('Tips setting saved');
    },
  };

  return (
    <div className="grid two">
      <div className="stack">
        <section className="card">
          <h2>Forecast</h2>
          <FormBody key={formKey} spec={forecastSpec} onDone={() => setFormKey((k) => k + 1)} />
        </section>
        {tabs.length > 0 && (
          <section className="card" data-testid="tips-setting">
            <h2>Tips</h2>
            <p className="note">
              Tips you log can add to one spending tab once the money has arrived. They are never counted as income, and
              you can take unspent tips back out of the tab. Tips already logged keep where they go.
            </p>
            <FormBody key={`tips${formKey}${tipsTarget(data)?.id ?? ''}`} spec={tipsSpec} onDone={() => setFormKey((k) => k + 1)} />
          </section>
        )}
      </div>

      <div className="stack">
        {ctx.session && (
          <section className="card" data-testid="account-card">
            <h2>Sign-in and sync</h2>
            <p className="note">
              Signed in as {ctx.session.email}. The household’s data is kept in the database and a copy is kept on this
              device, so the app opens and takes edits offline. Edits made offline are sent when the connection is back.
            </p>
            <div className="sub" data-testid="sync-detail" style={{ marginBottom: 10 }}>
              {statusLine(data, ctx.session.status) || 'Everything is synced.'}
              {ctx.session.status.lastSyncedAt ? ` Last synced ${fmtInstant(ctx.session.status.lastSyncedAt)}.` : ''}
              {ctx.session.status.phase === 'error' && ctx.session.status.error ? ` (${ctx.session.status.error})` : ''}
            </div>
            <div className="btns">
              <button type="button" className="btn" onClick={() => { ctx.syncNow(); ctx.toast('Syncing'); }}>Sync now</button>
              <button
                type="button" className="btn danger"
                onClick={() =>
                  ctx.openForm(
                    confirmSpec(
                      'Sign out?',
                      waitingCount(data) > 0
                        ? `${waitingCount(data)} changes have not been sent yet. They stay on this device and are sent the next time you sign in here.`
                        : 'The copy on this device stays, hidden behind the sign-in.',
                      'Sign out',
                      () => ctx.session?.signOut(),
                    ),
                  )
                }
              >
                Sign out
              </button>
            </div>
          </section>
        )}
        {ctx.session && <BankCard />}
        <SyncCards />

        <section className="card">
          <h2>Categories</h2>
          <p className="note">Add, rename, recolor, reorder or archive categories.</p>
          <button type="button" className="btn block" onClick={() => ctx.go('categories')}>Manage categories</button>
        </section>

        <section className="card">
          <h2>Import bank CSV</h2>
          <p className="note">
            Bring in a bank export as actual spending and income. Account and card number columns are never stored,
            and digits in descriptions are masked.
          </p>
          <button type="button" className="btn block" onClick={() => ctx.go('import')}>Import a CSV or manage layouts</button>
        </section>

        <section className="card">
          <h2>About the starting figures</h2>
          <p className="note">
            {data.snapshot.label ? `The starting figures are ${data.snapshot.label}. ` : ''}
            Anything marked “estimate” or “confirm” stays marked until you edit it and set it to confirmed.
            Household money only.
          </p>
          <div className="btns">
            <button type="button" className="btn" onClick={() => ctx.openForm(snapshotSpec(ctx))}>Replace snapshot</button>
          </div>
        </section>
      </div>
    </div>
  );
}
