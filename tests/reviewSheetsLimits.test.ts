import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { IUniverInstanceService, LocaleType, Univer, UniverInstanceType, type Workbook } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { AFTER_CELL_EDIT, SheetInterceptorService, UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import { UniverSheetsNumfmtUIPlugin } from '@univerjs/sheets-numfmt-ui';
import { DataValidationModel, UniverDataValidationPlugin } from '@univerjs/data-validation';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import { formatNumberPreview } from '../src/editors/sheet/sheetPro.ts';
import { renameTable, trackTables, commitTables } from '../src/editors/sheet/tableTracking.ts';
import { normalizeTypedCell, settleTypedCell, withTypedCell } from '../src/editors/sheet/sheetUiHelpers.ts';
import { parseA1Range } from '../src/editors/sheet/sheetUtils.ts';
import { parseMosQuestionsText } from '../src/lib/mos/examPackImport.ts';
import { ALL_MOS_PROJECTS, buildPresetSession, gradeSingleTask, sessionInLanguage, sessionLabel } from '../src/lib/mos/grader.ts';
import { solutionForTask } from '../src/lib/mos/solutions.ts';
import type { DocContent, SlideContent } from '../src/lib/storage.ts';
import type { MosExcelProject } from '../src/lib/mos/types.ts';
import type { SheetNamedTable, WorkbookData } from '../src/lib/sheetTypes.ts';
import { emptyWorkbook } from '../src/lib/workbookBasics.ts';

const engine = new Univer({ locale: LocaleType.VI_VN, locales: { [LocaleType.VI_VN]: {} as never } });
for (const plugin of [UniverFormulaEnginePlugin, UniverSheetsPlugin, UniverSheetsFormulaPlugin, UniverSheetsNumfmtPlugin, UniverDataValidationPlugin]) engine.registerPlugin(plugin as never);
const api = FUniver.newAPI(engine) as any;
const injector = engine.__getInjector();

after(() => {
  engine.dispose();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});

const gridEditing = () => {
  const collected: any[] = [];
  UniverSheetsNumfmtUIPlugin.prototype.onStarting.call({ _injector: { add: (entry: unknown[]) => collected.push(entry), get: () => null } } as never);
  const controller = collected.map(([type]) => type).find((type) => type.name === 'NumfmtEditorController');
  injector.add([controller]);
  injector.get(controller);
  injector.get(SheetInterceptorService).writeCellInterceptor.intercept(AFTER_CELL_EDIT, {
    priority: 1000,
    handler: (value, context, next) => next(normalizeTypedCell(value, { vietnamese: context.workbook.getSnapshot().locale !== LocaleType.EN_US, year: 2026 })),
  });
};

test('a draft saved while a value is still being typed holds what the grid would store', async () => {
  const open = (id: string, locale: LocaleType) => {
    engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...structuredClone(emptyWorkbook('t')), id, locale } as never);
    injector.get(IUniverInstanceService).focusUnit(id);
    return api.getWorkbook(id);
  };
  const vietnamese = open('vi', LocaleType.VI_VN);
  gridEditing();
  const sheet = vietnamese.getActiveSheet();
  sheet.getRange('B1').setNumberFormat('@');
  sheet.getRange('C1').setValue({ v: 1, s: { bl: 1 } });
  const interceptors = injector.get(SheetInterceptorService);
  const draft = (book: any, row: number, column: number, text: string) => {
    const workbook = book.getWorkbook() as Workbook;
    const typed = { sheetId: book.getActiveSheet().getSheetId(), row, column, text };
    const saved = withTypedCell(book.save() as WorkbookData, typed, settleTypedCell(interceptors, workbook, typed));
    const { s, ...cell } = saved.sheets[typed.sheetId].cellData[row][column];
    const style = typeof s === 'string' ? saved.styles[s] : s;
    return [cell.v, cell.t, style?.n?.pattern];
  };
  const written = (book: any, texts: string[]) => texts.map((text) => draft(book, 0, 0, text));
  assert.deepEqual(written(vietnamese, ['1.5', '1,5', '1.234', '15%', '12,5%', '12:30', 'TRUE']), [[1.5, 2, undefined], [1.5, 2, undefined], [1234, 2, '#,##0'], [0.15, 2, '0%'], [0.125, 2, '0.00%'], [0.5208333333333334, 2, 'hh:mm'], [1, 3, undefined]]);
  assert.deepEqual(written(vietnamese, ['12/3/2026', '12/3', '2026-03-12']), [[46093, 2, 'd/m/yyyy'], [46093, 2, 'd/m/yyyy'], [46093, 2, 'yyyy-mm-dd']]);
  assert.deepEqual(written(vietnamese, ['31/2/2026', 'abc', "'5", '1234567890123456789']), [['31/2/2026', 1, undefined], ['abc', 1, undefined], ['5', 4, undefined], ['1234567890123456789', 4, undefined]]);
  assert.deepEqual(draft(vietnamese, 0, 1, '1,5'), ['1,5', 1, '@']);
  draft(vietnamese, 0, 0, '12/3/2026');
  sheet.getRange('A1').setValue(5);
  assert.equal(sheet.getRange('A1').getNumberFormat(), '');
  const typed = { sheetId: sheet.getSheetId(), row: 0, column: 2, text: '15%' };
  const saved = withTypedCell(vietnamese.save(), typed, settleTypedCell(interceptors, vietnamese.getWorkbook(), typed));
  assert.deepEqual(saved.sheets[typed.sheetId].cellData[0][2], { v: 0.15, t: 2, s: { bl: 1, n: { pattern: '0%' } } });
  assert.equal(sheet.getRange('C1').getRawValue(), 1);
  const english = open('en', LocaleType.EN_US);
  assert.deepEqual(written(english, ['1.5', '1,234', '3/12/2026']), [[1.5, 2, undefined], [1234, 2, '#,##0'], [46093, 2, 'm/d/yyyy']]);
  assert.deepEqual(written(english, ['1,5', '13/12/2026']), [['1,5', 1, undefined], ['13/12/2026', 1, undefined]]);
});

test('renaming a table also rewrites the names and validation rules that use it, in one undo step', async () => {
  engine.createUnit(UniverInstanceType.UNIVER_SHEET, { ...structuredClone(emptyWorkbook('t')), id: 'tables' } as never);
  injector.get(IUniverInstanceService).focusUnit('tables');
  const workbook = api.getWorkbook('tables');
  const sheetId = workbook.getActiveSheet().getSheetId();
  let tables: SheetNamedTable[] = [];
  trackTables(engine as never, { read: () => tables, write: (next) => { tables = next; } }, () => ({ unitId: 'tables', sheetId }));
  commitTables(engine as never, 'tables', [], [{ name: 'Table1', sheetId, range: 'A1:B3' }]);
  workbook.insertDefinedName('TongSo', 'SUM(Table1[So])');
  workbook.insertDefinedName('Khac', 'Sheet1!$A$1');
  const rules = injector.get(DataValidationModel);
  const range = { startRow: 0, endRow: 4, startColumn: 3, endColumn: 3 };
  rules.addRule('tables', sheetId, { uid: 'list', type: 'list', formula1: '=Table1[Ten]', ranges: [range], prompt: 'Chọn' } as never, 'command');
  rules.addRule('tables', sheetId, { uid: 'size', type: 'whole', operator: 'between', formula1: '1', formula2: '=ROWS(Table1)', ranges: [{ ...range, startColumn: 4, endColumn: 4 }] } as never, 'command');
  const state = () => [
    tables[0].name,
    ...['TongSo', 'Khac'].map((name) => workbook.getDefinedName(name).getFormulaOrRefString()),
    ...['list', 'size'].map((id) => { const { formula1, formula2, ranges, prompt } = rules.getRuleById('tables', sheetId, id)!; return [formula1, formula2, ranges[0].startColumn, prompt]; }),
  ];
  const before = state();
  const renamed = ['Sales', 'SUM(Sales[So])', 'Sheet1!$A$1', ['=Sales[Ten]', undefined, 3, 'Chọn'], ['1', '=ROWS(Sales)', 4, undefined]];
  renameTable(engine as never, 'tables', tables, tables[0], 'Sales');
  assert.deepEqual(state(), renamed);
  await api.undo();
  assert.deepEqual(state(), before);
  await api.redo();
  assert.deepEqual(state(), renamed);
});

const project = (taskId: string) => ALL_MOS_PROJECTS.find((item) => item.tasks.some((task) => task.id === taskId))!;

const answers = (taskId: string, address: string, change: (cells: Record<number, Record<number, any>>) => void = () => {}) => (formula: string) => {
  const excel = project(taskId) as MosExcelProject;
  const content = excel.createStarter();
  const { cellData } = content.workbook.sheets[content.workbook.sheetOrder[0]];
  const { startRow, startColumn } = parseA1Range(address)!;
  change(cellData as never);
  cellData[startRow] = { ...cellData[startRow], [startColumn]: { f: formula } };
  return gradeSingleTask(excel, taskId, content).passed;
};

test('a criterion given as a cell that holds the group the task names is accepted', () => {
  const sum = answers('e2-t4', 'I4');
  assert.deepEqual(['=SUMIF(C3:C8,C3,F3:F8)', '=SUMIF($C$3:$C$8,$C$3,$F$3:$F$8)', '=SUMIF(C3:C8,C3,F3)'].map(sum), [true, true, true]);
  assert.deepEqual(['=SUMIF(C3:C8,C4,F3:F8)', '=SUMIF(C3:C8,A3,F3:F8)', '=SUMIF(C3:C8,C3,E3:E8)', '=SUMIF(C3:C7,C3,F3:F8)', '=SUMIF(C3:C8,C3,F3:F8)*1+0.5'].map(sum), [false, false, false, false, false]);
  const both = answers('ee1-t1', 'H3');
  assert.deepEqual(['=SUMIFS(E3:E10,B3:B10,B3,C3:C10,C3)', '=SUMIFS(E3:E10,B3:B10,C3,C3:C10,B3)', '=SUMIFS(E3:E10,B3:B10,B4,C3:C10,C3)'].map(both), [true, false, false]);
  const count = answers('e7a-t4', 'B10');
  const online = (project('e7a-t4') as MosExcelProject).createStarter().workbook;
  const row = Object.entries(online.sheets[online.sheetOrder[0]].cellData).find(([, cells]) => cells[1]?.v === 'Online')![0];
  assert.equal(count(`=COUNTIF(B3:B7,B${Number(row) + 1})`), true);
  assert.equal(answers('e2-t4', 'I4', (cells) => { cells[2][2] = { v: 'MOS-B' }; })('=SUMIF(C3:C8,C3,F3:F8)'), false);
});

test('the number format preview picks the section by its condition, then by sign', () => {
  const shown = (pattern: string, ...values: number[]) => values.map((value) => formatNumberPreview(value, pattern));
  assert.deepEqual(shown('[>=100]"cao";"thấp"', 150, 100, 50), ['cao', 'cao', 'thấp']);
  assert.deepEqual(shown('[=1]"Đạt";[=0]"Trượt";0', 1, 0, 7), ['Đạt', 'Trượt', '7']);
  assert.deepEqual(shown('[<0]"âm";[>1000]#,##0;0.0', -5, 2500, 3), ['âm', '2.500', '3,0']);
  assert.deepEqual(shown('[Red][>=100]0;[Blue]0.0', 150, 5), ['150', '5,0']);
  assert.deepEqual(shown('[>=100]0.0;0', -7), ['-7']);
  assert.deepEqual(shown('0;(0);"-"', 5, -5, 0), ['5', '(5)', '-']);
  assert.deepEqual(shown('"a;b "0;-0', 2, -2), ['a;b 2', '-2']);
  assert.deepEqual(shown('[<1]hh:mm;dd/mm/yyyy', 0.5, 46093), ['12:00', '12/03/2026']);
  assert.deepEqual(shown('[>=100]"cao";General', 2.5, -2.5), ['2,5', '-2,5']);
  assert.deepEqual(shown('[Red]hh:mm;@', 0.5), ['12:00']);
});

const taskOf = (id: string) => {
  const owner = ALL_MOS_PROJECTS.find((item) => item.tasks.some((task) => task.id === id))!;
  return { owner, task: owner.tasks.find((task) => task.id === id)! };
};

test('Word and PowerPoint task text names what is in the file and only asks for what is graded', () => {
  const incident = taskOf('w3-t1');
  const heading = 'Phần 2: Quy trình ứng phó sự cố';
  assert.ok(JSON.stringify(incident.owner.createStarter()).includes(heading));
  assert.ok(solutionForTask(incident.task, incident.owner, 'vi').steps[0].includes(heading));
  assert.doesNotMatch(taskOf('w6a-t4').task.title, /màu/);
  assert.doesNotMatch(taskOf('w6a-t4').task.titleEn!, /recolor/i);
  assert.doesNotMatch(taskOf('we2-t4').task.title, /2 cấp/);

  for (const project of ALL_MOS_PROJECTS.filter((item) => item.track === 'powerpoint')) {
    for (const task of project.tasks) {
      const lead = /ghi chú thuyết trình chứa cụm “([^”]+)”/.exec(task.instruction)?.[1];
      if (!lead) continue;
      const [note] = task.copyTokens!;
      assert.ok(note.startsWith(lead) && !/^[\p{L}\p{N}]/u.test(note.slice(lead.length)), `${task.id}: “${lead}” cuts a word`);
      assert.ok(task.instructionEn!.includes(`“${lead}”`), task.id);
    }
  }
});

test('a page number task says when the numbers themselves are not shown', () => {
  for (const [id, setting] of [['w7a-t4', { pageNumberFormat: 'roman' }], ['we2-t3', { pageNumberStart: 3 }]] as const) {
    const { owner } = taskOf(id);
    const content = owner.createStarter() as DocContent;
    content.page = { ...content.page, ...setting, pageNumbers: false, header: '', footer: '' };
    const hidden = gradeSingleTask(owner, id, content);
    assert.equal(hidden.passed, false);
    assert.match(hidden.detail, /chưa hiện/i, id);
    content.page.pageNumbers = true;
    assert.equal(gradeSingleTask(owner, id, content).passed, true, id);
  }
});

test('three effects on one object do not count as three animated objects', () => {
  const { owner } = taskOf('px5-t3');
  const effect = (id: string) => ({ id, type: 'fade-in', trigger: 'on-click', duration: 0.5, delay: 0 }) as never;
  const stacked = owner.createStarter() as SlideContent;
  stacked.presentation.slides[0].elements[0].animations = [effect('a'), effect('b'), effect('c')];
  assert.equal(gradeSingleTask(owner, 'px5-t3', stacked).passed, false);
  const spread = owner.createStarter() as SlideContent;
  spread.presentation.slides.slice(0, 3).forEach((slide, index) => { slide.elements[0].animations = [effect(`s${index}`)]; });
  assert.equal(gradeSingleTask(owner, 'px5-t3', spread).passed, true);
});

test('imported questions split on bare task headings and keep numbered steps inside their task', () => {
  const instructions = (text: string) => parseMosQuestionsText(text).tasks.map((task) => task.instruction);
  assert.deepEqual(instructions('Task 1\nInsert a table.\nTask 2\nBold the title.'), ['Insert a table.', 'Bold the title.']);
  assert.deepEqual(
    instructions('Task 1: Edit the header.\n1. Open the header.\n2. Type “A”.\nTask 2: Save the table.'),
    ['Edit the header. 1. Open the header. 2. Type “A”.', 'Save the table.'],
  );
  assert.deepEqual(instructions('Task 1: First job.\n2. Second job.\n3. Third job.'), ['First job.', 'Second job.', 'Third job.']);
  assert.deepEqual(instructions('1. First job.\n2. Second job.'), ['First job.', 'Second job.']);
});

test('an exam whose language is switched midway keeps its name in the language shown', () => {
  const config = buildPresetSession('certiport-exam', { track: 'word', version: '365', level: 'associate', examNumber: 2, lang: 'vi' });
  const english = sessionInLanguage(config, 'en');
  assert.equal(english.lang, 'en');
  assert.doesNotMatch(english.label, /Đề|dự án|phút/);
  assert.equal(sessionLabel(english, english.lang, 'vi'), sessionLabel({ ...config, label: '' }, 'en', 'vi'));
  assert.deepEqual(sessionInLanguage(config, 'vi'), config);
});
