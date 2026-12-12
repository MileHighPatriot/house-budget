import { useCallback, useEffect, useState } from 'react';
import { bankCall, bankLine, openBankSignIn, type Bank, type BankStatus } from '../lib/bank';
import { takePurchases } from '../lib/bankPurchases';
import { fmtDay } from '../lib/dates';
import { autoLogText } from '../lib/tabCharges';
import { fmt } from '../lib/money';
import { fmtInstant } from '../lib/sync';
import { ChargesSynced } from './ChargesSynced';
import { useApp } from './ctx';
import { confirmSpec } from './forms';

/** Settings card: connect a bank so it reports the balance. Shown only when the server side is set up. */
export function BankCard() {
  const ctx = useApp();
  const appAccountId = ctx.data.accounts[0]?.id;
  const [status, setStatus] = useState<BankStatus | null>(null);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let cancelled = false;
    bankCall('status').then((s) => { if (!cancelled) setStatus(s); }).catch(() => undefined); // not set up: no card
    return () => { cancelled = true; };
  }, []);

  const run = useCallback(async (label: string, work: () => Promise<BankStatus | null>) => {
    setBusy(label);
    setProblem('');
    try {
      const next = await work();
      if (next) {
        setStatus(next);
        let moved = false;
        if (next.purchases) {
          const feed = next.purchases;
          let said = '';
          ctx.update((d) => {
            const took = takePurchases(d, feed, ctx.today);
            moved = took.added + took.changed + took.removed + took.replaced + took.logged.length > 0;
            said = autoLogText(took.logged);
            return moved ? took.data : d;
          });
          if (said) ctx.toast(said);
        }
        if (next.wrote || moved) ctx.syncNow();
      }
    } catch (err) {
      setProblem(String((err as Error).message ?? err));
    } finally {
      setBusy('');
    }
  }, [ctx]);

  if (!status) return null;

  const connect = () => run('Opening the bank sign-in', async () => {
    const { linkToken } = await bankCall('link-token');
    const done = await openBankSignIn(linkToken!);
    if (!done) return null;
    setBusy('Getting balances');
    return bankCall('connect', done);
  });
  const signInAgain = (bank: Bank) => run('Opening the bank sign-in', async () => {
    const { linkToken } = await bankCall('link-token', { bankId: bank.id });
    const done = await openBankSignIn(linkToken!);
    if (!done) return null;
    return bankCall('signed-in-again', { bankId: bank.id, appAccountId });
  });

  return (
    <section className="card" data-testid="bank-card">
      <h2>Bank balances</h2>
      <p className="note">
        Connect a bank and it reports your balance, and the charges and deposits of the accounts you tick, so you do
        not type them in. You sign in on the bank link service’s
        own screen: this app never sees your bank password or any account number. Easiest on a computer.
      </p>
      {status.banks.map((bank) => (
        <div key={bank.id} className="stack" style={{ marginBottom: 14 }} data-testid="bank">
          <div className="row between">
            <span className="strong">{bank.name}</span>
            <button
              type="button" className="btn ghost" disabled={!!busy}
              onClick={() =>
                ctx.openForm(confirmSpec(
                  `Disconnect ${bank.name}?`,
                  'The app stops getting balances from this bank. Your balance stays as it is now, and you can type it in again.',
                  'Disconnect',
                  () => { void run('Disconnecting', () => bankCall('disconnect', { bankId: bank.id })); },
                ))
              }
            >
              Disconnect
            </button>
          </div>
          {bank.needsSignIn && (
            <div className="row between">
              <span className="sub">This bank wants you to sign in again.</span>
              <button type="button" className="btn primary" disabled={!!busy} onClick={() => signInAgain(bank)}>Sign in again</button>
            </div>
          )}
          {bank.accounts.map((account) => (
            <button
              key={account.id} type="button" role="switch" className="switch" disabled={!!busy}
              aria-checked={account.counts}
              onClick={() => run('Saving', () => bankCall('set-counts', { accountId: account.id, counts: !account.counts, appAccountId }))}
            >
              <span>
                {account.label || 'Account'}{account.kind ? ` (${account.kind})` : ''}
                <span className="sub"> {account.cents === null ? 'no balance given' : fmt(account.cents)}</span>
              </span>
              <i />
            </button>
          ))}
        </div>
      ))}
      <div className="sub" data-testid="bank-detail" style={{ marginBottom: 10 }}>
        {busy ? `${busy}…` : bankLine(status) || 'No bank is connected.'}
        {!busy && status.refreshedAt ? ` Last checked ${fmtInstant(status.refreshedAt)}.` : ''}
        {!busy && status.lastError ? ` (${status.lastError})` : ''}
      </div>
      <ChargesSynced />
      {problem && <p className="note" role="alert">{problem}</p>}
      {status.purchaseError && <p className="note" role="alert">Charges could not be read: {status.purchaseError}</p>}
      {status.purchases && (
        <details data-testid="bank-purchases" style={{ marginBottom: 10 }}>
          <summary className="sub">
            Charges and deposits since {fmtDay(status.purchases.since)} ({status.purchases.rows.length}). Use a word from a line as a spending tab’s match word.
          </summary>
          {status.purchases.rows.length === 0 && <p className="note">The bank reported none yet. A new connection can take a day.</p>}
          <ul className="list">
            {[...status.purchases.rows].reverse().map((p) => (
              <li key={p.id} className="row between" data-purchase={p.id}>
                <span className="sub grow">{fmtDay(p.date)} · {p.description || 'no description'}{p.at ? ` · ${fmtInstant(p.at)}` : ''}{p.pending ? ' · pending' : ''}</span>
                <span className={`num${p.cents < 0 ? ' pos' : ''}`}>{p.cents < 0 ? `+${fmt(-p.cents)}` : fmt(p.cents)}</span>
              </li>
            ))}
          </ul>
          <p className="note">Each one is kept as an entry. A purchase that matches a spending tab also goes on that tab.</p>
        </details>
      )}
      <div className="btns">
        <button type="button" className="btn" disabled={!!busy} onClick={connect}>Connect a bank</button>
        {status.banks.length > 0 && (
          <button
            type="button" className="btn" disabled={!!busy}
            onClick={() => run('Checking the bank', () => bankCall('refresh', { force: true, appAccountId, purchases: true }))}
          >
            Refresh now
          </button>
        )}
      </div>
    </section>
  );
}
