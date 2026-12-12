import { bulkSetCategory, openEntriesWith, type BulkUndo } from '../lib/bulk';
import { categorizePlan, categorizeUncategorized, isUncategorized, needsCategory, ruleTextFor, uncategorizedWith } from '../lib/categorize';
import { addRule } from '../lib/csv';
import { fmtDay } from '../lib/dates';
import { autoLogText } from '../lib/tabCharges';
import type { Transaction } from '../lib/types';
import { useApp, type Ctx } from './ctx';
import { str, type FormSpec } from './Form';
import { categoryOptions, confirmSpec } from './forms';

const rowsWord = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;

/** The category picker for a row that has none. By default it also saves a rule, and sets the place's other Uncategorized rows. */
export function needsCategorySpec(ctx: Ctx, tx: Transaction): FormSpec {
  const options = categoryOptions(ctx.data).filter((o) => !isUncategorized(ctx.data, { categoryId: o.value }));
  const place = ruleTextFor(ctx.data, tx);
  return {
    title: 'Pick a category',
    note: `${tx.description || tx.note || 'This row'}, ${fmtDay(tx.date)}.`,
    fields: [
      { key: 'category', label: 'Category', type: 'select', options },
      { key: 'always', label: place ? `Always put “${place}” in this category` : 'Always put this place in this category', type: 'toggle' },
      { key: 'contains', label: 'Rule: the description contains', type: 'text', optional: true, showIf: (v) => v.always === true },
    ],
    values: { category: options[0]?.value ?? '', always: place !== '', contains: place },
    submitLabel: 'Save',
    onSubmit: (v) => {
      const categoryId = str(v.category);
      if (!categoryId) return 'Pick a category.';
      const contains = v.always === true ? str(v.contains).toLowerCase() : '';
      if (v.always === true && !contains) return 'Type the words the rule looks for, or switch the rule off.';
      const others = contains ? uncategorizedWith(ctx.data, contains).filter((t) => t.id !== tx.id).length : 0;
      ctx.update((d) => {
        const known = d.categoryRules.some((r) => r.contains.trim().toLowerCase() === contains);
        const ruled = contains && !known ? addRule(d, contains, categoryId) : d;
        // this row, and the same place's other rows that have no category. A row with a category is never touched.
        const ids = [tx.id, ...(contains ? uncategorizedWith(d, contains).map((t) => t.id) : [])];
        return bulkSetCategory(ruled, ids, categoryId).data;
      });
      ctx.toast(contains ? `Rule saved. ${rowsWord(others + 1)} set.` : 'Category set');
    },
  };
}

/** The orange chip on a row with no category. Tapping it opens the picker. */
export function NeedsCategoryChip({ tx }: { tx: Transaction }) {
  const ctx = useApp();
  if (tx.source !== 'import' || !isUncategorized(ctx.data, tx)) return null;
  return (
    <button
      type="button" className="badge badge-need" data-testid="needs-category"
      aria-label={`Needs a category: ${tx.description || tx.note || 'row'}. Pick one.`}
      onClick={() => ctx.openForm(needsCategorySpec(ctx, tx))}
    >
      Needs a category
    </button>
  );
}

/** "12 need a category", as a link to the entries list showing only those. Nothing when none do. */
export function NeedsCategoryLink({ onOpen }: { onOpen?: () => void }) {
  const ctx = useApp();
  const count = needsCategory(ctx.data).length;
  if (count === 0) return null;
  return (
    <button
      type="button" className="badge badge-need" data-testid="needs-category-count" data-count={count}
      onClick={() => { openEntriesWith({ needsCategory: true }); if (onOpen) onOpen(); else ctx.go('entries'); }}
    >
      {count} {count === 1 ? 'needs' : 'need'} a category
    </button>
  );
}

/** "Categorize uncategorized": says how many rows it would set, then sets them and runs the tab matcher. */
export function CategorizeButton({ onDone }: { onDone?: (undo: BulkUndo, label: string) => void }) {
  const ctx = useApp();
  const waiting = needsCategory(ctx.data).length;
  if (waiting === 0) return null;
  const run = () => {
    const plan = categorizePlan(ctx.data);
    if (plan.length === 0) {
      ctx.openForm(confirmSpec(
        'Nothing to set yet',
        `${rowsWord(waiting)} ${waiting === 1 ? 'has' : 'have'} no category, and no rule or earlier row says where ${waiting === 1 ? 'it goes' : 'they go'}. Tap “Needs a category” on a row to pick one and save a rule.`,
        'OK', () => {},
      ));
      return;
    }
    const byRule = plan.filter((p) => p.from === 'rule').length;
    ctx.openForm(confirmSpec(
      `Set a category on ${rowsWord(plan.length)}?`,
      `${waiting} ${waiting === 1 ? 'row has' : 'rows have'} no category. ${byRule} would be set by a rule and ${plan.length - byRule} by what the same place got before. ${waiting - plan.length} would stay Uncategorized. Rows that already have a category are not touched. You can undo it.`,
      `Set ${rowsWord(plan.length)}`,
      () => {
        const done = categorizeUncategorized(ctx.data, ctx.today);
        ctx.update((d) => categorizeUncategorized(d, ctx.today).data);
        onDone?.(done.undo, `category set on ${rowsWord(done.changed)}`);
        ctx.toast([`${rowsWord(done.changed)} set.`, autoLogText(done.logged)].filter(Boolean).join(' '));
      },
    ));
  };
  return <button type="button" className="btn" data-testid="categorize-uncategorized" onClick={run}>Categorize uncategorized</button>;
}
