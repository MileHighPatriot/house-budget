import { useState } from 'react';
import { remove } from '../lib/actions';
import { fmtDay, fmtMonth, monthEnd, monthKey, monthStart } from '../lib/dates';
import { childrenOf, familyIds, isEdited, topCategories, transferIds, typicalCategories, typicalTotal } from '../lib/categories';
import { fmt, pct } from '../lib/money';
import { addCategorySpec, breakdownSpec } from '../ui/categoryForms';
import type { AppData, Category, Transaction } from '../lib/types';
import { Estimate, SeedCaption } from '../ui/bits';
import { CategoryDonut, type Slice } from '../ui/CategoryDonut';
import { useApp } from '../ui/ctx';
import { expenseSpec, importedSpec, incomeSpec } from '../ui/forms';
import { matchOf, suggest } from '../lib/match';
import { openRowMatch, targetLabel } from '../ui/MatchSheets';

const family = (data: AppData, cat: Category) => familyIds(data, cat.id);
export const typicalSlices = (data: AppData): Slice[] =>
  typicalCategories(data).map((c) => ({ name: c.name, cents: c.plannedCents, color: c.color, edited: isEdited(c) }));

const Edited = () => <span className="badge badge-edited">edited</span>;
const was = (c: Category, source?: string) => `was ${fmt(c.originalCents ?? 0)}${source ? ` (${source})` : ''}`;

export function TxRow({ tx }: { tx: Transaction }) {
  const ctx = useApp();
  const cat = ctx.data.categories.find((c) => c.id === tx.categoryId);
  const income = tx.amountCents > 0;
  const match = tx.source === 'import' ? matchOf(ctx.data, tx.id) : undefined;
  const mayDouble = tx.source === 'import' && !match && !tx.noMatch && suggest(ctx.data, tx).length > 0;
  return (
    <li className="row between wrap" data-tx={tx.id} data-matched={match ? 'yes' : 'no'}>
      <div className="grow">
        <div className="item-name">{tx.description ?? (income ? 'Other income' : (cat?.name ?? 'Uncategorized'))}</div>
        <div className="sub">
          {fmtDay(tx.date)}{tx.description ? ` · ${cat?.name ?? 'Uncategorized'}` : ''}{tx.note ? ` · ${tx.note}` : ''}{tx.source === 'import' ? ' · imported' : ''}
        </div>
        {(match || mayDouble) && (
          <div className="badges">
            {match && <span className="badge badge-paid">matched: {targetLabel(ctx.data, match.target)}</span>}
            {mayDouble && <span className="badge badge-late">may double count</span>}
          </div>
        )}
      </div>
      <span className={`amount${income ? ' pos' : ''}`}>{income ? `+${fmt(tx.amountCents)}` : fmt(-tx.amountCents)}</span>
      {tx.source === 'import' && (
        <button type="button" className="btn ghost" aria-label={`Match ${tx.description ?? 'row'}`} onClick={() => openRowMatch(ctx, tx.id)}>
          {match ? 'Matched' : 'Match'}
        </button>
      )}
      <button type="button" className="btn ghost" onClick={() => ctx.openForm(tx.source === 'import' ? importedSpec(ctx, tx) : income ? incomeSpec(ctx, tx) : expenseSpec(ctx, tx))}>
        Edit
      </button>
      <button
        type="button" className="btn ghost danger" aria-label={`Delete entry of ${fmt(Math.abs(tx.amountCents))}`}
        onClick={() => { ctx.update((d) => remove(d, 'transactions', tx.id)); ctx.toast('Deleted'); }}
      >
        Delete
      </button>
    </li>
  );
}

export function GoingOut() {
  const ctx = useApp();
  const { data, today } = ctx;
  const [mode, setMode] = useState<'typical' | 'month'>('typical');
  const [sort, setSort] = useState<'amount' | 'name'>('amount');
  const [openId, setOpenId] = useState<string | null>(null);

  const month = monthKey(today);
  const monthTx = data.transactions
    .filter((t) => t.date >= monthStart(month) && t.date <= monthEnd(month))
    .sort((a, b) => b.date.localeCompare(a.date));
  const spentIn = (cat: Category) => {
    const ids = family(data, cat);
    return monthTx.filter((t) => t.amountCents < 0 && t.categoryId && ids.includes(t.categoryId)).reduce((s, t) => s - t.amountCents, 0);
  };
  const transfers = transferIds(data);
  const hasEntries = (c: Category) => data.transactions.some((t) => t.categoryId && family(data, c).includes(t.categoryId));
  // built-in and archived categories only show once something is filed under them
  const tops = topCategories(data).filter((c) => (!c.kind && !c.archived) || hasEntries(c));
  const total = typicalTotal(data);
  const sorted = [...tops].sort((a, b) => (sort === 'amount' ? b.plannedCents - a.plannedCents : a.name.localeCompare(b.name)));
  const monthSlices: Slice[] = tops.filter((c) => !transfers.has(c.id)).map((c) => ({ name: c.name, cents: spentIn(c), color: c.color }));
  const openCat = tops.find((c) => c.id === openId);
  const openEntries = openCat
    ? data.transactions.filter((t) => t.categoryId && family(data, openCat).includes(t.categoryId)).sort((a, b) => b.date.localeCompare(a.date))
    : [];
  const everyday = typicalCategories(data).filter((c) => c.everyday).reduce((s, c) => s + c.plannedCents, 0);

  return (
    <div className="grid two">
      <section className="card">
        <h2>Spending by category</h2>
        <div className="seg">
          <button type="button" aria-pressed={mode === 'typical'} onClick={() => setMode('typical')}>Typical month</button>
          <button type="button" aria-pressed={mode === 'month'} onClick={() => setMode('month')}>{fmtMonth(month)} entered</button>
        </div>
        {mode === 'typical' ? (
          <>
            <CategoryDonut slices={typicalSlices(data)} testId="donut-typical" />
            <SeedCaption>Typical month.</SeedCaption>
          </>
        ) : (
          <>
            <CategoryDonut slices={monthSlices} testId="donut-month" />
            <p className="caption">Only what has been entered with quick add this month.</p>
          </>
        )}
      </section>

      <div className="stack">
        <section className="card" data-testid="category-list">
          <div className="card-head">
            <h2>Categories</h2>
            <div className="btns">
              <button type="button" className="btn" aria-pressed={sort === 'amount'} onClick={() => setSort('amount')}>By amount</button>
              <button type="button" className="btn" aria-pressed={sort === 'name'} onClick={() => setSort('name')}>By name</button>
            </div>
          </div>
          <ul className="list">
            {sorted.map((c) => {
              const spent = spentIn(c);
              const isOpen = openId === c.id;
              const kids = childrenOf(data, c.id);
              return (
                <li key={c.id} data-category={c.name} data-spent={spent}>
                  <button
                    type="button" className="rowbtn" aria-expanded={isOpen}
                    onClick={() => setOpenId(isOpen ? null : c.id)}
                  >
                    <span className="row grow">
                      <i className="dot" style={{ background: `var(--${c.color})` }} />
                      <span className="grow">
                        {c.name} {isEdited(c) && <Edited />}
                        <span className="sub" style={{ display: 'block', fontWeight: 400 }}>
                          {c.kind === 'transfer'
                            ? `Not counted as spending · entered this month ${fmt(spent)}`
                            : `${pct(c.plannedCents, total).toFixed(1)}% of a typical month · entered this month ${fmt(spent)}`}
                          {isEdited(c) ? ` · ${was(c, data.snapshot.source)}` : ''}
                        </span>
                      </span>
                    </span>
                    <span className="amount">{fmt(c.plannedCents)}</span>
                  </button>
                  {isOpen && (
                    <div style={{ padding: '4px 0 8px 20px' }} data-testid="category-detail">
                      {kids.length > 0 && (
                        <ul className="list" data-testid="breakdown">
                          {kids.map((k) => (
                            <li key={k.id} className="row between" data-child={k.name} data-cents={k.plannedCents}>
                              <div className="grow">
                                <div>{k.name} {isEdited(k) && <Edited />}{k.archived && <span className="badge badge-estimate">archived</span>}</div>
                                {isEdited(k) && <div className="sub">{was(k, data.snapshot.source)}</div>}
                              </div>
                              <span className="amount">{fmt(k.plannedCents)}</span>
                              <button type="button" className="btn ghost" aria-label={`Edit ${k.name}`} onClick={() => ctx.openForm(breakdownSpec(ctx, k, c))}>
                                Edit
                              </button>
                            </li>
                          ))}
                          <li className="row between">
                            <span className="strong grow">{c.name} total (sum of the above)</span>
                            <span className="amount" data-testid="breakdown-total">{fmt(c.plannedCents)}</span>
                          </li>
                        </ul>
                      )}
                      {!c.kind && (
                        <button type="button" className="btn" style={{ marginTop: 6 }} onClick={() => ctx.openForm(addCategorySpec(ctx, c))}>
                          Add to {c.name} breakdown
                        </button>
                      )}
                      <div className="sub strong" style={{ marginTop: 6 }}>Entries</div>
                      <ul className="list">
                        {openEntries.map((t) => <TxRow key={t.id} tx={t} />)}
                        {openEntries.length === 0 && <li className="sub">No entries yet.</li>}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="caption">
            Typical month total {fmt(total)}. Everyday (variable) part {fmt(everyday)} a month, about{' '}
            {fmt(data.settings.everydayDailyCents)} a day {data.settings.everydayStatus === 'estimate' && <Estimate />}. Figures{' '}
            {data.snapshot.label}.
          </p>
        </section>

        <section className="card" data-testid="month-entries">
          <div className="card-head">
            <h2>{fmtMonth(month)} entries</h2>
            <div className="btns">
              <button type="button" className="btn ghost" onClick={() => ctx.go('entries')}>All entries</button>
              <button type="button" className="btn ghost" onClick={() => ctx.openQuick('expense')}>Add</button>
            </div>
          </div>
          <ul className="list">
            {monthTx.map((t) => <TxRow key={t.id} tx={t} />)}
            {monthTx.length === 0 && <li className="sub">Nothing entered this month yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
