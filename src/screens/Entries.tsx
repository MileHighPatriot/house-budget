import { useEffect, useMemo, useState } from 'react';
import {
  accountNames, applyRuleToPast, batches, bulkSetCategory, clearOpeningFilter, filterEntries, HAND_ENTRIES, matchedAmong, openingFilter, rulePreview,
  sharedWord, undoBulk, type BulkUndo, type EntryFilter,
} from '../lib/bulk';
import { CategorizeButton, NeedsCategoryChip, NeedsCategoryLink } from '../ui/NeedsCategory';
import { transferIds } from '../lib/categories';
import { addRule } from '../lib/csv';
import { fmtDay } from '../lib/dates';
import { isPending, PendingTag } from '../ui/PendingTag';
import { fmt } from '../lib/money';
import type { Transaction } from '../lib/types';
import { useApp } from '../ui/ctx';
import { str } from '../ui/Form';
import { categoryOptions, confirmSpec } from '../ui/forms';
import { NeedsMatching } from '../ui/MatchSheets';
import { TxRow } from './GoingOut';

// The last bulk change stays undoable while the app is open, even after
// leaving this screen and coming back.
let lastUndo: { undo: BulkUndo; label: string } | null = null;

/** Every quick-add entry and imported row, with filters, select mode and bulk recategorize. */
export function Entries() {
  const ctx = useApp();
  const { data } = ctx;
  // a link from another screen can open the list already filtered
  const [filter, setFilter] = useState<EntryFilter>(() => openingFilter() ?? {});
  useEffect(() => clearOpeningFilter(), []);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState('');
  const [undo, setUndoState] = useState(lastUndo);
  const setUndo = (next: typeof lastUndo) => { lastUndo = next; setUndoState(next); };
  const options = useMemo(() => categoryOptions(data), [data]);
  const rows = useMemo(() => filterEntries(data, filter), [data, filter]);
  const shown = rows.slice(0, 200);
  const chosen = rows.filter((t) => picked.has(t.id));
  const set = (change: Partial<EntryFilter>) => { setFilter((f) => ({ ...f, ...change })); setPicked(new Set()); };
  const catName = (id: string) => options.find((o) => o.value === id)?.label ?? 'that category';
  const toggle = (id: string) => setPicked((p) => { const next = new Set(p); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const apply = (ids: string[], categoryId: string, label: string) => {
    const result = bulkSetCategory(ctx.data, ids, categoryId);
    if (result.changed === 0) return ctx.toast('Nothing to change');
    ctx.update((d) => bulkSetCategory(d, ids, categoryId).data);
    setUndo({ undo: result.undo, label });
    setPicked(new Set());
    ctx.toast(`${result.changed} ${result.changed === 1 ? 'row' : 'rows'} set to ${catName(categoryId)}`);
  };

  const setCategory = () => {
    const ids = chosen.map((t) => t.id);
    const categoryId = target || options[0]?.value;
    if (!categoryId || ids.length === 0) return;
    const matched = matchedAmong(data, ids);
    const label = `${ids.length} ${ids.length === 1 ? 'row' : 'rows'} to ${catName(categoryId)}`;
    if (matched > 0 && transferIds(data).has(categoryId)) {
      // a transfer is not spending, so it cannot stay matched to a bill or paycheck: ask first
      ctx.openForm(
        confirmSpec(
          `${matched} of these ${matched === 1 ? 'rows is' : 'rows are'} matched`,
          `Moving a matched row to Transfer removes its match, so the bill or paycheck goes back to how it was. Rows that are not matched just move. Undo puts everything back.`,
          'Unmatch and move to Transfer',
          () => apply(ids, categoryId, label),
        ),
      );
    } else apply(ids, categoryId, label);
  };

  const makeRule = () => {
    const categoryId = target || chosen[0]?.categoryId || options[0]?.value || '';
    ctx.openForm({
      title: 'Make a rule from this',
      note: 'Future imports whose description contains this text get the category below. Rules are checked in order (Settings, Categories).',
      fields: [
        { key: 'contains', label: 'Description contains', type: 'text' },
        { key: 'category', label: 'Then category', type: 'select', options },
      ],
      values: { contains: sharedWord(chosen.map((t) => t.description ?? t.note)), category: categoryId },
      submitLabel: 'Save rule',
      onSubmit: (v) => {
        const contains = str(v.contains);
        const cat = str(v.category);
        ctx.update((d) => addRule(d, contains, cat));
        const past = rulePreview(ctx.data, contains, cat).length;
        setPicked(new Set());
        if (past === 0) { ctx.toast('Rule saved'); return; }
        // offer to apply it to rows already imported, with the count first
        window.setTimeout(() =>
          ctx.openForm(
            confirmSpec(
              `Apply to ${past} past ${past === 1 ? 'row' : 'rows'}?`,
              `The rule is saved. ${past} imported ${past === 1 ? 'row contains' : 'rows contain'} “${contains}” and ${past === 1 ? 'is' : 'are'} not in ${catName(cat)} yet. Apply the rule to ${past === 1 ? 'it' : 'them'} too? You can undo it.`,
              `Apply to ${past} ${past === 1 ? 'row' : 'rows'}`,
              () => {
                const result = applyRuleToPast(ctx.data, contains, cat);
                ctx.update((d) => applyRuleToPast(d, contains, cat).data);
                setUndo({ undo: result.undo, label: `rule “${contains}” on ${result.changed} rows` });
                ctx.toast(`${result.changed} ${result.changed === 1 ? 'row' : 'rows'} updated`);
              },
            ),
          ), 0);
      },
    });
  };

  const row = (t: Transaction) => (
    <li key={t.id} className="row" data-entry={t.id} data-picked={picked.has(t.id)}>
      <button type="button" className="check" aria-pressed={picked.has(t.id)} aria-label={`Select ${t.description ?? t.note ?? 'entry'}, ${fmtDay(t.date)}`} onClick={() => toggle(t.id)}>
        <span>✓</span>
      </button>
      <div className="grow">
        <div className="item-name">{t.description ?? (t.note || 'Entry')}</div>
        <div className="sub">{fmtDay(t.date)} · {data.categories.find((c) => c.id === t.categoryId)?.name ?? 'Uncategorized'}{data.matches.some((m) => m.rowId === t.id) ? ' · matched' : ''}</div>
        <div className="badges"><NeedsCategoryChip tx={t} /></div>
      </div>
      <span className={`amount${t.amountCents > 0 ? ' pos' : ''}`}>{t.amountCents > 0 ? `+${fmt(t.amountCents)}` : fmt(-t.amountCents)}<PendingTag pending={isPending(t)} /></span>
    </li>
  );

  return (
    <div className="grid two" data-testid="entries">
      <div className="stack">
        <section className="card" data-testid="entry-filters">
          <h2>Filters</h2>
          <div className="filters">
            <label className="field"><span>From</span><input type="date" name="from" value={filter.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} /></label>
            <label className="field"><span>To</span><input type="date" name="to" value={filter.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} /></label>
          </div>
          <label className="field">
            <span>Account</span>
            <select name="account" value={filter.account ?? ''} onChange={(e) => set({ account: e.target.value || undefined })}>
              <option value="">All</option>
              {accountNames(data).map((a) => <option key={a} value={a}>{a} (imported)</option>)}
              <option value={HAND_ENTRIES}>Entered by hand</option>
            </select>
          </label>
          <label className="field">
            <span>Category</span>
            <select name="category" value={filter.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value || undefined })}>
              <option value="">All</option>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Import batch</span>
            <select name="batch" value={filter.batch ?? ''} onChange={(e) => set({ batch: e.target.value || undefined })}>
              <option value="">All</option>
              {batches(data).map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Search the description or note</span>
            <input type="search" name="text" value={filter.text ?? ''} autoComplete="off" onChange={(e) => set({ text: e.target.value || undefined })} />
          </label>
          <button type="button" role="switch" className="switch" aria-checked={!!filter.needsCategory} data-testid="filter-needs-category" onClick={() => set({ needsCategory: !filter.needsCategory || undefined })}>
            Only rows that need a category
            <i />
          </button>
          <button type="button" className="btn ghost" onClick={() => { setFilter({}); setPicked(new Set()); }}>Clear filters</button>
        </section>
        <NeedsMatching />
      </div>

      <section className="card" data-testid="entry-list" data-count={rows.length}>
        <div className="card-head">
          <h2>{rows.length} {rows.length === 1 ? 'entry' : 'entries'}</h2>
          <button type="button" className="btn" aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setPicked(new Set()); }}>
            {selecting ? 'Done selecting' : 'Select'}
          </button>
        </div>
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }} data-testid="needs-category-bar">
          <NeedsCategoryLink onOpen={() => set({ needsCategory: true })} />
          <CategorizeButton onDone={(done, label) => setUndo({ undo: done, label })} />
        </div>
        {undo && (
          <div className="banner card tight" data-testid="bulk-undo">
            <div className="row between">
              <span className="grow">Last bulk change: {undo.label}</span>
              <button type="button" className="btn" onClick={() => { ctx.update((d) => undoBulk(d, undo.undo)); setUndo(null); ctx.toast('Undone'); }}>Undo</button>
            </div>
          </div>
        )}
        {selecting && (
          <div className="bulk" data-testid="bulk-bar">
            <div className="btns">
              <button type="button" className="btn" onClick={() => setPicked(new Set(rows.map((t) => t.id)))}>Select all {rows.length} filtered</button>
              <button type="button" className="btn ghost" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>Clear</button>
            </div>
            <p className="sub strong" style={{ margin: '8px 0 4px' }} data-testid="picked-count">{chosen.length} selected</p>
            <div className="row wrap">
              <select className="mini-select grow" aria-label="Category to set" value={target || options[0]?.value} onChange={(e) => setTarget(e.target.value)}>
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button type="button" className="btn primary" disabled={chosen.length === 0} onClick={setCategory}>Set category</button>
            </div>
            <button type="button" className="btn block" style={{ marginTop: 8 }} disabled={chosen.length === 0} onClick={makeRule}>Make a rule from this</button>
          </div>
        )}
        <ul className="list">
          {selecting ? shown.map(row) : shown.map((t) => <TxRow key={t.id} tx={t} />)}
          {rows.length === 0 && <li className="sub">Nothing matches these filters.</li>}
        </ul>
        {rows.length > shown.length && <p className="caption">Showing the newest {shown.length}. Narrow the filters to see the rest; “Select all” still covers all {rows.length}.</p>}
      </section>
    </div>
  );
}
