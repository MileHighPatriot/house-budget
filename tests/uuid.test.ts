import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { isUuid, namedUuid, randomUuid, sha1, toUuid } from '../src/lib/uuid';

describe('ids', () => {
  test('the built-in SHA-1 agrees with the platform one, including long and non-ASCII text', () => {
    for (const text of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000), 'café’s — ünïcode']) {
      expect(Buffer.from(sha1(text)).toString('hex')).toBe(createHash('sha1').update(text).digest('hex'));
    }
  });
  test('random ids are UUIDs, unique, and never hold 8 digits in a row', () => {
    const ids = new Set(Array.from({ length: 2000 }, randomUuid));
    expect(ids.size).toBe(2000);
    for (const id of ids) {
      expect(isUuid(id)).toBe(true);
      expect(id).not.toMatch(/\d{8}/);
      expect(id[14]).toBe('4');
    }
  });
  test('named ids are the same every time, differ by name, and never hold 8 digits in a row', () => {
    expect(namedUuid('bill.2026-12-01')).toBe(namedUuid('bill.2026-12-01'));
    expect(namedUuid('bill.2026-12-01')).not.toBe(namedUuid('bill.2026-12-02'));
    for (let i = 0; i < 3000; i++) {
      const id = namedUuid(`name ${i}`);
      expect(isUuid(id)).toBe(true);
      expect(id).not.toMatch(/\d{8}/);
    }
  });
  test('an old id becomes a UUID once and then stays put', () => {
    const id = toUuid('oldlettersid');
    expect(isUuid(id)).toBe(true);
    expect(toUuid(id)).toBe(id);
  });
});
