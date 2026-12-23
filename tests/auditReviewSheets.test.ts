import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coerceImportedCell } from '../src/editors/sheet/excelParity';
import { formatNumberPreview } from '../src/editors/sheet/sheetPro';
import { splitColumn } from '../src/editors/sheet/biz/bizHelpers';
import * as ui from '../src/editors/sheet/sheetUiHelpers';
import { DependencyProbe } from '../src/editors/sheet/vba/vbaDependency';

test('imported decimals longer than 15 digits stay numbers, long codes stay text', () => {
  assert.equal(coerceImportedCell('0.3333333333333333'), 0.3333333333333333);
  assert.equal(coerceImportedCell('-12.345678901234567'), -12.345678901234567);
  assert.equal(coerceImportedCell('1234567890123456'), '1234567890123456');
  assert.equal(coerceImportedCell('1.234.567.890.123.456'), '1.234.567.890.123.456');
  assert.equal(coerceImportedCell('0912345678'), '0912345678');
});

test('number preview shows the AM/PM marker as a marker', () => {
  assert.equal(formatNumberPreview(46000.4375, 'hh:mm AM/PM'), '10:30 AM');
  assert.equal(formatNumberPreview(46000.9375, 'h:mm AM/PM'), '10:30 PM');
  assert.equal(formatNumberPreview(46000, 'h:mm AM/PM'), '12:00 AM');
  assert.equal(formatNumberPreview(46000.9375, 'hh:mm'), '22:30');
});

test('splitting a column keeps numeric parts as numbers and codes as text', () => {
  const split = splitColumn(['Mã'], [['100-0912'], ['7-x']], 0, '-');
  assert.deepEqual(split?.rows, [[100, '0912'], [7, 'x']]);
});

test('the table around a cell is found quickly on 50k rows with a note beside it', () => {
  const cells: Record<string, Record<string, { v: unknown }>> = {};
  for (let r = 0; r < 50000; r++) cells[r] = { 1: { v: r }, 2: { v: 1 } };
  cells[0][8] = { v: 'note' };
  cells[50010] = { 0: { v: 'x' } };
  const started = performance.now();
  assert.deepEqual(ui.smartTableRegion(cells, [], 0, 1), { startRow: 0, startColumn: 1, endRow: 49999, endColumn: 2 });
  assert.ok(performance.now() - started < 3000);
});

test('value filters saved with a decimal point still match cells shown with a comma', () => {
  const data = JSON.stringify({ s1: { ref: {}, filterColumns: [{ colId: 0, filters: { filters: ['1.5', '2', 'x.5'], blank: true } }, { colId: 1, customFilters: { customFilters: [{ val: '1.5' }] } }], cachedFilteredOut: [3] } });
  const workbook = { locale: 'viVN', resources: [{ name: 'OTHER', data: '1.5' }, { name: 'SHEET_FILTER_PLUGIN', data }] };
  const once = ui.withLocalizedFilters(workbook, true);
  const saved = JSON.parse(once.resources[1].data);
  assert.deepEqual(saved.s1.filterColumns[0].filters, { filters: ['1.5', '2', 'x.5', '1,5'], blank: true });
  assert.deepEqual(saved.s1.filterColumns[1].customFilters.customFilters, [{ val: '1.5' }]);
  assert.deepEqual(saved.s1.cachedFilteredOut, [3]);
  assert.equal(once.resources[0].data, '1.5');
  assert.deepEqual(ui.withLocalizedFilters(once, true), once);
  assert.equal(ui.withLocalizedFilters(workbook, false), workbook);
  const broken = { resources: [{ name: 'SHEET_FILTER_PLUGIN', data: '{' }] };
  assert.equal(ui.withLocalizedFilters(broken, true), broken);
});

test('replacing works on decimals the grid shows with a comma', () => {
  assert.equal(ui.replacedDecimalText({ v: 1.5, t: 2 }, '1,5', '2,5', true, false), '2,5');
  assert.equal(ui.replacedDecimalText({ v: 11.5, t: 2 }, '1,5', '2,5', true, true), null);
  assert.equal(ui.replacedDecimalText({ v: 1.5, t: 2 }, '5', '6', true, false), null);
  assert.equal(ui.replacedDecimalText({ v: 1.5, f: '=A1' }, '1,5', '2', true, false), null);
  assert.equal(ui.replacedDecimalText({ v: '1,5', t: 1 }, '1,5', '2', true, false), null);
  assert.equal(ui.replacedDecimalText({ v: 1.5, t: 2 }, '1,5', '2', false, false), null);
});

const probe = (formulas: Record<string, Record<number, Record<number, { f: string; x?: number; y?: number }>>>) =>
  new DependencyProbe(formulas as never, (name) => ({ 'Bảng 2': 's2', Data: 's2' })[name]);
const at = (r0: number, c0: number, r1 = r0, c1 = c0, sheetId = 's1') => [{ sheetId, r0, c0, r1, c1 }];

test('a macro only waits for formulas its own writes can reach', () => {
  const formulas = probe({
    s1: {
      0: { 3: { f: '=A1*B1' }, 4: { f: "=SUM('Bảng 2'!A:A)" }, 5: { f: '=INDIRECT("A1")' }, 6: { f: '=DonGia*2' }, 7: { f: '=IF(D1>1E+2,"F1",TRUE)' } },
      1: { 3: { f: '=A1*$B$1', y: 1 } },
    },
    s2: { 4: { 0: { f: '=C5' } } },
  });
  assert.equal(formulas.dependsOn('s1', 0, 3, at(0, 5)), false);
  assert.equal(formulas.dependsOn('s1', 0, 3, at(0, 0)), true);
  assert.equal(formulas.dependsOn('s1', 1, 3, at(0, 0)), false);
  assert.equal(formulas.dependsOn('s1', 1, 3, at(1, 0)), true);
  assert.equal(formulas.dependsOn('s1', 1, 3, at(0, 1)), true);
  assert.equal(formulas.dependsOn('s1', 0, 4, at(4, 2, 4, 2, 's2')), true);
  assert.equal(formulas.dependsOn('s1', 0, 4, at(4, 2)), false);
  assert.equal(formulas.dependsOn('s1', 0, 5, at(9, 9)), true);
  assert.equal(formulas.dependsOn('s1', 0, 6, at(9, 9)), true);
  assert.equal(formulas.dependsOn('s1', 0, 7, at(0, 1)), true);
  assert.equal(formulas.dependsOn('s1', 0, 7, at(0, 5)), false);
  assert.equal(formulas.dependsOn('s1', 8, 8, at(0, 5)), true);
});
