import { useState } from 'react';
import { reminderState, reminderText } from '../lib/reminder';
import type { OutgoingBackup } from '../lib/store';
import { fieldDiff, type DiffRow } from '../lib/diff';
import { applyChoices, conflictKey, fmtInstant, nowInstant, type Choice, type Conflict, type IncomingFile, type MergeResult } from '../lib/sync';
import { resolveConflicts } from '../lib/remote/engine';
import { useApp, type Ctx } from './ctx';
import { FormBody, str } from './Form';
import { confirmSpec } from './forms';

function download({ text, fileName }: OutgoingBackup): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Opens the share sheet with the backup file (AirDrop, Messages, Files). Downloads it where sharing files is not supported. */
export async function sendBackup(ctx: Ctx): Promise<void> {
  const backup = ctx.store.makeBackup();
  const file = new File([backup.text], backup.fileName, { type: 'application/json' });
  if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'House Budget backup' });
      ctx.store.backedUp();
      ctx.toast('Backup sent');
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return; // closed the share sheet
    }
  }
  download(backup);
  ctx.store.backedUp();
  ctx.toast('Backup downloaded');
}

/** "Last synced with My iPhone: Sun Nov 29, 8:15 PM", one line per other device. */
export function LastSynced() {
  const { data } = useApp();
  const peers = Object.entries(data.sync.peers);
  return (
    <div className="sub" data-testid="last-synced">
      {peers.length === 0
        ? 'Last received a backup file: never'
        : peers.map(([id, p]) => <div key={id}>Last received a backup from {p.name || 'an older backup'}: {fmtInstant(p.at)}</div>)}
    </div>
  );
}

/** "It has been 8 days and 31 changes since your last backup. Send backup?" */
export function ReminderBanner() {
  const ctx = useApp();
  const state = reminderState(ctx.data, nowInstant());
  if (!state.due) return null;
  return (
    <section className="card tight banner" role="status" data-testid="backup-reminder">
      <p className="strong">{reminderText(state)}</p>
      <div className="btns" style={{ marginTop: 8 }}>
        <button type="button" className="btn primary" onClick={() => sendBackup(ctx)}>Send</button>
        <button type="button" className="btn" onClick={() => ctx.store.snoozeReminder()}>Later</button>
        <button type="button" className="btn ghost" onClick={() => ctx.go('settings')}>Reminder settings</button>
      </div>
    </section>
  );
}

function Version({ title, device, at, picked, rows, side }: {
  title: string; device: string; at: string; picked: boolean; rows: DiffRow[]; side: 'mine' | 'theirs';
}) {
  return (
    <div className={`version${picked ? ' picked' : ''}`} data-side={side}>
      <div className="strong">{title}</div>
      <div className="sub">{device} · changed {fmtInstant(at)}</div>
      <dl>
        {rows.map((r) => (
          <div key={r.key} className={r.changed ? 'changed' : undefined} data-field={r.key} data-changed={r.changed}>
            <dt>{r.label}</dt>
            <dd>{r[side]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Conflicts, each opened side by side, with the choices applied together.
 * After a file merge the newer version is already kept unless I switch it.
 * For live sync ("held") nothing is chosen for me: each one waits for a tap.
 */
export function ConflictList({ conflicts, onDone, held = false }: { conflicts: Conflict[]; onDone: () => void; held?: boolean }) {
  const ctx = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const choiceOf = (c: Conflict): Choice | undefined => choices[conflictKey(c)] ?? (held ? undefined : c.kept);
  const setAll = (choice: Choice) => setChoices(Object.fromEntries(conflicts.map((c) => [conflictKey(c), choice])));
  const switching = conflicts.filter((c) => choiceOf(c) !== c.kept).length;
  const chosen = conflicts.filter((c) => choiceOf(c)).length;
  if (conflicts.length === 0) {
    return <div className="day-detail" data-testid="conflicts"><div className="strong">{held ? 'Nothing is waiting for a choice.' : 'Merged. No conflicts left to settle.'}</div></div>;
  }
  return (
    <div className="day-detail" data-testid="conflicts">
      <div className="strong">
        {held
          ? `${conflicts.length} ${conflicts.length === 1 ? 'item was' : 'items were'} changed here and on another device.`
          : `Merged. ${conflicts.length} ${conflicts.length === 1 ? 'conflict' : 'conflicts'}: changed on both devices since the last sync.`}
      </div>
      <p className="sub">
        {held
          ? 'Nothing has been chosen for you. Tap one to compare the two versions, pick which to keep, then tap Apply. Until then this device keeps showing its own version and the other device keeps its own.'
          : 'The newer change is kept unless you choose otherwise. Tap one to compare the two versions. Nothing changes until you tap Apply.'}
      </p>
      <div className="btns" style={{ margin: '8px 0' }}>
        <button type="button" className="btn" onClick={() => setAll('mine')}>Keep all mine</button>
        <button type="button" className="btn" onClick={() => setAll('theirs')}>Keep all theirs</button>
      </div>
      <ul className="list">
        {conflicts.map((c) => {
          const key = conflictKey(c);
          const choice = choiceOf(c);
          const rows = open === key ? fieldDiff(ctx.data, c.mine, c.theirs) : [];
          return (
            <li key={key} data-conflict={c.label} data-choice={choice ?? 'none'}>
              <button type="button" className="rowbtn" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
                <span className="grow">
                  {c.label}
                  <span className="sub" style={{ display: 'block', fontWeight: 400 }}>
                    {choice
                      ? `Keeping ${choice === 'mine' ? `this device’s (${c.mineDevice})` : `the other’s (${c.theirsDevice})`}${!held && choice === c.kept ? ', the newer one' : ''}`
                      : 'Not chosen yet'}
                    {' · tap to compare'}
                  </span>
                </span>
                <span aria-hidden="true">{open === key ? '▾' : '▸'}</span>
              </button>
              {open === key && (
                <div data-testid="compare">
                  <div className="compare">
                    <Version title="This device" device={c.mineDevice} at={c.mineAt} picked={choice === 'mine'} rows={rows} side="mine" />
                    <Version title="The other device" device={c.theirsDevice} at={c.theirsAt} picked={choice === 'theirs'} rows={rows} side="theirs" />
                  </div>
                  <div className="btns" style={{ margin: '8px 0' }}>
                    <button type="button" className="btn" aria-pressed={choice === 'mine'} onClick={() => setChoices((ch) => ({ ...ch, [key]: 'mine' }))}>
                      Keep this device’s
                    </button>
                    <button type="button" className="btn" aria-pressed={choice === 'theirs'} onClick={() => setChoices((ch) => ({ ...ch, [key]: 'theirs' }))}>
                      Keep the other’s
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {held ? (
        <button
          type="button" className="btn primary block" style={{ marginTop: 8 }} disabled={chosen === 0}
          onClick={() => {
            const picked = Object.fromEntries(conflicts.filter((c) => choiceOf(c)).map((c) => [conflictKey(c), choiceOf(c)!]));
            ctx.store.applyRemote((d) => resolveConflicts(d, picked, nowInstant()));
            ctx.syncNow();
            ctx.toast(`Applied ${chosen} ${chosen === 1 ? 'choice' : 'choices'}.`);
            if (chosen === conflicts.length) onDone();
            else setChoices({});
          }}
        >
          {chosen === 0 ? 'Choose a version to apply' : `Apply ${chosen} of ${conflicts.length}`}
        </button>
      ) : (
        <button
          type="button" className="btn primary block" style={{ marginTop: 8 }}
          onClick={() => {
            ctx.update((d) => applyChoices(d, conflicts, choices));
            ctx.toast(switching ? `Applied. ${switching} switched to the other version.` : 'Applied. Kept the newer versions.');
            onDone();
          }}
        >
          Apply{switching ? ` (${switching} to switch)` : ''}
        </button>
      )}
    </div>
  );
}

type Incoming = { file: IncomingFile; result: MergeResult } | { error: string };

export function SyncCards() {
  const ctx = useApp();
  const { data, store } = ctx;
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [nameKey, setNameKey] = useState(0);
  const [fileKey, setFileKey] = useState(0);

  const onFile = async (file: File | undefined) => {
    setConflicts(null);
    if (!file) return setIncoming(null);
    const preview = store.preview(await file.text());
    setIncoming(preview.ok ? { file: preview.file, result: preview.result } : { error: preview.error });
  };
  const done = () => { setIncoming(null); setFileKey((k) => k + 1); };

  return (
    <>
      <section className="card" data-testid="device-card">
        <h2>This device</h2>
        <FormBody
          key={nameKey}
          spec={{
            title: 'This device',
            note: 'A name for this phone or computer, for example “My iPhone”. It shows on backups you send and when two devices change the same thing.',
            fields: [{ key: 'name', label: 'Device name', type: 'text' }],
            values: { name: data.device.name },
            submitLabel: 'Save name',
            onSubmit: (v) => { store.updateDevice((d) => ({ ...d, device: { ...d.device, name: str(v.name) } })); ctx.toast('Device name saved'); },
          }}
          onDone={() => setNameKey((k) => k + 1)}
        />
        <LastSynced />
      </section>

      <section className="card" data-testid="sync-card">
        <h2>Send and receive</h2>
        <p className="note">
          {ctx.signedIn
            ? 'A backup file is your safety net: a full copy of the household’s data that you keep. Receiving one here merges it in, and what changed is then synced like any other edit.'
            : 'Everything stays on this device. To share with another device, send a backup file (AirDrop, Messages or Files) and receive it there. The same file is also your backup.'}
        </p>
        <button type="button" className="btn primary block" onClick={() => sendBackup(ctx)}>Send backup</button>
        <label className="field" style={{ marginTop: 12 }}>
          <span>Receive backup (choose the file)</span>
          <input key={fileKey} type="file" accept="application/json,.json" data-testid="receive-file" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {incoming && 'error' in incoming && <p className="error" role="alert">{incoming.error}</p>}
        {incoming && 'file' in incoming && (
          <div data-testid="receive-preview">
            <table className="data">
              <tbody>
                <tr><th>From</th><td>{incoming.file.deviceName || 'an older backup (no device name)'}</td></tr>
                <tr><th>Made</th><td>{fmtInstant(incoming.file.exportedAt)}</td></tr>
                <tr><th>New here</th><td data-count="added">{incoming.result.counts.added}</td></tr>
                <tr><th>Changed</th><td data-count="changed">{incoming.result.counts.changed}</td></tr>
                <tr><th>Deleted</th><td data-count="deleted">{incoming.result.counts.deleted}</td></tr>
                <tr><th>Conflicts</th><td data-count="conflicts">{incoming.result.counts.conflicts}</td></tr>
              </tbody>
            </table>
            <p className="note" style={{ marginTop: 8 }}>
              <strong>Merge</strong> keeps both phones’ work: for each item the newer change wins. <strong>Replace</strong>{' '}
              makes this device an exact copy of the file; a backup of what is here now downloads first.
            </p>
            <div className="btns">
              <button
                type="button" className="btn primary"
                onClick={() => { const r = store.merge(incoming.file); setConflicts(r.conflicts); done(); ctx.toast('Merged'); }}
              >
                Merge
              </button>
              <button
                type="button" className="btn danger"
                onClick={() =>
                  ctx.openForm(
                    confirmSpec(
                      'Replace everything on this device?',
                      'This device becomes an exact copy of the file. A backup of what is here now downloads first, so you can undo by receiving that file and choosing Replace.',
                      'Download a backup, then replace',
                      () => { download(store.replace(incoming.file)); setConflicts(null); done(); ctx.toast('Replaced. The old data was downloaded as a backup.'); },
                    ),
                  )
                }
              >
                Replace
              </button>
              <button type="button" className="btn ghost" onClick={done}>Cancel</button>
            </div>
          </div>
        )}
        {conflicts && <ConflictList conflicts={conflicts} onDone={() => setConflicts([])} />}
      </section>

      <section className="card" data-testid="reminder-card">
        <h2>Backup reminder</h2>
        <FormBody
          key={`r${nameKey}`}
          spec={{
            title: 'Backup reminder',
            note: `Reminds you after this many days or this many changes, whichever comes first. Now: ${reminderState(data, nowInstant()).days} days and ${data.sync.changesSinceBackup} changes since the last backup.`,
            fields: [
              { key: 'on', label: 'Remind me to back up', type: 'toggle' },
              { key: 'days', label: 'After this many days', type: 'number' },
              { key: 'changes', label: 'Or after this many changes', type: 'number' },
            ],
            values: { on: data.settings.reminder.on, days: String(data.settings.reminder.days), changes: String(data.settings.reminder.changes) },
            submitLabel: 'Save reminder',
            onSubmit: (v) => {
              const days = Number(str(v.days));
              const changes = Number(str(v.changes));
              if (days < 1 || changes < 1) return 'Enter 1 or more for both.';
              store.updateDevice((d) => ({ ...d, settings: { ...d.settings, reminder: { on: v.on === true, days, changes } } }));
              ctx.toast('Reminder saved');
            },
          }}
          onDone={() => setNameKey((k) => k + 1)}
        />
      </section>
    </>
  );
}
