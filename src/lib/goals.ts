import { addDays, diffDays } from './dates';
import { fmt } from './money';
import { payFor } from './schedule';
import type { AppData, Goal, ISODate } from './types';

export interface GoalPlan {
  remainingCents: number;
  /** Distinct expected land dates, for whoever funds the goal, after today and by the target date. */
  landDates: ISODate[];
  /** Remaining divided by the paychecks left, rounded up to the cent. Null when none are left. */
  perPaycheckCents: number | null;
  /** Set when money is still needed and no paychecks are left before the date. */
  neededNowCents: number | null;
  progress: number; // 0..1
  done: boolean;
}

export function goalPlan(goal: Goal, data: AppData, todayDate: ISODate): GoalPlan {
  const remainingCents = goal.done ? 0 : Math.max(0, goal.targetCents - goal.savedCents);
  const dates = new Set<ISODate>();
  for (const stream of data.streams) {
    if (stream.archived || !stream.includeInForecast) continue;
    if (goal.fundedBy !== 'both' && stream.owner !== goal.fundedBy) continue;
    for (const pay of payFor(data, stream, addDays(todayDate, 1), goal.targetDate)) {
      if (pay.status === 'expected') dates.add(pay.expectedLandDate);
    }
  }
  const landDates = [...dates].sort();
  const done = remainingCents === 0;
  const progress = goal.targetCents > 0 ? Math.min(1, goal.savedCents / goal.targetCents) : 0;
  return {
    remainingCents,
    landDates,
    perPaycheckCents: !done && landDates.length > 0 ? Math.ceil(remainingCents / landDates.length) : null,
    neededNowCents: !done && landDates.length === 0 ? remainingCents : null,
    progress,
    done,
  };
}

export type GoalState = 'done' | 'behind' | 'on-track';

export interface GoalStatus {
  state: GoalState;
  /** One line saying why. */
  reason: string;
  /** What a steady pace from the budget start to the target date would have saved by today. */
  paceCents: number;
}

/** The day the budget starts: the earliest paycheck start date. */
export const budgetStart = (data: AppData): ISODate | null =>
  data.streams.map((s) => s.startDate).sort()[0] ?? null;

export const GOAL_RULE =
  'Done: nothing is left to save. Behind: the date has passed, or nothing is saved and no paycheck is left, ' +
  'or less is saved than a steady pace from the budget start to the date. Otherwise on track.';

/** Done, behind or on track, with the reason. */
export function goalStatus(goal: Goal, data: AppData, todayDate: ISODate): GoalStatus {
  const plan = goalPlan(goal, data, todayDate);
  const start = budgetStart(data) ?? todayDate;
  const span = diffDays(goal.targetDate, start);
  const share = span <= 0 ? 1 : Math.min(1, Math.max(0, diffDays(todayDate, start) / span));
  const paceCents = Math.round(goal.targetCents * share);
  const n = plan.landDates.length;
  const needs = plan.perPaycheckCents !== null ? `Needs ${fmt(plan.perPaycheckCents)} a paycheck, ${n} ${n === 1 ? 'check' : 'checks'} left.` : '';
  if (plan.done) return { state: 'done', reason: goal.done ? 'Marked done.' : 'Fully saved.', paceCents };
  if (todayDate > goal.targetDate) {
    return { state: 'behind', reason: `The date has passed with ${fmt(plan.remainingCents)} still needed.`, paceCents };
  }
  if (goal.savedCents <= 0 && n === 0) {
    return { state: 'behind', reason: `Nothing saved and no paycheck left before the date. Needs ${fmt(plan.remainingCents)} now.`, paceCents };
  }
  if (goal.savedCents < paceCents) {
    return {
      state: 'behind',
      reason: `${fmt(goal.savedCents)} saved, a steady pace is ${fmt(paceCents)} by today. ${needs || `Needs ${fmt(plan.remainingCents)} now.`}`,
      paceCents,
    };
  }
  return { state: 'on-track', reason: needs || `Needs ${fmt(plan.remainingCents)} now.`, paceCents };
}

/** Active goals in their order. Archived goals are left out. */
export const sortedGoals = (data: AppData): Goal[] =>
  data.goals.filter((g) => !g.archived).sort((a, b) => a.order - b.order);

/** Moves a goal up (-1) or down (+1). Saved amounts and everything else stay with the goal. */
export function moveGoal(data: AppData, id: string, dir: -1 | 1): AppData {
  const list = sortedGoals(data);
  const i = list.findIndex((g) => g.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return data;
  [list[i], list[j]] = [list[j], list[i]];
  const order = new Map(list.map((g, n) => [g.id, n + 1]));
  return { ...data, goals: data.goals.map((g) => (order.has(g.id) && order.get(g.id) !== g.order ? { ...g, order: order.get(g.id)! } : g)) };
}

export const nextGoalOrder = (data: AppData): number => data.goals.reduce((m, g) => Math.max(m, g.order), 0) + 1;
