// Bank CSV import. Only the mapped columns are ever read into a record; every
// other column is dropped here and never stored. Identifier columns cannot be
// mapped at all, and digit runs inside descriptions are masked.

import { randomId } from './actions';
import { diffDays, isDate, makeDate } from './dates';
import { categorizer } from './categorize';
import { findOverlap } from './overlap';
import { isManualKey } from '../../supabase/functions/_shared/purchases';
import type { AppData, CategoryRule, ColumnMap, ImportMapping, ISODate, Transaction } from './types';
import { UNCATEGORIZED_ID } from './types';

/** Splits CSV text into rows of cells. Handles quotes, doubled quotes, CRLF and a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/**
 * Headers that look like an identifier column (account, card, member and
 * similar numbers). These can never be mapped, so they are never stored.
 */
export const isBlockedHeader = (header: string): boolean =>
  /acc(oun)?t|card|rout|member|iban|number|last\s*(4|four)/i.test(header);

export interface Table {
  headers: string[];
  rows: string[][];
  /** Headers that may be mapped. */
  mappable: string[];
  /** Headers that are refused. */
  blocked: string[];
}

export function readTable(text: string): Table {
  const [head = [], ...rows] = parseCsv(text);
  const headers = head.map((h) => h.trim());
  return {
    headers,
    rows,
    mappable: headers.filter((h) => h !== '' && !isBlockedHeader(h)),
    blocked: headers.filter((h) => h !== '' && isBlockedHeader(h)),
  };
}

/** A first guess at which column is which, from the header names. */
export function guessMapping(table: Table): Partial<ColumnMap> {
  const find = (pattern: RegExp) => table.mappable.find((h) => pattern.test(h));
  const debit = find(/debit|withdrawal|money out/i);
  const credit = find(/credit|deposit|money in/i);
  return {
    date: find(/date/i),
    description: find(/desc|details|memo|payee|merchant|name/i),
    ...(debit && credit ? { debit, credit } : { amount: find(/amount/i) }),
    status: find(/status|state/i),
  };
}

/** A mapping is usable when its columns exist in this file and none is a blocked header. */
export function mappingProblem(table: Table, map: Partial<ColumnMap>): string | null {
  const used = [map.date, map.description, map.amount, map.debit, map.credit, map.status].filter((h): h is string => !!h);
  if (!map.date) return 'Pick the date column.';
  if (!map.description) return 'Pick the description column.';
  if (!map.amount && !(map.debit && map.credit)) return 'Pick the amount column, or both the debit and credit columns.';
  for (const h of used) {
    if (isBlockedHeader(h)) return `"${h}" looks like an identifier column and cannot be mapped.`;
    if (!table.headers.includes(h)) return `This file has no "${h}" column.`;
  }
  return null;
}

/** The saved mapping for a bank nickname, if this file has the same layout. */
export function savedMapping(mappings: ImportMapping[], bankNickname: string, table: Table): ColumnMap | null {
  const saved = mappings.find((m) => m.bankNickname.toLowerCase() === bankNickname.trim().toLowerCase());
  return saved && mappingProblem(table, saved.columns) === null ? saved.columns : null;
}

/** MM/DD/YYYY, M/D/YY or YYYY-MM-DD to a calendar date. Null when it is not a real date. */
export function parseDate(text: string): ISODate | null {
  const s = text.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(s);
    if (!match) return null;
    [m, d, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (match[3].length === 2) y += 2000;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = makeDate(y, m, d);
  return isDate(date) ? date : null;
}

/** "$1,234.56", "-12.34" or "(12.34)" to cents. Null when blank or not an amount. */
export function parseAmount(text: string): number | null {
  let s = text.trim().replace(/[$,\s]/g, '');
  if (s === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
  if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d*(\.\d{1,2})?$/.test(s) || !/\d/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -cents : cents;
}

/**
 * Masks every run of 4 or more digits, and masked forms such as XXXX1234 or
 * *1234, as "####". Nothing that could be part of an identifier is kept.
 */
export const maskDigits = (text: string): string =>
  text.replace(/[xX*#•.\-]*\d{4,}/g, '####').replace(/\s+/g, ' ').trim();

export const normalizeDescription = (text: string): string => maskDigits(text).toLowerCase();

export type SkipReason = 'pending' | 'bad date' | 'bad amount';

export interface ParsedRow {
  /** Line in the file, counting the header as line 1. */
  line: number;
  date: ISODate | null;
  description: string;
  amountCents: number | null;
  skip?: SkipReason;
  /** Account nickname + date + cents + description + ordinal. Empty for skipped rows. */
  key: string;
}

/** Reads only the mapped columns. Identical rows on the same day get ordinals 0, 1, 2... */
export function buildRows(table: Table, map: ColumnMap, accountNickname: string): ParsedRow[] {
  const col = (header?: string) => (header ? table.headers.indexOf(header) : -1);
  const at = { date: col(map.date), description: col(map.description), amount: col(map.amount), debit: col(map.debit), credit: col(map.credit), status: col(map.status) };
  const cell = (row: string[], i: number) => (i >= 0 ? (row[i] ?? '') : '');
  const seen = new Map<string, number>();
  return table.rows.map((raw, index): ParsedRow => {
    const date = parseDate(cell(raw, at.date));
    const description = maskDigits(cell(raw, at.description));
    let amountCents: number | null;
    if (at.amount >= 0) {
      amountCents = parseAmount(cell(raw, at.amount));
      if (amountCents !== null && map.flipSign) amountCents = -amountCents;
    } else {
      const debit = parseAmount(cell(raw, at.debit));
      const credit = parseAmount(cell(raw, at.credit));
      amountCents = debit !== null && debit !== 0 ? -Math.abs(debit) : credit !== null ? Math.abs(credit) : null;
    }
    const pending = at.status >= 0 && /pending/i.test(cell(raw, at.status));
    const skip: SkipReason | undefined = pending ? 'pending' : date === null ? 'bad date' : amountCents === null ? 'bad amount' : undefined;
    let key = '';
    if (!skip) {
      const base = `${accountNickname}|${date}|${amountCents}|${normalizeDescription(description)}`;
      const ordinal = seen.get(base) ?? 0;
      seen.set(base, ordinal + 1);
      key = `${base}|${ordinal}`;
    }
    return { line: index + 2, date, description, amountCents, ...(skip ? { skip } : {}), key };
  });
}

export const sortedRules = (rules: CategoryRule[]): CategoryRule[] => [...rules].sort((a, b) => a.order - b.order);

/** The first rule whose text appears in the description (any case) decides the category. */
export function applyRules(rules: CategoryRule[], description: string): string {
  const text = description.toLowerCase();
  const hit = sortedRules(rules).find((r) => r.contains.trim() !== '' && text.includes(r.contains.trim().toLowerCase()));
  return hit ? hit.categoryId : UNCATEGORIZED_ID;
}

export interface PreviewRow extends ParsedRow {
  categoryId: string;
  /** This exact row was imported before. */
  alreadyImported: boolean;
  /** A hand-entered entry has the same amount within 2 days. */
  possibleDuplicate: boolean;
  /** The connected bank already brought this charge in. */
  fromBank: boolean;
  /** Will be saved. */
  checked: boolean;
}

export function previewRows(data: AppData, rows: ParsedRow[]): PreviewRow[] {
  const keys = new Set(data.transactions.map((t) => t.dedupeKey).filter(Boolean));
  // typed in by hand: no source, or a key that says so
  const manual = data.transactions.filter((t) => t.source !== 'import' || isManualKey(t.dedupeKey));
  // rows the connected bank already brought in: the same charge is not saved a second time
  const synced = findOverlap(
    rows.filter((r) => !r.skip && !keys.has(r.key)).map((r) => ({ id: String(r.line), date: r.date!, amountCents: r.amountCents!, description: r.description })),
    data.transactions.filter((t) => (t.dedupeKey ?? '').startsWith('bank:')).map((t) => ({ id: t.id, date: t.date, amountCents: t.amountCents, description: t.description ?? '' })),
  ).pairs;
  // a rule first, then what the same place got last time
  const pick = categorizer(data);
  return rows.map((row): PreviewRow => {
    const alreadyImported = !row.skip && keys.has(row.key);
    const fromBank = synced.has(String(row.line));
    const possibleDuplicate =
      !row.skip && !alreadyImported &&
      manual.some((t) => t.amountCents === row.amountCents && Math.abs(diffDays(t.date, row.date!)) <= 2);
    return {
      ...row,
      categoryId: pick(row.description, row.amountCents ?? 0).categoryId,
      alreadyImported,
      possibleDuplicate,
      fromBank,
      checked: !row.skip && !alreadyImported && !possibleDuplicate && !fromBank,
    };
  });
}

/**
 * Saves the checked rows. A record holds only: date, amount, masked
 * description, category, the account nickname and the dedupe key.
 */
export function importRows(
  data: AppData, rows: PreviewRow[], accountNickname: string, makeId: () => string = randomId, batch?: string,
): { data: AppData; added: number } {
  const keys = new Set(data.transactions.map((t) => t.dedupeKey).filter(Boolean));
  const fresh: Transaction[] = [];
  for (const row of rows) {
    if (!row.checked || row.skip || row.date === null || row.amountCents === null || keys.has(row.key)) continue;
    keys.add(row.key);
    fresh.push({
      id: makeId(), date: row.date, amountCents: row.amountCents, categoryId: row.categoryId, note: '',
      description: maskDigits(row.description), source: 'import', accountNickname, dedupeKey: row.key,
      ...(batch ? { batch } : {}),
    });
  }
  return { data: { ...data, transactions: [...data.transactions, ...fresh] }, added: fresh.length };
}

/** The date style of a cell, for display on a saved layout. */
export function dateStyle(text: string): string {
  const s = text.trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) return 'YYYY-MM-DD';
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) return 'MM/DD/YYYY';
  if (/^\d{1,2}\/\d{1,2}\/\d{2}$/.test(s)) return 'M/D/YY';
  return 'unknown';
}

export interface LayoutUse { headers: string[]; dateFormat?: string; usedOn?: ISODate }

/**
 * Remembers a layout for a bank nickname, replacing the one saved before.
 * Only header names are kept (never the identifier columns, never any rows).
 */
export function saveMapping(
  data: AppData, bankNickname: string, columns: ColumnMap, use: LayoutUse = { headers: [] }, makeId: () => string = randomId,
): AppData {
  const name = bankNickname.trim();
  const existing = data.importMappings.find((m) => m.bankNickname.toLowerCase() === name.toLowerCase());
  const mapped = [columns.date, columns.description, columns.amount, columns.debit, columns.credit, columns.status].filter((h): h is string => !!h);
  const headers = [...new Set([...use.headers, ...mapped])].filter((h) => !isBlockedHeader(h));
  const next: ImportMapping = {
    ...(existing ?? { id: makeId(), name, uses: 0 }),
    bankNickname: name,
    columns,
    headers,
    ...(use.dateFormat ? { dateFormat: use.dateFormat } : {}),
    ...(use.usedOn ? { lastUsed: use.usedOn, uses: (existing?.uses ?? 0) + 1 } : {}),
  };
  return { ...data, importMappings: [...data.importMappings.filter((m) => m !== existing), next] };
}

/** Checks an edited layout: its columns must come from its stored headers and none may be an identifier column. */
export function layoutProblem(layout: ImportMapping, columns: Partial<ColumnMap>): string | null {
  return mappingProblem({ headers: layout.headers, rows: [], mappable: layout.headers.filter((h) => !isBlockedHeader(h)), blocked: [] }, columns);
}

export function updateLayout(data: AppData, id: string, change: { name?: string; bankNickname?: string; columns?: ColumnMap }): AppData | string {
  const layout = data.importMappings.find((m) => m.id === id);
  if (!layout) return data;
  if (change.columns) {
    const problem = layoutProblem(layout, change.columns);
    if (problem) return problem;
  }
  const nick = change.bankNickname?.trim();
  if (nick && data.importMappings.some((m) => m.id !== id && m.bankNickname.toLowerCase() === nick.toLowerCase())) {
    return 'Another layout already uses that bank nickname.';
  }
  return {
    ...data,
    importMappings: data.importMappings.map((m) =>
      m.id === id ? { ...m, ...(change.name ? { name: change.name.trim() } : {}), ...(nick ? { bankNickname: nick } : {}), ...(change.columns ? { columns: change.columns } : {}) } : m,
    ),
  };
}

export function duplicateLayout(data: AppData, id: string, makeId: () => string = randomId): AppData {
  const layout = data.importMappings.find((m) => m.id === id);
  if (!layout) return data;
  const taken = new Set(data.importMappings.map((m) => m.bankNickname.toLowerCase()));
  let nick = `${layout.bankNickname} copy`;
  for (let n = 2; taken.has(nick.toLowerCase()); n++) nick = `${layout.bankNickname} copy ${n}`;
  const { lastUsed: _l, updatedAt: _a, updatedBy: _b, ...rest } = layout;
  return { ...data, importMappings: [...data.importMappings, { ...rest, id: makeId(), name: `${layout.name} copy`, bankNickname: nick, uses: 0 }] };
}

/** Deleting a layout never touches imported rows. */
export const deleteLayout = (data: AppData, id: string): AppData => ({
  ...data,
  importMappings: data.importMappings.filter((m) => m.id !== id),
});

export function addRule(data: AppData, contains: string, categoryId: string, makeId: () => string = randomId): AppData {
  const order = data.categoryRules.reduce((m, r) => Math.max(m, r.order), -1) + 1;
  return { ...data, categoryRules: [...data.categoryRules, { id: makeId(), contains: contains.trim(), categoryId, order }] };
}

export function moveRule(data: AppData, id: string, dir: -1 | 1): AppData {
  const list = sortedRules(data.categoryRules);
  const i = list.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return data;
  [list[i], list[j]] = [list[j], list[i]];
  return { ...data, categoryRules: list.map((r, order) => (r.order === order ? r : { ...r, order })) };
}
