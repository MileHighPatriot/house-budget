import { autoLog, autoLogText } from '../lib/tabCharges';
import { useMemo, useState } from 'react';
import {
  addRule, buildRows, dateStyle, deleteLayout, duplicateLayout, guessMapping, importRows, isBlockedHeader,
  mappingProblem, previewRows, readTable, savedMapping, saveMapping, updateLayout, type PreviewRow, type Table,
} from '../lib/csv';
import { accountNames } from '../lib/bulk';
import { categorizer } from '../lib/categorize';
import { fmtDay, nowLocal } from '../lib/dates';
import { asTypedIn, parsePasted } from '../lib/paste';
import { suggest } from '../lib/match';
import { NeedsMatching } from '../ui/MatchSheets';
import { fmt } from '../lib/money';
import type { ColumnMap, ImportMapping } from '../lib/types';
import { useApp, type Ctx } from '../ui/ctx';
import { str, type FormSpec, type Values } from '../ui/Form';
import { categoryOptions, confirmSpec } from '../ui/forms';

type Step = 'pick' | 'map' | 'preview' | 'done';
const STEPS: { key: Step; label: string }[] = [
  { key: 'pick', label: '1. Pick file' }, { key: 'map', label: '2. Map columns' },
  { key: 'preview', label: '3. Preview' }, { key: 'done', label: '4. Save' },
];
const ROLES: { key: keyof ColumnMap; label: string; layout?: 'signed' | 'split'; optional?: boolean }[] = [
  { key: 'date', label: 'Date' },
  { key: 'description', label: 'Description' },
  { key: 'amount', label: 'Amount', layout: 'signed' },
  { key: 'debit', label: 'Debit (money out)', layout: 'split' },
  { key: 'credit', label: 'Credit (money in)', layout: 'split' },
  { key: 'status', label: 'Status (to skip pending rows)', optional: true },
];

function layoutSpec(ctx: Ctx, layout: ImportMapping): FormSpec {
  const cols = layout.columns;
  const headers = layout.headers.filter((h) => !isBlockedHeader(h));
  const pick = (optional: boolean) => [{ value: '', label: optional ? 'None' : 'Choose a column' }, ...headers.map((h) => ({ value: h, label: h }))];
  const split = (v: Values) => v.layout === 'split';
  return {
    title: `Edit layout: ${layout.name}`,
    note: 'Columns come from the headers stored with this layout. Account and card number columns are never stored and cannot be mapped.',
    fields: [
      { key: 'name', label: 'Layout name', type: 'text' },
      { key: 'bank', label: 'Bank nickname', type: 'text' },
      { key: 'date', label: 'Date', type: 'select', options: pick(false) },
      { key: 'description', label: 'Description', type: 'select', options: pick(false) },
      { key: 'layout', label: 'Amounts', type: 'select', options: [{ value: 'signed', label: 'One amount column' }, { value: 'split', label: 'Debit and credit columns' }] },
      { key: 'amount', label: 'Amount', type: 'select', options: pick(false), showIf: (v) => !split(v) },
      { key: 'flip', label: 'This bank shows spending as positive amounts', type: 'toggle', showIf: (v) => !split(v) },
      { key: 'debit', label: 'Debit (money out)', type: 'select', options: pick(false), showIf: split },
      { key: 'credit', label: 'Credit (money in)', type: 'select', options: pick(false), showIf: split },
      { key: 'status', label: 'Status (to skip pending rows)', type: 'select', options: pick(true), optional: true },
    ],
    values: {
      name: layout.name, bank: layout.bankNickname, date: cols.date, description: cols.description,
      layout: cols.debit && cols.credit ? 'split' : 'signed', amount: cols.amount ?? '', flip: !!cols.flipSign,
      debit: cols.debit ?? '', credit: cols.credit ?? '', status: cols.status ?? '',
    },
    onSubmit: (v) => {
      const columns: ColumnMap = {
        date: str(v.date), description: str(v.description),
        ...(split(v) ? { debit: str(v.debit), credit: str(v.credit) } : { amount: str(v.amount), ...(v.flip === true ? { flipSign: true } : {}) }),
        ...(str(v.status) ? { status: str(v.status) } : {}),
      };
      const change = { name: str(v.name), bankNickname: str(v.bank), columns };
      const result = updateLayout(ctx.data, layout.id, change);
      if (typeof result === 'string') return result;
      ctx.update((d) => { const r = updateLayout(d, layout.id, change); return typeof r === 'string' ? d : r; });
      ctx.toast('Layout saved');
    },
  };
}

function SavedLayouts() {
  const ctx = useApp();
  const layouts = ctx.data.importMappings;
  const used = (m: ImportMapping) => [m.columns.date, m.columns.description, m.columns.amount, m.columns.debit, m.columns.credit, m.columns.status].filter(Boolean).join(', ');
  return (
    <section className="card" data-testid="saved-layouts">
      <h2>Saved layouts</h2>
      <p className="note">A layout remembers which column is which for one bank. It holds header names only, never any rows.</p>
      <ul className="list">
        {layouts.map((m) => (
          <li key={m.id} data-layout={m.name}>
            <div className="item-name">{m.name}</div>
            <div className="sub">Bank nickname: {m.bankNickname}</div>
            <div className="sub">Columns: {used(m)}{m.columns.flipSign ? ' (spending shown as positive)' : ''}</div>
            <div className="sub">
              Dates: {m.dateFormat && m.dateFormat !== 'unknown' ? m.dateFormat : 'read automatically'} · last used {m.lastUsed ? fmtDay(m.lastUsed) : 'never'} · used in {m.uses} {m.uses === 1 ? 'import' : 'imports'}
            </div>
            <div className="btns" style={{ marginTop: 6 }}>
              <button type="button" className="btn" aria-label={`Edit layout ${m.name}`} onClick={() => ctx.openForm(layoutSpec(ctx, m))}>Edit</button>
              <button type="button" className="btn" aria-label={`Duplicate layout ${m.name}`} onClick={() => { ctx.update((d) => duplicateLayout(d, m.id)); ctx.toast('Layout duplicated'); }}>Duplicate</button>
              <button
                type="button" className="btn danger" aria-label={`Delete layout ${m.name}`}
                onClick={() =>
                  ctx.openForm(
                    confirmSpec(`Delete the layout “${m.name}”?`, 'Rows already imported with it stay exactly as they are. The next file from this bank will need mapping again.', 'Delete layout', () => {
                      ctx.update((d) => deleteLayout(d, m.id));
                      ctx.toast('Layout deleted');
                    }),
                  )
                }
              >
                Delete
              </button>
            </div>
          </li>
        ))}
        {layouts.length === 0 && <li className="sub">None yet. A layout is saved the first time you import a file.</li>}
      </ul>
    </section>
  );
}

/** Bank CSV import in four steps. Nothing is saved until the last button. */
export function ImportCsv() {
  const ctx = useApp();
  const { data } = ctx;
  // the app's own accounts first (the first is the default), then any other account rows already came into
  const accounts = [...new Set([...data.accounts.map((a) => a.nickname), ...accountNames(data)])];
  const [step, setStep] = useState<Step>('pick');
  const [pasted, setPasted] = useState('');
  const [fromPaste, setFromPaste] = useState(false);
  const [fileName, setFileName] = useState('');
  const [table, setTable] = useState<Table | null>(null);
  const [account, setAccount] = useState(accounts[0] ?? '');
  const [bank, setBank] = useState(accounts[0] ?? '');
  const [map, setMap] = useState<Partial<ColumnMap>>({});
  const [layout, setLayout] = useState<'signed' | 'split'>('signed');
  const [fromSaved, setFromSaved] = useState(false);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [touched, setTouched] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(null);
  const options = useMemo(() => categoryOptions(data), [data]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const t = readTable(await file.text());
    setFileName(file.name);
    setTable(t);
    setError(t.rows.length === 0 ? 'That file has no rows.' : '');
  };

  const toMap = () => {
    if (!table || table.rows.length === 0) return setError('Pick a CSV file first.');
    if (!str(bank)) return setError('Give this bank layout a nickname.');
    const saved = savedMapping(data.importMappings, bank, table);
    const start = saved ?? guessMapping(table);
    setMap(start);
    setLayout(start.debit && start.credit ? 'split' : 'signed');
    setFromSaved(!!saved);
    setError('');
    setStep('map');
  };

  const cleanMap = (): Partial<ColumnMap> =>
    layout === 'signed'
      ? { date: map.date, description: map.description, amount: map.amount, status: map.status, flipSign: map.flipSign }
      : { date: map.date, description: map.description, debit: map.debit, credit: map.credit, status: map.status };

  const toPastePreview = () => {
    const lines = asTypedIn(parsePasted(pasted, account, ctx.today));
    if (lines.length === 0) return setError('Paste at least one line first.');
    setRows(previewRows(data, lines));
    setTouched(new Set());
    setFromPaste(true);
    setError('');
    setStep('preview');
  };

  const toPreview = () => {
    if (!table) return;
    const m = cleanMap();
    const problem = mappingProblem(table, m);
    if (problem) return setError(problem);
    setRows(previewRows(data, buildRows(table, m as ColumnMap, account)));
    setFromPaste(false);
    setTouched(new Set());
    setError('');
    setStep('preview');
  };

  const setRow = (line: number, change: Partial<PreviewRow>) =>
    setRows((list) => list.map((r) => (r.line === line ? { ...r, ...change } : r)));

  const makeRule = (row: PreviewRow) => {
    const catName = options.find((o) => o.value === row.categoryId)?.label ?? '';
    ctx.openForm({
      title: 'Make this a rule',
      note: `Rows whose description contains this text will go to ${catName}. Rules are checked in order; edit them under Settings, Categories.`,
      fields: [{ key: 'contains', label: 'Description contains', type: 'text' }],
      values: { contains: row.description.replace(/#+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() },
      submitLabel: 'Add rule',
      onSubmit: (v) => {
        const text = str(v.contains);
        ctx.update((d) => addRule(d, text, row.categoryId));
        // apply it to the rows that were not set by hand
        const rules = [...data.categoryRules, { id: 'new', contains: text, categoryId: row.categoryId, order: data.categoryRules.length + 1 }];
        const pick = categorizer({ ...data, categoryRules: rules });
        setRows((list) => list.map((r) => (touched.has(r.line) && r.line !== row.line ? r : { ...r, categoryId: pick(r.description, r.amountCents ?? 0).categoryId })));
        ctx.toast('Rule added');
      },
    });
  };

  const save = () => {
    const stamp = nowLocal();
    const batch = `${stamp.replace('T', ' ')}, ${account}${fromPaste ? ', pasted' : ''}`;
    const imported = importRows(ctx.data, rows, account, undefined, batch);
    // purchases at a running tab's stores are logged on the tab as they come in
    const auto = autoLog(imported.data, ctx.today);
    const next = auto.data;
    const added = imported.added;
    if (fromPaste) {
      // pasted lines have no column layout to remember
      ctx.update(() => next);
      setResult({ added, skipped: rows.length - added });
      if (auto.logged.length) ctx.toast(autoLogText(auto.logged));
      setStep('done');
      return;
    }
    const m = cleanMap() as ColumnMap;
    const firstDate = table && m.date ? (table.rows[0]?.[table.headers.indexOf(m.date)] ?? '') : '';
    ctx.update(() => saveMapping(next, bank, m, { headers: table?.mappable ?? [], dateFormat: dateStyle(firstDate), usedOn: stamp.slice(0, 10) }));
    setResult({ added, skipped: rows.length - added });
    if (auto.logged.length) ctx.toast(autoLogText(auto.logged));
    setStep('done');
  };

  // what each row would be suggested as once saved (nothing is matched here)
  const hints = useMemo(() => {
    const out = new Map<number, string>();
    for (const r of rows) {
      if (r.skip || r.alreadyImported || r.fromBank || r.date === null || r.amountCents === null) continue;
      const [top, ...more] = suggest(data, {
        id: `preview${r.line}`, date: r.date, amountCents: r.amountCents, note: '', description: r.description,
        source: 'import', categoryId: r.categoryId,
      });
      if (top) out.set(r.line, `${top.label}${more.length ? ` (+${more.length} more)` : ''}`);
    }
    return out;
  }, [rows, data]);
  const checked = rows.filter((r) => r.checked).length;
  const unmapped = table ? table.headers.filter((h) => h && !Object.values(cleanMap()).includes(h)) : [];

  return (
    <div className="stack" data-testid="import" data-step={step}>
      <div className="chips" aria-label="Steps">
        {STEPS.map((s) => (
          <span key={s.key} className={`badge ${s.key === step ? 'badge-confirm' : 'badge-estimate'}`} style={{ padding: '8px 10px' }}>{s.label}</span>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {step === 'pick' && (
        <section className="card">
          <h2>Pick the bank file</h2>
          <p className="note">
            Export a CSV from the bank’s website and choose it here. The file is read on this device only. Nothing is
            saved until the last step.
          </p>
          <label className="field">
            <span>CSV file</span>
            <input type="file" accept=".csv,text/csv" data-testid="csv-file" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          <label className="field">
            <span>Goes into account</span>
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Bank nickname (the column layout is remembered under this name)</span>
            <input type="text" value={bank} autoComplete="off" onChange={(e) => setBank(e.target.value)} />
          </label>
          {table && <p className="sub">{fileName}: {table.rows.length} rows, {table.headers.length} columns.</p>}
          <button type="button" className="btn primary block" style={{ marginTop: 10 }} onClick={toMap}>Next: map columns</button>
        </section>
      )}

      {step === 'pick' && (
        <section className="card" data-testid="paste-charges">
          <h2>Paste charges</h2>
          <p className="note">
            For charges the bank connection does not show yet, such as pending ones. Copy them from the bank’s app or
            type them, one per line. Nothing is saved until you check the preview.
          </p>
          <label className="field">
            <span>Charges, one per line</span>
            <textarea
              className="paste-box" data-testid="paste-box" value={pasted} spellCheck={false} autoComplete="off" autoCapitalize="off"
              placeholder={'12/11 Corner Shop -12.34\n12/10, Book Nook, 8.00\n12/9 Refund from Book Nook +8.00'}
              onChange={(e) => setPasted(e.target.value)}
            />
          </label>
          <p className="sub" data-testid="paste-help">
            Each line: a date, the place, then the amount. The year is filled in for you. An amount with no sign is a
            charge, unless the line says deposit, credit or refund. A “$” or the word “pending” is fine.
          </p>
          <label className="field">
            <span>Goes into account</span>
            <select value={account} data-testid="paste-account" onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <button type="button" className="btn primary block" style={{ marginTop: 10 }} data-testid="paste-preview" onClick={toPastePreview}>Next: preview</button>
        </section>
      )}

      {step === 'map' && table && (
        <section className="card">
          <h2>Map the columns</h2>
          {fromSaved && <p className="note" data-testid="mapping-remembered">Using the layout remembered for “{bank}”. Check it and continue.</p>}
          <div className="seg">
            <button type="button" aria-pressed={layout === 'signed'} onClick={() => setLayout('signed')}>One amount column</button>
            <button type="button" aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>Debit and credit</button>
          </div>
          {ROLES.filter((r) => !r.layout || r.layout === layout).map((role) => (
            <label key={role.key} className="field">
              <span>{role.label}</span>
              <select
                name={role.key} value={(map[role.key] as string | undefined) ?? ''}
                onChange={(e) => setMap((m) => ({ ...m, [role.key]: e.target.value || undefined }))}
              >
                <option value="">{role.optional ? 'None' : 'Choose a column'}</option>
                {table.mappable.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
          ))}
          {layout === 'signed' && (
            <button type="button" role="switch" className="switch" aria-checked={!!map.flipSign} onClick={() => setMap((m) => ({ ...m, flipSign: !m.flipSign }))}>
              This bank shows spending as positive amounts
              <i />
            </button>
          )}
          {table.blocked.length > 0 && (
            <p className="note" data-testid="blocked-columns">
              Cannot be mapped and will not be stored: <strong>{table.blocked.join(', ')}</strong>.
            </p>
          )}
          <p className="note" data-testid="dropped-columns">
            Every column you do not map is dropped{unmapped.length ? `: ${unmapped.join(', ')}` : ''}. In descriptions, any run of 4 or more digits is replaced with ####.
          </p>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setStep('pick')}>Back</button>
            <button type="button" className="btn primary" onClick={toPreview}>Next: preview</button>
          </div>
        </section>
      )}

      {step === 'preview' && (
        <section className="card">
          <h2>Preview</h2>
          <p className="note">
            {checked} of {rows.length} rows will be saved. Untick anything you do not want. If a row is a bill or a
            paycheck this app already tracks, the “Matches” line shows the suggestion. After saving, confirm the matches so each pair
            counts once.
          </p>
          {fromPaste && rows.some((r) => r.skip) && (
            <p className="error" role="alert" data-testid="paste-unread">
              {rows.filter((r) => r.skip).length} of {rows.length} lines could not be read and will not be saved. They are marked below. Go back to fix them.
            </p>
          )}
          <ul className="list" data-testid="preview-rows">
            {rows.map((r) => {
              const blocked = !!r.skip || r.alreadyImported || r.fromBank;
              return (
                <li key={r.line} data-line={r.line} data-checked={r.checked} data-flag={r.skip ?? (r.alreadyImported ? 'already imported' : r.fromBank ? 'from the bank' : r.possibleDuplicate ? 'possible duplicate' : '')}>
                  <div className="row">
                    <button
                      type="button" className="check" aria-pressed={r.checked} disabled={blocked}
                      aria-label={`${r.checked ? 'Leave out' : 'Include'} row ${r.line}`} onClick={() => setRow(r.line, { checked: !r.checked })}
                    >
                      <span>✓</span>
                    </button>
                    <div className={`grow${blocked ? ' dim' : ''}`}>
                      <div className="item-name">{r.description || '(no description)'}</div>
                      <div className="sub">{r.date ? fmtDay(r.date) : 'no date'} · line {r.line}</div>
                      <div className="badges">
                        {r.skip && <span className="badge badge-estimate">{fromPaste ? `could not read: ${r.skip === 'bad date' ? 'no date at the start' : 'no amount at the end'}` : `skipped: ${r.skip}`}</span>}
                        {r.alreadyImported && <span className="badge badge-estimate">already imported</span>}
                        {r.fromBank && <span className="badge badge-estimate">already in from the bank</span>}
                        {r.possibleDuplicate && <span className="badge badge-late">possible duplicate</span>}
                      </div>
                      {hints.has(r.line) && (
                        <div className="sub" data-match-hint={hints.get(r.line)}>
                          Matches: <strong>{hints.get(r.line)}</strong> <span className="badge badge-confirm">suggested, confirm after saving</span>
                        </div>
                      )}
                    </div>
                    <span className={`amount${(r.amountCents ?? 0) > 0 ? ' pos' : ''}`}>
                      {r.amountCents === null ? '' : r.amountCents > 0 ? `+${fmt(r.amountCents)}` : fmt(-r.amountCents)}
                    </span>
                  </div>
                  {!blocked && (
                    <div className="row" style={{ marginTop: 4 }}>
                      <select
                        className="mini-select grow" aria-label={`Category for row ${r.line}`} value={r.categoryId}
                        onChange={(e) => { setRow(r.line, { categoryId: e.target.value }); setTouched((t) => new Set(t).add(r.line)); }}
                      >
                        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      {touched.has(r.line) && (
                        <button type="button" className="btn ghost" onClick={() => makeRule(r)}>Make this a rule</button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="btns" style={{ marginTop: 10 }}>
            <button type="button" className="btn" onClick={() => setStep(fromPaste ? 'pick' : 'map')}>Back</button>
            <button type="button" className="btn primary" disabled={checked === 0} onClick={save}>Save {checked} {checked === 1 ? 'row' : 'rows'}</button>
          </div>
        </section>
      )}

      {step === 'done' && result && (
        <section className="card ok" data-testid="import-result" data-added={result.added}>
          <h2>Saved</h2>
          <p className="mid">{result.added} {result.added === 1 ? 'row' : 'rows'} added</p>
          <p className="sub">{result.skipped} left out (skipped, already in or unticked).{fromPaste ? '' : ` The column layout is remembered for “${bank}”.`}</p>
          <div className="btns" style={{ marginTop: 10, marginBottom: 12 }}>
            <button type="button" className="btn primary" onClick={() => ctx.go('out')}>See Going out</button>
            <button type="button" className="btn" onClick={() => { setStep('pick'); setTable(null); setRows([]); setResult(null); setPasted(''); setFromPaste(false); }}>Import more</button>
          </div>
        </section>
      )}
      {step === 'done' && <NeedsMatching limit={50} />}
      {step === 'pick' && <SavedLayouts />}
    </div>
  );
}
