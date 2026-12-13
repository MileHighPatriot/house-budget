import { chargeBill } from '../lib/tabCharges';
import { tabWeekOn } from '../lib/tabs';
import { chargeSpec } from '../ui/TabSheet';
import { useState } from 'react';
import { remove, upsert } from '../lib/actions';
import { addMonths, fmtDay, fmtMonth, fmtMonthShort, monthEnd, monthKey, monthStart } from '../lib/dates';
import { scheduleText } from '../lib/schedule';
import { averageSpending, monthSpending, NO_CATEGORY, spendTotal, uncategorizedBills, type SpendGroup } from '../lib/spending';
import { childrenOf, familyIds, isEdited, topCategories, typicalCategories, typicalTotal } from '../lib/categories';
import { fmt, pct } from '../lib/money';
import { addCategorySpec, breakdownSpec } from '../ui/categoryForms';
import type { AppData, Category, Transaction } from '../lib/types';
import { Estimate, SeedCaption } from '../ui/bits';
import { CategoryDonut, type Slice } from '../ui/CategoryDonut';
import { useApp } from '../ui/ctx';
import { categoryOptions, expenseSpec, importedSpec, incomeSpec } from '../ui/forms';
import { matchOf, suggest } from '../lib/match';
import { openRowMatch, targetLabel } from '../ui/MatchSheets';
import { NeedsCategoryChip } from '../ui/NeedsCategory';
import { isPending, PendingTag } from '../ui/PendingTag';
import { isUncategorized } from '../lib/categorize';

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
  // a charge typed in on a running tab: it is changed on the tab, so its week stays right
  const tabBill = tx.source === 'import' ? undefined : chargeBill(ctx.data, tx.id);
  const tabWeekOf = tabBill ? tabWeekOn(ctx.data, tabBill.id, tx.date, ctx.today) : undefined;
  const mayDouble = tx.source === 'import' && !match && !tx.noMatch && suggest(ctx.data, tx).length > 0;
  return (
    <li className="row between wrap" data-tx={tx.id} data-matched={match ? 'yes' : 'no'}>
      <div className="grow">
        <div className="item-name">{tx.description ?? (income ? 'Other income' : (cat?.name ?? 'Uncategorized'))}</div>
        <div className="sub">
          {fmtDay(tx.date)}{tx.description ? ` · ${cat?.name ?? 'Uncategorized'}` : ''}{tx.note ? ` · ${tx.note}` : ''}{tx.source === 'import' ? ' · imported' : ''}
        </div>
        {(match || mayDouble || tabBill || (tx.source === 'import' && isUncategorized(ctx.data, tx))) && (
          <div className="badges">
            <NeedsCategoryChip tx={tx} />
            {tabBill && <span className="badge badge-paid" data-tab-charge>on the {tabBill.name} tab</span>}
            {match && <span className="badge badge-paid">matched: {targetLabel(ctx.data, match.target)}</span>}
            {mayDouble && <span className="badge badge-late">may double count</span>}
          </div>
        )}
      </div>
      <span className={`amount${income ? ' pos' : ''}`}>{income ? `+${fmt(tx.amountCents)}` : fmt(-tx.amountCents)}<PendingTag pending={isPending(tx)} /></span>
      {tx.source === 'import' && (
        <button type="button" className="btn ghost" aria-label={`Match ${tx.description ?? 'row'}`} onClick={() => openRowMatch(ctx, tx.id)}>
          {match ? 'Matched' : 'Match'}
        </button>
      )}
      <button
        type="button" className="btn ghost"
        onClick={() => {
          const charge = tabWeekOf?.charges.find((c) => c.id === tx.id);
          if (tabBill && tabWeekOf && charge) return ctx.openForm(chargeSpec(ctx, tabBill, tabWeekOf, charge));
          ctx.openForm(tx.source === 'import' ? importedSpec(ctx, tx) : income ? incomeSpec(ctx, tx) : expenseSpec(ctx, tx));
        }}
      >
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

export const groupSlices = (groups: SpendGroup[]): Slice[] => groups.map((g) => ({ name: g.name, cents: g.cents, color: g.color }));

/** Every active bill with its category, so the whole list can be sorted in one go. Each change saves at once. */
function BillCategories() {
  const ctx = useApp();
  const { data } = ctx;
  const builtIn = new Set(data.categories.filter((c) => c.kind).map((c) => c.id));
  const options = categoryOptions(data).filter((o) => !builtIn.has(o.value));
  const loose = new Set(uncategorizedBills(data).map((o) => o.id));
  const bills = data.obligations.filter((o) => o.status === 'active')
    .sort((a, b) => Number(loose.has(b.id)) - Number(loose.has(a.id)) || a.name.localeCompare(b.name));
  return (
    <div data-testid="bill-categories">
      <p className="note">Pick a category for each bill. It saves as you pick. Bills with no category are first.</p>
      <ul className="list">
        {bills.map((o) => (
          <li key={o.id} data-bill-cat={o.name}>
            <label className="field" style={{ marginBottom: 4 }}>
              <span>{o.name} · {fmt(o.amountCents)} · {scheduleText(o.schedule)}</span>
              <select
                value={loose.has(o.id) ? '' : o.categoryId}
                onChange={(e) => {
                  const { categoryId: _old, ...rest } = o;
                  ctx.update((d) => upsert(d, 'obligations', e.target.value ? { ...rest, categoryId: e.target.value } : rest));
                }}
              >
                <option value="">No category yet</option>
                {options.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>
          </li>
        ))}
      </ul>
      <button type="button" className="btn primary block" onClick={ctx.close}>Done</button>
    </div>
  );
}

const LINE_WORD: Record<string, string> = { bill: 'to pay', paid: 'paid', entry: 'entered', plan: 'a month', allowance: '' };

/** Categories worked out from the bills: tap one to see what is in it. */
function LiveCategories({ groups, average }: { groups: SpendGroup[]; average: boolean }) {
  const ctx = useApp();
  const [openId, setOpenId] = useState<string | null>(null);
  const total = spendTotal(groups);
  const loose = uncategorizedBills(ctx.data).length;
  return (
    <section className="card" data-testid="live-categories">
      <div className="card-head">
        <h2>Categories</h2>
        <button type="button" className="btn" onClick={() => ctx.openSheet('Sort bills into categories', () => <BillCategories />)}>
          Sort bills{loose ? ` (${loose} to do)` : ''}
        </button>
      </div>
      <ul className="list">
        {groups.map((g) => {
          const isOpen = openId === g.id;
          return (
            <li key={g.id} data-live-category={g.name} data-cents={g.cents}>
              <button type="button" className="rowbtn" aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : g.id)}>
                <span className="row grow">
                  <i className="dot" style={{ background: `var(--${g.color})` }} />
                  <span className="grow">
                    {g.name}
                    <span className="sub" style={{ display: 'block', fontWeight: 400 }}>
                      {pct(g.cents, total).toFixed(1)}% · {g.lines.length} {g.lines.length === 1 ? 'item' : 'items'}
                      {g.id === NO_CATEGORY ? ' · tap “Sort bills” to place these' : ''}
                    </span>
                  </span>
                </span>
                <span className="amount">{fmt(g.cents)}</span>
              </button>
              {isOpen && (
                <ul className="list indent" data-testid="live-lines">
                  {g.lines.map((l, i) => (
                    <li key={i} className="row between" data-line={l.label} data-kind={l.kind}>
                      <div className="grow">
                        <div>{l.label}</div>
                        <div className="sub">
                          {[l.date && fmtDay(l.date), LINE_WORD[l.kind], l.note].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <span className="amount">{fmt(l.cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {groups.length === 0 && <li className="sub">Nothing going out.</li>}
      </ul>
      <p className="caption" data-testid="live-total" data-cents={total}>
        Total {fmt(total)}. {average
          ? 'An average month: every bill in the forecast at what it costs a month.'
          : 'Each bill counts in the month it is paid, so moving, putting off or splitting one changes these numbers.'}
      </p>
    </section>
  );
}

export function GoingOut() {
  const ctx = useApp();
  const { data, today } = ctx;
  const [mode, setMode] = useState<'this' | 'next' | 'average' | 'typical'>('this');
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
  const hasEntries = (c: Category) => data.transactions.some((t) => t.categoryId && family(data, c).includes(t.categoryId));
  // built-in and archived categories only show once something is filed under them
  const tops = topCategories(data).filter((c) => (!c.kind && !c.archived) || hasEntries(c));
  const total = typicalTotal(data);
  const sorted = [...tops].sort((a, b) => (sort === 'amount' ? b.plannedCents - a.plannedCents : a.name.localeCompare(b.name)));
  const groups = mode === 'average' ? averageSpending(data, today) : monthSpending(data, mode === 'next' ? addMonths(month, 1) : month, today);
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
          <button type="button" aria-pressed={mode === 'this'} onClick={() => setMode('this')}>{fmtMonthShort(month)}</button>
          <button type="button" aria-pressed={mode === 'next'} onClick={() => setMode('next')}>{fmtMonthShort(addMonths(month, 1))}</button>
          <button type="button" aria-pressed={mode === 'average'} onClick={() => setMode('average')}>Average</button>
          <button type="button" aria-pressed={mode === 'typical'} onClick={() => setMode('typical')}>Old snapshot</button>
        </div>
        {mode === 'typical' ? (
          <>
            <CategoryDonut slices={typicalSlices(data)} testId="donut-typical" />
            <SeedCaption>The starting snapshot. It does not follow your bills.</SeedCaption>
          </>
        ) : (
          <>
            <CategoryDonut slices={groupSlices(groups)} testId="donut-live" />
            <p className="caption">
              {mode === 'average'
                ? 'An average month, from the bills as they are now.'
                : `${fmtMonth(mode === 'this' ? month : addMonths(month, 1))}: bills by the day they are paid, plus what has been entered or imported.`}
            </p>
          </>
        )}
      </section>

      <div className="stack">
        {mode !== 'typical' && <LiveCategories groups={groups} average={mode === 'average'} />}
        {mode === 'typical' && <section className="card" data-testid="category-list">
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
        </section>}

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
