import { useState } from 'react';
import { fmtDay, fmtWeekday, isDate } from '../lib/dates';
import { fmt } from '../lib/money';
import {
  addTip, defaultPayday, editTip, paydayChoices, paydayKey, removeTip, SHIFT_BUDGET_HIGH_CENTS, SHIFT_BUDGET_LOW_CENTS, SHIFT_TEXT,
  SHIFTS_PER_WEEK, tipsLeft, tipsTarget, tipState, tipSummary, tipTabs, undoRelease, WEEK_BUDGET_HIGH_CENTS, WEEK_BUDGET_LOW_CENTS, type TipLevel,
} from '../lib/tips';
import type { AppData, TipEntry } from '../lib/types';
import { useApp, type Ctx } from './ctx';
import { money, str, type FormSpec } from './Form';
import { releaseSpec } from './TabSheet';

const LEVEL: Record<TipLevel, string> = { below: 'below the budget', within: 'within the budget', above: 'above the budget' };
const REPEAT: Record<string, string> = { weekly: 'a week', 'two-weeks': 'every two weeks', monthly: 'a month', daily: 'a day' };

/** "to Snacks, expected", "in Snacks", or nothing for a log-only entry. */
export function tipPlaceText(data: AppData, entry: TipEntry): string {
  const state = tipState(data, entry);
  if (!state.tab) return '';
  return state.landed ? `in ${state.tab.name}` : `to ${state.tab.name}, expected`;
}

export function tipSpec(ctx: Ctx, entry?: TipEntry): FormSpec {
  const { data } = ctx;
  const tabs = tipTabs(data);
  const target = tipsTarget(data);
  const firstDate = entry?.workDate ?? ctx.today;
  // the paydays near the shift, plus the one already linked, whatever its date
  const choices = paydayChoices(data, firstDate);
  const linked = entry?.payStreamId && entry.payDate ? paydayKey({ streamId: entry.payStreamId, datedDate: entry.payDate }) : '';
  const options = [
    { value: '', label: 'Not linked to a paycheck' },
    ...choices.map((c) => ({ value: paydayKey(c), label: c.label })),
    ...(linked && !choices.some((c) => paydayKey(c) === linked) ? [{ value: linked, label: `The paycheck dated ${fmtDay(entry!.payDate!)}` }] : []),
  ];
  const guess = (date: string): string => {
    const pay = isDate(date) ? defaultPayday(data, date) : undefined;
    const key = pay ? paydayKey(pay) : '';
    return options.some((o) => o.value === key) ? key : '';
  };
  const state = entry ? tipState(data, entry) : undefined;
  const left = state?.tab && state.landed ? tipsLeft(data, state.tab.id, ctx.today) : 0;
  return {
    title: entry ? 'Edit tips' : 'Add tips for a shift',
    note: tabs.length > 0
      ? 'Tips are never counted as income. Sent to a spending tab, they add to that tab once the money has arrived: when the linked paycheck is in, or, with no paycheck linked, once the balance has been read on or after the shift date. Cash you keep in your pocket: pick Log only.'
      : 'Tips are logged here only. They are not counted as income anywhere else.',
    fields: [
      { key: 'date', label: 'Shift date', type: 'date' },
      { key: 'amount', label: 'Tips', type: 'money' },
      { key: 'note', label: 'Note', type: 'text', optional: true },
      { key: 'fromPaycheck', label: 'These tips come on a paycheck', type: 'toggle' },
      { key: 'paycheck', label: 'Which paycheck', type: 'select', options, optional: true, showIf: (v) => v.fromPaycheck === true },
      ...(tabs.length > 0
        ? [{ key: 'tab', label: 'Goes to', type: 'select' as const, optional: true, options: [{ value: '', label: 'Log only' }, ...tabs.map((t) => ({ value: t.id, label: `${t.name} spending tab` }))] }]
        : []),
    ],
    values: {
      date: firstDate, amount: entry ? (entry.cents / 100).toFixed(2) : '', note: entry?.note ?? '',
      // a new entry follows the tab picked in Settings: with one picked, tips are taken to come on the paycheck
      fromPaycheck: entry ? entry.fromPaycheck === true : !!target,
      paycheck: entry ? linked : target ? guess(firstDate) : '',
      tab: entry ? (state?.tab?.id ?? '') : (target?.id ?? ''),
    },
    // the paycheck follows the shift date until one is picked by hand
    derive: (v, changed) => {
      if (changed === 'date' && v.fromPaycheck === true) return { ...v, paycheck: guess(str(v.date)) };
      if (changed === 'fromPaycheck' && v.fromPaycheck === true && !str(v.paycheck)) return { ...v, paycheck: guess(str(v.date)) };
      return v;
    },
    submitLabel: entry ? 'Save' : 'Add tips',
    topActions: entry && state?.tab && left > 0
      ? [{ label: 'Use tips elsewhere', run: () => ctx.openForm(releaseSpec(ctx, state.tab!, entry.cents)), keepOpen: true }]
      : [],
    onSubmit: (v) => {
      const date = str(v.date);
      const cents = money(v.amount);
      if (!isDate(date)) return 'Shift date: pick a date.';
      if (cents < 0) return 'Tips: enter zero or more.';
      if (str(v.amount) === '') return 'Tips: enter an amount.';
      const fromPaycheck = v.fromPaycheck === true;
      const [payStreamId, payDate] = fromPaycheck && str(v.paycheck) ? str(v.paycheck).split('|') : [undefined, undefined];
      const fields = { workDate: date, cents, note: str(v.note), fromPaycheck, payStreamId, payDate, tabId: str(v.tab) || undefined };
      ctx.update((d) => (entry ? editTip(d, entry.id, fields) : addTip(d, fields)));
      ctx.toast(entry ? 'Tips updated' : 'Tips added');
    },
    actions: entry
      ? [{ label: 'Delete', danger: true, run: () => { ctx.update((d) => removeTip(d, entry.id)); ctx.toast('Tips deleted'); } }]
      : [],
  };
}

/** One logged shift: tap to edit. An entry sent to a tab says where it stands, greyed until the money has arrived. */
function TipLine({ entry: t }: { entry: TipEntry }) {
  const ctx = useApp();
  const state = tipState(ctx.data, t);
  const where = tipPlaceText(ctx.data, t);
  return (
    <button
      type="button" className="btn ghost block" style={{ textAlign: 'left', whiteSpace: 'normal', height: 'auto' }} data-tip={t.workDate}
      data-tip-state={state.tab ? (state.landed ? 'landed' : 'expected') : 'log'} onClick={() => ctx.openForm(tipSpec(ctx, t))}
    >
      {/* one run of text, so a long line wraps as a sentence */}
      <span style={{ flex: 1 }}>
        {fmtWeekday(t.workDate)}: {fmt(t.cents)}{t.note ? ` · ${t.note}` : ''}{t.fromPaycheck ? ' · on a paycheck' : ''}
        {where && <span className={state.landed ? '' : 'dim'}> · {where}</span>}
      </span>
    </button>
  );
}

/** Tips per shift, by pay week, against the cigar budget. */
export function TipsCard() {
  const ctx = useApp();
  const [all, setAll] = useState(false);
  const s = tipSummary(ctx.data, ctx.today);
  const weeks = all ? s.weeks : s.weeks.slice(0, 5);
  const target = tipsTarget(ctx.data);
  const hasTabs = tipTabs(ctx.data).length > 0;
  return (
    <section className="card" data-testid="tips-card" data-covered={s.coveredWeeks} data-weeks={s.recent.length} data-average={s.averageCents ?? ''}>
      <h2>Tips log</h2>
      <button type="button" className="btn primary block" data-testid="add-tips" onClick={() => ctx.openForm(tipSpec(ctx))}>Add tips for a shift</button>
      <p className="mid" style={{ marginTop: 10 }} data-testid="tips-line">{s.line}</p>
      <table className="data wraps">
        <tbody>
          <tr><th>Cigar budget a week</th><td className="n">{fmt(WEEK_BUDGET_LOW_CENTS)} to {fmt(WEEK_BUDGET_HIGH_CENTS)}</td></tr>
          <tr><th>{s.recent.length > 0 ? `${s.recent.length}-week average` : 'Average'}</th><td className="n">{s.averageCents === null ? 'not yet' : fmt(s.averageCents)}</td></tr>
          {hasTabs && (
            <tr data-testid="tips-target" data-target={target?.name ?? ''}>
              <th>New tips go to</th>
              <td className="n">{target ? `${target.name} spending tab` : 'Log only'}</td>
            </tr>
          )}
          {s.bill && (
            <tr>
              <th>{s.bill.name} bill</th>
              <td className="n">
                {fmt(s.bill.cents)} {REPEAT[s.bill.schedule] ?? ''}
                {s.bill.next ? `, ${fmt(s.bill.next.cents)} from ${fmtDay(s.bill.next.from)}` : ''}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {ctx.data.tipReleases.map((release) => (
        <div key={release.id} className="row between">
          <span className="sub grow">
            Released {fmt(release.cents)} from {ctx.data.obligations.find((ob) => ob.id === release.tabId)?.name ?? 'a budget'} on {fmtDay(release.date)}
            {release.note ? ' · ' + release.note : ''}
          </span>
          <button type="button" className="btn ghost" onClick={() => {
            ctx.update((d) => undoRelease(d, release.id));
            ctx.toast('Release undone');
          }}>Undo</button>
        </div>
      ))}
      <ul className="list" data-testid="tip-weeks">
        {weeks.map((w) => (
          <li key={w.start} data-week={w.start} data-cents={w.cents} data-level={w.level}>
            <div className="row between">
              <div className="grow">
                <div className="item-name">Week of {fmtDay(w.start)}{w.current ? ' (so far)' : ''}</div>
                <div className="sub">{fmtDay(w.start)} to {fmtDay(w.end)} · {w.shifts} of {SHIFTS_PER_WEEK} shifts · {LEVEL[w.level]}</div>
              </div>
              <span className={`amount${w.level === 'below' && !w.current ? ' neg' : ''}`}>{fmt(w.cents)}</span>
            </div>
            {w.entries.map((t) => (
              <TipLine key={t.id} entry={t} />
            ))}
          </li>
        ))}
      </ul>
      {s.weeks.length > 5 && (
        <button type="button" className="btn ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `See all ${s.weeks.length} weeks`}</button>
      )}
      <p className="caption">
        Weeks run Friday to Thursday. The budget is {fmt(SHIFT_BUDGET_LOW_CENTS)} to {fmt(SHIFT_BUDGET_HIGH_CENTS)} a shift, {SHIFTS_PER_WEEK} shifts a week: {SHIFT_TEXT}{' '}
        A week counts as covered at {fmt(WEEK_BUDGET_LOW_CENTS)} or more. Tips are never counted as income.{hasTabs ? ' Pick the spending tab new tips go to in Settings.' : ''}
      </p>
    </section>
  );
}
