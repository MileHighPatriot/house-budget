import type { ChartConfiguration } from 'chart.js';
import { TipsCard } from '../ui/TipsCard';
import { addDays, diffDays, fmtDay, fmtWeekday, isDate } from '../lib/dates';
import { upsert } from '../lib/actions';
import { fmt, fmtSigned, fmtWhole, parseMoney, toInput } from '../lib/money';
import { enterLoungeWeek, loungeStreams, loungeWeeks, splitAverages, splitWeek, undoSplit, type LoungeWeek } from '../lib/split';
import type { Ctx } from '../ui/ctx';
import { money, str, type FormSpec, type Values } from '../ui/Form';
import { payFor, type PayOccurrence } from '../lib/schedule';
import type { IncomeStream } from '../lib/types';
import { Estimate } from '../ui/bits';
import { alpha, ChartBox, type Colors } from '../ui/Chart';
import { useApp } from '../ui/ctx';
import { landedSpec, streamSpec } from '../ui/forms';

const FAR_BACK = -800;

function PayRow({ pay }: { pay: PayOccurrence }) {
  const ctx = useApp();
  const landed = pay.status === 'landed';
  return (
    <li className="row between" data-pay={pay.label} data-dated={pay.datedDate} data-status={pay.status} data-matched={pay.matchedRows}>
      <div className="grow">
        <div className="item-name">Dated {fmtWeekday(pay.datedDate)}</div>
        <div className="sub">
          {landed ? `Landed ${fmtWeekday(pay.landDate)}` : pay.status === 'skipped' ? 'Skipped' : `Expected ${fmtWeekday(pay.expectedLandDate)}`}
          {pay.periodStart ? ` · covers ${fmtDay(pay.periodStart)} to ${fmtDay(pay.periodEnd!)}` : ''}
        </div>
        {landed && !/combined/i.test(pay.note ?? '') && (
          <div className="sub">
            Planned {fmt(pay.plannedCents)} ({fmtSigned(pay.cents - pay.plannedCents)})
          </div>
        )}
        {pay.note && <div className="sub">{pay.note}</div>}
        {pay.matchedRows > 0 && (
          <div className="badges">
            <span className="badge badge-paid">
              {pay.keepManual ? 'linked to' : 'matched to'} {pay.matchedRows === 1 ? 'an imported row' : `${pay.matchedRows} imported rows`}
            </span>
          </div>
        )}
      </div>
      <div className="right">
        <div className="amount">{fmt(pay.cents)}</div>
        {landed ? <span className="badge badge-paid">landed</span>
          : pay.extra ? <span className="badge badge-confirm" data-extra-pay>extra check</span>
          : pay.ownAmount ? <span className="badge badge-confirm" data-own>set for this check</span>
          : pay.amountStatus === 'estimate' && pay.status === 'expected' ? <Estimate /> : null}
      </div>
      <button type="button" className="btn" onClick={() => ctx.openForm(landedSpec(ctx, pay))}>
        {landed ? 'Edit' : pay.status === 'skipped' ? 'Edit' : 'Mark landed'}
      </button>
    </li>
  );
}

function StreamCard({ stream }: { stream: IncomeStream }) {
  const ctx = useApp();
  const { data, today } = ctx;
  const upcoming = payFor(data, stream, today, addDays(today, 80)).slice(0, 5);
  return (
    <section className="card" data-stream={stream.label}>
      <div className="card-head">
        <h2>{stream.label}</h2>
        <button type="button" className="btn ghost" onClick={() => ctx.openForm(streamSpec(ctx, stream))}>Edit</button>
      </div>
      <p className="sub" data-testid="planned">
        Plans at <strong className="num">{fmt(stream.plannedCents)}</strong> a {stream.cadence === 'weekly' ? 'week' : 'check'}{' '}
        {stream.amountStatus === 'estimate' && <Estimate />}
        {stream.includeInForecast ? '' : ' · paused (not in forecast)'}
      </p>
      <ul className="list" style={{ marginTop: 6 }}>
        {upcoming.map((p) => <PayRow key={p.datedDate} pay={p} />)}
      </ul>
    </section>
  );
}

function PayChart({ stream }: { stream: IncomeStream }) {
  const { data, today } = useApp();
  const all = payFor(data, stream, addDays(today, FAR_BACK), addDays(today, 60)).filter(
    (p) => p.status !== 'skipped',
  );
  const landed = all.filter((p) => p.status === 'landed').slice(-5);
  const next = all.filter((p) => p.status === 'expected').slice(0, 3);
  const rows = [...landed, ...next];
  const build = (c: Colors): ChartConfiguration => ({
    type: 'bar',
    data: {
      labels: rows.map((p) => fmtDay(p.datedDate)),
      datasets: [
        { label: 'Expected', data: rows.map((p) => p.plannedCents / 100), backgroundColor: alpha(c.good, 0.4), borderRadius: 1 },
        { label: 'Actual', data: rows.map((p) => (p.status === 'landed' ? p.cents / 100 : null)), backgroundColor: c.good, borderRadius: 1 },
      ],
    },
    options: barOptions(c),
  });
  return (
    <section className="card">
      <h2>{stream.label}: expected vs actual per check</h2>
      <div className="legend">
        <span><i className="dot" style={{ background: 'var(--good)', opacity: 0.45 }} />Expected (planning amount)</span>
        <span><i className="dot" style={{ background: 'var(--good)' }} />Actual</span>
      </div>
      <ChartBox build={build} deps={[JSON.stringify(rows.map((p) => [p.plannedCents, p.cents, p.status]))]} height={220} label={`${stream.label}: expected versus actual per paycheck`} />
      <table className="data" data-testid="pay-table" data-stream={stream.label}>
        <thead><tr><th>Dated</th><th>Landed</th><th className="n">Expected</th><th className="n">Actual</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.datedDate}>
              <td>{fmtDay(p.datedDate)}</td>
              <td>{p.status === 'landed' ? fmtDay(p.landDate) : `exp. ${fmtDay(p.expectedLandDate)}`}</td>
              <td className="n">{fmt(p.plannedCents)}</td>
              <td className="n">{p.status === 'landed' ? fmt(p.cents) : 'not yet'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="caption">Expected is what the plan uses for each check: the planning amount <Estimate />, or the amount set for that check.</p>
    </section>
  );
}

const barOptions = (c: Colors, stacked = false): ChartConfiguration['options'] => ({
  scales: {
    x: { stacked, grid: { display: false }, border: { color: c.axis }, ticks: { color: c['text-2'], maxRotation: 0 } },
    y: {
      stacked, beginAtZero: true, border: { display: false }, grid: { color: c.grid },
      ticks: { color: c['text-2'], maxTicksLimit: 6, callback: (v) => fmtWhole(Number(v) * 100) },
    },
  },
  plugins: { tooltip: { callbacks: { label: (item) => `${item.dataset.label}: ${fmt(Math.round(Number(item.parsed.y) * 100))}` } } },
});

function splitSpec(ctx: Ctx, week: LoungeWeek): FormSpec {
  const suggestion = week.suggestion;
  const apply = (checkCents: number) => {
    const result = splitWeek(ctx.data, week.datedDate, checkCents);
    if (typeof result === 'string') return result;
    ctx.update((d) => { const r = splitWeek(d, week.datedDate, checkCents); return typeof r === 'string' ? d : r; });
    ctx.toast('Week split into check and tips');
    return undefined;
  };
  return {
    title: `Split the week of ${fmtDay(week.datedDate)}`,
    badge: suggestion ? 'suggested, confirm' : undefined,
    note:
      `Week total ${fmt(week.totalCents)}${week.open ? ' so far (week still open)' : ''}. Check and tips must add up to it. ` +
      (suggestion
        ? `Suggested: check ${fmt(suggestion.checkCents)}, tips ${fmt(suggestion.tipsCents)}. ${suggestion.note ?? ''}`
        : week.open ? (week.hint ?? '') : ''),
    fields: [
      { key: 'check', label: 'Check', type: 'money' },
      { key: 'tips', label: 'Tips', type: 'money' },
    ],
    values: {
      check: week.split ? toInput(week.split.checkCents) : '',
      tips: week.split ? toInput(week.split.tipsCents) : '',
    },
    // typing one side fills in the other
    derive: (v, changed) => {
      const other = changed === 'check' ? 'tips' : 'check';
      const typed = parseMoney(String(v[changed] ?? ''));
      if (typed === null || typed < 0 || typed > week.totalCents) return v;
      return { ...v, [other]: toInput(week.totalCents - typed) };
    },
    submitLabel: week.split ? 'Save split' : 'Split',
    onSubmit: (v) => {
      const checkCents = money(v.check);
      const tipsCents = money(v.tips);
      if (checkCents < 0 || tipsCents < 0) return 'Amounts cannot be negative.';
      if (checkCents + tipsCents !== week.totalCents) return `Check and tips must add up to ${fmt(week.totalCents)}.`;
      return apply(checkCents);
    },
    actions: [
      ...(suggestion ? [{ label: 'Use suggestion', run: () => { apply(suggestion.checkCents); } }] : []),
      ...(week.split
        ? [{ label: 'Undo split', run: () => { ctx.update((d) => undoSplit(d, week.datedDate)); ctx.toast('Back to one combined week'); } }]
        : []),
    ],
  };
}

/** One form for a week's check and tips: both land the same day, so they are entered together. */
export function loungeSpec(ctx: Ctx): FormSpec | null {
  const { data, today } = ctx;
  const { check, tips } = loungeStreams(data);
  if (!check || !tips) return null;
  const paydays = payFor(data, check, addDays(today, -28), addDays(today, 8));
  if (paydays.length === 0) return null;
  const weeks = loungeWeeks(data);
  // the payday nearest today that has not been entered yet, else the nearest one
  const byNear = [...paydays].sort((a, b) => Math.abs(diffDays(a.expectedLandDate, today)) - Math.abs(diffDays(b.expectedLandDate, today)));
  const first = byNear.find((p) => p.status === 'expected') ?? byNear[0];
  const cents = (v: Values[string] | undefined): number | null => (str(v) ? parseMoney(str(v)) : null);
  /** What is already stored for a week, as form values. */
  const stored = (dated: string): Values => {
    const week = weeks.find((w) => w.datedDate === dated);
    const pay = paydays.find((p) => p.datedDate === dated);
    return {
      week: dated,
      check: week?.split ? toInput(week.split.checkCents) : '',
      tips: week?.split ? toInput(week.split.tipsCents) : '',
      total: week ? toInput(week.totalCents) : '',
      date: pay?.status === 'landed' ? pay.landDate : today,
    };
  };
  // tips left out of the forecast are not part of the plan
  const plannedCents = check.plannedCents + (tips.includeInForecast ? tips.plannedCents : 0);
  return {
    title: 'Enter check and tips',
    note:
      `Planned ${fmt(plannedCents)} a week${check.amountStatus === 'estimate' || tips.amountStatus === 'estimate' ? ' (estimate)' : ''}. ` +
      'Type the check and the tips. If you only know the total, type that alone and split it later.',
    fields: [
      {
        key: 'week', label: 'Payday', type: 'select',
        options: paydays.map((p) => ({
          value: p.datedDate,
          label: `${fmtWeekday(p.datedDate)}${p.periodStart ? `, covers ${fmtDay(p.periodStart)} to ${fmtDay(p.periodEnd!)}` : ''}${p.status === 'landed' ? ' (entered)' : ''}`,
        })),
      },
      { key: 'check', label: 'Check', type: 'money', optional: true },
      { key: 'tips', label: 'Tips', type: 'money', optional: true },
      { key: 'total', label: 'Week total', type: 'money', optional: true },
      { key: 'date', label: 'Date it landed', type: 'date' },
    ],
    values: stored(first.datedDate),
    derive: (v, changed) => {
      if (changed === 'week') return stored(str(v.week));
      const check = cents(v.check);
      const tips = cents(v.tips);
      const total = cents(v.total);
      if (changed === 'check' || changed === 'tips') {
        return check !== null && tips !== null && check >= 0 && tips >= 0 ? { ...v, total: toInput(check + tips) } : v;
      }
      if (changed === 'total' && total !== null) {
        // the total and one side are known: fill in the other
        if (check !== null && !str(v.tips) && check <= total) return { ...v, tips: toInput(total - check) };
        if (tips !== null && !str(v.check) && tips <= total) return { ...v, check: toInput(total - tips) };
      }
      return v;
    },
    submitLabel: 'Save',
    onSubmit: (v) => {
      const dated = str(v.week);
      const date = str(v.date);
      if (!isDate(date)) return 'Date it landed: pick a date.';
      const check = cents(v.check);
      const tips = cents(v.tips);
      const total = cents(v.total);
      if ([check, tips, total].some((n) => n !== null && n < 0)) return 'Amounts cannot be negative.';
      let entry: Parameters<typeof enterLoungeWeek>[2];
      if (check === null && tips === null) {
        if (total === null) return 'Type the check and the tips, or the week total.';
        entry = { totalCents: total };
      } else if (check === null || tips === null) {
        return `${check === null ? 'Check' : 'Tips'}: type an amount, or 0 if there was none.`;
      } else {
        if (total !== null && total !== check + tips) return `Check and tips add up to ${fmt(check + tips)}, not ${fmt(total)}.`;
        entry = { checkCents: check, tipsCents: tips };
      }
      const result = enterLoungeWeek(ctx.data, dated, entry, date);
      if (typeof result === 'string') return result;
      ctx.update((d) => { const r = enterLoungeWeek(d, dated, entry, date); return typeof r === 'string' ? d : r; });
      ctx.toast('totalCents' in entry ? 'Week saved as one amount' : 'Check and tips saved');
      return undefined;
    },
  };
}

function LoungeCard() {
  const ctx = useApp();
  const { data } = ctx;
  const weeks = loungeWeeks(data);
  const { check, tips } = loungeStreams(data);
  const plannedCents = (check?.plannedCents ?? 0) + (tips?.includeInForecast ? tips.plannedCents : 0);
  const averages = splitAverages(data);
  const rows = weeks.slice(-8);
  const build = (c: Colors): ChartConfiguration => ({
    type: 'bar',
    data: {
      labels: rows.map((w) => fmtDay(w.datedDate)),
      datasets: [
        {
          type: 'line', label: 'Planned', data: rows.map(() => plannedCents / 100),
          borderColor: c.neutral, borderWidth: 2, borderDash: [5, 4], pointRadius: 0,
        },
        { label: 'Check', data: rows.map((w) => (w.split ? w.split.checkCents / 100 : null)), backgroundColor: c.s3, stack: 'week', borderColor: c.surface, borderWidth: { top: 2 } },
        { label: 'Tips', data: rows.map((w) => (w.split ? w.split.tipsCents / 100 : null)), backgroundColor: c.s4, stack: 'week', borderRadius: 1 },
        { label: 'Combined', data: rows.map((w) => (w.split ? null : w.totalCents / 100)), backgroundColor: alpha(c.s3, 0.45), stack: 'week', borderRadius: 1 },
      ],
    } as ChartConfiguration['data'],
    options: barOptions(c, true),
  });
  const use = (stream: IncomeStream | undefined, cents: number) => {
    if (stream) { ctx.update((d) => upsert(d, 'streams', { ...stream, plannedCents: cents })); ctx.toast('Planning amount updated'); }
  };
  return (
    <section className="card" data-testid="lounge-weeks">
      <h2>{check?.owner ? `${check.owner}: ` : ''}weekly check and tips vs plan</h2>
      <div className="legend">
        <span><i className="dot" style={{ background: 'var(--s3)' }} />Check</span>
        <span><i className="dot" style={{ background: 'var(--s4)' }} />Tips</span>
        <span><i className="dot" style={{ background: 'var(--s3)', opacity: 0.45 }} />Combined (not split)</span>
        <span><i className="dot" style={{ background: 'var(--neutral)', height: 2 }} />Planned {fmt(plannedCents)} a week</span>
      </div>
      <ChartBox build={build} deps={[JSON.stringify(rows), plannedCents]} height={220} label="Weekly check and tips versus the planned line" />
      <ul className="list" data-testid="weeks-table">
        {rows.map((w) => (
          <li key={w.datedDate} className="row between" data-week={w.datedDate} data-split={w.split ? 'yes' : 'no'}>
            <div className="grow">
              <div className="item-name">Week of {fmtDay(w.datedDate)}{w.open ? ' (so far)' : ''}</div>
              <div className="sub">
                {w.split ? `Check ${fmt(w.split.checkCents)} · tips ${fmt(w.split.tipsCents)}` : 'Check and tips combined'}
                {' · '}{fmtSigned(w.totalCents - plannedCents)} vs plan
              </div>
              {!w.split && w.suggestion && (
                <div className="badges"><span className="badge badge-confirm">suggested, confirm</span></div>
              )}
            </div>
            <span className="amount">{fmt(w.totalCents)}</span>
            <button type="button" className="btn" aria-label={`Split the week of ${fmtDay(w.datedDate)}`} onClick={() => ctx.openForm(splitSpec(ctx, w))}>
              {w.split ? 'Edit' : 'Split'}
            </button>
          </li>
        ))}
      </ul>
      {averages && (
        <div className="day-detail" data-testid="suggested-planning">
          <div className="strong">Suggested planning amounts <span className="badge badge-confirm">suggested, confirm</span></div>
          <p className="sub">Averages of the {averages.weeks} complete {averages.weeks === 1 ? 'week' : 'weeks'} split so far. Your planning amounts only change if you tap Use.</p>
          <ul className="list">
            {([['Check', check, averages.checkCents], ['Tips', tips, averages.tipsCents]] as const).map(([label, stream, cents]) => (
              <li key={label} className="row between">
                <div className="grow">
                  <div className="item-name">{label}: {fmt(cents)} a week</div>
                  <div className="sub">Planned now: {fmt(stream?.plannedCents ?? 0)}</div>
                </div>
                <button type="button" className="btn" disabled={!stream || stream.plannedCents === cents} aria-label={`Use ${fmt(cents)} for ${label}`} onClick={() => use(stream, cents)}>
                  Use
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="caption">
        Planned line: {fmt(plannedCents)} a week <Estimate /> ({tips?.includeInForecast ? 'check plus cash tips' : 'check only'}). Weeks run Friday to Thursday.
      </p>
    </section>
  );
}

export function ComingIn() {
  const { data, today } = useApp();
  const ctx = useApp();
  const active = data.streams.filter((s) => !s.archived);
  const archived = data.streams.filter((s) => s.archived);
  // one chart per plain paycheck; a weekly check-and-tips pair shares the weeks card
  const plain = active.filter((s) => !s.role);
  // once the weekly check is archived its section goes too: what landed stays under History
  const weeklyCheck = loungeStreams(data).check;
  const weeklyOn = Boolean(weeklyCheck) && !weeklyCheck!.archived;
  const history = data.streams
    // an archived stream has no card of its own, so what landed today shows here right away
    .flatMap((s) => payFor(data, s, addDays(today, FAR_BACK), s.archived ? today : addDays(today, -1)))
    .filter((p) => p.status !== 'expected')
    .sort((a, b) => b.landDate.localeCompare(a.landDate));
  const lounge = weeklyOn ? loungeSpec(ctx) : null;
  return (
    <div className="grid two">
      <div className="stack">
        {lounge && (
          <section className="card tight">
            <button type="button" className="btn primary block" data-testid="enter-lounge" onClick={() => ctx.openForm(lounge)}>
              Enter check and tips
            </button>
            <p className="caption">One step for the week: both land on the same day.</p>
          </section>
        )}
        {active.map((s) => <StreamCard key={s.id} stream={s} />)}
        <TipsCard />
        <section className="card tight">
          <button type="button" className="btn block" onClick={() => ctx.openForm(streamSpec(ctx))}>Add income stream</button>
          {archived.length > 0 && (
            <details data-testid="archived-streams">
              <summary>Archived streams ({archived.length})</summary>
              <ul className="list">
                {archived.map((s) => (
                  <li key={s.id} className="row between">
                    <span className="item-name grow">{s.label}</span>
                    <button type="button" className="btn ghost" onClick={() => ctx.openForm(streamSpec(ctx, s))}>Edit</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
      <div className="stack">
        {plain.map((s) => <PayChart key={s.id} stream={s} />)}
        {weeklyOn && <LoungeCard />}
        <section className="card" data-testid="pay-history">
          <h2>History</h2>
          <ul className="list">
            {history.map((p) => (
              <li key={p.streamId + p.datedDate}>
                <div className="sub strong">{p.label}</div>
                <ul className="list"><PayRow pay={p} /></ul>
              </li>
            ))}
            {history.length === 0 && <li className="sub">Nothing landed yet.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
