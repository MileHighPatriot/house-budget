// Charges pasted as text, one per line: a date, some words and an amount.
// Each line becomes the same row a bank CSV file gives, so the preview, the
// categories, the duplicate checks and the save are the ones the file uses.

import { maskDigits, normalizeDescription, parseAmount, type ParsedRow, type SkipReason } from './csv';
import { isDate, makeDate } from './dates';
import type { ISODate } from './types';
import { MANUAL_KEY } from '../../supabase/functions/_shared/purchases';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A date with no year is this year's, or last year's when that day has not come yet. */
function dated(month: number, day: number, year: number | null, today: ISODate): ISODate | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let y = year ?? Number(today.slice(0, 4));
  if (year !== null && year < 100) y = 2000 + year;
  let date = makeDate(y, month, day);
  if (!isDate(date)) return null;
  if (year === null && date > today) {
    date = makeDate(y - 1, month, day);
    if (!isDate(date)) return null;
  }
  return date;
}

/** Reads a date from the start of some text: 12/11, 12/11/26, 12-11-2026, 2026-12-11, Dec 11 or Dec 11, 2026. */
export function leadingDate(text: string, today: ISODate): { date: ISODate | null; rest: string } | null {
  const s = text.trimStart();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(s);
  if (m) return { date: dated(Number(m[2]), Number(m[3]), Number(m[1]), today), rest: s.slice(m[0].length) };
  m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?(?![\d/.-])/.exec(s);
  if (m) return { date: dated(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null, today), rest: s.slice(m[0].length) };
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:(?:,\s*|\s+)(\d{4}))?(?!\d)/.exec(s);
  if (m) {
    const word = m[1].toLowerCase();
    // "Dec", "Sept" or "December": the start of a month's name, never some other word
    const month = MONTHS.findIndex((name) => name.startsWith(word)) + 1;
    if (month === 0) return null;
    return { date: dated(month, Number(m[2]), m[3] ? Number(m[3]) : null, today), rest: s.slice(m[0].length) };
  }
  return null;
}

const MONEY = String.raw`[-+−–]?\s?\(?[-+−–]?\$?\s?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d{1,2})?\)?`;
const TRAILING_MONEY = new RegExp(String.raw`(?:^|[\s,;|])(${MONEY})$`);
const ONLY_MONEY = new RegExp(`^${MONEY}$`);

interface Money { cents: number; signed: boolean }
/** An amount as written. "signed" says it carried a minus, a plus or brackets. */
function money(text: string): Money | null {
  const s = text.trim().replace(/[−–]/g, '-');
  if (!/\d/.test(s) || !ONLY_MONEY.test(s)) return null;
  const cents = parseAmount(s);
  return cents === null ? null : { cents, signed: /[-+(]/.test(s) };
}

const tidy = (text: string): string => maskDigits(text.replace(/^[\s,;|:-]+|[\s,;|:-]+$/g, ''));

interface Read { date: ISODate | null; description: string; cents: number | null; skip?: SkipReason }

function readLine(raw: string, today: ISODate): Read {
  // "pending" at the end says the charge has not posted: it is still a charge
  const line = raw.replace(/[\s,;|(-]*\bpending\)?\s*$/i, '');
  const bad = (skip: SkipReason, date: ISODate | null = null): Read => ({ date, description: maskDigits(raw.replace(/\t+/g, ' ')), cents: null, skip });
  let date: ISODate | null = null;
  let description = '';
  let amount: Money | null = null;
  if (line.includes('\t')) {
    // copied from a table: the first cell that is a date, the first that is an amount, and the longest of the rest
    const cells = line.split('\t').map((c) => c.trim()).filter((c) => c !== '');
    let dateAt = -1;
    for (let i = 0; i < cells.length && dateAt < 0; i++) {
      const got = leadingDate(cells[i], today);
      if (got && got.rest.trim() === '') { dateAt = i; date = got.date; }
    }
    if (dateAt < 0) return bad('bad date');
    const amountAt = cells.findIndex((c, i) => i !== dateAt && money(c) !== null);
    if (amountAt >= 0) amount = money(cells[amountAt]);
    description = cells.filter((c, i) => i !== dateAt && money(c) === null).sort((a, b) => b.length - a.length)[0] ?? '';
  } else {
    const got = leadingDate(line, today);
    if (!got) return bad('bad date');
    date = got.date;
    const found = TRAILING_MONEY.exec(got.rest);
    if (found) {
      amount = money(found[1]);
      description = got.rest.slice(0, got.rest.length - found[1].length);
    } else description = got.rest;
  }
  if (date === null) return bad('bad date');
  if (!amount || amount.cents === 0) return bad('bad amount', date);
  // a bare amount is money out, unless the line says it came in
  const cameIn = /\b(deposit|credit|refund)(ed|s)?\b/i.test(line);
  const cents = amount.signed ? amount.cents : cameIn ? Math.abs(amount.cents) : -Math.abs(amount.cents);
  return { date, description: tidy(description), cents };
}

/**
 * Pasted lines as rows. Blank lines are left out; a line that cannot be read
 * stays in the list, marked, so it shows in the preview. "line" is the line
 * of the pasted text, counting from 1.
 */
export function parsePasted(text: string, accountNickname: string, today: ISODate): ParsedRow[] {
  const seen = new Map<string, number>();
  const rows: ParsedRow[] = [];
  text.split(/\r\n|\r|\n/).forEach((raw, index) => {
    if (raw.trim() === '') return;
    const read = readLine(raw, today);
    let key = '';
    if (!read.skip) {
      const base = `${accountNickname}|${read.date}|${read.cents}|${normalizeDescription(read.description)}`;
      const ordinal = seen.get(base) ?? 0;
      seen.set(base, ordinal + 1);
      key = `${base}|${ordinal}`;
    }
    rows.push({ line: index + 1, date: read.date, description: read.description, amountCents: read.cents, ...(read.skip ? { skip: read.skip } : {}), key });
  });
  return rows;
}

/**
 * Pasted rows are kept as entries typed in by hand: their key says so. When the
 * connected bank later reports the same charge, it takes that entry over in
 * place (on a phone or on the server), so the charge is never counted twice.
 */
export const asTypedIn = (rows: ParsedRow[]): ParsedRow[] => rows.map((r) => (r.key ? { ...r, key: `${MANUAL_KEY}${r.key}` } : r));
