import type { AppData } from './types';
import { monthKey, monthStart, monthEnd, addMonths } from './dates';
import { occurrences } from './schedule';
import { forecast } from './forecast';
export interface Plan {
  weeks?: Record<string, Record<string, number>>;
  target?: number;
  business?: Business[];
  roles?: Record<string, string>;
}
export function reserves(data: AppData) {
  let emergency = 0,
    rent = 0,
    held = 0;
  for (const goal of data.goals) {
    if (goal.archived) continue;
    const role = data.settings.health?.roles?.[goal.id] ?? '';
    if (role.startsWith('Rent')) rent += goal.savedCents;
    if (role.startsWith('Emergency')) emergency += goal.savedCents;
    if (role.endsWith('inside')) held += goal.savedCents;
  }
  return { emergency, rent, held };
}
export function housing(data: AppData, today: string) {
  const month = monthKey(today),
    next = addMonths(month, 1);
  const roles = data.settings.health?.roles ?? {};
  const items = occurrences(data, monthStart(month), monthEnd(next), today).filter(
    (o) => ['Rent', 'Fee'].includes(roles[o.obligationId]) && !['skipped'].includes(o.status),
  );
  const current = items.filter((o) => monthKey(o.dueDate) === month);
  const paid = (o: (typeof items)[number]) =>
    ['paid', 'paid-elsewhere'].includes(o.status) ? (o.paidCents ?? o.amountCents) : (o.partlyPaidCents ?? 0);
  const sum = (list: typeof items) => list.reduce((s, o) => s + o.amountCents, 0);
  return {
    items,
    total: sum(current),
    fees: sum(current.filter((o) => roles[o.obligationId] === 'Fee')),
    paid: current.reduce((s, o) => s + paid(o), 0),
    next: sum(items.filter((o) => monthKey(o.dueDate) === next)),
  };
}
export function simulation(data: AppData, today: string, date: string, amount: number, allocated: number) {
  const days = forecast(data, today);
  const end = days[days.length - 1];
  return {
    free: amount - allocated,
    end:
      date >= today && date >= days[0].date && date <= end.date
        ? end.balanceCents + amount - allocated
        : undefined,
  };
}
export interface Business {
  name: string;
  month: string;
  gross: number;
  expenses: number;
  tax: number;
  projected: boolean;
  row: string;
}
export function business(data: AppData, month: string) {
  const entries = (data.settings.health?.business ?? []).filter((e) => e.month === month);
  const ids = new Set(entries.filter((e) => !e.projected).map((e) => e.row));
  const transferred = data.transactions
    .filter((t) => ids.has(t.id) && t.amountCents > 0 && monthKey(t.date) === month)
    .reduce((s, t) => s + t.amountCents, 0);
  const net = (projected: boolean) =>
    entries.filter((e) => e.projected === projected).reduce((s, e) => s + e.gross - e.expenses - e.tax, 0);
  return { entries, transferred, confirmed: net(false), projected: net(true) };
}
export function capture(data: AppData, key: string, metrics: Record<string, number>) {
  const health = data.settings.health;
  if (health?.weeks?.[key]) return data;
  return {
    ...data,
    settings: { ...data.settings, health: { ...health, weeks: { ...health?.weeks, [key]: metrics } } },
  };
}
