import { fmtDay, isDate } from '../lib/dates';
import { fmt, toInput } from '../lib/money';
import { editCharge, removeCharge } from '../lib/tabCharges';
import type { TabCharge, TabWeek } from '../lib/tabs';
import { releaseTips, tipsLeft } from '../lib/tips';
import type { Obligation } from '../lib/types';
import type { Ctx } from './ctx';
import { money, str, type FormSpec } from './Form';

// Only previously entered charges can be edited from Entries.
export function chargeSpec(ctx: Ctx, ob: Obligation, week: TabWeek, charge: TabCharge): FormSpec {
  return {
    title: `Edit ${ob.name} charge`,
    note: `Week of ${fmtDay(week.start)} to ${fmtDay(week.end)}.`,
    fields: [
      { key: 'amount', label: 'Amount', type: 'money' },
      { key: 'date', label: 'Day', type: 'date' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { amount: toInput(charge.cents), date: charge.date, note: charge.note !== ob.name ? charge.note : '' },
    submitLabel: 'Save',
    onSubmit: (v) => {
      const date = str(v.date);
      if (!isDate(date)) return 'Day: pick a date.';
      const input = { date, cents: Math.abs(money(v.amount)), note: str(v.note) };
      const next = editCharge(ctx.data, charge.id, input, ctx.today);
      if (typeof next === 'string') return next;
      ctx.update((d) => {
        const again = editCharge(d, charge.id, input, ctx.today);
        return typeof again === 'string' ? d : again;
      });
      ctx.toast('Charge saved');
    },
    actions: [{ label: 'Delete', danger: true, run: () => { ctx.update((d) => removeCharge(d, charge.id)); ctx.toast('Charge deleted'); } }],
  };
}

/** "Use tips elsewhere": take unspent tip money back out of a tab. Never more than the unspent tips. */
export function releaseSpec(ctx: Ctx, ob: Obligation, suggestCents?: number): FormSpec {
  const left = tipsLeft(ctx.data, ob.id, ctx.today);
  return {
    title: 'Use tips elsewhere',
    note: `${fmt(left)} of tips in ${ob.name} is not spent. What you release goes back to safe to spend. The week's own allowance is not touched. You can undo it.`,
    fields: [
      { key: 'amount', label: 'Amount to release', type: 'money' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
    ],
    values: { amount: toInput(Math.min(left, suggestCents ?? left)), note: '' },
    submitLabel: 'Release',
    onSubmit: (v) => {
      const cents = money(v.amount);
      if (cents <= 0) return 'Amount: enter more than zero.';
      if (cents > left) return `Amount: only ${fmt(left)} of tips is unspent.`;
      const next = releaseTips(ctx.data, ob.id, { cents, note: str(v.note) }, ctx.today);
      if (typeof next === 'string') return next;
      ctx.update((d) => {
        const again = releaseTips(d, ob.id, { cents, note: str(v.note) }, ctx.today);
        return typeof again === 'string' ? d : again;
      });
      ctx.toast(`${fmt(cents)} of tips released from ${ob.name}`);
    },
  };
}
