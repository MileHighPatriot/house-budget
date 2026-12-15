// Day-by-day projected account balance, the first shortfall, and the
// monthly in vs out totals.

import { transferIds } from './categories';
import { addDays, fmtDay, maxDate, monthEnd, monthStart } from './dates';
import { fmt } from './money';
import { allPay, countsInForecast, occurrences } from './schedule';
import type { AppData, ISODate } from './types';

export interface DayIn { label: string; cents: number; planned: boolean; kind?: string }
export interface DayOut {
  label: string;
  cents: number;
  dueDate: ISODate;
  obligationId: string;
  lateDate?: ISODate;
  lateFeeCents?: number;
  /** Was due before the balance's as-of date and is still unpaid. */
  carried: boolean;
  kind?: string;
}
export interface ForecastDay {
  date: ISODate;
  balanceCents: number;
  ins: DayIn[];
  outs: DayOut[];
  everydayCents: number;
  shortfall: boolean;
  gapCents: number;
}

export const asOfDate = (data: AppData): ISODate => data.accounts[0].balanceAsOf.slice(0, 10);
export const horizonEnd = (data: AppData, todayDate: ISODate): ISODate =>
  addDays(maxDate(asOfDate(data), todayDate), data.settings.horizonDays);

/**
 * Starts from the balance on its as-of date and walks to the horizon.
 * - Pay is added on its land date (actual if landed, planned otherwise). Pay
 *   landing on or before the as-of date is already in the balance.
 * - Included, unpaid bills are subtracted on the day they will be paid: the due
 *   date, or the chosen day or payment-plan days when that due date has a plan. Bills due on the
 *   as-of date are subtracted that day. Unpaid bills from before the as-of
 *   date (marked "still owed") are also subtracted that first day.
 * - Everyday spending, if on, comes out each day after the as-of date.
 */
export const beforeDeposits=(day:ForecastDay)=>day.balanceCents-day.ins.reduce((s,p)=>s+p.cents,0)
export interface Scenario { cut?:number; rise?:number; delay?:number; shock?:number }
export function forecast(data: AppData, todayDate: ISODate, scenario:Scenario={}): ForecastDay[] {
  const start = asOfDate(data);
  const end = horizonEnd(data, todayDate);
  const { cushionCents, includeEveryday, everydayDailyCents } = data.settings;

  const outsByDay = new Map<ISODate, DayOut[]>();
  // a bill due just past the horizon may be paid early, inside it
  const push = (day: ISODate, out: DayOut) => outsByDay.set(day, [...(outsByDay.get(day) ?? []), out]);
  for (const occ of occurrences(data, addDays(start, -800), addDays(end, 62), todayDate)) {
    // A spending tab: a charge dated after the balance was read is not in that balance yet. Any other charge is, and is never an outflow here.
    for (const charge of occ.included && occ.tab ? occ.tab.charges : []) {
      if (charge.inBalance || charge.date > end) continue;
      push(charge.date < start ? start : charge.date, {
        label: `${occ.name} (spent)`, cents: charge.cents, dueDate: occ.dueDate, obligationId: occ.obligationId, carried: false,
      });
    }
    if (!countsInForecast(occ)) continue;
    for (const payment of occ.payments) {
      if (payment.date > end) continue;
      const day = payment.date < start ? start : payment.date;
      const list = outsByDay.get(day) ?? [];
      list.push({
        label: payment.part
          ? `${occ.name} (payment ${payment.part.index} of ${payment.part.of})`
          : occ.partlyPaidCents ? `${occ.name} (rest)` : occ.name,
        kind: occ.amountStatus,
        cents: occ.amountStatus==='estimate' ? Math.round(payment.cents*(100+(scenario.rise??0))/100) : payment.cents,
        dueDate: occ.dueDate,
        obligationId: occ.obligationId,
        lateDate: occ.lateDate,
        lateFeeCents: occ.lateFeeCents,
        carried: payment.date < start,
      });
      outsByDay.set(day, list);
    }
  }

  const insByDay = new Map<ISODate, DayIn[]>();
  for (const pay of allPay(data, addDays(start, 1), end, true)) {
    if (pay.status === 'skipped') continue;
    const kind = pay.status==='landed' ? 'actual' : pay.ownAmount ? 'confirmed' : pay.amountStatus;
    const date = addDays(pay.landDate, kind==='actual'?0:scenario.delay??0);
    const list = insByDay.get(date) ?? [];
    const semi = data.streams.find(s => s.id === pay.streamId)?.semi;
    const tips = semi && pay.datedDate >= semi.from && !pay.ownAmount && kind !== 'actual' ? semi.tips : 0;
    const estimated = kind === 'estimate' ? pay.cents : tips;
    const adjusted = pay.cents - Math.round(estimated * (scenario.cut ?? 0) / 100);
    list.push({ label: pay.label, kind: tips ? kind + " base + estimated tips" : kind, cents: adjusted, planned: pay.status !== 'landed' });
    insByDay.set(date, list);
  }

  if(scenario.shock) push(maxDate(start,todayDate),{label:'Unexpected expense',cents:scenario.shock,dueDate:todayDate,obligationId:'',carried:false});
  const days: ForecastDay[] = [];
  let balance = data.accounts[0].balanceCents;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const ins = insByDay.get(d) ?? [];
    const outs = outsByDay.get(d) ?? [];
    const everydayCents = includeEveryday && d > start ? Math.round(everydayDailyCents*(100+(data.settings.everydayStatus==="estimate"?scenario.rise??0:0))/100) : 0;
    balance += ins.reduce((s, x) => s + x.cents, 0);
    balance -= outs.reduce((s, x) => s + x.cents, 0);
    balance -= everydayCents;
    const shortfall = balance < cushionCents;
    days.push({
      date: d, balanceCents: balance, ins, outs, everydayCents,
      shortfall, gapCents: shortfall ? cushionCents - balance : 0,
    });
  }
  return days;
}

export interface Shortfall {
  date: ISODate;
  gapCents: number;
  causes: DayOut[];
  /** First later day back at or above the cushion. */
  coveredBy?: ISODate;
  /** The causing bill's late date and fee, when it has one. */
  late?: { date: ISODate; feeCents: number; coveredInTime: boolean };
  /** "covered by Dec 2, before the Dec 8 late fee" */
  outlook: string;
}

export function firstShortfall(days: ForecastDay[], cushionCents: number): Shortfall | null {
  const i = days.findIndex((d) => d.shortfall);
  if (i < 0) return null;
  const day = days[i];
  const covered = days.slice(i + 1).find((d) => d.balanceCents >= cushionCents);
  const lateCause = day.outs
    .filter((o) => o.lateDate && o.lateFeeCents && o.lateDate >= day.date)
    .sort((a, b) => a.lateDate!.localeCompare(b.lateDate!))[0];
  const late = lateCause
    ? {
        date: lateCause.lateDate!,
        feeCents: lateCause.lateFeeCents!,
        coveredInTime: !!covered && covered.date <= lateCause.lateDate!,
      }
    : undefined;
  let outlook: string;
  if (late) {
    outlook = late.coveredInTime
      ? `covered by ${fmtDay(covered!.date)}, before the ${fmtDay(late.date)} late fee`
      : `still short on ${fmtDay(late.date)}, ${fmt(late.feeCents)} late fee likely`;
  } else {
    outlook = covered ? `covered by ${fmtDay(covered.date)}` : 'not covered within the forecast';
  }
  return { date: day.date, gapCents: day.gapCents, causes: day.outs, coveredBy: covered?.date, late, outlook };
}

export interface MonthSummary {
  month: string;
  inCents: number;
  outCents: number;
  /** The current month and later are projections. */
  projected: boolean;
  payCents: number;
  extraIncomeCents: number;
  billsCents: number;
  spendingCents: number;
  allowanceCents: number;
}

/**
 * In = pay by land date (actual if landed, planned otherwise) plus extra income
 * entries. Out = included bills paid (or to be paid) that month, plus quick-add spending up to
 * today and the everyday allowance for the days after today.
 */
export function monthSummary(data: AppData, month: string, todayDate: ISODate): MonthSummary {
  const from = monthStart(month);
  const to = monthEnd(month);
  // A payday matched to imported rows counts through those rows (below), not here.
  const payCents = allPay(data, from, to, true)
    .filter((p) => p.matchedRows === 0 || p.keepManual)
    .reduce((s, p) => s + p.cents, 0);
  // Rows linked to a payday whose hand-entered actual is kept do not count again.
  const kept = new Set(data.matches.filter((m) => m.keepManual).map((m) => m.rowId));
  // transfers are money moving between our own accounts: neither income nor spending
  const transfers = transferIds(data);
  const inMonth = data.transactions.filter(
    (t) => t.date >= from && t.date <= to && !(t.categoryId && transfers.has(t.categoryId)) && !kept.has(t.id),
  );
  const extraIncomeCents = inMonth.filter((t) => t.amountCents > 0).reduce((s, t) => s + t.amountCents, 0);
  const spendingCents = inMonth
    .filter((t) => t.amountCents < 0 && t.date <= todayDate)
    .reduce((s, t) => s - t.amountCents, 0);
  let billsCents = 0;
  const paidIn = (d: ISODate) => d >= from && d <= to;
  // A bill counts in the month it is paid, so one that is moved, put off or split moves its money with it.
  for (const occ of occurrences(data, addDays(from, -800), addDays(to, 400), todayDate)) {
    if (!occ.included) continue;
    if (occ.status === 'unpaid') {
      // what is still owed, on the day (or days) it will be paid; matched rows count on their own, below
      for (const p of occ.payments) if (paidIn(p.date)) billsCents += p.cents;
    } else if (occ.status === 'paid' && occ.matchedRowIds.length === 0 && paidIn(occ.paidDate ?? occ.dueDate)) {
      billsCents += occ.paidCents ?? occ.amountCents;
    }
  }
  let allowanceCents = 0;
  if (data.settings.includeEveryday) {
    const first = maxDate(from, addDays(todayDate, 1));
    for (let d = first; d <= to; d = addDays(d, 1)) allowanceCents += data.settings.everydayDailyCents;
  }
  return {
    month,
    inCents: payCents + extraIncomeCents,
    outCents: billsCents + spendingCents + allowanceCents,
    projected: to >= todayDate,
    payCents, extraIncomeCents, billsCents, spendingCents, allowanceCents,
  };
}
