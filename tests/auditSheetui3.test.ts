import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkErrors, coerceImportedCell } from '../src/editors/sheet/excelParity';
import { euroConvert } from '../src/editors/sheet/extraFunctions';
import { thousandsFormatFor } from '../src/editors/sheet/sheetAutomation';
import { parseNumberList } from '../src/editors/sheet/sheetPro';
import {
  compareSortCells,
  copiedCell,
  copySheetName,
  excelSerialOfLocalDate,
  findSheetByName,
  importedCell,
  keepGridFocus,
  literalCell,
  normalizePastedCell,
  normalizeTypedCell,
  normalizeTypedText,
  openTextFinder,
  parsePastedText,
  plainNumberText,
  replaceActiveWorkbook,
  selectionStats,
  smartTableRegion,
  textToColumnsRow,
  todayCell,
  usesVietnameseNumbers,
} from '../src/editors/sheet/sheetUiHelpers';

const vi = { vietnamese: true, year: 2026 };
const en = { vietnamese: false, year: 2026 };
const TEXT = 1;
const NUMBER = 2;
const BOOL = 3;

type Plain = Record<string, unknown>;
const cellOf = (value: unknown) => value as Plain;

test('imported text keeps codes and reads Vietnamese decimals', () => {
  assert.equal(coerceImportedCell('0,125'), 0.125);
  assert.equal(coerceImportedCell('1.234,5'), 1234.5);
  assert.equal(coerceImportedCell('0912345678'), '0912345678');
  assert.equal(coerceImportedCell('1234567890123456'), '1234567890123456');
});

test('error checker flags Vietnamese numbers stored as text but not codes', () => {
  const issue = (value: string) => checkErrors([{ row: 0, column: 0, a1: 'A1', value, formula: null }]).map((item) => item.kind);
  assert.deepEqual(issue('1.234,5'), ['number-as-text']);
  assert.deepEqual(issue('0912345678'), []);
});

test('number list accepts a decimal comma range', () => {
  assert.deepEqual(parseNumberList('1,5 đến 3 bước 0,5'), [1.5, 2, 2.5, 3]);
});

test('thousands separators are not added to years or codes', () => {
  assert.equal(thousandsFormatFor(2026, 'General'), null);
  assert.equal(thousandsFormatFor(12500, 'General', '012500'), null);
  assert.equal(thousandsFormatFor(12500, 'General', '12500'), '#,##0');
});

test('typed numbers and short dates follow the UI language', () => {
  assert.equal(normalizeTypedText('1.234,5', vi), '1234,5');
  assert.equal(normalizeTypedText('1.234,5', en), '1234.5');
  assert.equal(normalizeTypedText('2.5', vi), '2,5');
  assert.equal(normalizeTypedText('5/12', vi), '5/12/2026');
  assert.equal(normalizeTypedText('31/2', vi), '31/2');
  assert.equal(normalizeTypedText('5/12', en), '5/12');
  assert.equal(normalizeTypedCell({ v: '2.5' }, vi)?.v, '2,5');
  assert.equal(normalizeTypedCell({ v: '2.5', t: TEXT }, vi)?.v, '2.5');
});

test('the formula bar shows a decimal comma only in Vietnamese', () => {
  assert.equal(plainNumberText(1234.5, true), '1234,5');
  assert.equal(plainNumberText(1234.5, false), '1234.5');
  assert.equal(plainNumberText(null, true), '');
});

test('number typing follows the workbook locale, not the UI language', () => {
  const context = { vietnamese: usesVietnameseNumbers('viVN', 'en'), year: 2026 };
  assert.equal(normalizeTypedText('1,234.5', context), '1234,5');
  assert.equal(normalizeTypedText('2.5', context), '2,5');
  assert.equal(usesVietnameseNumbers(undefined, 'en'), false);
  assert.equal(usesVietnameseNumbers('enUS', 'vi'), false);
});

test('literal and copied cells keep text and booleans', () => {
  assert.equal(cellOf(literalCell('0912')).t, TEXT);
  assert.equal(literalCell('=A1'), '=A1');
  assert.equal(literalCell(5), 5);
  assert.equal(cellOf(copiedCell({ v: 1, t: BOOL }, 1, false)).t, BOOL);
  assert.equal(cellOf(copiedCell({ v: '5/12', t: TEXT }, '5/12', false)).t, TEXT);
});

test('imported dates, percents and codes get the right type', () => {
  const date = cellOf(importedCell('5/12/2026'));
  assert.equal(date.v, excelSerialOfLocalDate(new Date(2026, 11, 5)));
  assert.equal(cellOf(importedCell('12,5%')).v, 0.125);
  assert.equal(cellOf(importedCell('31/02/2026')).t, TEXT);
  assert.equal(cellOf(parsePastedText('0912\t2,5')[0][0]).t, TEXT);
  assert.equal(parsePastedText('0912\t2,5')[0][1], 2.5);
  assert.equal(cellOf(textToColumnsRow('"1,5",2', ',')[0]).v, '1,5');
  assert.equal(textToColumnsRow('"1,5",2', ',')[1], 2);
});

test('status bar totals only real numbers in visible rows', () => {
  const column = [{ v: 1, t: NUMBER }, { v: 1, t: BOOL }, { v: '7', t: TEXT }, { v: 100, t: NUMBER }, { v: 2.5, t: NUMBER }];
  const stats = selectionStats([{ startRow: 0, endRow: 999, startColumn: 0, endColumn: 0 }], { lastRow: 4, lastColumn: 0 }, (row) => column[row], (row) => row !== 3);
  assert.deepEqual(stats, { count: 4, numericCount: 2, sum: 3.5, avg: 1.75, min: 1, max: 2.5 });
});

test('today is written as one dated number', () => {
  const cell = todayCell(new Date(2026, 11, 5));
  assert.equal(cell.v, excelSerialOfLocalDate(new Date(2026, 11, 5)));
  assert.equal(cell.t, NUMBER);
});

test('external paste trims padding and reads Vietnamese numbers', () => {
  assert.equal(normalizePastedCell({ v: '1.234,5\r' }, vi).v, '1234,5');
  assert.equal(normalizePastedCell({ v: 'abc  ' }, vi).v, 'abc');
  assert.deepEqual(normalizePastedCell({ v: 5 }, vi), {});
});

test('text finder options are never set to false because Univer then never resolves', async () => {
  const calls: string[] = [];
  const finder = {
    matchCaseAsync: async (value: boolean) => calls.push(`case:${value}`),
    matchEntireCellAsync: async (value: boolean) => calls.push(`cell:${value}`),
  };
  const api = { createTextFinderAsync: async () => finder };
  await openTextFinder(api, 'x', { matchCase: false, wholeCell: false });
  assert.deepEqual(calls, []);
  await openTextFinder(api, 'x', { matchCase: true, wholeCell: false });
  assert.deepEqual(calls, ['case:true']);
});

test('duplicate sheet names count up and lookup ignores case', () => {
  assert.equal(copySheetName(['Lương'], 'Lương'), 'Lương (2)');
  assert.equal(copySheetName(['Lương', 'Lương (2)'], 'Lương (2)'), 'Lương (3)');
  const sheets = ['Dữ liệu', 'Tổng'].map((name) => ({ getSheetName: () => name }));
  assert.equal(findSheetByName(sheets, 'DỮ LIỆU'.normalize('NFD'))?.getSheetName(), 'Dữ liệu');
  assert.equal(findSheetByName(sheets, 'khác'), null);
});

test('ribbon buttons keep grid focus while inputs take it', () => {
  const run = (hits: string[]) => {
    let prevented = false;
    keepGridFocus({ target: { closest: (selector: string) => (hits.includes(selector) ? {} : null) } as unknown as EventTarget, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(run(['button']), true);
  assert.equal(run(['input, select, textarea']), false);
});

test('euro conversion rounds negative halves away from zero', () => {
  assert.equal(euroConvert(-2.125 * 1.95583, 'DEM', 'EUR', false, null), -2.13);
  assert.equal(euroConvert(2.125 * 1.95583, 'DEM', 'EUR', false, null), 2.13);
});

test('table tools stay inside the table that holds the active cell', () => {
  const cells = {
    0: { 0: { v: 'n' }, 1: { v: 'v' }, 4: { v: 'k' } },
    1: { 0: { v: 'a' }, 1: { v: 3 }, 4: { v: 'z' } },
    2: { 0: { v: 'b' }, 1: { f: '=B2' }, 4: { v: 'y' } },
    6: { 0: { v: 'ghi chú' } },
  };
  assert.deepEqual(smartTableRegion(cells, [], 1, 1), { startRow: 0, startColumn: 0, endRow: 2, endColumn: 1 });
  assert.deepEqual(smartTableRegion(cells, [], 1, 4), { startRow: 0, startColumn: 4, endRow: 2, endColumn: 4 });
  assert.deepEqual(smartTableRegion(cells, [], 20, 9), { startRow: 0, startColumn: 0, endRow: 6, endColumn: 4 });
  assert.equal(smartTableRegion({}, [], 0, 0), null);
});

test('a merged title row is left out of the table', () => {
  const cells = { 0: { 0: { v: 'BÁO CÁO' } }, 1: { 0: { v: 'a' }, 1: { v: 'b' }, 2: { v: 'c' } }, 2: { 0: { v: 1 }, 1: { v: 2 }, 2: { v: 3 } } };
  const title = [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 2 }];
  assert.equal(smartTableRegion(cells, title, 2, 1)?.startRow, 1);
});

test('sorting orders numbers, text and booleans with blanks last in both directions', () => {
  const cells = [{ v: 3, t: NUMBER }, { v: 1, t: NUMBER }, null, { v: 'Đức', t: TEXT }, { v: 2, t: NUMBER }, { v: 'Dũng', t: TEXT }, { v: 1, t: BOOL }, { v: 'Em', t: TEXT }, { v: 0, t: NUMBER }];
  const order = (direction: 1 | -1) => [...cells].sort((a, b) => compareSortCells(direction, a, b)).map((cell) => cell && (cell.t === BOOL ? 'TRUE' : cell.v));
  assert.deepEqual(order(1), [0, 1, 2, 3, 'Dũng', 'Đức', 'Em', 'TRUE', null]);
  assert.deepEqual(order(-1), ['TRUE', 'Em', 'Đức', 'Dũng', 3, 2, 1, 0, null]);
});

test('replacing the workbook frees the old unit first and rolls back on failure', () => {
  const units = new Map<string, unknown>([['wb', { id: 'wb', cells: 'old' }]]);
  const api = {
    disposeUnit: (id: string) => units.delete(id),
    createWorkbook: (data: { id: string; bad?: boolean }) => {
      if (units.has(data.id)) throw new Error('same unit id');
      if (data.bad) throw new Error('corrupt');
      units.set(data.id, data);
    },
  } as unknown as Parameters<typeof replaceActiveWorkbook>[0];
  const current = { getId: () => 'wb', save: () => units.get('wb') };
  replaceActiveWorkbook(api, current, { id: 'wb', cells: 'new' });
  assert.deepEqual(units.get('wb'), { id: 'wb', cells: 'new' });
  assert.throws(() => replaceActiveWorkbook(api, current, { id: 'wb', bad: true }), /corrupt/);
  assert.deepEqual(units.get('wb'), { id: 'wb', cells: 'new' });
});
