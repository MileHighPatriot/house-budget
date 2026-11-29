// Forms for managing categories and the breakdown under a parent.

import {
  addCategory, categoryUsage, childrenOf, deleteCategory, isUnused, setArchived, setCategoryAmount, topCategories,
} from '../lib/categories';
import { fmt, toInput } from '../lib/money';
import type { Category } from '../lib/types';
import type { Ctx } from './ctx';
import { money, str, type FormSpec } from './Form';
import { categoryOptions, confirmSpec } from './forms';

export const COLORS = [
  { value: 's1', label: 'Blue' }, { value: 's2', label: 'Orange' }, { value: 's3', label: 'Aqua' },
  { value: 's4', label: 'Yellow' }, { value: 's5', label: 'Pink' }, { value: 's6', label: 'Green' },
  { value: 's7', label: 'Violet' }, { value: 's8', label: 'Red' }, { value: 'neutral', label: 'Gray' },
];

const parentOptions = (ctx: Ctx, self?: Category) => [
  { value: '', label: 'None (top level)' },
  ...topCategories(ctx.data)
    .filter((c) => !c.kind && !c.archived && c.id !== self?.id)
    .map((c) => ({ value: c.id, label: c.name })),
];

export function addCategorySpec(ctx: Ctx, parent?: Category): FormSpec {
  return {
    title: parent ? `Add to ${parent.name}` : 'Add category',
    note: parent
      ? `${parent.name} always totals its breakdown. A new part with an amount changes the ${parent.name} total and the typical month.`
      : undefined,
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'color', label: 'Color', type: 'select', options: COLORS },
      ...(parent
        ? [{ key: 'amount', label: 'Typical amount a month', type: 'money' as const, optional: true }]
        : [{ key: 'parent', label: 'Inside (optional)', type: 'select' as const, optional: true, options: parentOptions(ctx) }]),
    ],
    values: { name: '', color: parent?.color ?? 's1', parent: '', amount: '' },
    submitLabel: 'Add',
    onSubmit: (v) => {
      const name = str(v.name);
      if (ctx.data.categories.some((c) => c.name.toLowerCase() === name.toLowerCase() && (c.parentId ?? '') === (parent?.id ?? str(v.parent)))) {
        return 'There is already a category with that name.';
      }
      ctx.update((d) =>
        addCategory(d, { name, color: str(v.color), parentId: parent?.id ?? (str(v.parent) || undefined), plannedCents: Math.abs(money(v.amount)) }),
      );
      ctx.toast('Category added');
    },
  };
}

/** Rename, recolor, move under a parent, archive or delete. */
export function editCategorySpec(ctx: Ctx, cat: Category): FormSpec {
  const usage = categoryUsage(ctx.data, cat.id);
  const canMove = !cat.kind && usage.children === 0;
  const remove = () => {
    if (isUnused(usage)) {
      ctx.openForm(
        confirmSpec(`Delete ${cat.name}?`, 'Nothing uses this category.', 'Delete category', () => {
          ctx.update((d) => { const r = deleteCategory(d, cat.id); return typeof r === 'string' ? d : r; });
          ctx.toast('Category deleted');
        }),
      );
    } else ctx.openForm(moveAndDeleteSpec(ctx, cat));
  };
  return {
    title: `Edit ${cat.name}`,
    note: cat.kind ? 'Built-in category: it can be renamed and recolored, not deleted.' : undefined,
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'color', label: 'Color', type: 'select', options: COLORS },
      ...(canMove ? [{ key: 'parent', label: 'Inside', type: 'select' as const, optional: true, options: parentOptions(ctx, cat) }] : []),
    ],
    values: { name: cat.name, color: cat.color, parent: cat.parentId ?? '' },
    onSubmit: (v) => {
      const parentId = canMove ? str(v.parent) || undefined : cat.parentId;
      ctx.update((d) => {
        const { parentId: _was, ...rest } = cat;
        const moved = (parentId ?? '') !== (cat.parentId ?? '');
        const next: Category = {
          ...rest, name: str(v.name), color: str(v.color), ...(parentId ? { parentId } : {}),
          ...(moved ? { order: d.categories.filter((c) => (c.parentId ?? '') === (parentId ?? '')).length } : {}),
        };
        // setArchived re-totals parents and the typical month after the change
        return setArchived({ ...d, categories: d.categories.map((c) => (c.id === cat.id ? next : c)) }, cat.id, !!cat.archived);
      });
    },
    actions: cat.kind
      ? []
      : [
          {
            label: cat.archived ? 'Unarchive' : 'Archive',
            run: () => { ctx.update((d) => setArchived(d, cat.id, !cat.archived)); ctx.toast(cat.archived ? 'Unarchived' : 'Archived'); },
          },
          { label: 'Delete', danger: true, keepOpen: true, run: remove },
        ],
  };
}

function moveAndDeleteSpec(ctx: Ctx, cat: Category): FormSpec {
  const usage = categoryUsage(ctx.data, cat.id);
  if (usage.children > 0) {
    return confirmSpec(
      `${cat.name} has sub-categories`,
      'Remove or move its sub-categories first, or archive it instead. Archiving keeps all history.',
      'Archive instead',
      () => ctx.update((d) => setArchived(d, cat.id, true)),
    );
  }
  const options = categoryOptions(ctx.data).filter((o) => o.value !== cat.id);
  const used = [
    usage.entries && `${usage.entries} ${usage.entries === 1 ? 'entry' : 'entries'}`,
    usage.rules && `${usage.rules} import ${usage.rules === 1 ? 'rule' : 'rules'}`,
    usage.bills && `${usage.bills} ${usage.bills === 1 ? 'bill' : 'bills'}`,
  ].filter(Boolean).join(', ');
  return {
    title: `Delete ${cat.name}`,
    note: `${used} use this category. Move them to another category, then delete it. Or archive it to keep everything as it is.`,
    fields: [{ key: 'to', label: 'Move its entries to', type: 'select', options }],
    values: { to: options[0]?.value ?? '' },
    submitLabel: 'Move and delete',
    onSubmit: (v) => {
      const result = deleteCategory(ctx.data, cat.id, str(v.to));
      if (typeof result === 'string') return result;
      ctx.update((d) => { const r = deleteCategory(d, cat.id, str(v.to)); return typeof r === 'string' ? d : r; });
      ctx.toast('Entries moved and category deleted');
    },
    actions: [{ label: 'Archive instead', run: () => { ctx.update((d) => setArchived(d, cat.id, true)); ctx.toast('Archived'); } }],
  };
}

/** One part of a parent's breakdown: its name and typical monthly amount. */
export function breakdownSpec(ctx: Ctx, child: Category, parent: Category): FormSpec {
  const usage = categoryUsage(ctx.data, child.id);
  return {
    title: `${parent.name}: ${child.name}`,
    note:
      `${parent.name} always totals its breakdown, so this changes the ${parent.name} total and the typical month.` +
      (child.originalCents !== undefined ? ` Starting value: ${fmt(child.originalCents)}.` : ''),
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'amount', label: 'Typical amount a month', type: 'money' },
    ],
    values: { name: child.name, amount: toInput(child.plannedCents) },
    onSubmit: (v) => {
      ctx.update((d) =>
        setCategoryAmount(
          { ...d, categories: d.categories.map((c) => (c.id === child.id ? { ...c, name: str(v.name) } : c)) },
          child.id, Math.abs(money(v.amount)),
        ),
      );
    },
    actions: [
      ...(child.originalCents !== undefined && child.originalCents !== child.plannedCents
        ? [{ label: `Back to ${fmt(child.originalCents)}`, run: () => ctx.update((d) => setCategoryAmount(d, child.id, child.originalCents!)) }]
        : []),
      {
        label: 'Remove', danger: true, keepOpen: true,
        run: () =>
          ctx.openForm(
            confirmSpec(
              `Remove ${child.name}?`,
              usage.entries + usage.rules > 0
                ? `Its entries move up to ${parent.name}. The ${parent.name} total drops by ${fmt(child.plannedCents)}.`
                : `The ${parent.name} total drops by ${fmt(child.plannedCents)}.`,
              'Remove',
              () => {
                ctx.update((d) => { const r = deleteCategory(d, child.id, parent.id); return typeof r === 'string' ? d : r; });
                ctx.toast('Removed');
              },
            ),
          ),
      },
    ],
  };
}

export { childrenOf };
