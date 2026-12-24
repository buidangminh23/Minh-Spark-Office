import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { IUniverInstanceService, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import { emptyWorkbook } from '../src/lib/workbookBasics';
import { tableAfterFormat } from '../src/lib/sheetTables';
import type { SheetNamedTable } from '../src/lib/sheetTypes';
import { parseA1Range } from '../src/editors/sheet/sheetUtils';
import { fillFromEdge } from '../src/editors/sheet/fillCells';
import { applyTableChanges, commitTables, trackTables } from '../src/editors/sheet/tableTracking';

const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin]) engine.registerPlugin(plugin as never);
const api = FUniver.newAPI(engine) as any;
let tables: SheetNamedTable[] = [];
let workbook: any;
let sheet: any;
let opened = 0;

after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const box = (range: string) => {
  const { startRow, endRow, startColumn, endColumn } = parseA1Range(range)!;
  return { startRow, endRow, startColumn, endColumn };
};
const ranges = () => tables.map((table) => table.range);
const cut = (from: string, to: string, toSheet = sheet) => api.executeCommand('sheet.command.move-range', { fromUnitId: workbook.getId(), toUnitId: workbook.getId(), fromSubUnitId: sheet.getSheetId(), toSubUnitId: toSheet.getSheetId(), fromRange: box(from), toRange: box(to) });
const format = (range: string) => commitTables(engine as never, workbook.getId(), tables, tableAfterFormat(tables, sheet.getSheetId(), range, parseA1Range, { color: '#107c41' }));

beforeEach(() => {
  if (workbook) api.disposeUnit(workbook.getId());
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...structuredClone(emptyWorkbook('t')), id: `book-${++opened}` } as never);
  workbook = api.getWorkbook(`book-${opened}`);
  engine.__getInjector().get(IUniverInstanceService).focusUnit(`book-${opened}`);
  if (opened === 1) trackTables(engine as never, { read: () => tables, write: (next) => { tables = next; } }, () => ({ unitId: workbook.getId(), sheetId: workbook.getActiveSheet().getSheetId() }), () => workbook.getDefinedNames().map((item) => item.getName()));
  sheet = workbook.getActiveSheet();
  sheet.getRange('B3:D6').setValues([['Ten', 'So', 'Gia'], ['a', 1, 2], ['b', 3, 4], ['c', 5, 6]]);
  tables = [];
  format('B3:D6');
  assert.deepEqual(ranges(), ['B3:D6']);
});

test('cutting and pasting a table moves its range, and undo and redo follow', async () => {
  await cut('B3:D6', 'F10:H13');
  assert.deepEqual(ranges(), ['F10:H13']);
  await api.undo();
  assert.deepEqual(ranges(), ['B3:D6']);
  await api.undo();
  assert.deepEqual(ranges(), []);
  await api.redo();
  await api.redo();
  assert.deepEqual(ranges(), ['F10:H13']);
});

test('a table follows its cells to another sheet and back', async () => {
  const other = workbook.insertSheet('Khac');
  await cut('B3:D6', 'A1:C4', other);
  assert.deepEqual(tables.map(({ sheetId, range }) => [sheetId, range]), [[other.getSheetId(), 'A1:C4']]);
  await api.undo();
  assert.deepEqual(tables.map(({ sheetId, range }) => [sheetId, range]), [[sheet.getSheetId(), 'B3:D6']]);
});

test('moving part of a table leaves it in place and pasting over it removes it', async () => {
  await cut('B3:D4', 'F10:H11');
  assert.deepEqual(ranges(), ['B3:D6']);
  await cut('J1:N9', 'A1:E9');
  assert.deepEqual(ranges(), []);
  await api.undo();
  assert.deepEqual(ranges(), ['B3:D6']);
});

test('inserting and deleting cells shifts, grows and shrinks a table', async () => {
  const shift = async (command: string, range: string) => { await api.executeCommand(`sheet.command.${command}`, { range: box(range) }); return ranges(); };
  assert.deepEqual(await shift('insert-range-move-down', 'B2:D2'), ['B4:D7']);
  assert.deepEqual(await shift('insert-range-move-down', 'B5:D5'), ['B4:D8']);
  assert.deepEqual(await shift('insert-range-move-right', 'A4:A8'), ['C4:E8']);
  assert.deepEqual(await shift('insert-range-move-down', 'C2:C2'), ['C4:E8']);
  assert.deepEqual(await shift('delete-range-move-left', 'A4:A8'), ['B4:D8']);
  assert.deepEqual(await shift('delete-range-move-up', 'B5:D5'), ['B4:D7']);
  assert.deepEqual(await shift('delete-range-move-up', 'B4:D4'), []);
  await api.undo();
  assert.deepEqual(ranges(), ['B4:D7']);
  for (let step = 0; step < 6; step += 1) await api.undo();
  assert.deepEqual(ranges(), ['B3:D6']);
});

test('changes that arrive from a co-author do not shift a table a second time', async () => {
  tables = [{ ...tables[0], range: 'B4:D7' }];
  const cellValue = { 2: { 1: null }, 6: { 1: { v: 'c', t: 1 } } };
  await api.executeCommand('sheet.mutation.set-range-values', { unitId: workbook.getId(), subUnitId: sheet.getSheetId(), cellValue }, { onlyLocal: true });
  assert.deepEqual(ranges(), ['B4:D7']);
  const moved = { ...tables[0], range: 'F1:H4' };
  assert.deepEqual(applyTableChanges([{ ...moved, name: 'Gia' }], [{ from: moved, to: tables[0] }]), [{ ...tables[0], name: 'Gia' }]);
  assert.deepEqual(applyTableChanges([], [{ from: moved, to: tables[0] }]), []);
});

test('an imported table that moves is marked for rewriting', async () => {
  tables = [{ ...tables[0], source: 'Table1' }];
  await cut('B3:D6', 'F10:H13');
  assert.equal(tables[0].resized, true);
  assert.equal(tables[0].source, 'Table1');
});

test('dragging rows or columns carries a table along, and undo brings it back', async () => {
  sheet.moveRows(sheet.getRange('3:6'), 10);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(ranges(), ['B7:D10']);
  await api.undo();
  assert.deepEqual(ranges(), ['B3:D6']);
  sheet.moveColumns(sheet.getRange('B:D'), 8);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(ranges(), ['F3:H6']);
  await api.undo();
  assert.deepEqual(ranges(), ['B3:D6']);
});

const formulas = (target: any) => [target.getRange('F1').getFormula(), target.getRange('F2').getFormula(), target.getRange('F3').getFormula()];

test('duplicating a sheet copies its tables under new names and its formulas follow', async () => {
  tables = [...tables, { name: 'Doanh_thu', source: 'Doanh_thu', sheetId: sheet.getSheetId(), range: 'H1:I4', resized: true }, { name: 'Table2', sheetId: 'elsewhere', range: 'A1:B2' }];
  sheet.getRange('F1:F3').setValues([[{ f: '=SUM(Table1[So])+Table2[x]' }], [{ f: '=ROWS(doanh_thu)' }], [{ f: '="Table1"' }]]);
  const before = tables;
  const copy = workbook.duplicateSheet(sheet);
  assert.deepEqual(tables.slice(3), [
    { ...before[0], name: 'Table3', sheetId: copy.getSheetId() },
    { name: 'Doanh_thu1', sheetId: copy.getSheetId(), range: 'H1:I4' },
  ]);
  assert.deepEqual(formulas(copy), ['=SUM(Table3[So])+Table2[x]', '=ROWS(Doanh_thu1)', '="Table1"']);
  assert.deepEqual(formulas(sheet), ['=SUM(Table1[So])+Table2[x]', '=ROWS(doanh_thu)', '="Table1"']);
  await api.undo();
  assert.deepEqual(tables, before);
  await api.redo();
  assert.equal(tables.length, 5);
});

test('a copied table never takes the name of a defined name', async () => {
  workbook.insertDefinedName('table2', '=$A$1');
  const copy = workbook.duplicateSheet(sheet);
  assert.equal(tables.at(-1)!.sheetId, copy.getSheetId());
  assert.equal(tables.at(-1)!.name, 'Table3');
});

test('a large copied sheet has its table formulas renamed in every batch', async () => {
  sheet.getRange(10, 0, 700, 10).setValues(Array.from({ length: 700 }, () => Array.from({ length: 10 }, () => ({ f: '=ROWS(Table1)' }))));
  const copy = workbook.duplicateSheet(sheet);
  for (let wait = 0; wait < 100 && !copy.getRange(700, 9).getFormula(); wait += 1) await new Promise((done) => setTimeout(done, 20));
  assert.equal(copy.getRange(12, 0).getFormula(), '=ROWS(Table2)');
  assert.equal(copy.getRange(700, 9).getFormula(), '=ROWS(Table2)');
});

test('deleting a sheet removes its tables and undo restores them', async () => {
  const other = { name: 'Khac', sheetId: 'elsewhere', range: 'A1:B2' };
  tables = [...tables, other];
  const before = tables;
  workbook.insertSheet('Hai');
  workbook.deleteSheet(sheet);
  assert.deepEqual(tables, [other]);
  await api.undo();
  assert.deepEqual([...tables].sort((a, b) => b.name.localeCompare(a.name)), before);
});

test('Fill Down and Fill Right repeat the first row or column with formulas shifted', async () => {
  const settle = () => new Promise((done) => setTimeout(done, 30));
  sheet.getRange('F1:I1').setValues([['Quy 1', { v: 46357, t: 2, s: { n: { pattern: 'dd/mm/yyyy' } } }, 10, { f: '=H1*2+$H$1' }]]);
  fillFromEdge(sheet, box('F1:I3'), 'down');
  await settle();
  assert.deepEqual(sheet.getRange('F2:H3').getValues(), [['Quy 1', 46357, 10], ['Quy 1', 46357, 10]]);
  assert.deepEqual([sheet.getRange('I2').getFormula(), sheet.getRange('I3').getFormula()], ['=H2*2+$H$1', '=H3*2+$H$1']);
  sheet.getRange('F10:F11').setValues([['Thang 1'], [{ f: '=F9' }]]);
  fillFromEdge(sheet, box('F10:H11'), 'right');
  await settle();
  assert.deepEqual(sheet.getRange('F10:H10').getValues(), [['Thang 1', 'Thang 1', 'Thang 1']]);
  assert.equal(sheet.getRange('H11').getFormula(), '=H9');
  fillFromEdge(sheet, box('I2:I2'), 'down');
  assert.equal(sheet.getRange('I2').getFormula(), '=H2*2+$H$1');
});
