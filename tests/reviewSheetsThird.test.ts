import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { LexerTreeBuilder } from '@univerjs/engine-formula';
import { ICommandService, IUniverInstanceService, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import dictionary from '../src/lib/i18n/en.json';
import { registerVietnameseSeries, sortExpansion } from '../src/editors/sheet/fillCells.ts';
import { adoptPrintAreas, copyPrintArea, openingSheetId, printAreaOf, trackPrintAreaShift, withPrintArea } from '../src/editors/sheet/printAreas.ts';
import { findCells, replacedCell, type FindTarget } from '../src/editors/sheet/sheetFind.ts';
import { commitOutline, registerOutlineOperation, trackOutlineShift } from '../src/editors/sheet/outlineTracking.ts';
import { leaveSheetBeforeRemoval } from '../src/editors/sheet/sheetRemoval.ts';
import type { SheetOutline } from '../src/editors/sheet/sheetOutline.ts';
import { movedRule } from '../src/editors/sheet/ruleReferences.ts';
import { findDuplicateRowIndexes } from '../src/editors/sheet/sheetUtils.ts';
import type { SheetPrintSettings } from '../src/lib/storage.ts';
import { emptyWorkbook } from '../src/lib/workbookBasics.ts';

const engine = new Univer({ locale: LocaleType.VI_VN, locales: { [LocaleType.VI_VN]: {} as never } });
for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin]) engine.registerPlugin(plugin as never);
const api = FUniver.newAPI(engine) as any;

after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const openSheet = (id: string) => {
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...emptyWorkbook('t'), id } as never);
  engine.__getInjector().get(IUniverInstanceService).focusUnit(id);
  return api.getWorkbook(id).getActiveSheet();
};

const PRINT: SheetPrintSettings = { orientation: 'portrait', paperSize: 'A4', margins: 'normal', fitToPage: false, showGridlines: false };
const rows = (at: number, delta: number, sheetId = 'a') => ({ sheetId, axis: 'rows' as const, at, delta });
const cols = (at: number, delta: number, sheetId = 'a') => ({ sheetId, axis: 'cols' as const, at, delta });

test('a print area belongs to its own sheet and follows inserted and deleted rows and columns', () => {
  const settings = withPrintArea(withPrintArea(PRINT, 'a', 'B2:D10'), 'b', 'A1:C5');
  const areas = (shift: ReturnType<typeof rows> | ReturnType<typeof cols>) => trackPrintAreaShift(settings, [], shift, false).settings.printAreas;
  assert.deepEqual(areas(rows(0, 2)), { a: 'B4:D12', b: 'A1:C5' });
  assert.deepEqual(areas(rows(4, 1)), { a: 'B2:D11', b: 'A1:C5' });
  assert.deepEqual(areas(rows(20, 1)), { a: 'B2:D10', b: 'A1:C5' });
  assert.deepEqual(areas(cols(0, 1)), { a: 'C2:E10', b: 'A1:C5' });
  assert.deepEqual(areas(cols(1, -1)), { a: 'B2:C10', b: 'A1:C5' });
  assert.deepEqual(areas(rows(0, -2)), { a: 'B1:D8', b: 'A1:C5' });
  assert.deepEqual(areas(rows(0, -20)), { a: '', b: 'A1:C5' });
  assert.equal(printAreaOf(copyPrintArea(settings, 'a', 'copy'), 'copy'), 'B2:D10');
});

test('undoing a deletion brings the print area back exactly, and redo removes it again', () => {
  const start = withPrintArea(PRINT, 'a', 'B2:D10');
  const gone = trackPrintAreaShift(start, [], rows(0, -20), false);
  const back = trackPrintAreaShift(gone.settings, gone.removals, rows(0, 20), true);
  assert.equal(printAreaOf(back.settings, 'a'), 'B2:D10');
  assert.equal(back.removals.length, 0);
  const cut = trackPrintAreaShift(start, [], rows(0, -3), false);
  assert.equal(printAreaOf(cut.settings, 'a'), 'B1:D7');
  assert.equal(printAreaOf(trackPrintAreaShift(cut.settings, cut.removals, rows(0, 3), true).settings, 'a'), 'B2:D10');
  assert.equal(printAreaOf(trackPrintAreaShift(back.settings, back.removals, rows(0, -20), false).settings, 'a'), '');
});

test('an older document keeps its print area on the sheet it opens on and stays readable by older versions', () => {
  const workbook = emptyWorkbook('t');
  const [first] = workbook.sheetOrder;
  const second = { ...structuredClone(workbook.sheets[first]), id: 'second', name: 'Hai', status: 1 };
  const book = { ...workbook, sheetOrder: [first, 'second'], sheets: { [first]: workbook.sheets[first], second } };
  assert.equal(openingSheetId(workbook), first);
  assert.equal(openingSheetId(book as never), 'second');
  assert.equal(openingSheetId({ ...book, sheets: { ...book.sheets, second: { ...second, hidden: 1 } } } as never), first);
  const adopted = adoptPrintAreas({ ...PRINT, printArea: 'A1:C5' }, 'second');
  assert.equal(printAreaOf(adopted, 'second'), 'A1:C5');
  assert.equal(printAreaOf(adopted, first), '');
  assert.equal(adopted.printArea, 'A1:C5');
  assert.equal(adoptPrintAreas(adopted, first), adopted);
  assert.equal(adoptPrintAreas(PRINT, first), PRINT);
  assert.equal(trackPrintAreaShift(adopted, [], rows(0, 1, 'second'), false).settings.printArea, 'A2:C6');
});

test('remove duplicates treats upper and lower case as the same text', () => {
  assert.deepEqual(findDuplicateRowIndexes([['Tên', 'Tỉnh'], ['An', 'HÀ NỘI'], ['an', 'Hà Nội'], ['AN', 'Huế'], ['An', 'huế']]), [2, 4]);
  assert.deepEqual(findDuplicateRowIndexes([['Mã'], ['A1'], ['A2']]), []);
});

test('sorting one column of a table offers the whole table, a lone column does not', () => {
  const cells = { 0: { 0: { v: 'Tên' }, 1: { v: 'Điểm' } }, 1: { 0: { v: 'B' }, 1: { v: 2 } }, 2: { 0: { v: 'A' }, 1: { v: 1 } }, 4: { 5: { v: 3 } }, 5: { 5: { v: 1 } } };
  const box = (startRow: number, endRow: number, startColumn: number, endColumn = startColumn) => ({ startRow, endRow, startColumn, endColumn });
  assert.deepEqual(sortExpansion(box(1, 2, 0), cells, []), box(0, 2, 0, 1));
  assert.deepEqual(sortExpansion(box(0, 999, 1), cells, []), box(0, 2, 0, 1));
  assert.equal(sortExpansion(box(1, 2, 0, 1), cells, []), null);
  assert.equal(sortExpansion(box(1, 1, 0), cells, []), null);
  assert.equal(sortExpansion(box(4, 5, 5), cells, []), null);
  assert.equal(sortExpansion(box(10, 12, 0), cells, []), null);
});

test('short weekday lists loop through CN, while a lone T2 and month labels count on', async () => {
  const sheet = openSheet('weekdays');
  registerVietnameseSeries(engine as never);
  let column = 0;
  const drag = async (seeds: string[], last: number) => {
    const at = column++;
    sheet.getRange(0, at, seeds.length, 1).setValues(seeds.map((seed) => [seed]));
    await sheet.getRange(0, at, seeds.length, 1).autoFill(sheet.getRange(0, at, last, 1));
    return sheet.getRange(seeds.length, at, last - seeds.length, 1).getValues().flat();
  };
  assert.deepEqual(await drag(['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'], 10), ['T2', 'T3', 'T4']);
  assert.deepEqual(await drag(['T6', 'T7'], 5), ['CN', 'T2', 'T3']);
  assert.deepEqual(await drag(['CN'], 3), ['T2', 'T3']);
  assert.deepEqual(await drag(['T2', 'T4'], 5), ['T6', 'CN', 'T3']);
  assert.deepEqual(await drag(['T2'], 8), ['T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
  assert.deepEqual(await drag(['T6', 'T7', 'T8'], 5), ['T9', 'T10']);
  assert.deepEqual(await drag(['T1', 'T2', 'T3'], 5), ['T4', 'T5']);
  sheet.getRange(20, 0, 1, 2).setValues([['T7', 'CN']]);
  await sheet.getRange(20, 0, 1, 2).autoFill(sheet.getRange(20, 0, 1, 4));
  assert.deepEqual(sheet.getRange(20, 2, 1, 2).getValues(), [['T2', 'T3']]);
});

test('the Comparison layout and the Bibliography button have their own English names', () => {
  const names = dictionary as Record<string, string>;
  const phrasesIn = (path: string) => [...readFileSync(new URL(path, import.meta.url), 'utf8').matchAll(/data-phrase="([^"]+)"/g)].map(([, phrase]) => names[phrase]);
  assert.deepEqual(phrasesIn('../src/editors/slide/SlideRibbon.tsx'), ['Comparison']);
  assert.deepEqual(phrasesIn('../src/editors/slide/ribbonHome.tsx'), ['Comparison']);
  assert.deepEqual(phrasesIn('../src/editors/doc/ui/tabs/ReviewTabs.tsx'), ['Bibliography']);
  assert.equal(names['So sánh'], 'Compare');
  assert.equal(names['Thư mục'], 'Folder');
});

test('find and replace reads formula text, keeps filled formulas and stays inside the chosen range', () => {
  const sheet = openSheet('find');
  sheet.getRange('A1:B4').setValues([[10, 'A1 cũ'], [20, 'abc'], ['=SUM(A1:A2)', '=B2&"abc"'], ['=A1*2', 1.5]]);
  const target = (scope: FindTarget['scope'] = []): FindTarget => ({ worksheet: sheet.getSheet(), formulaAt: (row, column) => sheet.getRange(row, column, 1, 1).getFormula(), isVietnamese: true, scope });
  const loose = { matchCase: false, wholeCell: false };
  const at = (query: string, options = loose, scope?: FindTarget['scope']) => findCells(target(scope), query, options).map(({ row, column }) => `${'AB'[column]}${row + 1}`);
  const change = (row: number, column: number, query: string, replacement: string, options = loose) => replacedCell(target(), { row, column, preview: '' }, query, replacement, options, (_row, _column, text) => text);
  assert.deepEqual(at('a1'), ['B1', 'A3', 'A4']);
  assert.deepEqual(at('a1', { ...loose, matchCase: true }), []);
  assert.deepEqual(at('ABC'), ['B2', 'B3']);
  assert.deepEqual(at('abc', { ...loose, wholeCell: true }), ['B2']);
  assert.deepEqual(at('1,5'), ['B4']);
  assert.deepEqual(at('a1', loose, [{ startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 }]), ['A3']);
  assert.equal(change(2, 0, 'sum', 'MAX')?.f, '=MAX(A1:A2)');
  assert.equal(change(0, 1, 'a1', '$&')?.v, '$& cũ');
  assert.equal(change(3, 1, '1,5', '2,5')?.v, '2,5');
  assert.equal(change(2, 0, '30', '31'), null);
  sheet.getRange('C1:C3').setValues([[1], [2], [3]]);
  sheet.getSheet().getCellMatrix().setValue(4, 3, { si: 'shared', v: 30, t: 2 });
  assert.equal(change(4, 3, '3', '4'), null);
});

test('grouping can be undone, and a deleted group returns with its rows', async () => {
  const sheet = openSheet('outline');
  const empty: SheetOutline = { rows: [], cols: [] };
  const grouped: SheetOutline = { rows: [{ start: 2, end: 5, collapsed: false }], cols: [] };
  const written: SheetOutline[] = [];
  const operation = registerOutlineOperation(engine, (_sheetId, outline) => written.push(outline));
  commitOutline(engine, 'outline', sheet.getSheetId(), empty, grouped);
  await api.undo();
  await api.redo();
  operation.dispose();
  assert.deepEqual(written, [grouped, empty, grouped]);

  const removed = trackOutlineShift(grouped, [], rows(2, -4), false);
  assert.deepEqual(removed.outline.rows, []);
  const restored = trackOutlineShift(removed.outline, removed.removals, rows(2, 4), true);
  assert.deepEqual(restored, { outline: grouped, removals: [] });
  assert.deepEqual(trackOutlineShift(grouped, [], rows(3, 2), false).outline.rows, [{ start: 2, end: 7, collapsed: false }]);
});

test('deleting the open sheet moves to its neighbour before the sheet goes away', async () => {
  openSheet('removal');
  const workbook = api.getWorkbook('removal');
  const first = workbook.getActiveSheet();
  const second = workbook.insertSheet('Hai');
  const hidden = workbook.insertSheet('An');
  workbook.insertSheet('Ba');
  hidden.hideSheet();
  workbook.setActiveSheet(second);
  const leaving = leaveSheetBeforeRemoval(engine);
  const activeAtRemoval: string[] = [];
  const commands = engine.__getInjector().get(ICommandService);
  const watch = commands.beforeCommandExecuted((command) => {
    if (command.id === 'sheet.mutation.remove-sheet') activeAtRemoval.push(workbook.getActiveSheet().getSheetName());
  });
  workbook.deleteSheet(second);
  assert.deepEqual(activeAtRemoval, ['Ba']);
  workbook.deleteSheet(workbook.getActiveSheet());
  assert.deepEqual(activeAtRemoval, ['Ba', first.getSheetName()]);
  watch.dispose();
  leaving.dispose();
});

test('rule formulas and drop-down sources follow inserted and deleted rows and columns', () => {
  const lexer = new LexerTreeBuilder();
  const box = (startRow: number, endRow: number, startColumn = 0, endColumn = 0) => ({ startRow, endRow, startColumn, endColumn });
  const rule = { subUnitId: 'a', ranges: [box(2, 5)], formulas: ['=AND($B3>$A$3,B3<$D$9)'] };
  const move = (axis: 'row' | 'column', at: number, count: number, isInserting: boolean, source: Parameters<typeof movedRule>[1] = rule, changed = 'a') => {
    const next = movedRule(lexer, source, { axis, at, count, isInserting }, changed, (name) => (name === 'Khác' ? 'b' : 'a'));
    return next && [next.formulas[0], ...next.ranges.map((range) => `${range.startRow}-${range.endRow}/${range.startColumn}`)];
  };
  assert.deepEqual(move('row', 0, 2, true), ['=AND($B5>$A$5,B5<$D$11)', '4-7/0']);
  assert.deepEqual(move('row', 4, 1, true), ['=AND($B3>$A$3,B3<$D$10)', '2-6/0']);
  assert.deepEqual(move('row', 7, 1, true), ['=AND($B3>$A$3,B3<$D$10)', '2-5/0']);
  assert.deepEqual(move('row', 2, 1, false), ['=AND($B3>#REF!,B3<$D$8)', '2-4/0']);
  assert.deepEqual(move('column', 0, 1, true), ['=AND($C3>$B$3,C3<$E$9)', '2-5/1']);
  assert.equal(move('row', 1, 9, false), null);
  const previousRow = { ...rule, formulas: ['=B3>B2'] };
  assert.deepEqual(move('row', 4, 1, true, previousRow), ['=B3>B2', '2-6/0']);
  assert.deepEqual(move('row', 1, 1, false, previousRow), ['=B2>B1', '1-4/0']);
  const list = { subUnitId: 'a', ranges: [box(0, 0)], formulas: ['=$F$4:$F$6'], isFixed: true };
  assert.equal(move('row', 4, 1, true, list)?.[0], '=$F$4:$F$7');
  assert.equal(move('row', 3, 1, false, list)?.[0], '=$F$4:$F$5');
  const elsewhere = { ...rule, formulas: ['=B3>Khác!$A$3'] };
  assert.deepEqual(move('row', 0, 1, true, elsewhere, 'b'), ['=B3>Khác!$A$4', '2-5/0']);
});

test('every sheet writes its own print area to Excel and a cleared one is removed', async () => {
  const { default: JSZip } = await import('jszip');
  const { writePageSetup } = await import('../src/lib/xlsxPageSetup.ts');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const link = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const book = emptyWorkbook('t');
  const template = book.sheets[book.sheetOrder[0]];
  book.sheetOrder = ['s1', 's2', 's3'];
  book.sheets = Object.fromEntries(book.sheetOrder.map((id) => [id, { ...template, id, name: id }])) as never;
  book.pageSetup = { settings: { ...PRINT, printArea: 'A1:B2', printAreas: { s1: 'A1:B2', s2: 'C3:D9', s3: '' } }, defaults: PRINT, activeSheetId: 's1' };
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `<workbook xmlns="${main}" xmlns:r="${link}"><sheets>${[1, 2, 3].map((n) => `<sheet name="s${n}" sheetId="${n}" r:id="rId${n}"/>`).join('')}</sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="2">s3!$A$1</definedName><definedName name="Rate">0.1</definedName></definedNames></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[1, 2, 3].map((n) => `<Relationship Id="rId${n}" Type="${link}/worksheet" Target="worksheets/sheet${n}.xml"/>`).join('')}</Relationships>`);
  for (const n of [1, 2, 3]) zip.file(`xl/worksheets/sheet${n}.xml`, `<worksheet xmlns="${main}"><sheetData/></worksheet>`);
  await writePageSetup(zip, book, ['s1', 's2', 's3']);
  const xml = await zip.file('xl/workbook.xml')!.async('string');
  const areas = [...xml.matchAll(/Print_Area" localSheetId="(\d)">([^<]*)</g)].map((match) => `${match[1]} ${match[2]}`);
  assert.deepEqual(areas, ["0 's1'!$A$1:$B$2", "1 's2'!$C$3:$D$9"]);
  assert.match(xml, /name="Rate"/);
});
