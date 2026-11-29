import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { amountForms, buildTerms, isRound, scanFolder, scanText } from '../scripts/scrub-scan.mjs';

// A made-up list, in the backup format. Nothing here is real.
const LIST = {
  data: {
    obligations: [
      { name: 'Rent, Pinewood Flats', amountCents: 173400, lateFeeCents: 7500, matchWords: ['PINEWOOD', 'QUARTZ ENERGY'], notes: 'Was $1,811.19 once.' },
      { name: 'Zephyr Mobile (Robin’s plan)', amountCents: 6417, matchWords: ['ZEPHYR'] },
      { name: 'Tiny', amountCents: 899 },
      { name: 'Round one', amountCents: 10000 },
    ],
    streams: [{ label: 'Robin paycheck', owner: 'Robin', plannedCents: 204750 }],
    goals: [{ name: 'Kayak fund', fundedBy: 'Marlo', targetCents: 55000 }],
    snapshot: { incomeByOwner: [{ owner: 'Robin', cents: 409500 }] },
  },
};
const terms = buildTerms(LIST);
const kinds = (text: string, allow: string[] = []) => scanText(text, terms, allow).map((h) => `${h.kind}:${h.term}`);

describe('scrub scan', () => {
  test('what it looks for comes from the list: amounts, names, people and match words', () => {
    expect(terms.amounts.sort((a, b) => a - b)).toEqual([6417, 173400, 181119, 204750, 409500]);
    expect(terms.names).toEqual(expect.arrayContaining(['Rent, Pinewood Flats', 'Pinewood Flats', 'Zephyr Mobile', 'Robin’s plan', 'Robin paycheck', 'Kayak fund']));
    expect(terms.people.sort()).toEqual(['Marlo', 'Robin']);
    expect(terms.words.sort()).toEqual(['PINEWOOD', 'QUARTZ ENERGY', 'ZEPHYR']);
  });

  test('amounts under $10 and round values are skipped', () => {
    expect(isRound(10000)).toBe(true);
    expect(isRound(55000)).toBe(true);
    expect(isRound(7500)).toBe(true);
    expect(isRound(173400)).toBe(false);
    expect(isRound(10050)).toBe(false);
    expect(terms.amounts).not.toContain(899);
    expect(terms.amounts).not.toContain(10000);
    expect(kinds('const fee = 100; const small = 8.99; const target = 550;')).toEqual([]);
  });

  test('an amount is caught in all four ways of writing it', () => {
    expect(amountForms(173400).sort()).toEqual(['1,734', '1,734.00', '1734', '1734.00', '173400']);
    expect(amountForms(6417).sort()).toEqual(['64.17', '6417']);
    for (const text of ['rent is 1734 a month', 'c(1734.00)', '"$1,734.00"', 'amountCents: 173400,', 'paid 64.17', 'cents: 6417']) {
      expect(kinds(text).some((k) => k.startsWith('amount:')), text).toBe(true);
    }
    // a figure quoted inside a note is on the list too
    expect(kinds('fee total 1811.19')).toEqual(['amount:1811.19']);
  });

  test('a number that only contains an amount is not a hit', () => {
    expect(kinds('id 91734, 17345, 1734.005, v1.1734.2 and 0.6417')).toEqual([]);
    // nor is one inside a word, a path or a colour code
    expect(kinds('http://example.org/1734/x #ab6417 x1734 6417px')).toEqual([]);
    // a negative amount still is
    expect(kinds('amountCents: -6417,')).toEqual(['amount:6417']);
  });

  test('names, people and merchants are caught; ordinary words are not', () => {
    expect(kinds('// the Pinewood Flats lease')).toEqual(['name:Pinewood Flats']);
    expect(kinds('owner: "robin"')).toEqual(['person:Robin']);
    expect(kinds('for Robin’s plan')).toEqual(expect.arrayContaining(['name:Robin’s plan', 'person:Robin']));
    expect(kinds("for Robin's plan")).toEqual(expect.arrayContaining(['name:Robin’s plan']));
    expect(kinds('desc: "ZEPHYR WIRELESS"')).toEqual(['merchant:ZEPHYR']);
    expect(kinds('a zephyr is a light wind')).toEqual([]); // match words are upper case, as the bank writes them
    expect(kinds('paid Quartz Energy')).toEqual(['merchant:QUARTZ ENERGY']); // a phrase is caught in any case
    expect(kinds('robins and marlowe')).toEqual([]);
  });

  test('the fixed terms are always looked for', () => {
    const [coach, number] = terms.fixed;
    expect(kinds(`from ${coach}`)).toEqual([`fixed:${coach}`]);
    expect(kinds(`${number} business`)).toEqual([`fixed:${number}`]);
    expect(kinds(`1${number}2`)).toEqual([]);
  });

  test('any run of 8 or more digits is a hit, except listed constants and digits inside a hash', () => {
    expect(kinds('acct 12345678')).toEqual(['digits:12345678']);
    expect(kinds('seven is fine 1234567')).toEqual([]);
    expect(kinds('trace "00000000000000000000000000000000"')).toEqual([]); // all zeros is padding
    expect(kinds('"00000000000000000000000000000001"')).toHaveLength(1);
    expect(kinds('const DAY = 86400000;', ['86400000'])).toEqual([]);
    expect(kinds('"integrity": "sha512-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUv=="')).toEqual([]);
    expect(kinds('1234567890123456789012345678901234567890123')).toHaveLength(1); // all digits is not a hash
    // an amount that only shows up inside a hash is not a hit either
    expect(kinds('"integrity": "sha512-AbCdEfGhIjKlMnOpQrStUvWxYz1734AbCdEfGhIjKlMnOpQrStUv=="')).toEqual([]);
  });

  test('in a minified bundle a bare number in code is not a hit, but one inside a string is', () => {
    const filler = 'function a(e){return e&1}'.repeat(100);
    expect(kinds(`${filler}switch(e){case 536870912:return 268435456}var x=e&62914560,z=0x40000000,y=.3963377774*t-1.291485548*n`)).toEqual([]);
    expect(kinds(`${filler}var n="12345678";`)).toEqual(['digits:12345678']);
    expect(kinds(`${filler}var n="acct 12345678";`)).toEqual(['digits:12345678']);
    expect(kinds(`${filler}var n='it\\'s 87654321';`)).toEqual(['digits:87654321']);
    expect(kinds(`${filler}var n=\`id 11223344\`;`)).toEqual(['digits:11223344']);
    // names and amounts are still caught anywhere in a bundle
    expect(kinds(`${filler}var rent=173400,who="Robin";`).sort()).toEqual(['amount:173400', 'person:Robin']);
    // hand-written code gets no such allowance
    expect(kinds('switch (e) { case 536870912: return 1 }')).toEqual(['digits:536870912']);
  });

  test('it walks a folder, skips node_modules and .git, and reports file and line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrub-'));
    try {
      mkdirSync(join(dir, 'src'));
      mkdirSync(join(dir, 'node_modules'));
      mkdirSync(join(dir, '.git'));
      writeFileSync(join(dir, 'src', 'clean.ts'), 'export const fee = 100;\n');
      writeFileSync(join(dir, 'src', 'dirty.ts'), 'const a = 1;\nconst rent = 1734;\n');
      writeFileSync(join(dir, 'node_modules', 'x.js'), 'Pinewood Flats 1734');
      writeFileSync(join(dir, '.git', 'x'), 'Pinewood Flats 1734');
      const result = scanFolder(dir, terms);
      expect(result.files).toBe(2);
      expect(result.hits).toEqual([{ file: join('src', 'dirty.ts'), line: 2, kind: 'amount', term: '1734' }]);
      writeFileSync(join(dir, 'src', 'dirty.ts'), 'const a = 1;\n');
      expect(scanFolder(dir, terms).hits).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('files listed as made-up test data may hold long digit runs, but never names or amounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrub-'));
  try {
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'tests', 'bank.csv'), 'Date,Card\n12/01/2026,4000123412341234\n');
    expect(scanFolder(dir, terms).hits).toHaveLength(1);
    expect(scanFolder(dir, terms, [], ['tests/bank.csv']).hits).toEqual([]);
    writeFileSync(join(dir, 'tests', 'bank.csv'), 'Date,Card,Memo\n12/01/2026,4000123412341234,PINEWOOD 1734.00\n');
    expect(scanFolder(dir, terms, [], ['tests/bank.csv']).hits.map((h) => h.kind).sort()).toEqual(['amount', 'merchant']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
