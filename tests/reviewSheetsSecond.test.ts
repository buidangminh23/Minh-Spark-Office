import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ICommandService, IUniverInstanceService, LocaleType, Univer, UniverInstanceType, type Workbook } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { AFTER_CELL_EDIT, SheetInterceptorService, UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import { UniverSheetsNumfmtUIPlugin } from '@univerjs/sheets-numfmt-ui';
import { DataValidationModel, UniverDataValidationPlugin } from '@univerjs/data-validation';
import { UniverSheetsDataValidationPlugin } from '@univerjs/sheets-data-validation';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import { freezeSplitAt, mergesBlockSort, nextVisibleIndex, numberSeries, registerVietnameseSeries, selectionHasHeader } from '../src/editors/sheet/fillCells.ts';
import { commitTables, renameTable, trackTables } from '../src/editors/sheet/tableTracking.ts';
import { normalizePastedCell, normalizeTypedCell, settleTypedCell } from '../src/editors/sheet/sheetUiHelpers.ts';
import { ALL_MOS_PROJECTS, gradeSingleTask } from '../src/lib/mos/grader.ts';
import { shortcutKey } from '../src/lib/mos/examClock.ts';
import { solutionForTask } from '../src/lib/mos/solutions.ts';
import type { SlideContent } from '../src/lib/storage.ts';
import type { SheetNamedTable, WorkbookData } from '../src/lib/sheetTypes.ts';
import { emptySheet, emptyWorkbook } from '../src/lib/workbookBasics.ts';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec.ts';
import JSZip from 'jszip';

const engine = new Univer({ locale: LocaleType.VI_VN, locales: { [LocaleType.VI_VN]: {} as never } });
for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin, UniverSheetsNumfmtPlugin, UniverDataValidationPlugin, UniverSheetsDataValidationPlugin]) engine.registerPlugin(plugin as never);
const api = FUniver.newAPI(engine) as any;
const injector = engine.__getInjector();

after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const openBook = (id: string, data: WorkbookData = emptyWorkbook('t')) => {
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...structuredClone(data), id } as never);
  injector.get(IUniverInstanceService).focusUnit(id);
  return api.getWorkbook(id);
};

const VI = { vietnamese: true, year: 2026 };

test('digits split by several points stay text in a Vietnamese sheet, real numbers and dates do not', () => {
  const workbook = openBook('typed', { ...emptyWorkbook('t'), locale: LocaleType.VI_VN });
  const collected: any[] = [];
  UniverSheetsNumfmtUIPlugin.prototype.onStarting.call({ _injector: { add: (entry: unknown[]) => collected.push(entry), get: () => null } } as never);
  const controller = collected.map(([type]) => type).find((type) => type.name === 'NumfmtEditorController');
  injector.add([controller]);
  injector.get(controller);
  const interceptors = injector.get(SheetInterceptorService);
  interceptors.writeCellInterceptor.intercept(AFTER_CELL_EDIT, { priority: 1000, handler: (value, _context, next) => next(normalizeTypedCell(value, VI)) });
  const sheetId = workbook.getActiveSheet().getSheetId();
  const settled = (text: string) => settleTypedCell(interceptors, workbook.getWorkbook() as Workbook, { sheetId, row: 0, column: 0, text })?.v;
  const codes = ['1.2.3', '1.2.3.4', '1.23.4', '1.234.56', '12.34.567', '1..2', '-1.2.3', '192.168.1.1', '1.234.5678', '31.2.2026', '1.2.3%'];
  assert.deepEqual(codes.map(settled), codes);
  assert.deepEqual(['1.234', '1.234.567', '-1.234.567', '1.234.567,5', '1.5', '1,5', '0.5', '1.5E3'].map(settled), [1234, 1234567, -1234567, 1234567.5, 1.5, 1.5, 0.5, 1500]);
  assert.deepEqual(['1.2.2026', '01.02.2026', '1.2.26'].map(settled), [46054, 46054, 46054]);
  assert.deepEqual(normalizePastedCell({ v: '1.2.3' }, VI), { v: '1.2.3', t: 4 });
  assert.deepEqual(normalizeTypedCell({ v: '1.2.3' }, { ...VI, vietnamese: false }), { v: '1.2.3' });
});

test('a duplicated sheet validates against its own copy of the table', async () => {
  const workbook = openBook('copied');
  const sheet = workbook.getActiveSheet();
  const sheetId = sheet.getSheetId();
  let tables: SheetNamedTable[] = [];
  const tracking = trackTables(engine as never, { read: () => tables, write: (next) => { tables = next; } }, () => ({ unitId: 'copied', sheetId }));
  commitTables(engine as never, 'copied', [], [{ name: 'Table1', sheetId, range: 'A1:B3' }]);
  const rules = injector.get(DataValidationModel);
  rules.addRule('copied', sheetId, { uid: 'list', type: 'list', formula1: '=Table1[Ten]', formula2: '', ranges: [{ startRow: 0, endRow: 4, startColumn: 3, endColumn: 3 }] } as never, 'command');
  assert.ok(await injector.get(ICommandService).executeCommand('sheet.command.copy-sheet', { unitId: 'copied', subUnitId: sheetId }));
  const copyId = rules.getSubUnitIds('copied').find((id) => id !== sheetId)!;
  assert.deepEqual(tables.map(({ name }) => name), ['Table1', 'Table2']);
  assert.deepEqual(rules.getRules('copied', copyId).map((rule) => rule.formula1), ['=Table2[Ten]']);
  assert.deepEqual(rules.getRules('copied', sheetId).map((rule) => rule.formula1), ['=Table1[Ten]']);
  await api.undo();
  await api.redo();
  assert.deepEqual(rules.getRules('copied', copyId).map((rule) => rule.formula1), ['=Table2[Ten]']);
  tracking.dispose();
});

const text = (v: string) => ({ v, t: 1 });
const importedTable = async () => {
  const data = emptyWorkbook('t');
  const id = data.sheetOrder[0];
  data.sheets[id].cellData = { 0: { 0: text('Ten'), 1: text('So') }, 1: { 0: text('a'), 1: { v: 1, t: 2 } }, 2: { 0: text('b'), 1: { v: 2, t: 2 } } } as never;
  data.tables = [{ name: 'Table1', sheetId: id, range: 'A1:B3' }];
  const saved = await writeWorkbookXlsx(data);
  return readSpreadsheet(saved, 't.xlsx');
};

test('renaming an imported table updates cells, names and rules at once and exports the same names', async () => {
  const data = await importedTable();
  const id = data.sheetOrder[0];
  data.sheets[id].cellData[0][4] = { f: '=SUM(Table1[So])' };
  const workbook = openBook('imported', data);
  let tables = data.tables!;
  const tracking = trackTables(engine as never, { read: () => tables, write: (next) => { tables = next; } }, () => ({ unitId: 'imported', sheetId: id }));
  workbook.insertDefinedName('TongSo', 'SUM(Table1[So])');
  const rules = injector.get(DataValidationModel);
  rules.addRule('imported', id, { uid: 'list', type: 'list', formula1: '=Table1[Ten]', ranges: [{ startRow: 0, endRow: 4, startColumn: 3, endColumn: 3 }] } as never, 'command');
  const state = () => [tables[0].name, workbook.getActiveSheet().getRange('E1').getFormula(), workbook.getDefinedName('TongSo').getFormulaOrRefString(), rules.getRuleById('imported', id, 'list')!.formula1];
  const before = state();
  assert.deepEqual(before, ['Table1', '=SUM(Table1[So])', 'SUM(Table1[So])', '=Table1[Ten]']);
  renameTable(engine as never, 'imported', tables, tables[0], 'Sales');
  const renamed = ['Sales', '=SUM(Sales[So])', 'SUM(Sales[So])', '=Sales[Ten]'];
  assert.deepEqual(state(), renamed);
  await api.undo();
  assert.deepEqual(state(), before);
  await api.redo();
  renameTable(engine as never, 'imported', tables, tables[0], 'Orders');
  assert.deepEqual(state(), renamed.map((value) => value.replace('Sales', 'Orders')));
  workbook.getActiveSheet().getRange('B1').setValue('Gia');
  const zip = await JSZip.loadAsync(await writeWorkbookXlsx({ ...data, ...workbook.save(), tables } as WorkbookData));
  const parts = (await Promise.all(Object.keys(zip.files).filter((path) => /^xl\/(?:workbook|worksheets\/[^/]+|tables\/[^/]+)\.xml$/.test(path)).map((path) => zip.file(path)!.async('string')))).join('');
  assert.match(parts, /displayName="Orders"/);
  assert.match(parts, /<f>SUM\(Orders\[Gia\]\)<\/f>/);
  assert.match(parts, />SUM\(Orders\[Gia\]\)<\/definedName>/);
  assert.doesNotMatch(parts, /Table1|Sales|Orders\[So\]/);
  tracking.dispose();
});

const linked = (taskId: string, slideAt: number, link: (ids: string[]) => object) => {
  const project = ALL_MOS_PROJECTS.find((item) => item.tasks.some((task) => task.id === taskId))!;
  const content = project.createStarter() as SlideContent;
  const { slides } = content.presentation;
  Object.assign(slides[slideAt].elements[0], link(slides.map((slide) => slide.id)));
  return gradeSingleTask(project, taskId, content).passed;
};

test('a slide link counts only when it opens another slide', () => {
  for (const taskId of ['p3-t3', 'px3-t4']) {
    const answer = (at: number, link: (ids: string[]) => object) => linked(taskId, at, link);
    assert.equal(answer(1, (ids) => ({ link: { kind: 'slide', slideId: ids[1] } })), false);
    assert.equal(answer(1, (ids) => ({ link: { kind: 'slide', slideId: ids[0] } })), true);
    assert.equal(answer(1, (ids) => ({ textLinks: [{ start: 0, end: 1, slideId: ids[1] }] })), false);
    assert.equal(answer(1, (ids) => ({ textLinks: [{ start: 0, end: 1, slideId: ids[2] }] })), true);
    assert.deepEqual(['first', 'prev', 'next', 'last'].map((kind) => answer(0, () => ({ link: { kind } }))), [false, false, true, true]);
  }
});

const stepTexts = (language: 'vi' | 'en') => ALL_MOS_PROJECTS.flatMap((project) => project.tasks.flatMap((task) => {
  const solution = solutionForTask(task, project, language);
  return [task.hint, solution.ribbonPath, solution.examTrap ?? '', solution.verifyTip, ...solution.steps].map((line) => ({ kind: project.kind, id: task.id, line }));
}));

test('exam steps name the buttons and options as the ribbons and dialogs do', () => {
  const vietnamese = stepTexts('vi');
  const using = (kind: string, pattern: RegExp) => vietnamese.filter((item) => item.kind === kind && pattern.test(item.line)).map(({ id, line }) => `${id}: ${line}`);
  assert.deepEqual(using('slide', /Đầu trang & [Cc]hân trang|Sau trước(?! đó)|Áp dụng tất cả để lưu|bấm (?:Lưu(?! thiết lập Master)|Gửi)|Ngày giờ/), []);
  assert.deepEqual(using('doc', /[Cc]hẵn\/lẻ|Đầu trang (?:chẵn|CHẴN)|Hiện số trang|Kiểu số trang|Thả trong|Ra lề|Rớt dòng|bấm Gửi|bấm Lưu/), []);
});

test('exam shortcuts work when Option turns the letter into a symbol on a Mac', () => {
  const pressed = [['µ', 'KeyM'], ['®', 'KeyR'], ['˙', 'KeyH'], ['˚', 'KeyK'], ['m', 'Semicolon'], ['M', 'KeyM'], ['ArrowLeft', 'ArrowLeft']];
  assert.deepEqual(pressed.map(([key, code]) => shortcutKey({ key, code })), ['m', 'r', 'h', 'k', 'm', 'm', 'arrowleft']);
});

const readColumn = (sheet: { getRange: (a1: string) => { getValues: () => unknown[][] } }, a1: string) => sheet.getRange(a1).getValues().flat();

test('dragging Vietnamese weekdays, months and quarters goes around instead of counting on', async () => {
  registerVietnameseSeries(engine as never);
  const sheet = openBook('series').getActiveSheet();
  const drag = async (column: string, seeds: string[], last: number) => {
    sheet.getRange(`${column}1:${column}${seeds.length}`).setValues(seeds.map((seed) => [seed]));
    await sheet.getRange(`${column}1:${column}${seeds.length}`).autoFill(sheet.getRange(`${column}1:${column}${last}`));
    return readColumn(sheet as never, `${column}1:${column}${last}`);
  };
  assert.deepEqual(await drag('A', ['Thứ 6'], 5), ['Thứ 6', 'Thứ 7', 'Chủ nhật', 'Thứ 2', 'Thứ 3']);
  assert.deepEqual(await drag('B', ['THỨ BẢY'], 4), ['THỨ BẢY', 'CHỦ NHẬT', 'THỨ HAI', 'THỨ BA']);
  assert.deepEqual(await drag('C', ['Tháng 11'], 4), ['Tháng 11', 'Tháng 12', 'Tháng 1', 'Tháng 2']);
  assert.deepEqual(await drag('D', ['Quý 3'], 4), ['Quý 3', 'Quý 4', 'Quý 1', 'Quý 2']);
  assert.deepEqual(await drag('E', ['Thứ Hai', 'Thứ Tư'], 5), ['Thứ Hai', 'Thứ Tư', 'Thứ Sáu', 'Chủ Nhật', 'Thứ Ba']);
  assert.deepEqual(await drag('F', ['Tổ 9'], 3), ['Tổ 9', 'Tổ 10', 'Tổ 11']);
  assert.deepEqual(await drag('G', ['Tháng 1/2026'], 2), ['Tháng 1/2026', 'Tháng 1/2027']);
});

test('sorting keeps a selected header row and reports merged cells instead of claiming success', () => {
  assert.equal(selectionHasHeader([['Tên', 'Tuổi'], ['Bình', 20], ['An', 30]]), true);
  assert.equal(selectionHasHeader([['Bình', 20], ['An', 30]]), false);
  assert.equal(selectionHasHeader([['Bình'], ['An']]), false);
  assert.equal(selectionHasHeader([['Tên', ''], ['Bình', 20]]), false);
  const box = { startRow: 0, endRow: 3, startColumn: 0, endColumn: 1 };
  assert.equal(mergesBlockSort(box, []), false);
  assert.equal(mergesBlockSort(box, [{ startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 }]), true);
  assert.equal(mergesBlockSort(box, [{ startRow: 3, endRow: 4, startColumn: 0, endColumn: 0 }]), true);
  assert.equal(mergesBlockSort(box, [{ startRow: 5, endRow: 6, startColumn: 0, endColumn: 0 }]), false);
  assert.equal(mergesBlockSort(box, [0, 1, 2, 3].map((row) => ({ startRow: row, endRow: row, startColumn: 0, endColumn: 1 }))), false);
});

test('moving a sheet steps over hidden neighbours, freezing at a first-row cell leaves that row free', () => {
  assert.equal(nextVisibleIndex([false, true, false], 0, 1), 2);
  assert.equal(nextVisibleIndex([true, false], 1, -1), -1);
  assert.equal(nextVisibleIndex([false, false], 1, 1), -1);
  assert.deepEqual(freezeSplitAt(0, 2), { rows: 0, columns: 2 });
  assert.deepEqual(freezeSplitAt(0, 0), { rows: 1, columns: 0 });
  assert.deepEqual(freezeSplitAt(4, 1), { rows: 4, columns: 1 });
});

test('a numbered series follows the direction of the selection', () => {
  assert.deepEqual(numberSeries({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 3 }, 1, 2, 10), [[1, 3, 5, 7]]);
  assert.deepEqual(numberSeries({ startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 }, 0.1, 0.1, 10), [[0.1], [0.2], [0.3]]);
  assert.deepEqual(numberSeries({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, 5, 1, 2), [[5], [6]]);
});
