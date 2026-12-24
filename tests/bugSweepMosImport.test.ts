import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { extractCopyTokens, importMosExamPacks, MosImportError } from '../src/lib/mos/examPackImport.ts';
import { gradeExamAttempt } from '../src/lib/mos/grader.ts';
import { addImportedPacks, keepImportedProjects, readImportedPacks, readImportedProjects, removeImportedPack } from '../src/lib/mos/importedDraft.ts';
import { buildImportedProject, importedSourcesFor } from '../src/lib/mos/importedProjects.ts';
import { renameTablesInFormula } from '../src/lib/sheetTables.ts';
import { writeWorkbookXlsx } from '../src/lib/xlsxCodec.ts';
import type { DocContent, SheetContent, SlideContent } from '../src/lib/storage.ts';

const defaults = { version: '365', level: 'associate', lang: 'en' } as const;

function packFile(path: string, body: BlobPart) {
  const file = new File([body], path.split('/').pop()!);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

function workbook(text: string) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[text]]), 'Sheet1');
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

const questions = '1. Type "Contoso" in cell A1.\n2. Rename the sheet to "Sales".\n';

test('every starter file in one folder becomes a project', async () => {
  const [pack] = await importMosExamPacks([
    packFile('Pack/P1.xlsx', workbook('one')),
    packFile('Pack/P2.xlsx', workbook('two')),
    packFile('Pack/P3.xlsx', workbook('three')),
    packFile('Pack/questions.txt', questions),
  ], defaults);
  assert.deepEqual(pack.projects.map((project) => project.fileName), ['P1.xlsx', 'P2.xlsx', 'P3.xlsx']);
});

test('folder names do not decide the wrong version and damaged files are listed', async () => {
  const [pack] = await importMosExamPacks([
    packFile('MOS_Excel_2016/Exam 1/Project 1/a.xlsx', workbook('a')),
    packFile('MOS_Excel_2016/Exam 1/Project 2/b.docx', 'not a zip'),
    packFile('MOS_Excel_2016/Exam 1/Project 3/c.xls', 'old'),
  ], defaults);
  assert.equal(pack.version, '2016');
  assert.equal(pack.groups[0].label, 'Exam 1');
  assert.equal(pack.projects.length, 1);
  assert.ok(pack.warnings.some((warning) => warning.includes('b.docx')));
  assert.ok(pack.warnings.some((warning) => warning.includes('c.xls')));
});

test('a pack without usable files explains why', async () => {
  await assert.rejects(importMosExamPacks([packFile('Pack/readme.pdf', 'x')], defaults), MosImportError);
});

test('apostrophes do not create copy buttons', () => {
  assert.deepEqual(extractCopyTokens('Change the company\'s name to "Contoso" and update the author\'s title.'), ['Contoso']);
});

function imported(instruction: string) {
  const starter = { kind: 'doc', json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Annual report' }] }] }, page: {} } as unknown as DocContent;
  return buildImportedProject({
    id: 'imported-word-test-1', track: 'word', level: 'associate', order: 1, examLabel: 'Exam 1', projectLabel: 'Project 1',
    fileName: 'a.docx', scenario: '', items: [{ title: 'Task 1', instruction, copyTokens: extractCopyTokens(instruction) }], starter,
  });
}

const withText = (text: string) => ({
  kind: 'doc', json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Annual report' }] }, { type: 'paragraph', content: [{ type: 'text', text }] }] }, page: {},
}) as unknown as DocContent;

test('imported tasks that cannot be graded ask for a manual check and stay out of the score', () => {
  const project = imported('Make the title bold and center it.');
  const grade = project.tasks[0].check(withText('something else') as never);
  assert.deepEqual([grade.passed, grade.manual], [false, true]);
  const attempt = gradeExamAttempt({
    config: { track: 'word', version: '365', level: 'associate', format: 'custom', mode: 'exam', lang: 'en', projectIds: [project.id], timeLimitSec: null, allowHints: false, allowLiveCheck: false, passingScore: 700, label: 'x' },
    contentsByProjectId: { [project.id]: withText('something else') },
    durationSec: 1,
    customProjects: [project],
  });
  assert.deepEqual([attempt.passed, attempt.totalTasks, attempt.manualTasks], [false, 0, 1]);
});

test('imported typing tasks pass only when the text is there', () => {
  const project = imported('Type "Contoso Ltd"');
  assert.equal(project.tasks[0].check(project.createStarter() as never).passed, false);
  assert.equal(project.tasks[0].check(withText('Contoso Ltd') as never).passed, true);
  const styled = imported('Type "Contoso Ltd" below the title and apply Heading 1');
  assert.deepEqual([styled.tasks[0].check(withText('Contoso Ltd') as never).passed, styled.tasks[0].check(withText('Contoso Ltd') as never).manual], [false, true]);
});

test('imported packs and the projects of a paused exam survive a reload', async () => {
  const [pack] = await importMosExamPacks([packFile('Pack/Exam 1/Project 1/a.xlsx', workbook('a')), packFile('Pack/Exam 1/Project 1/questions.txt', questions)], defaults);
  assert.equal(await addImportedPacks('u', [pack]), true);
  const [restored] = await readImportedPacks('u');
  assert.equal(restored.projects[0].id, pack.projects[0].id);
  assert.equal(restored.groups[0].projects.length, 1);
  assert.equal(typeof restored.projects[0].tasks[0].check, 'function');
  assert.equal(await keepImportedProjects('u', importedSourcesFor([pack.projects[0].id], pack.projects), 'session'), true);
  assert.equal(await removeImportedPack('u', pack.id), true);
  assert.deepEqual(await readImportedPacks('u'), []);
  assert.deepEqual((await readImportedProjects('u', ['session'])).map((project) => project.id), [pack.projects[0].id]);
});

const projectQuestions = async (files: File[]) => {
  const [pack] = await importMosExamPacks(files, defaults);
  return { pairs: pack.projects.map((project) => [project.fileName, project.tasks[0].instruction]), warnings: pack.warnings };
};
const work = (name: string) => `1. Do the work for ${name}.`;

test('question files go to the project with the same number whatever the listing order', async () => {
  for (const [starter, question] of [['Project #.xlsx', 'Project # instructions.txt'], ['P#.xlsx', 'P#_questions.txt'], ['Data #.xlsx', 'Questions #.txt']]) {
    const { pairs, warnings } = await projectQuestions([
      ...[1, 2, 10].map((number) => packFile(`Pack/${starter.replace('#', String(number))}`, workbook('x'))),
      ...[10, 2, 1].map((number) => packFile(`Pack/${question.replace('#', String(number))}`, work(`number ${number}`))),
    ]);
    assert.deepEqual(pairs.map(([, instruction]) => instruction), [1, 2, 10].map((number) => `Do the work for number ${number}.`), starter);
    assert.deepEqual(warnings, []);
  }
});

test('a project never receives the questions of another project', async () => {
  const named = await projectQuestions([packFile('Pack/Budget.xlsx', workbook('b')), packFile('Pack/Sales.xlsx', workbook('s')), packFile('Pack/Budget Q.txt', work('Budget'))]);
  assert.equal(named.pairs[0][1], 'Do the work for Budget.');
  assert.doesNotMatch(named.pairs[1][1], /Budget/);
  assert.ok(named.warnings.some((warning) => warning.includes('Sales.xlsx')));
  const numbered = await projectQuestions([packFile('Pack/Project 1.xlsx', workbook('b')), packFile('Pack/Project 10 questions.txt', work('ten'))]);
  assert.doesNotMatch(numbered.pairs[0][1], /ten/);
  assert.ok(numbered.warnings.length > 0);
  const nested = await projectQuestions([packFile('Pack/Budget.xlsx', workbook('b')), packFile('Pack/Budget 2.xlsx', workbook('s')), packFile('Pack/Budget 2 questions.txt', work('two')), packFile('Pack/Budget questions.txt', work('one'))]);
  assert.deepEqual(Object.fromEntries(nested.pairs), { 'Budget.xlsx': 'Do the work for one.', 'Budget 2.xlsx': 'Do the work for two.' });
});

test('one shared question file is used with a warning for each project', async () => {
  const { pairs, warnings } = await projectQuestions([packFile('Pack/P1.xlsx', workbook('a')), packFile('Pack/P2.xlsx', workbook('b')), packFile('Pack/questions.txt', work('all'))]);
  assert.deepEqual(pairs.map(([, instruction]) => instruction), ['Do the work for all.', 'Do the work for all.']);
  assert.equal(warnings.length, 2);
});

type SheetEdit = (content: SheetContent) => void;

function gradeSheet(instruction: string, edit: SheetEdit) {
  const starter = {
    kind: 'sheet', printSettings: { orientation: 'portrait' },
    workbook: { sheetOrder: ['s'], styles: {}, tables: [{ name: 'Table1', source: 'Table1', sheetId: 's', range: 'A1:C9' }], sheets: { s: { id: 's', name: 'Data', cellData: { 0: { 0: { v: 'Name' } } } } } },
  } as unknown as SheetContent;
  const project = buildImportedProject({
    id: 'imported-excel-test-1', track: 'excel', level: 'associate', order: 1, examLabel: 'Exam 1', projectLabel: 'Project 1',
    fileName: 'a.xlsx', scenario: '', items: [{ title: 'Task 1', instruction, copyTokens: extractCopyTokens(instruction) }], starter,
  });
  const content = project.createStarter() as SheetContent;
  edit(content);
  const grade = project.tasks[0].check(content as never);
  return grade.manual ? 'manual' : grade.passed;
}

const put = (row: number, column: number, value: string | number): SheetEdit => ({ workbook }) => {
  workbook.sheets.s.cellData[row] = { ...workbook.sheets.s.cellData[row], [column]: { v: value } };
};
const untouched: SheetEdit = () => undefined;

test('imported cell entries are compared by value in the cell the task names', () => {
  for (const [typed, stored] of [['10%', 0.1], ['1,500', 1500], ['12/31/2026', 46387], ['$2,000.50', 2000.5], ['Total', 'Total']] as const) {
    const instruction = `Enter "${typed}" in cell B2.`;
    assert.equal(gradeSheet(instruction, put(1, 1, stored)), true, typed);
    assert.equal(gradeSheet(instruction, put(2, 1, stored)), false, typed);
    assert.equal(gradeSheet(instruction, untouched), false, typed);
  }
  const both = 'Type "A" in cell B1 and "Grade" in cell C1.';
  assert.deepEqual(extractCopyTokens(both), ['Grade']);
  assert.equal(gradeSheet(both, (content) => { put(0, 1, 'A')(content); put(0, 2, 'Grade')(content); }), true);
  assert.equal(gradeSheet(both, put(0, 2, 'Grade')), false);
});

test('header and footer text of an imported workbook is graded in the named section', () => {
  const band = (zone: 'header' | 'footer', values: Partial<Record<'left' | 'center' | 'right', string>>): SheetEdit => ({ printSettings }) => {
    Object.assign(printSettings!, { [zone]: { left: '', center: '', right: '', ...values } });
  };
  for (const instruction of ['Enter "Confidential" in the center header.', 'Insert “Confidential” in the center section of the header of the “Data” worksheet.', 'Nhập “Confidential” vào phần giữa của đầu trang.']) {
    assert.equal(gradeSheet(instruction, band('header', { center: 'Confidential' })), true, instruction);
    assert.equal(gradeSheet(instruction, band('header', { left: 'Confidential' })), false, instruction);
    assert.equal(gradeSheet(instruction, band('footer', { center: 'Confidential' })), false, instruction);
    assert.equal(gradeSheet(instruction, untouched), false, instruction);
  }
  assert.equal(gradeSheet('Add the page number to the right footer.', band('footer', { right: 'P. &[Page]' })), true);
  assert.equal(gradeSheet('Add the page number to the right footer.', band('footer', { right: 'P.' })), false);
});

test('a renamed table is graded by its name, range and sheet', () => {
  const name = (value: string): SheetEdit => (content) => { content.excel = { tables: [{ name: value, source: 'Table1', sheetId: 's', range: 'A1:C9' }] }; };
  for (const instruction of ['Rename the table to "Orders".', 'Rename the table "Table1" to "Orders".', 'On the "Data" worksheet, name the table "Orders".', 'Change the name of the table in range A1:C9 to "Orders".', 'Đổi tên bảng “Table1” thành “Orders”.', 'Rename the table Table1 to "Orders".', 'Rename Table1 to Orders.', 'Rename the Table1 table as Orders.', 'Đổi tên bảng Table1 thành Orders.']) {
    assert.equal(gradeSheet(instruction, name('Orders')), true, instruction);
    assert.equal(gradeSheet(instruction, name('OrdersOld')), false, instruction);
    assert.equal(gradeSheet(instruction, untouched), false, instruction);
  }
  assert.equal(gradeSheet('Rename the table in cells F1:G4 to "Orders".', name('Orders')), false);
});

test('instructions with work that is not checked stay manual', () => {
  for (const instruction of ['Enter the value 5 in the "Number of rows" box.', 'Add a header row and format the table as "Blue".', 'Add the footer "Draft" and bold it.', 'Rename the table to "Orders" and sort it by date.', 'Rename the table Table1 to match the sheet.', 'Rename Table1 to Orders and sort it by date.']) assert.equal(gradeSheet(instruction, untouched), 'manual', instruction);
});

test('header and footer text of an imported document is graded per page kind', () => {
  const graded = (instruction: string, page: object) => imported(instruction).tasks[0].check({ ...withText('x'), page: { header: '', footer: '', ...page } } as never).passed;
  assert.equal(graded('Add the footer "Draft copy".', { footer: 'Draft copy' }), true);
  assert.equal(graded('Add the footer "Draft copy".', { header: 'Draft copy' }), false);
  assert.equal(graded('Type "Report" in the center of the header.', { header: '\tReport\t' }), true);
  assert.equal(graded('Type "Report" in the center of the header.', { header: 'Report' }), false);
  assert.equal(graded('Enter "Cover" in the first page header.', { differentFirstPage: true, headerFirst: 'Cover' }), true);
  assert.equal(graded('Enter "Cover" in the first page header.', { headerFirst: 'Cover' }), false);
});

test('slide footers of an imported deck are graded on the slides the task names', () => {
  const deck = (settings?: object, last?: object) => ({ kind: 'slide', presentation: { themeId: 'office', slides: [{ id: 'a', layout: 'title', elements: [] }, { id: 'b', layout: 'title-content', elements: [], ...(last && { headerFooter: last }) }], headerFooter: settings } }) as unknown as SlideContent;
  const graded = (instruction: string, content: SlideContent) => buildImportedProject({
    id: 'imported-ppt-test-1', track: 'powerpoint', level: 'associate', order: 1, examLabel: 'Exam 1', projectLabel: 'Project 1',
    fileName: 'a.pptx', scenario: '', items: [{ title: 'Task 1', instruction, copyTokens: extractCopyTokens(instruction) }], starter: deck(),
  }).tasks[0].check(content as never).passed;
  const shown = { showFooter: true, footerText: 'Contoso 2026', showSlideNumber: true };
  assert.equal(graded('Add the footer "Contoso 2026" and slide numbers to all slides.', deck(shown)), true);
  assert.equal(graded('Add the footer "Contoso 2026" and slide numbers to all slides.', deck(undefined, shown)), false);
  assert.equal(graded('Add the footer "Contoso 2026" to all slides except the title slide.', deck({ ...shown, hideOnTitle: true })), true);
  assert.equal(graded('Add the footer "Contoso 2026" to all slides except the title slide.', deck(shown)), false);
});

test('header text and table names survive importing, renaming and exporting a workbook', async () => {
  const zip = await JSZip.loadAsync(workbook('Region'));
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(sheetPath)!.async('string');
  zip.file(sheetPath, xml.replace('</worksheet>', '<headerFooter><oddHeader>&amp;L&amp;"Arial,Bold"&amp;12Left&amp;CAcme &amp;&amp; Co</oddHeader></headerFooter><tableParts count="1"><tablePart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></tableParts></worksheet>'));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>');
  zip.file('xl/tables/table1.xml', '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" displayName="Table1" ref="A1:A2" totalsRowShown="0"><tableColumns count="1"><tableColumn id="1" name="Region"/></tableColumns></table>');
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>', '<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/></Types>'));
  const [pack] = await importMosExamPacks([packFile('Pack/Book.xlsx', await zip.generateAsync({ type: 'arraybuffer' })), packFile('Pack/questions.txt', '1. Rename the table to "Orders".')], defaults);
  const content = pack.projects[0].createStarter() as SheetContent;
  assert.deepEqual(content.printSettings!.header, { left: 'Left', center: 'Acme & Co', right: '' });
  assert.deepEqual(content.workbook.tables!.map(({ name, range }) => [name, range]), [['Table1', 'A1:A2']]);
  assert.equal(pack.projects[0].tasks[0].check(content as never).passed, false);
  const tables = content.workbook.tables!.map((table) => ({ ...table, name: 'Orders' }));
  assert.equal(pack.projects[0].tasks[0].check({ ...content, excel: { tables } } as never).passed, true);
  const exported = await JSZip.loadAsync(await writeWorkbookXlsx({ ...content.workbook, tables }));
  assert.match(await exported.file('xl/tables/table1.xml')!.async('string'), /name="Orders" displayName="Orders"/);
});

test('renaming a table updates formulas but not text or similar names', () => {
  const renames = new Map([['table1', 'Orders'], ['orders', 'Table1']]);
  assert.equal(renameTablesInFormula('SUM(Table1[Sales])+ROWS(table1)+Orders[a]&"Table1"&Table10[x]+Table1!A1', renames), 'SUM(Orders[Sales])+ROWS(Orders)+Table1[a]&"Table1"&Table10[x]+Table1!A1');
});

test('renaming an imported sheet is checked on the sheet name', () => {
  assert.equal(gradeSheet('Rename the sheet to "Sales".', ({ workbook }) => { workbook.sheets.s.name = 'Sales'; }), true);
  assert.equal(gradeSheet('Rename the sheet to "Sales".', put(4, 4, 'Sales')), false);
});

test('typed text must match whole words', () => {
  const project = imported('Type "Total"');
  assert.equal(project.tasks[0].check(withText('Totally wrong') as never).passed, false);
  assert.equal(project.tasks[0].check(withText('Total: 5') as never).passed, true);
});
