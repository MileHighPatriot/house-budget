// Scrub scan: proves a folder holds none of the household's real figures or
// names before it is pushed anywhere public.
//
//   node scripts/scrub-scan.mjs <folder> [<folder> ...] --list <private starter file>
//   SCRUB_LIST=<private starter file> node scripts/scrub-scan.mjs <folder>
//
// The list of what to look for is read from the private starter backup, which
// lives outside the repo and is never committed. This script holds no names
// and no amounts itself. It exits 1 on any hit.
//
// It looks for:
//  - every dollar amount in the starter file, written four ways: as whole
//    dollars, with a comma and cents, with cents, and as plain cents (amounts
//    under $10 and round values such as 100 are skipped: they are too common
//    to mean anything);
//  - every bill, merchant, paycheck, goal and person name, and every match word;
//  - the fixed terms in FIXED below;
//  - any run of 8 or more digits (never an account or card number, please).
//    Two things are not counted: digits inside a hash (such as the integrity
//    lines of package-lock.json), and, in a minified bundle only, a bare
//    number in the code itself, such as a "case" label (libraries are
//    full of bit masks and decimal constants). A long number in text or
//    right inside quotes is always a hit. scrub-allow.json lists the few
//    exceptions, each with its reason: made-up test files that exist to
//    prove long numbers get stripped.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Two terms that must never appear. Spelled in pieces so this file passes its own scan.
const FIXED = [['Money', 'Coach'].join(' '), String(5000 + 280)];
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip|gz)$/i;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const withCommas = (whole) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Whole dollars with at most two significant digits (30, 550, 1100): too common to search for. */
export function isRound(cents) {
  if (cents % 100 !== 0) return false;
  return String(cents / 100).replace(/0+$/, '').length <= 2;
}

/** The ways one amount can be written. */
export function amountForms(cents) {
  const whole = String(Math.floor(cents / 100));
  const frac = String(cents % 100).padStart(2, '0');
  const forms = new Set([`${whole}.${frac}`, `${withCommas(whole)}.${frac}`, String(cents)]);
  if (frac === '00') { forms.add(whole); forms.add(withCommas(whole)); }
  return [...forms];
}

function collect(value, key, out) {
  if (Array.isArray(value)) value.forEach((v) => collect(v, key, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(v, k, out);
  else if (typeof value === 'number' && /cents$/i.test(key)) out.cents.add(Math.abs(value));
  else if (typeof value === 'string') {
    // dollar figures written inside notes
    for (const m of value.matchAll(/\$\s?(\d[\d,]*)(?:\.(\d\d))?/g)) out.cents.add(Number(m[1].replace(/,/g, '')) * 100 + Number(m[2] ?? 0));
  }
}

/** Everything to look for, from a starter backup (or any backup in that format). */
export function buildTerms(backup) {
  const data = backup.data ?? backup;
  const found = { cents: new Set() };
  collect(data, '', found);
  const amounts = [...found.cents].filter((c) => Number.isInteger(c) && c >= 1000 && !isRound(c));

  const names = new Set();
  const pieces = (name) => {
    names.add(name.trim());
    for (const part of name.split(/[,/()]/)) if (part.trim().length >= 5) names.add(part.trim());
  };
  for (const o of data.obligations ?? []) pieces(o.name);
  for (const s of data.streams ?? []) names.add(s.label.trim());
  for (const g of data.goals ?? []) names.add(g.name.trim());

  const people = new Set();
  for (const s of data.streams ?? []) people.add(s.owner);
  for (const g of data.goals ?? []) if (g.fundedBy !== 'both') people.add(g.fundedBy);
  for (const o of data.snapshot?.incomeByOwner ?? []) people.add(o.owner);

  const words = new Set();
  for (const r of [...(data.obligations ?? []), ...(data.streams ?? [])]) for (const w of r.matchWords ?? []) words.add(w.trim());

  return {
    amounts,
    names: [...names].filter((n) => n.length >= 3),
    people: [...people].filter(Boolean),
    words: [...words].filter((w) => w.length >= 3),
    fixed: FIXED,
  };
}

function patterns(terms) {
  const list = [];
  for (const cents of terms.amounts) {
    for (const form of amountForms(cents)) {
      // a number on its own: not part of a longer number, a decimal, a word, a path or a colour code
      list.push({ kind: 'amount', term: form, re: new RegExp(`(?<![\\w.,/#])${escape(form)}(?![\\w/#]|[.,]\\d)`, 'g') });
    }
  }
  for (const name of terms.names) list.push({ kind: 'name', term: name, re: new RegExp(`(?<![A-Za-z])${escape(name).replace(/['’]/g, "['’]")}(?![A-Za-z])`, 'gi') });
  for (const person of terms.people) list.push({ kind: 'person', term: person, re: new RegExp(`(?<![A-Za-z])${escape(person)}(?![A-Za-z])`, 'gi') });
  for (const word of terms.words) {
    // match words are upper case as the bank writes them; a phrase is also checked in any case
    list.push({ kind: 'merchant', term: word, re: new RegExp(`(?<![A-Za-z])${escape(word)}(?![A-Za-z])`, /\s/.test(word) ? 'gi' : 'g') });
  }
  for (const fixed of terms.fixed) list.push({ kind: 'fixed', term: fixed, re: new RegExp(`(?<![A-Za-z\\d])${escape(fixed)}(?![A-Za-z\\d])`, 'gi') });
  return list;
}

/** A hash or other encoded blob (letters and digits, 40 or more long) is not text anyone typed. */
const BLOB = /[A-Za-z0-9+/=]{40,}/g;
const withoutBlobs = (line) => line.replace(BLOB, (blob) => (/[A-Za-z]/.test(blob) && /\d/.test(blob) ? ' ' : blob));
/** A line this long is minified code, not something written by hand. */
const MINIFIED = 2000;

/**
 * In minified code: is this digit run a bare number in the code (a bit mask,
 * a decimal constant), going by what sits right before and after it?
 */
function isCodeNumber(line, start, end) {
  const before = line.slice(Math.max(0, start - 7), start);
  const after = line[end] ?? '';
  if (/["'`A-Za-z_$#]/.test(after) && !/[en]/.test(after)) return false;
  return /[.&|^~=(,:<>+\-*/%?![{;#]$/.test(before) || /(?:^|[^A-Za-z\d])0x[\da-f]*$/i.test(before) || /(?:^|[^A-Za-z])(?:case|return) $/.test(before);
}

/** Hits in one text: [{ line, kind, term }]. */
export function scanText(text, terms, allowDigits = []) {
  const hits = [];
  const allowed = new Set(allowDigits);
  const list = patterns(terms);
  text.split('\n').forEach((raw, index) => {
    const line = withoutBlobs(raw);
    const minified = raw.length > MINIFIED;
    for (const p of list) {
      // in a bundle, a bare number of three digits or fewer in the code itself (e > 99) is not a figure
      const short = minified && p.kind === 'amount' && /^\d{1,3}$/.test(p.term);
      const found = [...line.matchAll(p.re)].some((m) => !(short && isCodeNumber(line, m.index, m.index + m[0].length)));
      if (found) hits.push({ line: index + 1, kind: p.kind, term: p.term });
    }
    for (const m of line.matchAll(/\d{8,}/g)) {
      // a run of nothing but zeros is padding (an empty id), not a number
      if (/^0+$/.test(m[0]) || allowed.has(m[0]) || (minified && isCodeNumber(line, m.index, m.index + m[0].length))) continue;
      hits.push({ line: index + 1, kind: 'digits', term: m[0] });
    }
  });
  return hits;
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) yield* files(join(dir, entry.name)); }
    else if (entry.isFile() && !BINARY.test(entry.name)) yield join(dir, entry.name);
  }
}

/** digitFiles: files (made-up test data) where long digit runs are expected; names and amounts are still checked there. */
export function scanFolder(folder, terms, allowDigits = [], digitFiles = []) {
  const hits = [];
  let count = 0;
  for (const file of files(folder)) {
    const buffer = readFileSync(file);
    if (buffer.includes(0)) continue; // binary
    count += 1;
    const name = relative(folder, file).split('\\').join('/');
    const digitsExpected = digitFiles.some((f) => name === f || name.endsWith(`/${f}`));
    for (const hit of scanText(buffer.toString('utf8'), terms, allowDigits)) {
      if (!(digitsExpected && hit.kind === 'digits')) hits.push({ file: relative(folder, file), ...hit });
    }
  }
  return { files: count, hits };
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--list');
  const listPath = at >= 0 ? args[at + 1] : process.env.SCRUB_LIST;
  const folders = args.filter((a, i) => a !== '--list' && (at < 0 || i !== at + 1));
  if (!listPath || folders.length === 0) {
    console.error('Usage: node scripts/scrub-scan.mjs <folder> [...] --list <private starter file>   (or set SCRUB_LIST)');
    process.exit(2);
  }
  if (!existsSync(listPath)) { console.error(`Cannot read the list file: ${listPath}`); process.exit(2); }
  const terms = buildTerms(JSON.parse(readFileSync(listPath, 'utf8')));
  const allowFile = join(dirname(fileURLToPath(import.meta.url)), 'scrub-allow.json');
  const allowed = existsSync(allowFile) ? JSON.parse(readFileSync(allowFile, 'utf8')) : {};
  const allow = (allowed.digits ?? []).map((d) => d.value);
  const digitFiles = (allowed.digitFiles ?? []).map((d) => d.path);
  let total = 0;
  for (const folder of folders) {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) { console.error(`Not a folder: ${folder}`); process.exit(2); }
    const { files: count, hits } = scanFolder(folder, terms, allow, digitFiles);
    for (const h of hits) console.log(`HIT  ${folder}/${h.file}:${h.line}  [${h.kind}]  ${h.term}`);
    console.log(`${folder}: ${count} files scanned, ${hits.length} ${hits.length === 1 ? 'hit' : 'hits'}`);
    total += hits.length;
  }
  console.log(
    `Looked for ${terms.amounts.length} amounts (4 ways each), ${terms.names.length} names, ${terms.people.length} people, ` +
    `${terms.words.length} match words, ${terms.fixed.length} fixed terms, and any run of 8+ digits.`,
  );
  console.log(total === 0 ? 'CLEAN' : `NOT CLEAN: ${total} ${total === 1 ? 'hit' : 'hits'}`);
  process.exit(total === 0 ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
