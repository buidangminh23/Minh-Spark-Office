import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { IUniverInstanceService, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import { filterRecords, formatNumberPreview } from '../src/editors/sheet/sheetPro.ts';
import { parseA1Range } from '../src/editors/sheet/sheetUtils.ts';
import { commitTables, copiedTables, renameTable, trackTables } from '../src/editors/sheet/tableTracking.ts';
import { ALL_MOS_PROJECTS, gradeSingleTask } from '../src/lib/mos/grader.ts';
import type { MosExcelProject } from '../src/lib/mos/types.ts';
import { tableAfterFormat, trackTableShift, type TableRemoval, type TableShift } from '../src/lib/sheetTables.ts';
import type { SheetNamedTable } from '../src/lib/sheetTypes.ts';
import { emptyWorkbook } from '../src/lib/workbookBasics.ts';

const engine = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} as never } });
for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin]) engine.registerPlugin(plugin as never);
const api = FUniver.newAPI(engine) as any;

after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const table = (name: string, range: string, extra: Partial<SheetNamedTable> = {}): SheetNamedTable => ({ name, sheetId: 's', range, ...extra });

function answer(taskId: string, formulas: Record<string, string>) {
  const project = ALL_MOS_PROJECTS.find((item): item is MosExcelProject => item.kind === 'sheet' && item.tasks.some((task) => task.id === taskId))!;
  const content = project.createStarter();
  const sheet = content.workbook.sheets[content.workbook.sheetOrder[0]];
  for (const [address, f] of Object.entries(formulas)) {
    const { startRow, startColumn } = parseA1Range(address)!;
    sheet.cellData[startRow] = { ...sheet.cellData[startRow], [startColumn]: { ...sheet.cellData[startRow]?.[startColumn], v: undefined, f } };
  }
  return gradeSingleTask(project, taskId, content).passed;
}

test('undoing an inserted row does not stop a deleted table from coming back', () => {
  let tables = [table('Table1', 'A5:B7')];
  let removals: readonly TableRemoval[] = [];
  const shift = (at: number, delta: number, isUndoing: boolean) => {
    const change: TableShift = { sheetId: 's', axis: 'rows', at, delta };
    ({ tables, removals } = trackTableShift(removals, tables, change, isUndoing));
  };
  shift(4, -1, false);
  assert.deepEqual(tables, []);
  shift(0, 1, false);
  shift(0, -1, true);
  shift(4, 1, true);
  assert.deepEqual(tables, [table('Table1', 'A5:B7')]);
  shift(4, -1, false);
  shift(4, 1, true);
  assert.deepEqual(tables, [table('Table1', 'A5:B7')]);
  assert.deepEqual(removals, []);
});

test('renaming a table rewrites the formulas that use it, and undo restores both', async () => {
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...structuredClone(emptyWorkbook('t')), id: 'book' } as never);
  const workbook = api.getWorkbook('book');
  engine.__getInjector().get(IUniverInstanceService).focusUnit('book');
  const sheet = workbook.getActiveSheet();
  let tables: SheetNamedTable[] = [];
  trackTables(engine as never, { read: () => tables, write: (next) => { tables = next; } }, () => ({ unitId: 'book', sheetId: sheet.getSheetId() }));
  const other = workbook.insertSheet('Khac');
  sheet.getRange('A1:B2').setValues([['Ten', 'So'], ['a', 1]]);
  sheet.getRange('D1').setValue({ f: '=SUM(Table1[So])', s: { bl: 1 } });
  other.getRange('A1').setValue({ f: '=ROWS(Table1)&"Table1"' });
  commitTables(engine as never, 'book', [], [table('Table1', 'A1:B2', { sheetId: sheet.getSheetId() })]);
  const formulas = () => [sheet.getRange('D1').getFormula(), other.getRange('A1').getFormula()];

  renameTable(engine as never, 'book', tables, tables[0], 'Sales');
  assert.equal(tables[0].name, 'Sales');
  assert.deepEqual(formulas(), ['=SUM(Sales[So])', '=ROWS(Sales)&"Table1"']);
  assert.equal(sheet.getRange('D1').getCellStyleData()?.bl, 1);

  await api.undo();
  assert.equal(tables[0].name, 'Table1');
  assert.deepEqual(formulas(), ['=SUM(Table1[So])', '=ROWS(Table1)&"Table1"']);
  await api.redo();
  assert.equal(tables[0].name, 'Sales');
  assert.deepEqual(formulas(), ['=SUM(Sales[So])', '=ROWS(Sales)&"Table1"']);
});

test('a new or copied table never takes the original name of a renamed imported table', () => {
  const renamed = table('Sales', 'A1:B2', { source: 'Table1' });
  assert.deepEqual(tableAfterFormat([renamed], 's', 'D1:E2', parseA1Range).map(({ name }) => name), ['Sales', 'Table2']);
  assert.deepEqual([...copiedTables([renamed, table('Table2', 'D1:E2')], 's', 'copy').renames.values()], ['Sales1', 'Table3']);
});

test('comparing with a number in the advanced filter skips blanks and text', () => {
  const rows = [['An', 3], ['Bình', null], ['Chi', ''], ['Dũng', 'Vắng'], ['Em', 9], ['Giang', '4,5']];
  const names = (operator: 'lt' | 'lte' | 'gt' | 'gte', value: string, column = 1) => filterRecords(rows, [{ column, operator, value }], 'and').map(([name]) => name);
  assert.deepEqual(names('lt', '5'), ['An', 'Giang']);
  assert.deepEqual(names('lte', '3'), ['An']);
  assert.deepEqual(names('gt', '4'), ['Em', 'Giang']);
  assert.deepEqual(names('gte', '9'), ['Em']);
  assert.deepEqual(names('lt', 'Chi', 0), ['An', 'Bình']);
});

test('SUMIF and AVERAGEIF accept a sum range given by its first cell, as Excel does', () => {
  assert.equal(answer('e2-t4', { I4: '=SUMIF(C3:C8,"MOS-A",F3:F8)' }), true);
  assert.equal(answer('e2-t4', { I4: '=SUMIF(C3:C8,"MOS-A",F3)' }), true);
  assert.equal(answer('e2-t4', { I4: '=SUMIF(C3:C8,"MOS-A",F4)' }), false);
  assert.equal(answer('e2-t4', { I4: '=SUMIF(C3:C8,"MOS-A",E3)' }), false);
});

test('the number format preview leaves out color tags and shows the currency symbol', () => {
  assert.equal(formatNumberPreview(12.5, '[Red]0.00'), '12,50');
  assert.equal(formatNumberPreview(-1234, '#,##0;[Red]-#,##0'), '-1.234');
  assert.equal(formatNumberPreview(1234, '#,##0 [$₫-42A]'), '1.234 ₫');
  assert.equal(formatNumberPreview(1234, '"[a] "#,##0'), '[a] 1.234');
});
