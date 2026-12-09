// Every edit sheet in the app, described as a form.

import { earnersOf, peopleOf } from '../lib/people';
import {
  copyBillTo, markLanded, patchOccurrence, patchPay, randomId, remove, removeOccurrence, undoLanded, upsert,
} from '../lib/actions';
import { addDays, diffDays, fmtDay, fmtWeekday, isDate, nowLocal } from '../lib/dates';
import { childrenOf, recompute, topCategories, typicalCategories } from '../lib/categories';
import { nextGoalOrder } from '../lib/goals';
import { fmt, toInput } from '../lib/money';
import { addExtraPay, archiveStream, expectFirstOfMonth, expectNext, expectPay, removeStream, streamHasHistory, unarchiveStream } from '../lib/streams';
import {
  allPay, amountOn, nextOpenDue, occurrences, payFor, type Occurrence, type PayOccurrence,
  isLateWithFee,
} from '../lib/schedule';
import type {
  AmountStatus, AppData, FundedBy, Goal, IncomeStream, Obligation, OccurrenceStatus, Schedule, Transaction,
} from '../lib/types';
import { autoLog, autoLogText } from '../lib/tabCharges';
import type { Ctx } from './ctx';
import { openTargetMatch } from './MatchSheets';
import { openPlan } from './PlanSheet';
import { money, str, type Field, type FormSpec, type Values } from './Form';

const STATUS_OPTIONS = [
  { value: 'confirmed', label: 'Confirmed (I checked it)' },
  { value: 'estimate', label: 'Estimate' },
  { value: 'confirm', label: 'Needs confirming' },
];
const wordList = (v: Values[string] | undefined): string[] => str(v).split(',').map((w) => w.trim()).filter(Boolean);
/** How a bill or a repeating expense can come due. */
const SCHEDULE_OPTIONS = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'two-weeks', label: 'Every two weeks' },
  { value: 'twice-monthly', label: 'Twice a month' },
  { value: 'monthly', label: 'Every month' },
  { value: 'two-months', label: 'Every two months' },
  { value: 'once', label: 'One time' },
];
const ANCHORED = ['weekly', 'two-weeks', 'two-months'];
const KIND_LABEL: Record<Obligation['kind'], string> = {
  bill: 'bill', card: 'card', loan: 'loan', subscription: 'subscription', 'one-time': 'one-time', expense: 'expense (spending that repeats)',
};
const dayOk = (v: Values[string]) => /^\d+$/.test(str(v)) && Number(str(v)) >= 1 && Number(str(v)) <= 31;

export const confirmSpec = (title: string, note: string, label: string, run: () => void): FormSpec => ({
  title, note, fields: [], values: {}, submitLabel: label, onSubmit: () => run(),
});

/** Categories for pickers: in order, sub-categories under their parent, no archived ones. */
export function categoryOptions(data: AppData, keepId?: string) {
  const usable = (c: { id: string; archived?: boolean }) => !c.archived || c.id === keepId;
  return topCategories(data).filter(usable).flatMap((top) => [
    { value: top.id, label: top.name },
    ...childrenOf(data, top.id).filter(usable).map((c) => ({ value: c.id, label: `${top.name}: ${c.name}` })),
  ]);
}

export function expenseSpec(ctx: Ctx, tx?: Transaction): FormSpec {
  const options = categoryOptions(ctx.data, tx?.categoryId);
  const groceries = ctx.data.categories.find((c) => c.name.startsWith('Groceries'));
  return {
    title: tx ? 'Edit expense' : 'Add expense',
    fields: [
      { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'category', label: 'Category', type: 'select', options },
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
      ...(tx ? [] : [
        { key: 'repeat', label: 'Repeats', type: 'select' as const, options: [{ value: 'no', label: 'No, just this once' }, ...SCHEDULE_OPTIONS.filter((o) => o.value !== 'once')] },
        { key: 'name', label: 'Name for the repeating expense', type: 'text' as const, optional: true, placeholder: 'Food', showIf: (v: Values) => v.repeat !== 'no' },
      ]),
    ],
    values: {
      repeat: 'no', name: '',
      amount: tx ? toInput(-tx.amountCents) : '',
      category: tx?.categoryId ?? groceries?.id ?? options[0]?.value ?? '',
      date: tx?.date ?? ctx.today,
      note: tx?.note ?? '',
    },
    submitLabel: tx ? 'Save' : 'Add expense',
    onSubmit: (v) => {
      const cents = Math.abs(money(v.amount));
      if (cents === 0) return 'Amount: enter more than zero.';
      if (!isDate(str(v.date))) return 'Date: pick a date.';
      const repeat = tx ? 'no' : str(v.repeat);
      if (repeat !== 'no') {
        // Spending that repeats is planned ahead like a bill, starting on the date given.
        const date = str(v.date);
        const day = Number(date.slice(8));
        const schedule: Schedule =
          repeat === 'daily' ? { type: 'daily' }
          : repeat === 'monthly' ? { type: 'monthly', day }
          : repeat === 'twice-monthly' ? { type: 'twice-monthly', days: day <= 15 ? [day, day + 15] : [day - 15, day] }
          : { type: repeat as 'weekly' | 'two-weeks' | 'two-months', date };
        const category = ctx.data.categories.find((c) => c.id === str(v.category));
        const name = str(v.name) || str(v.note) || category?.name || 'Expense';
        const ob: Obligation = {
          id: randomId(), name, kind: 'expense', amountCents: cents, amountStatus: 'estimate', schedule,
          includeInForecast: true, review: 'done', status: 'active', startDate: date,
          ...(category ? { categoryId: category.id } : {}), notes: str(v.note),
        };
        ctx.update((d) => upsert(d, 'obligations', ob));
        ctx.toast(`${name}: ${fmt(cents)}, ${SCHEDULE_OPTIONS.find((o) => o.value === repeat)!.label.toLowerCase()}. It is on the Due screen.`);
        return;
      }
      const next: Transaction = {
        id: tx?.id ?? randomId(), date: str(v.date), amountCents: -cents,
        categoryId: str(v.category) || undefined, note: str(v.note),
      };
      ctx.update((d) => upsert(d, 'transactions', next));
      ctx.toast(tx ? 'Expense saved' : `Added ${fmt(cents)}`);
    },
    actions: tx ? [deleteTx(ctx, tx)] : [],
  };
}

/** An imported row: only its category and note can change. */
export function importedSpec(ctx: Ctx, tx: Transaction): FormSpec {
  return {
    title: tx.description || 'Imported row',
    note: `${fmtDay(tx.date)}, ${tx.amountCents > 0 ? '+' : ''}${fmt(tx.amountCents)}, imported into ${tx.accountNickname ?? 'the account'}.`,
    fields: [
      { key: 'category', label: 'Category', type: 'select', options: categoryOptions(ctx.data, tx.categoryId) },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { category: tx.categoryId ?? '', note: tx.note },
    onSubmit: (v) => ctx.update((d) => upsert(d, 'transactions', { ...tx, categoryId: str(v.category) || undefined, note: str(v.note) })),
    actions: [deleteTx(ctx, tx)],
  };
}

const deleteTx = (ctx: Ctx, tx: Transaction) => ({
  label: 'Delete', danger: true,
  run: () => { ctx.update((d) => remove(d, 'transactions', tx.id)); ctx.toast('Deleted'); },
});

/** Income: against one of the paychecks (marks that payday landed) or as other income. */
export function incomeSpec(ctx: Ctx, tx?: Transaction): FormSpec {
  const sources = tx
    ? [{ value: 'other', label: 'Other income' }]
    : [...ctx.data.streams.map((s) => ({ value: s.id, label: s.label })), { value: 'other', label: 'Other income' }];
  return {
    title: tx ? 'Edit income' : 'Add income',
    note: tx ? undefined : 'Pick a paycheck to mark its next payday as landed, or "Other income" for anything else.',
    fields: [
      { key: 'source', label: 'From', type: 'select', options: sources },
      { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'date', label: 'Date it landed (or will land)', type: 'date' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
      ...(tx ? [] : [{ key: 'extra', label: 'An extra check that has not landed yet (a bonus)', type: 'toggle' as const }]),
    ],
    values: { extra: false, source: sources[0].value, amount: tx ? toInput(tx.amountCents) : '', date: tx?.date ?? ctx.today, note: tx?.note ?? '' },
    submitLabel: tx ? 'Save' : 'Add income',
    onSubmit: (v) => {
      const cents = Math.abs(money(v.amount));
      const date = str(v.date);
      if (cents === 0) return 'Amount: enter more than zero.';
      if (!isDate(date)) return 'Date: pick a date.';
      const stream = ctx.data.streams.find((s) => s.id === str(v.source));
      if (!tx && v.extra === true) {
        if (!stream) return 'From: pick whose check it is.';
        const made = addExtraPay(ctx.data, stream.id, date, cents, str(v.note));
        if (typeof made === 'string') return made;
        ctx.update((d) => { const next = addExtraPay(d, stream.id, date, cents, str(v.note)); return typeof next === 'string' ? d : next; });
        ctx.toast(`Expecting ${fmt(cents)} on ${fmtDay(date)}`);
        return;
      }
      if (!stream) {
        const next: Transaction = { id: tx?.id ?? randomId(), date, amountCents: cents, note: str(v.note) };
        ctx.update((d) => upsert(d, 'transactions', next));
        ctx.toast('Income saved');
        return;
      }
      // the still-expected payday nearest the date
      const near = payFor(ctx.data, stream, addDays(date, -10), addDays(date, 21))
        .filter((p) => p.status === 'expected')
        .sort((a, b) => Math.abs(diffDays(a.expectedLandDate, date)) - Math.abs(diffDays(b.expectedLandDate, date)))[0];
      if (!near) return 'No expected payday near that date. Use "Other income" instead.';
      ctx.update((d) => {
        const landed = markLanded(d, stream.id, near.datedDate, cents, date);
        return str(v.note) ? patchPay(landed, stream.id, near.datedDate, { note: str(v.note) }) : landed;
      });
      ctx.toast(`${stream.label} dated ${fmtDay(near.datedDate)} marked landed`);
    },
    actions: tx ? [deleteTx(ctx, tx)] : [],
  };
}

export function billSpec(ctx: Ctx, ob?: Obligation): FormSpec {
  const s = ob?.schedule;
  // the next due date still to settle: where "change when I pay" applies
  const next = ob ? nextOpenDue(ctx.data, ob.id, ctx.today) : undefined;
  const monthlyOrTwice = (v: Values) => v.sched === 'monthly' || v.sched === 'twice-monthly';
  const anchored = (v: Values) => ANCHORED.includes(str(v.sched));
  const tabOn = (v: Values) => v.sched === 'weekly' && v.tab === true;
  const builtIn = new Set(ctx.data.categories.filter((c) => c.kind).map((c) => c.id));
  const fields: Field[] = [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'amount', label: 'Amount (leave blank if unknown)', type: 'money', optional: true },
    { key: 'status', label: 'Amount is', type: 'select', options: STATUS_OPTIONS },
    {
      key: 'kind', label: 'Kind', type: 'select',
      options: (Object.keys(KIND_LABEL) as Obligation['kind'][]).map((k) => ({ value: k, label: KIND_LABEL[k] })),
    },
    {
      key: 'category', label: 'Category (for the Out screen and charts)', type: 'select',
      options: [{ value: '', label: 'No category yet' }, ...categoryOptions(ctx.data, ob?.categoryId).filter((o) => !builtIn.has(o.value))],
    },
    {
      key: 'sched', label: 'Schedule', type: 'select',
      options: SCHEDULE_OPTIONS,
    },
    { key: 'first', label: 'A day it is due (it repeats from this day)', type: 'date', showIf: anchored },
    { key: 'tab', label: 'Spent a little at a time (running tab)', type: 'toggle', showIf: (v) => v.sched === 'weekly' },
    {
      key: 'leftover', label: 'When the week ends', type: 'select', showIf: tabOn,
      options: [{ value: 'back', label: 'Leftover goes back (stays in the account)' }, { value: 'roll', label: 'Leftover rolls over to next week' }],
    },
    { key: 'words', label: 'Auto-log purchases from (store names, comma separated)', type: 'text', optional: true, placeholder: 'CORNER SHOP', showIf: tabOn },
    { key: 'day', label: 'Due day of the month', type: 'number', showIf: monthlyOrTwice },
    { key: 'day2', label: 'Second due day', type: 'number', showIf: (v) => v.sched === 'twice-monthly' },
    { key: 'date', label: 'Due date', type: 'date', showIf: (v) => v.sched === 'once' },
    { key: 'lateDay', label: 'Late after day of the month (optional)', type: 'number', optional: true },
    { key: 'lateFee', label: 'Late fee (optional)', type: 'money', optional: true },
    { key: 'include', label: 'Include in forecast', type: 'toggle' },
    { key: 'confirmNote', label: 'What still needs confirming (blank if nothing)', type: 'text', optional: true },
    { key: 'notes', label: 'Notes', type: 'text', optional: true },
    { key: 'words', label: 'Match words for bank rows (comma separated)', type: 'text', optional: true, placeholder: 'ELECTRIC CO, CITY WATER', showIf: (v) => !tabOn(v) },
    { key: 'tolCents', label: 'Match tolerance in dollars (blank = $1.00 or 2%)', type: 'money', optional: true, showIf: (v) => !tabOn(v) },
    { key: 'daysBefore', label: 'Match up to this many days before the due date (blank = 7)', type: 'number', optional: true, showIf: (v) => !tabOn(v) },
    { key: 'daysAfter', label: 'Match up to this many days after the due date (blank = 10)', type: 'number', optional: true, showIf: (v) => !tabOn(v) },
  ];
  return {
    title: ob ? 'Edit bill' : 'Add bill',
    fields,
    values: {
      name: ob?.name ?? '',
      amount: ob && !ob.amountUnknown ? toInput(ob.amountCents) : '',
      status: ob?.amountStatus ?? 'confirmed',
      kind: ob?.kind ?? 'bill',
      category: ob?.categoryId && !builtIn.has(ob.categoryId) ? ob.categoryId : '',
      sched: s?.type ?? 'monthly',
      day: s?.type === 'monthly' ? String(s.day) : s?.type === 'twice-monthly' ? String(s.days[0]) : '1',
      day2: s?.type === 'twice-monthly' ? String(s.days[1]) : '15',
      date: s?.type === 'once' ? s.date : ctx.today,
      first: s && 'date' in s && s.type !== 'once' ? s.date : ctx.today,
      lateDay: ob?.lateAfterDay ? String(ob.lateAfterDay) : '',
      lateFee: ob?.lateFeeCents ? toInput(ob.lateFeeCents) : '',
      include: ob?.includeInForecast ?? true,
      confirmNote: ob?.confirmNote ?? '',
      notes: ob?.notes ?? '',
      words: (ob?.matchWords ?? []).join(', '),
      tab: !!ob?.tabFrom,
      leftover: ob?.tabRollover ? 'roll' : 'back',
      tolCents: ob?.matchToleranceCents !== undefined ? toInput(ob.matchToleranceCents) : '',
      daysBefore: ob?.matchDaysBefore !== undefined ? String(ob.matchDaysBefore) : '',
      daysAfter: ob?.matchDaysAfter !== undefined ? String(ob.matchDaysAfter) : '',
    },
    submitLabel: ob ? 'Save' : 'Add bill',
    onSubmit: (v) => {
      let schedule: Schedule;
      if (v.sched === 'once') {
        if (!isDate(str(v.date))) return 'Due date: pick a date.';
        schedule = { type: 'once', date: str(v.date) };
      } else if (v.sched === 'daily') {
        schedule = { type: 'daily' };
      } else if (anchored(v)) {
        if (!isDate(str(v.first))) return 'A day it is due: pick a date.';
        schedule = { type: str(v.sched) as 'weekly' | 'two-weeks' | 'two-months', date: str(v.first) };
      } else {
        if (!dayOk(v.day)) return 'Due day: enter 1 to 31.';
        if (v.sched === 'twice-monthly') {
          if (!dayOk(v.day2)) return 'Second due day: enter 1 to 31.';
          schedule = { type: 'twice-monthly', days: [Number(str(v.day)), Number(str(v.day2))] };
        } else schedule = { type: 'monthly', day: Number(str(v.day)) };
      }
      if (str(v.lateDay) && !dayOk(v.lateDay)) return 'Late after day: enter 1 to 31.';
      const blank = str(v.amount) === '';
      const include = v.include === true;
      const next: Obligation = {
        id: ob?.id ?? randomId(),
        name: str(v.name),
        kind: str(v.kind) as Obligation['kind'],
        amountCents: Math.abs(money(v.amount)),
        amountStatus: (blank ? 'confirm' : str(v.status)) as AmountStatus,
        ...(blank ? { amountUnknown: true } : {}),
        ...(str(v.confirmNote) ? { confirmNote: str(v.confirmNote) } : {}),
        schedule,
        ...(ob?.amountChanges ? { amountChanges: ob.amountChanges } : {}),
        ...(str(v.lateDay) && money(v.lateFee) > 0
          ? { lateAfterDay: Number(str(v.lateDay)), lateFeeCents: money(v.lateFee) }
          : {}),
        includeInForecast: include,
        review: include ? 'done' : (ob?.review ?? 'done'),
        status: ob?.status ?? 'active',
        startDate: ob?.startDate ?? ctx.today,
        ...(str(v.category) ? { categoryId: str(v.category) } : {}),
        ...(wordList(v.words).length ? { matchWords: wordList(v.words) } : {}),
        ...(str(v.tolCents) ? { matchToleranceCents: Math.abs(money(v.tolCents)) } : {}),
        ...(ob?.matchTolerancePct !== undefined ? { matchTolerancePct: ob.matchTolerancePct } : {}),
        ...(str(v.daysBefore) ? { matchDaysBefore: Math.abs(Number(str(v.daysBefore))) } : {}),
        ...(str(v.daysAfter) ? { matchDaysAfter: Math.abs(Number(str(v.daysAfter))) } : {}),
        // a tab begins with the week it is switched on in: earlier weeks stay as they were
        ...(tabOn(v) ? { tabFrom: ob?.tabFrom ?? ctx.today, ...(v.leftover === 'roll' ? { tabRollover: true } : {}) } : {}),
        notes: str(v.notes),
      };
      // purchases already imported from this tab's stores are logged straight away
      const logged = autoLog(upsert(ctx.data, 'obligations', next), ctx.today).logged;
      ctx.update((d) => autoLog(upsert(d, 'obligations', next), ctx.today).data);
      ctx.toast(logged.length ? `${ob ? 'Bill saved' : 'Bill added'}. ${autoLogText(logged)}` : ob ? 'Bill saved' : 'Bill added');
    },
    topActions: ob
      ? [
          ...(next ? [{ label: `${next.plan ? 'Change the plan' : 'Change when I pay'} (due ${fmtDay(next.dueDate)})`, keepOpen: true, run: () => openPlan(ctx, next) }] : []),
          ...(ob.status === 'active' ? [{ label: 'Copy to another day', keepOpen: true, run: () => ctx.openForm(copyBillSpec(ctx, ob)) }] : []),
        ]
      : undefined,
    actions: ob
      ? [
          {
            label: ob.status === 'cancelled' ? 'Make active again' : 'Mark cancelled',
            run: () =>
              ctx.update((d) =>
                upsert(d, 'obligations', { ...ob, status: ob.status === 'cancelled' ? 'active' : 'cancelled' }),
              ),
          },
          {
            label: 'Delete', danger: true, keepOpen: true,
            run: () =>
              ctx.openForm(
                confirmSpec(`Delete ${ob.name}?`, 'This removes the bill and its paid history.', 'Delete bill', () => {
                  ctx.update((d) => remove(d, 'obligations', ob.id));
                  ctx.toast('Bill deleted');
                }),
              ),
          },
        ]
      : [],
  };
}

/** One due date of a bill: status, this date's amount, paid date. */
/** One more payment of a bill on a day you pick. Its regular due dates stay as they are. */
export function copyBillSpec(ctx: Ctx, ob: Obligation, from?: Occurrence): FormSpec {
  const base = from ?? amountOn(ob, ctx.today);
  return {
    title: `Copy ${ob.name}`,
    note: `Adds one more payment of this bill on the day you pick. Its regular due dates stay as they are.${ob.includeInForecast ? '' : ' This bill is not in the forecast: copying it puts it in.'}`,
    fields: [
      { key: 'date', label: 'Pay this copy on', type: 'date' },
      { key: 'amount', label: 'Amount', type: 'money' },
    ],
    values: { date: ctx.today, amount: base.amountUnknown ? '' : toInput(base.amountCents) },
    submitLabel: 'Add copy',
    onSubmit: (v) => {
      const date = str(v.date);
      const cents = Math.abs(money(v.amount));
      if (!isDate(date)) return 'Pay this copy on: pick a date.';
      if (cents === 0) return 'Amount: enter an amount above zero.';
      if (occurrences(ctx.data, date, date).some((o) => o.obligationId === ob.id)) {
        return `${ob.name} already has a due date on ${fmtDay(date)}. Pick another day.`;
      }
      ctx.update((d) => copyBillTo(d, ob.id, date, cents));
      ctx.toast(`Copy added for ${fmtDay(date)}`);
    },
  };
}

export function occurrenceSpec(ctx: Ctx, occ: Occurrence): FormSpec {
  const base = amountOn(occ.obligation, occ.dueDate);
  return {
    title: `${occ.name}, due ${fmtDay(occ.dueDate)}`,
    note: occ.tab
      ? 'This week is a running tab. Change its amount here. Marking it paid, skipped or paid elsewhere settles the week by hand and takes it off the tab.'
      : occ.confirmNote || undefined,
    fields: [
      {
        key: 'status', label: 'Status', type: 'select',
        options: [
          { value: 'unpaid', label: 'Unpaid (still owed)' },
          { value: 'paid', label: `Paid from ${ctx.data.accounts[0]?.nickname ?? 'the account'}` },
          { value: 'paid-elsewhere', label: 'Paid elsewhere' },
          { value: 'skipped', label: 'Skipped (not owed)' },
          { value: 'open', label: 'Open item (not sure yet)' },
        ],
      },
      { key: 'amount', label: 'Amount for this due date', type: 'money', optional: true },
      { key: 'amountStatus', label: 'Amount is', type: 'select', options: STATUS_OPTIONS },
      { key: 'paidDate', label: 'Paid on', type: 'date', showIf: (v) => v.status === 'paid' },
      // only where a late fee is in play for this one due date
      ...(occ.feeAccepted || isLateWithFee(occ, ctx.today)
        ? [{ key: 'feeAccepted', label: 'Late fee accepted (already in the amount)', type: 'toggle' as const }]
        : []),
    ],
    values: {
      feeAccepted: occ.feeAccepted,
      // a tab week is stored as unpaid even once it reads as settled
      status: occ.tab ? 'unpaid' : occ.status,
      // a tab week shows its own amount: what was carried is worked out, never stored
      amount: occ.amountUnknown ? '' : toInput(occ.tab ? occ.tab.baseCents : occ.status === 'paid' ? (occ.paidCents ?? occ.amountCents) : occ.amountCents),
      amountStatus: occ.amountStatus,
      paidDate: occ.paidDate ?? ctx.today,
    },
    onSubmit: (v) => {
      const status = str(v.status) as OccurrenceStatus;
      const blank = str(v.amount) === '';
      const cents = Math.abs(money(v.amount));
      const amountStatus = str(v.amountStatus) as AmountStatus;
      // a copy keeps its own amount even when it equals the bill's: that is what stores it
      const same = !occ.storedOnly && !blank && cents === base.amountCents && amountStatus === base.amountStatus && !base.amountUnknown;
      if (status === 'paid' && !isDate(str(v.paidDate))) return 'Paid on: pick a date.';
      ctx.update((d) => {
        const clear: ('paidCents' | 'paidDate' | 'amountCents' | 'amountStatus' | 'amountUnknown' | 'feeAccepted')[] = [];
        if (v.feeAccepted !== true) clear.push('feeAccepted');
        if (status !== 'paid') clear.push('paidCents', 'paidDate');
        const asBill = same || (blank && base.amountUnknown && !occ.storedOnly);
        if (asBill) clear.push('amountCents', 'amountStatus', 'amountUnknown');
        const patch =
          asBill
            ? {}
            : blank
              ? { amountCents: 0, amountUnknown: true, amountStatus: 'confirm' as AmountStatus }
              : { amountCents: cents, amountStatus, amountUnknown: false };
        return patchOccurrence(
          d, occ.obligationId, occ.dueDate,
          {
            status, ...patch,
            ...(v.feeAccepted === true ? { feeAccepted: true } : {}),
            ...(status === 'paid' ? { paidCents: cents, paidDate: str(v.paidDate) } : {}),
            // settling an open item settles its question
            ...(occ.status === 'open' && status !== 'open' ? { confirmNote: '' } : {}),
          },
          clear,
        );
      });
    },
    topActions: [
      { label: occ.plan ? 'Change the plan' : 'Change when I pay', keepOpen: true, run: () => openPlan(ctx, occ) },
      { label: 'Copy to another day', keepOpen: true, run: () => ctx.openForm(copyBillSpec(ctx, occ.obligation, occ)) },
    ],
    actions: [
      { label: 'Find match', keepOpen: true, run: () => openTargetMatch(ctx, { type: 'bill', obligationId: occ.obligationId, dueDate: occ.dueDate }) },
      { label: 'Edit the bill itself', keepOpen: true, run: () => ctx.openForm(billSpec(ctx, occ.obligation)) },
      ...(occ.extra
        ? [{
            label: 'Remove this copy', danger: true,
            run: () => { ctx.update((d) => removeOccurrence(d, occ.obligationId, occ.dueDate)); ctx.toast('Copy removed'); },
          }]
        : []),
    ],
  };
}

/** One payday expected at its own amount. */
export function expectSpec(ctx: Ctx, pay: PayOccurrence): FormSpec {
  return {
    title: `Expect a different amount, ${fmtDay(pay.datedDate)}`,
    note: 'For this one payday only. The forecast and the Estimate tab use it until the pay lands.',
    fields: [{ key: 'amount', label: 'Expected amount', type: 'money' }],
    values: { amount: toInput(pay.plannedCents) },
    onSubmit: (v) => {
      ctx.update((d) => expectPay(d, pay.streamId, pay.datedDate, Math.abs(money(v.amount))));
      ctx.toast(`Expecting ${fmt(Math.abs(money(v.amount)))} on ${fmtDay(pay.datedDate)}`);
    },
  };
}

/** The next few paydays of a stream at one amount (a garnishment, a short stretch). */
export function expectNextSpec(ctx: Ctx, stream: IncomeStream): FormSpec {
  return {
    title: `${stream.label}: next checks`,
    note: `Sets the next few paydays to a different amount. After them it goes back to the planning amount (${fmt(stream.plannedCents)}).`,
    fields: [
      { key: 'amount', label: 'Amount for each of these checks', type: 'money' },
      { key: 'count', label: 'How many checks', type: 'number' },
    ],
    values: { amount: '', count: '3' },
    submitLabel: 'Set these checks',
    onSubmit: (v) => {
      const count = Number(str(v.count));
      if (count < 1 || count > 26) return 'How many checks: enter 1 to 26.';
      const made = expectNext(ctx.data, stream.id, Math.abs(money(v.amount)), count, ctx.today);
      if (made.dates.length === 0) return 'This stream has no upcoming paydays.';
      ctx.update((d) => expectNext(d, stream.id, Math.abs(money(v.amount)), count, ctx.today).data);
      ctx.toast(`${made.dates.length === 1 ? '1 check' : `${made.dates.length} checks`} set to ${fmt(Math.abs(money(v.amount)))}`);
    },
  };
}

/** The first check of each month at its own amount (it carries the month's card tips, say). */
export function expectFirstSpec(ctx: Ctx, stream: IncomeStream): FormSpec {
  return {
    title: `${stream.label}: first check of the month`,
    note: `Sets the first payday of each month, starting next month, to its own amount. The other checks stay at the planning amount (${fmt(stream.plannedCents)}). Run it again later to carry it further out.`,
    fields: [
      { key: 'amount', label: 'Amount for the first check of each month', type: 'money' },
      { key: 'months', label: 'For how many months', type: 'number' },
    ],
    values: { amount: '', months: '12' },
    submitLabel: 'Set these checks',
    onSubmit: (v) => {
      const months = Number(str(v.months));
      if (months < 1 || months > 24) return 'For how many months: enter 1 to 24.';
      const cents = Math.abs(money(v.amount));
      const made = expectFirstOfMonth(ctx.data, stream.id, cents, months, ctx.today);
      if (made.dates.length === 0) return 'No first-of-the-month paydays are waiting in that stretch.';
      ctx.update((d) => expectFirstOfMonth(d, stream.id, cents, months, ctx.today).data);
      ctx.toast(`${made.dates.length === 1 ? '1 first check' : `${made.dates.length} first checks`} set to ${fmt(cents)}`);
    },
  };
}

export function landedSpec(ctx: Ctx, pay: PayOccurrence): FormSpec {
  const landed = pay.status === 'landed';
  return {
    title: `${pay.label}, dated ${fmtDay(pay.datedDate)}`,
    note: `Expected ${fmtWeekday(pay.expectedLandDate)}, planned ${fmt(pay.plannedCents)}${pay.amountStatus === 'estimate' ? ' (estimate)' : ''}.`,
    fields: [
      { key: 'amount', label: 'Actual amount', type: 'money' },
      { key: 'date', label: 'Date it landed', type: 'date' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: {
      amount: toInput(landed ? (pay.actualCents ?? pay.plannedCents) : pay.plannedCents),
      date: landed ? pay.landDate : ctx.today,
      note: pay.note ?? '',
    },
    submitLabel: landed ? 'Save' : 'Mark landed',
    onSubmit: (v) => {
      if (!isDate(str(v.date))) return 'Date: pick a date.';
      ctx.update((d) =>
        patchPay(markLanded(d, pay.streamId, pay.datedDate, Math.abs(money(v.amount)), str(v.date)), pay.streamId, pay.datedDate, {
          note: str(v.note) || undefined,
        }),
      );
      ctx.toast('Marked landed');
    },
    actions: [
      { label: 'Find match', keepOpen: true, run: () => openTargetMatch(ctx, { type: 'pay', streamId: pay.streamId, datedDate: pay.datedDate }) },
      ...(pay.overrideId
        ? [{
            label: pay.extra ? 'Remove this extra check' : landed ? 'Undo landed' : pay.ownAmount ? 'Back to the planning amount' : 'Back to expected',
            run: () => { ctx.update((d) => undoLanded(d, pay.streamId, pay.datedDate)); ctx.toast(pay.extra ? 'Extra check removed' : pay.ownAmount ? 'Back to the planning amount' : 'Back to expected'); },
          }]
        : []),
      ...(pay.status === 'expected'
        ? [{ label: 'Expect a different amount', keepOpen: true, run: () => ctx.openForm(expectSpec(ctx, pay)) }]
        : []),
      ...(pay.status !== 'skipped'
        ? [{
            label: 'Skip this payday', danger: true,
            run: () => ctx.update((d) => patchPay(d, pay.streamId, pay.datedDate, { status: 'skipped', actualCents: undefined, actualLandDate: undefined })),
          }]
        : []),
    ],
  };
}

/** Add or edit an income stream. */
export function streamSpec(ctx: Ctx, stream?: IncomeStream): FormSpec {
  const history = stream ? streamHasHistory(ctx.data, stream.id) : false;
  return {
    title: stream ? stream.label : 'Add income stream',
    note: stream?.note || (stream ? undefined : 'The anchor is any one dated payday. Later paydays repeat from it every week or every two weeks.'),
    fields: [
      { key: 'label', label: 'Name', type: 'text' },
      { key: 'owner', label: 'Whose pay (first name)', type: 'text', suggestions: peopleOf(ctx.data) },
      { key: 'cadence', label: 'How often', type: 'select', options: [{ value: 'weekly', label: 'Every week' }, { value: 'biweekly', label: 'Every two weeks' }] },
      { key: 'anchor', label: 'A dated payday (anchor)', type: 'date' },
      { key: 'offset', label: 'Lands this many days before the dated payday', type: 'number' },
      { key: 'planned', label: 'Planning amount per payday', type: 'money' },
      { key: 'status', label: 'Planning amount is', type: 'select', options: STATUS_OPTIONS.slice(0, 2) },
      { key: 'include', label: 'In the forecast (switch off to pause)', type: 'toggle' },
      { key: 'words', label: 'Match words for bank deposits (comma separated)', type: 'text', optional: true },
    ],
    values: {
      label: stream?.label ?? '', owner: stream?.owner ?? peopleOf(ctx.data)[0] ?? '', cadence: stream?.cadence ?? 'weekly',
      anchor: stream?.anchorDate ?? ctx.today, offset: String(stream?.landOffsetDays ?? 0),
      planned: stream ? toInput(stream.plannedCents) : '', status: stream?.amountStatus ?? 'estimate',
      include: stream?.includeInForecast ?? true,
      words: (stream?.matchWords ?? []).join(', '),
    },
    submitLabel: stream ? 'Save' : 'Add stream',
    onSubmit: (v) => {
      const offset = Number(str(v.offset));
      if (offset < 0 || offset > 6) return 'Days before: enter 0 to 6.';
      if (!isDate(str(v.anchor))) return 'Anchor: pick a date.';
      const { matchWords: _oldWords, ...kept } = stream ?? { id: randomId(), startDate: ctx.today, note: '' };
      const next: IncomeStream = {
        ...kept,
        label: str(v.label), owner: str(v.owner) as IncomeStream['owner'],
        cadence: str(v.cadence) as IncomeStream['cadence'], anchorDate: str(v.anchor),
        landOffsetDays: offset, plannedCents: Math.abs(money(v.planned)),
        amountStatus: str(v.status) as IncomeStream['amountStatus'], includeInForecast: v.include === true,
        ...(wordList(v.words).length ? { matchWords: wordList(v.words) } : {}),
      };
      ctx.update((d) => upsert(d, 'streams', next));
      ctx.toast(stream ? 'Stream saved' : 'Stream added');
    },
    topActions: stream && !stream.archived
      ? [
          { label: 'Different amount for the next few checks', keepOpen: true, run: () => ctx.openForm(expectNextSpec(ctx, stream)) },
          { label: 'Different amount for the first check of each month', keepOpen: true, run: () => ctx.openForm(expectFirstSpec(ctx, stream)) },
        ]
      : undefined,
    actions: stream
      ? [
          stream.archived
            ? { label: 'Unarchive', run: () => { ctx.update((d) => unarchiveStream(d, stream.id)); ctx.toast('Unarchived'); } }
            : { label: 'Archive', run: () => { ctx.update((d) => archiveStream(d, stream.id, ctx.today)); ctx.toast('Archived. Its history stays.'); } },
          ...(history
            ? []
            : [{
                label: 'Delete', danger: true, keepOpen: true,
                run: () =>
                  ctx.openForm(
                    confirmSpec(`Delete ${stream.label}?`, 'It has no landed pay, so nothing is lost.', 'Delete stream', () => {
                      ctx.update((d) => { const r = removeStream(d, stream.id); return typeof r === 'string' ? d : r; });
                      ctx.toast('Stream deleted');
                    }),
                  ),
              }]),
        ]
      : [],
  };
}

/** Add or edit a goal. */
export function goalSpec(ctx: Ctx, goal?: Goal): FormSpec {
  return {
    title: goal ? `Edit goal: ${goal.name}` : 'Add goal',
    fields: [
      { key: 'name', label: 'Name', type: 'text' },
      { key: 'tag', label: 'Short label (like 3a)', type: 'text', optional: true },
      { key: 'target', label: 'Target', type: 'money' },
      { key: 'status', label: 'Target is', type: 'select', options: STATUS_OPTIONS },
      { key: 'confirmNote', label: 'What still needs confirming (blank if nothing)', type: 'text', optional: true },
      { key: 'date', label: 'Target date', type: 'date' },
      { key: 'alt', label: 'Grace amount (optional)', type: 'money', optional: true },
      { key: 'altDate', label: 'Grace date (optional)', type: 'date', optional: true },
      { key: 'saved', label: 'Saved so far', type: 'money' },
      {
        key: 'fundedBy', label: 'Funded by', type: 'select',
        options: [
          { value: 'both', label: 'Both of us' },
          ...[...new Set([...peopleOf(ctx.data), ...(goal && goal.fundedBy !== 'both' ? [goal.fundedBy] : [])])].map((name) => ({ value: name, label: name })),
        ],
      },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: {
      name: goal?.name ?? '', tag: goal?.tag ?? '', target: goal ? toInput(goal.targetCents) : '',
      status: goal?.amountStatus ?? 'confirmed', confirmNote: goal?.confirmNote ?? '', date: goal?.targetDate ?? ctx.today,
      alt: goal?.altTargetCents !== undefined ? toInput(goal.altTargetCents) : '', altDate: goal?.altDate ?? '',
      saved: toInput(goal?.savedCents ?? 0), fundedBy: goal?.fundedBy ?? 'both', note: goal?.note ?? '',
    },
    submitLabel: goal ? 'Save' : 'Add goal',
    onSubmit: (v) => {
      if (!isDate(str(v.date))) return 'Target date: pick a date.';
      if (str(v.altDate) && !isDate(str(v.altDate))) return 'Grace date: pick a date.';
      const order = goal?.order ?? nextGoalOrder(ctx.data);
      const { confirmNote: _c, altTargetCents: _a, altDate: _d, ...rest } = goal ?? { id: randomId(), order, altNote: 'if paid in grace' };
      const next: Goal = {
        ...rest, order, name: str(v.name), tag: str(v.tag) || String(order), targetCents: Math.abs(money(v.target)),
        amountStatus: str(v.status) as AmountStatus,
        ...(str(v.confirmNote) ? { confirmNote: str(v.confirmNote) } : {}),
        targetDate: str(v.date),
        ...(str(v.alt) ? { altTargetCents: Math.abs(money(v.alt)) } : {}),
        ...(str(v.altDate) ? { altDate: str(v.altDate) } : {}),
        savedCents: Math.abs(money(v.saved)), fundedBy: str(v.fundedBy) as FundedBy, note: str(v.note),
      };
      ctx.update((d) => upsert(d, 'goals', next));
      ctx.toast(goal ? 'Goal saved' : 'Goal added');
    },
    actions: goal
      ? [
          { label: goal.done ? 'Not done yet' : 'Mark done', run: () => ctx.update((d) => upsert(d, 'goals', { ...goal, done: !goal.done })) },
          { label: goal.archived ? 'Unarchive' : 'Archive', run: () => ctx.update((d) => upsert(d, 'goals', { ...goal, archived: !goal.archived })) },
          {
            label: 'Delete', danger: true, keepOpen: true,
            run: () =>
              ctx.openForm(
                confirmSpec(`Delete ${goal.name}?`, `This removes the goal and its saved amount of ${fmt(goal.savedCents)}.`, 'Delete goal', () => {
                  ctx.update((d) => remove(d, 'goals', goal.id));
                  ctx.toast('Goal deleted');
                }),
              ),
          },
        ]
      : [],
  };
}

export function savedSpec(ctx: Ctx, goal: Goal): FormSpec {
  return {
    title: `Add money saved: ${goal.name}`,
    note: `Saved so far: ${fmt(goal.savedCents)} of ${fmt(goal.targetCents)}. Enter a negative amount to take money back out.`,
    fields: [{ key: 'amount', label: 'Amount to add', type: 'money' }],
    values: { amount: '' },
    submitLabel: 'Add to saved',
    onSubmit: (v) => {
      const cents = money(v.amount);
      if (cents === 0) return 'Amount: enter an amount.';
      ctx.update((d) => upsert(d, 'goals', { ...goal, savedCents: Math.max(0, goal.savedCents + cents) }));
      ctx.toast('Saved amount updated');
    },
  };
}

export function balanceSpec(ctx: Ctx): FormSpec {
  const account = ctx.data.accounts[0];
  const owed = occurrences(ctx.data, addDays(ctx.today, -800), addDays(ctx.today, -1), ctx.today).filter(
    // a running tab is spent through its week: it is not a bill that may have come out already
    (o) => o.included && o.status === 'unpaid' && !o.tab,
  );
  const key = (o: Occurrence) => `paid:${o.obligationId}:${o.dueDate}`;
  return {
    title: `Update ${account.nickname} balance`,
    note:
      'Type the balance you see now. ' +
      (owed.length
        ? 'Bills below were due earlier and are still marked unpaid. Switch on the ones that already came out, so they are not counted twice.'
        : ''),
    fields: [
      { key: 'balance', label: 'Balance', type: 'money' },
      { key: 'asOf', label: 'As of (Mountain time)', type: 'datetime' },
      ...owed.map((o): Field => ({ key: key(o), label: `${o.name}, due ${fmtDay(o.dueDate)}, ${fmt(o.amountCents)}: already paid`, type: 'toggle' })),
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { balance: toInput(account.balanceCents), asOf: nowLocal(), note: account.note },
    onSubmit: (v) => {
      const asOf = str(v.asOf).slice(0, 16);
      if (!isDate(asOf.slice(0, 10)) || asOf.length < 16) return 'As of: pick a date and time.';
      ctx.update((d) => {
        let next = upsert(d, 'accounts', { ...account, balanceCents: money(v.balance), balanceAsOf: asOf, note: str(v.note) });
        for (const o of owed) {
          if (v[key(o)] === true) {
            next = patchOccurrence(next, o.obligationId, o.dueDate, { status: 'paid', paidCents: o.amountCents, paidDate: o.dueDate });
          }
        }
        return next;
      });
      ctx.toast('Balance updated');
    },
  };
}

export function snapshotSpec(ctx: Ctx): FormSpec {
  // everyone with pay gets an income line, including someone added after the last snapshot
  const earners = [...new Set([...ctx.data.snapshot.incomeByOwner.map((o) => o.owner), ...peopleOf(ctx.data)])];
  const snap = {
    ...ctx.data.snapshot,
    incomeByOwner: earners.map((owner) => ({ owner, cents: ctx.data.snapshot.incomeByOwner.find((o) => o.owner === owner)?.cents ?? 0 })),
  };
  // a parent with a priced breakdown is the sum of its parts, so it is edited there
  const priced = (id: string) => childrenOf(ctx.data, id).some((k) => k.plannedCents > 0);
  const cats = typicalCategories(ctx.data).filter((c) => !priced(c.id));
  return {
    title: 'Replace snapshot',
    note: 'These are the reference figures for a typical month. Totals and net are worked out from what you enter. Categories with a breakdown are edited on Going out.',
    fields: [
      { key: 'label', label: 'Label', type: 'text', placeholder: 'as of (date), from (where the figures came from)' },
      ...snap.incomeByOwner.map((o): Field => ({ key: `in:${o.owner}`, label: `Income, ${o.owner} (a month)`, type: 'money' })),
      ...cats.map((c): Field => ({ key: `cat:${c.id}`, label: `${c.name} (a month)`, type: 'money' })),
      { key: 'alt', label: 'Extra monthly bills that may still be owed', type: 'money' },
      { key: 'altNote', label: 'Note for the alternate net', type: 'text', optional: true },
    ],
    values: {
      label: snap.label,
      ...Object.fromEntries(snap.incomeByOwner.map((o) => [`in:${o.owner}`, toInput(o.cents)])),
      ...Object.fromEntries(cats.map((c) => [`cat:${c.id}`, toInput(c.plannedCents)])),
      alt: toInput(snap.netCents - snap.altNetCents),
      altNote: snap.altNote,
    },
    submitLabel: 'Replace snapshot',
    onSubmit: (v) => {
      const incomeByOwner = snap.incomeByOwner.map((o) => ({ owner: o.owner, cents: Math.abs(money(v[`in:${o.owner}`])) }));
      const incomeCents = incomeByOwner.reduce((s, o) => s + o.cents, 0);
      const alt = Math.abs(money(v.alt));
      ctx.update((d) => {
        // the new figures become the reference values, so nothing shows as edited
        const categories = d.categories.map((cat) => {
          if (!cats.some((c) => c.id === cat.id)) return cat;
          const cents = Math.abs(money(v[`cat:${cat.id}`]));
          return { ...cat, plannedCents: cents, originalCents: cents };
        });
        const next = recompute({
          ...d, categories,
          snapshot: { ...d.snapshot, label: str(v.label), incomeCents, incomeByOwner, altNote: str(v.altNote), outgoCents: -1 },
        });
        return { ...next, snapshot: { ...next.snapshot, altNetCents: next.snapshot.netCents - alt } };
      });
      ctx.toast('Snapshot replaced');
    },
  };
}

/** Next still-expected payday for each person, from the streams that are in the forecast (a check and tips that land the same day count together). */
export function nextPaydays(data: AppData, todayDate: string) {
  // only pay that is in the forecast: a paused stream (tips left out) is not expected money
  const upcoming = allPay(data, todayDate, addDays(todayDate, 45), true).filter((p) => p.status === 'expected');
  return earnersOf(data).map((owner) => {
    const mine = upcoming.filter((p) => p.owner === owner);
    const first = mine[0];
    const same = first ? mine.filter((p) => p.landDate === first.landDate) : [];
    return {
      owner,
      landDate: first?.landDate,
      datedDate: first?.datedDate,
      cents: same.reduce((s, p) => s + p.cents, 0),
      estimate: same.some((p) => p.amountStatus === 'estimate'),
      parts: same.length,
    };
  });
}

