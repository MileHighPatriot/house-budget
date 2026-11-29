import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  buildRows, dateStyle, deleteLayout, duplicateLayout, importRows, layoutProblem, previewRows, readTable, savedMapping,
  saveMapping, updateLayout,
} from '../src/lib/csv';
import type { AppData, ColumnMap } from '../src/lib/types';
import { seed } from './helpers';

const text = readFileSync('tests/fixtures/bank-debit-credit.csv', 'utf8');
const table = readTable(text);
const DC: ColumnMap = { date: 'Date', description: 'Description', debit: 'Debit', credit: 'Credit', status: 'Status' };
const use = { headers: table.mappable, dateFormat: dateStyle(table.rows[0][0]), usedOn: '2026-12-10' };
const withLayout = (): AppData => saveMapping(seed(), 'Home Account', DC, use, () => 'laya');
const run = (data: AppData) => {
  const map = savedMapping(data.importMappings, 'Home Account', table)!;
  return importRows(data, previewRows(data, buildRows(table, map, 'Home Account')), 'Home Account');
};

describe('saved layouts', () => {
  test('a layout holds header names and the mapping, never any rows', () => {
    const layout = withLayout().importMappings[0];
    expect(layout).toEqual({
      id: 'laya', name: 'Home Account', bankNickname: 'Home Account', columns: DC,
      headers: ['Date', 'Description', 'Debit', 'Credit', 'Status', 'Running Balance'],
      dateFormat: 'MM/DD/YYYY', lastUsed: '2026-12-10', uses: 1,
    });
    const stored = JSON.stringify(layout);
    for (const cell of table.rows.flat().filter((c) => c.trim() !== '' && !/^\d\d\/\d\d\/2026$/.test(c))) {
      expect(stored.includes(`"${cell}"`)).toBe(false);
    }
    expect(stored).not.toContain('Account Number'); // identifier headers are not even kept as names
    expect(stored).not.toContain('Check Number');
  });
  test('each use counts and updates the last-used date', () => {
    const again = saveMapping(withLayout(), 'home account', DC, { ...use, usedOn: '2026-12-20' });
    expect(again.importMappings).toHaveLength(1);
    expect(again.importMappings[0]).toMatchObject({ id: 'laya', uses: 2, lastUsed: '2026-12-20' });
    expect([dateStyle('1/5/26'), dateStyle('2026-11-10'), dateStyle('soon')]).toEqual(['M/D/YY', 'YYYY-MM-DD', 'unknown']);
  });
  test('an edit takes effect on the next import', () => {
    const data = withLayout();
    expect(run(data).added).toBe(7); // the pending row is skipped while Status is mapped
    const { status: _s, ...noStatus } = DC;
    const edited = updateLayout(data, 'laya', { name: 'Home, no status', columns: noStatus }) as AppData;
    expect(edited.importMappings[0]).toMatchObject({ name: 'Home, no status', columns: noStatus, uses: 1 });
    expect(run(edited).added).toBe(8); // the pending row now comes in
    // rename the bank nickname: the old nickname no longer maps itself
    const renamed = updateLayout(edited, 'laya', { bankNickname: 'Credit Union' }) as AppData;
    expect(savedMapping(renamed.importMappings, 'Home Account', table)).toBeNull();
    expect(savedMapping(renamed.importMappings, 'credit union', table)).toEqual(noStatus);
  });
  test('account-like headers cannot be mapped through an edit', () => {
    const data = withLayout();
    const layout = data.importMappings[0];
    expect(layoutProblem(layout, { ...DC, description: 'Account Number' })).toMatch(/cannot be mapped/);
    expect(updateLayout(data, 'laya', { columns: { ...DC, description: 'Account Number' } })).toMatch(/cannot be mapped/);
    expect(updateLayout(data, 'laya', { columns: { ...DC, status: 'Card Number' } })).toMatch(/cannot be mapped/);
    // nor a header the layout never had
    expect(updateLayout(data, 'laya', { columns: { ...DC, description: 'Memo' } })).toMatch(/no "Memo" column/);
    // and a required column cannot be dropped
    expect(updateLayout(data, 'laya', { columns: { date: 'Date', description: 'Description' } })).toMatch(/amount/);
    // even if a blocked name were forced into the stored headers, it stays unmappable
    const forced = { ...layout, headers: [...layout.headers, 'Account Number'] };
    expect(layoutProblem(forced, { ...DC, description: 'Account Number' })).toMatch(/cannot be mapped/);
  });
  test('duplicate makes an independent copy with its own nickname', () => {
    const data = duplicateLayout(duplicateLayout(withLayout(), 'laya', () => 'layb'), 'laya', () => 'layc');
    expect(data.importMappings.map((m) => [m.id, m.name, m.bankNickname, m.uses])).toEqual([
      ['laya', 'Home Account', 'Home Account', 1], ['layb', 'Home Account copy', 'Home Account copy', 0], ['layc', 'Home Account copy', 'Home Account copy 2', 0],
    ]);
    expect(data.importMappings[1].lastUsed).toBeUndefined();
    expect(updateLayout(data, 'layb', { bankNickname: 'Home Account' })).toMatch(/already uses/);
  });
  test('deleting a layout never touches imported rows', () => {
    const imported = run(withLayout()).data;
    const after = deleteLayout(imported, 'laya');
    expect(after.importMappings).toEqual([]);
    expect(after.transactions).toBe(imported.transactions);
    expect(after.transactions.filter((t) => t.source === 'import')).toHaveLength(7);
    expect(savedMapping(after.importMappings, 'Home Account', table)).toBeNull();
  });
});
