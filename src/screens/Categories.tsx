import { useState, type ReactNode } from 'react';
import { childrenOf, moveCategory, topCategories } from '../lib/categories';
import { moveCategoryTo, moveRuleTo } from '../lib/order';
import { SortableList } from '../ui/Sortable';
import { addRule, moveRule, sortedRules } from '../lib/csv';
import type { CategoryRule } from '../lib/types';
import type { Ctx } from '../ui/ctx';
import { str, type FormSpec } from '../ui/Form';
import { categoryOptions } from '../ui/forms';
import type { Category } from '../lib/types';
import { addCategorySpec, editCategorySpec } from '../ui/categoryForms';
import { useApp } from '../ui/ctx';

function Row({ cat, first, last, child, handle, arrows }: { cat: Category; first: boolean; last: boolean; child?: boolean; handle: ReactNode; arrows: boolean }) {
  const ctx = useApp();
  const used = ctx.data.transactions.filter((t) => t.categoryId === cat.id).length;
  return (
    <div className={`row${child ? ' indent' : ''}`} data-cat={cat.name}>
      {handle}
      <i className="dot" style={{ background: `var(--${cat.color})` }} />
      <div className={`grow${cat.archived ? ' dim' : ''}`}>
        <div className="item-name">{cat.name}</div>
        <div className="sub">
          {[cat.kind && 'built-in', cat.archived && 'archived', `${used} ${used === 1 ? 'entry' : 'entries'}`].filter(Boolean).join(' · ')}
        </div>
      </div>
      {arrows && (
        <>
          <button type="button" className="icon-btn" disabled={first} aria-label={`Move ${cat.name} up`} onClick={() => ctx.update((d) => moveCategory(d, cat.id, -1))}>↑</button>
          <button type="button" className="icon-btn" disabled={last} aria-label={`Move ${cat.name} down`} onClick={() => ctx.update((d) => moveCategory(d, cat.id, 1))}>↓</button>
        </>
      )}
      <button type="button" className="btn" aria-label={`Edit ${cat.name}`} onClick={() => ctx.openForm(editCategorySpec(ctx, cat))}>Edit</button>
    </div>
  );
}

function ruleSpec(ctx: Ctx, rule?: CategoryRule): FormSpec {
  const options = categoryOptions(ctx.data, rule?.categoryId);
  return {
    title: rule ? 'Edit rule' : 'Add rule',
    note: 'When an imported description contains this text (any case), the row gets this category. The first rule that matches wins.',
    fields: [
      { key: 'contains', label: 'Description contains', type: 'text' },
      { key: 'category', label: 'Then category', type: 'select', options },
    ],
    values: { contains: rule?.contains ?? '', category: rule?.categoryId ?? options[0]?.value ?? '' },
    submitLabel: rule ? 'Save' : 'Add rule',
    onSubmit: (v) => {
      ctx.update((d) =>
        rule
          ? { ...d, categoryRules: d.categoryRules.map((r) => (r.id === rule.id ? { ...r, contains: str(v.contains), categoryId: str(v.category) } : r)) }
          : addRule(d, str(v.contains), str(v.category)),
      );
    },
    actions: rule
      ? [{ label: 'Delete', danger: true, run: () => ctx.update((d) => ({ ...d, categoryRules: d.categoryRules.filter((r) => r.id !== rule.id) })) }]
      : [],
  };
}

export function Categories() {
  const ctx = useApp();
  const tops = topCategories(ctx.data);
  const rules = sortedRules(ctx.data.categoryRules);
  // the arrow buttons are the fallback for dragging; they sit behind this switch to leave room for names on a phone
  const [arrows, setArrows] = useState(false);
  return (
    <div className="grid two">
      <section className="card" data-testid="categories">
        <div className="card-head">
          <h2>Categories</h2>
          <button type="button" className="btn primary" onClick={() => ctx.openForm(addCategorySpec(ctx))}>Add category</button>
        </div>
        <button type="button" className="btn" aria-pressed={arrows} data-testid="edit-order" onClick={() => setArrows(!arrows)}>
          {arrows ? 'Done ordering' : 'Edit order with arrows'}
        </button>
        <p className="note">
          Renaming or recoloring keeps every past entry. Archive hides a category from pickers. A category can be
          deleted once nothing uses it. Drag the ⠿ handle to reorder, or switch on the arrows below. The handle also takes the keyboard’s up and down keys.
        </p>
        <SortableList
          testId="sort-categories"
          items={tops} idOf={(c) => c.id} nameOf={(c) => c.name}
          onMove={(id, to) => ctx.update((d) => moveCategoryTo(d, id, to))}
          render={(top, handle, i) => {
            const kids = childrenOf(ctx.data, top.id);
            return (
              <>
                <Row cat={top} first={i === 0} last={i === tops.length - 1} handle={handle} arrows={arrows} />
                {kids.length > 0 && (
                  <SortableList
                    items={kids} idOf={(c) => c.id} nameOf={(c) => c.name}
                    onMove={(id, to) => ctx.update((d) => moveCategoryTo(d, id, to))}
                    render={(k, kidHandle, j) => <Row cat={k} first={j === 0} last={j === kids.length - 1} child handle={kidHandle} arrows={arrows} />}
                  />
                )}
              </>
            );
          }}
        />
        <button type="button" className="btn ghost" onClick={() => ctx.go('settings')}>Back to Settings</button>
      </section>

      <section className="card" data-testid="rules">
        <div className="card-head">
          <h2>Import rules</h2>
          <button type="button" className="btn" onClick={() => ctx.openForm(ruleSpec(ctx))}>Add rule</button>
        </div>
        <p className="note">Used when a bank CSV is imported. Checked from the top; the first match decides the category.</p>
        <SortableList
          testId="sort-rules"
          items={rules} idOf={(r) => r.id} nameOf={(r) => `rule ${r.contains}`}
          onMove={(id, to) => ctx.update((d) => moveRuleTo(d, id, to))}
          render={(r, handle, i) => (
            <div className="row" data-rule={r.contains}>
              {handle}
              <div className="grow">
                <div className="item-name">contains “{r.contains}”</div>
                <div className="sub">then {ctx.data.categories.find((c) => c.id === r.categoryId)?.name ?? 'Uncategorized'}</div>
              </div>
              {arrows && (
                <>
                  <button type="button" className="icon-btn" disabled={i === 0} aria-label={`Move rule ${r.contains} up`} onClick={() => ctx.update((d) => moveRule(d, r.id, -1))}>↑</button>
                  <button type="button" className="icon-btn" disabled={i === rules.length - 1} aria-label={`Move rule ${r.contains} down`} onClick={() => ctx.update((d) => moveRule(d, r.id, 1))}>↓</button>
                </>
              )}
              <button type="button" className="btn" aria-label={`Edit rule ${r.contains}`} onClick={() => ctx.openForm(ruleSpec(ctx, r))}>Edit</button>
            </div>
          )}
        />
        {rules.length === 0 && <p className="sub">No rules yet. Imported rows go to Uncategorized until you add one.</p>}
      </section>
    </div>
  );
}
