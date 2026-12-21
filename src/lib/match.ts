// Matching imported bank rows to the bills and paychecks the app already
// tracks, so a pair counts once. Suggestions only: nothing is matched until
// it is confirmed by hand.

import { transferIds } from './categories';
import { addDays, diffDays, fmtDay } from './dates';
import { fmt } from './money';
import { billTolerance, links, occurrences, payOccurrences, type Links } from './schedule';
import { namedUuid } from './uuid';
import type { AppData, ISODate, Match, MatchTarget, Transaction } from './types';

export const DAYS_BEFORE = 7;
export const DAYS_AFTER = 10;
/** A paycheck is matched within this many days of its expected land date. */
export const PAY_DAYS = 3;
/** A strong match is within this many days of the due date or a planned pay date. */
export const STRONG_DAYS = 3;
const MAX_SHOWN = 4;

export type SuggestionKind = 'exact' | 'late-fee' | 'partial' | 'pay';

export interface Suggestion {
  target: MatchTarget;
  kind: SuggestionKind;
  /** "Rent, due Dec 1" */
  label: string;
  /** The amount, or "planned (amount) (estimate)", plus a note such as "may include the late fee" */
  detail: string;
  /** A match word of the bill or paycheck appears in the row's description. */
  wordHit: boolean;
  /** How far the row's amount is from the amount it is compared with. */
  amountDiff: number;
  /** Days between the row and the due date or expected land date. */
  dateDiff: number;
  /**
   * Bills only: the name matches, the amount is within the bill's tolerance and
   * the row is within three days of the due date or a planned pay date. Still
   * only a suggestion: it is matched by a tap, never on its own.
   */
  strong?: boolean;
  /** Payday only: it already has a hand-entered actual of this much, so confirming must ask which to use. */
  manualCents?: number;
}

export const matchId = (rowId: string): string => namedUuid(`m.${rowId}`);
export const matchOf = (data: AppData, rowId: string): Match | undefined => data.matches.find((m) => m.rowId === rowId);
export const sameTarget = (a: MatchTarget, b: MatchTarget): boolean =>
  a.type === 'bill' && b.type === 'bill'
    ? a.obligationId === b.obligationId && a.dueDate === b.dueDate
    : a.type === 'pay' && b.type === 'pay' && a.streamId === b.streamId && a.datedDate === b.datedDate;

const hasWord = (words: string[] | undefined, description: string): boolean => {
  const text = description.toLowerCase();
  return (words ?? []).some((w) => w.trim() !== '' && text.includes(w.trim().toLowerCase()));
};

/** Rows that can be matched: imported, not a transfer. */
export function isMatchable(data: AppData, row: Transaction): boolean {
  return row.source === 'import' && row.amountCents !== 0 && !(row.categoryId && transferIds(data).has(row.categoryId));
}

/** Words first, then the closer amount, then the closer date. */
const rank = (a: Suggestion, b: Suggestion): number =>
  Number(b.wordHit) - Number(a.wordHit) || a.amountDiff - b.amountDiff || a.dateDiff - b.dateDiff || a.label.localeCompare(b.label);

function billSuggestions(data: AppData, row: Transaction): Suggestion[] {
  const amount = Math.abs(row.amountCents);
  const text = row.description ?? row.note;
  const out: Suggestion[] = [];
  for (const occ of occurrences(data, addDays(row.date, -60), addDays(row.date, 60))) {
    if (occ.status !== 'unpaid' && occ.status !== 'open') continue;
    const ob = occ.obligation;
    // Never offer a former spending tab, including in bulk confirmation.
    if (ob.tabFrom) continue;
    const before = ob.matchDaysBefore ?? DAYS_BEFORE;
    const after = ob.matchDaysAfter ?? DAYS_AFTER;
    const gap = diffDays(row.date, occ.dueDate); // positive = after the due date
    // a bill being paid on other days is looked for around those days too
    const days = [occ.dueDate, ...(occ.plan?.payDate ? [occ.plan.payDate] : []), ...(occ.plan?.parts ?? []).map((part) => part.date)];
    if (!days.some((day) => { const g = diffDays(row.date, day); return g >= -before && g <= after; })) continue;
    const owed = occ.remainingCents;
    const tolerance = billTolerance(ob, occ.amountCents);
    const wordHit = hasWord(ob.matchWords, text);
    const base = { target: { type: 'bill' as const, obligationId: ob.id, dueDate: occ.dueDate }, wordHit, dateDiff: Math.abs(gap), label: `${ob.name}, due ${fmtDay(occ.dueDate)}` };
    const owedText = occ.partlyPaidCents ? `${fmt(owed)} left of ${fmt(occ.amountCents)}` : fmt(occ.amountCents);
    if (occ.amountUnknown || occ.amountCents === 0) {
      if (wordHit) out.push({ ...base, kind: 'partial', detail: 'amount not entered yet', amountDiff: amount });
    } else if (Math.abs(amount - owed) <= tolerance) {
      const near = days.some((day) => Math.abs(diffDays(row.date, day)) <= STRONG_DAYS);
      out.push({ ...base, kind: 'exact', detail: owedText, amountDiff: Math.abs(amount - owed), ...(wordHit && near ? { strong: true } : {}) });
    } else if (occ.lateFeeCents && !occ.feeAccepted && Math.abs(amount - (owed + occ.lateFeeCents)) <= tolerance) {
      out.push({
        ...base, kind: 'late-fee', detail: `${owedText}, may include the ${fmt(occ.lateFeeCents)} late fee`,
        amountDiff: Math.abs(amount - (owed + occ.lateFeeCents)),
      });
    } else if (wordHit && amount < owed) {
      out.push({ ...base, kind: 'partial', detail: `${owedText}, this would be a part payment`, amountDiff: owed - amount });
    }
  }
  return out;
}

function paySuggestions(data: AppData, row: Transaction, matched: Links): Suggestion[] {
  const text = row.description ?? row.note;
  const out: Suggestion[] = [];
  for (const stream of data.streams) {
    if (stream.archived) continue;
    const lounge = !!stream.role;
    for (const pay of payOccurrences(stream, data.payOverrides, addDays(row.date, -45), addDays(row.date, 45), matched)) {
      if (pay.status === 'skipped') continue;
      // lounge pay: any day of its Friday to Thursday week; other pay: near the expected land date
      const inWindow = lounge
        ? row.date >= pay.datedDate && row.date <= addDays(pay.datedDate, 6)
        : Math.abs(diffDays(row.date, pay.expectedLandDate)) <= PAY_DAYS;
      if (!inWindow) continue;
      const manual = pay.status === 'landed' && (pay.matchedRows === 0 || pay.keepManual);
      out.push({
        target: { type: 'pay', streamId: stream.id, datedDate: pay.datedDate },
        kind: 'pay',
        label: `${stream.label}, dated ${fmtDay(pay.datedDate)}`,
        detail: manual
          ? `already entered by hand as ${fmt(pay.cents)}`
          : pay.matchedRows > 0
            ? `${fmt(pay.matchedCents)} matched so far, planned ${fmt(pay.plannedCents)}`
            : `planned ${fmt(pay.plannedCents)}${pay.amountStatus === 'estimate' ? ' (estimate)' : ''}`,
        wordHit: hasWord(stream.matchWords, text),
        amountDiff: Math.abs(row.amountCents - pay.plannedCents),
        dateDiff: Math.abs(diffDays(row.date, pay.expectedLandDate)),
        ...(manual ? { manualCents: pay.cents } : {}),
      });
    }
  }
  return out;
}

/**
 * What an imported row might be, best first. Money out is compared with
 * unpaid bills (and open items); money in with paychecks.
 */
export function suggest(data: AppData, row: Transaction, matched: Links = links(data)): Suggestion[] {
  if (!isMatchable(data, row)) return [];
  const list = row.amountCents < 0 ? billSuggestions(data, row) : paySuggestions(data, row, matched);
  return list.sort(rank).slice(0, MAX_SHOWN);
}

/**
 * Two suggestions are "close" when neither clearly wins: the same on match
 * words and both within a dollar of each other on amount (bills), or both in
 * the window for a paycheck. Then both are shown and neither is offered first.
 */
export function isAmbiguous(list: Suggestion[]): boolean {
  if (list.length < 2) return false;
  const [a, b] = list;
  if (a.wordHit !== b.wordHit) return false;
  return a.kind === 'pay' ? true : Math.abs(a.amountDiff - b.amountDiff) <= 100;
}

/** Confirms a match for one row (replacing any earlier one for that row). */
export function confirmMatch(data: AppData, rowId: string, target: MatchTarget, keepManual = false): AppData {
  const next: Match = { id: matchId(rowId), rowId, target, ...(keepManual ? { keepManual: true } : {}) };
  const rows = data.transactions.map((t) => {
    if (t.id !== rowId || !t.noMatch) return t;
    const { noMatch: _n, ...rest } = t;
    return rest;
  });
  return { ...data, transactions: rows, matches: [...data.matches.filter((m) => m.rowId !== rowId), next] };
}

/** Removes a row's match. The bill or payday is exactly as it was stored, since a match never rewrites it. */
export const unmatch = (data: AppData, rowId: string): AppData => ({
  ...data,
  matches: data.matches.filter((m) => m.rowId !== rowId),
});

/** "Not a match": the row stops asking. */
export const setNoMatch = (data: AppData, rowId: string, noMatch: boolean): AppData => ({
  ...data,
  transactions: data.transactions.map((t) => {
    if (t.id !== rowId) return t;
    const { noMatch: _n, ...rest } = t;
    return noMatch ? { ...rest, noMatch: true } : rest;
  }),
});

export interface Pending { row: Transaction; suggestions: Suggestion[] }

/** Imported rows with a suggestion that are neither matched nor set aside. These may double count. */
export function needsMatching(data: AppData): Pending[] {
  const matchedRows = new Set(data.matches.map((m) => m.rowId));
  const matched = links(data);
  return data.transactions
    .filter((t) => t.source === 'import' && !t.noMatch && !matchedRows.has(t.id))
    .map((row) => ({ row, suggestions: suggest(data, row, matched) }))
    .filter((p) => p.suggestions.length > 0)
    .sort((a, b) => a.row.date.localeCompare(b.row.date));
}

export interface StrongMatch { row: Transaction; suggestion: Suggestion }

/**
 * The rows that can be confirmed with one tap: exactly one strong suggestion
 * for the row, and no other row with a strong claim on the same due date.
 */
export function strongMatches(data: AppData, pending: Pending[] = needsMatching(data)): StrongMatch[] {
  const key = (t: MatchTarget) => (t.type === 'bill' ? `${t.obligationId}|${t.dueDate}` : `${t.streamId}|${t.datedDate}`);
  const single = pending.flatMap(({ row, suggestions }) => {
    const strong = suggestions.filter((s) => s.strong);
    return strong.length === 1 ? [{ row, suggestion: strong[0] }] : [];
  });
  const claims = new Map<string, number>();
  for (const p of pending) for (const s of p.suggestions) if (s.strong) claims.set(key(s.target), (claims.get(key(s.target)) ?? 0) + 1);
  return single.filter((m) => claims.get(key(m.suggestion.target)) === 1);
}

/** Confirms every strong match. Each bill then counts as paid by its row. */
export const confirmStrong = (data: AppData): AppData =>
  strongMatches(data).reduce((d, m) => confirmMatch(d, m.row.id, m.suggestion.target), data);

/** Unmatched imported rows that could belong to one bill due date or payday ("Find match"). */
export function candidateRows(data: AppData, target: MatchTarget): { row: Transaction; suggestion: Suggestion }[] {
  const matchedRows = new Set(data.matches.map((m) => m.rowId));
  const matched = links(data);
  const out: { row: Transaction; suggestion: Suggestion }[] = [];
  for (const row of data.transactions) {
    if (row.source !== 'import' || matchedRows.has(row.id)) continue;
    const hit = suggest(data, row, matched).find((s) => sameTarget(s.target, target));
    if (hit) out.push({ row, suggestion: hit });
  }
  return out.sort((a, b) => Number(b.suggestion.wordHit) - Number(a.suggestion.wordHit) || a.suggestion.amountDiff - b.suggestion.amountDiff);
}

/** The rows matched to one bill due date or payday. */
export function rowsFor(data: AppData, target: MatchTarget): Transaction[] {
  const ids = new Set(data.matches.filter((m) => sameTarget(m.target, target)).map((m) => m.rowId));
  return data.transactions.filter((t) => ids.has(t.id));
}

export const targetDate = (t: MatchTarget): ISODate => (t.type === 'bill' ? t.dueDate : t.datedDate);
