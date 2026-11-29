import { useState, type ReactNode } from 'react';
import { randomId } from '../lib/actions';
import { nowLocal } from '../lib/dates';
import { parseMoney } from '../lib/money';
import type { Store } from '../lib/store';
import { summarize, type DataSummary } from '../lib/summary';
import type { IncomingFile } from '../lib/sync';
import { fmtInstant } from '../lib/sync';
import type { AppData } from '../lib/types';

function SummaryTable({ summary, children }: { summary: DataSummary; children?: ReactNode }) {
  return (
    <table className="data" data-testid="setup-preview">
      <tbody>
        {children}
        <tr><th>Accounts</th><td>{summary.accounts.join(', ') || 'none'}</td></tr>
        <tr><th>Bills</th><td data-count="bills">{summary.bills}</td></tr>
        <tr><th>Paychecks</th><td data-count="paychecks">{summary.paychecks}</td></tr>
        <tr><th>Goals</th><td data-count="goals">{summary.goals}</td></tr>
        <tr><th>Categories</th><td data-count="categories">{summary.categories}</td></tr>
        <tr><th>Entries</th><td data-count="entries">{summary.entries}</td></tr>
        <tr><th>Marked “estimate” or “confirm”</th><td data-count="flagged">{summary.flagged} (they stay marked)</td></tr>
      </tbody>
    </table>
  );
}

function download(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Shown while there is no data: a household that has just been created, or a
 * build with no sign-in on a new device. Each choice is previewed and
 * confirmed, and can only be made while the household is still empty.
 */
export function Setup({ store, signedIn, onDone }: { store: Store; signedIn: boolean; onDone: (message: string) => void }) {
  const [incoming, setIncoming] = useState<{ file: IncomingFile } | { error: string } | null>(null);
  const [nickname, setNickname] = useState('');
  const [balance, setBalance] = useState('');
  const [error, setError] = useState('');

  const onFile = async (file: File | undefined) => {
    if (!file) return setIncoming(null);
    const preview = store.preview(await file.text());
    setIncoming(preview.ok ? { file: preview.file } : { error: preview.error });
  };
  const startBlank = () => {
    const cents = parseMoney(balance.trim() || '0');
    if (!nickname.trim()) return setError('Give the account a nickname, such as “Checking”.');
    if (cents === null) return setError('Enter the balance as dollars and cents.');
    store.update((d) => ({ ...d, accounts: [{ id: randomId(), nickname: nickname.trim(), balanceCents: cents, balanceAsOf: nowLocal(), note: '' }] }));
    onDone('Account added');
  };

  return (
    <main className="main" data-view="setup">
      <section className="card">
        <h2>{signedIn ? 'This household has no data yet' : 'Nothing here yet'}</h2>
        <p className="note">
          {signedIn
            ? 'Choose how to start. Whatever you choose is saved for the household, and the other phone gets it when it signs in.'
            : 'Choose how to start. Everything stays on this device.'}
        </p>
      </section>

      <section className="card" data-testid="setup-starter">
        <h2>Import starter data</h2>
        <p className="note">
          Pick the starter file (a House Budget backup file kept outside the app’s code). You see what is in it before anything is saved.
        </p>
        <label className="field">
          <span>Starter or backup file</span>
          <input type="file" accept="application/json,.json" data-testid="starter-file" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {incoming && 'error' in incoming && <p className="error" role="alert">{incoming.error}</p>}
        {incoming && 'file' in incoming && (
          <>
            <SummaryTable summary={summarize(incoming.file.data)}>
              <tr><th>Made</th><td>{fmtInstant(incoming.file.exportedAt)}</td></tr>
            </SummaryTable>
            <div className="btns" style={{ marginTop: 10 }}>
              <button
                type="button" className="btn primary" data-testid="starter-confirm"
                onClick={() => { store.replace(incoming.file); onDone('Starter data imported'); }}
              >
                Import this
              </button>
              <button type="button" className="btn ghost" onClick={() => setIncoming(null)}>Cancel</button>
            </div>
          </>
        )}
      </section>

      <section className="card" data-testid="setup-blank">
        <h2>Or start blank</h2>
        <p className="note">Add the account the bills are paid from. A nickname only: never an account or card number.</p>
        <label className="field">
          <span>Account nickname</span>
          <input type="text" value={nickname} placeholder="Checking" onChange={(e) => setNickname(e.target.value)} />
        </label>
        <label className="field">
          <span>Balance now</span>
          <input type="text" inputMode="decimal" value={balance} placeholder="0.00" onChange={(e) => setBalance(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="btn" onClick={startBlank}>Start blank</button>
      </section>
    </main>
  );
}

/**
 * Shown once, right after the first sign-in on a device that already holds
 * data from before sign-in existed.
 */
export function LegacyData({ data, householdEmpty, onUpload, onDiscard, backup }: {
  data: AppData;
  householdEmpty: boolean;
  onUpload: () => void;
  onDiscard: () => void;
  backup: () => { text: string; fileName: string };
}) {
  const [sure, setSure] = useState<'upload' | 'discard' | null>(null);
  const keep = () => { const b = backup(); download(b.text, b.fileName); onDiscard(); };
  return (
    <main className="main" data-view="legacy">
      <section className="card">
        <h2>This device already has budget data</h2>
        <p className="note">It was entered here before sign-in existed, and it is only on this device.</p>
        <SummaryTable summary={summarize(data)} />
      </section>
      {householdEmpty ? (
        <section className="card" data-testid="setup-upload">
          <h2>Upload this device’s data</h2>
          <p className="note">The household has no data yet. Uploading makes this device’s data the household’s. This can only be done while the household is empty.</p>
          {sure === 'upload' ? (
            <div className="btns">
              <button type="button" className="btn primary" data-testid="upload-confirm" onClick={onUpload}>Yes, upload it</button>
              <button type="button" className="btn ghost" onClick={() => setSure(null)}>Cancel</button>
            </div>
          ) : (
            <button type="button" className="btn primary" onClick={() => setSure('upload')}>Upload this device’s data</button>
          )}
        </section>
      ) : (
        <section className="card alert">
          <h2>The household already has data</h2>
          <p className="note">This device’s older data is not part of it and cannot be uploaded over it.</p>
        </section>
      )}
      <section className="card" data-testid="setup-discard">
        <h2>{householdEmpty ? 'Or leave it out' : 'Switch to the household’s data'}</h2>
        <p className="note">A backup of what is on this device downloads first, so nothing is lost. You can merge it in later from Settings with Receive backup.</p>
        {sure === 'discard' ? (
          <div className="btns">
            <button type="button" className="btn danger" onClick={keep}>Download the backup and switch</button>
            <button type="button" className="btn ghost" onClick={() => setSure(null)}>Cancel</button>
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => setSure('discard')}>
            {householdEmpty ? 'Do not upload it' : 'Download a backup, then use the household’s data'}
          </button>
        )}
      </section>
    </main>
  );
}
