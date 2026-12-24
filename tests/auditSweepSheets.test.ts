import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { columnDateOrder, inferDelimitedCell, inferDelimitedRows, readDelimitedTable } from '../src/lib/delimitedTable';
import { delimitedToXlsx } from '../src/lib/delimitedToXlsx';
import { runSheetSql } from '../src/lib/vietnamUtils';
import { formatSerialDateTime } from '../src/lib/xlsxConvert';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { emptyWorkbook } from '../src/lib/workbookBasics';
import { evaluateFormulaSteps, parseCsv, pivotChartRaw } from '../src/editors/sheet/excelParity';
import { buildSubtotalGrid, filterRecords, formatNumberPreview, numberFormatForValues } from '../src/editors/sheet/sheetPro';
import { adjustNumberFormatDecimals, clampFormulaRef, extractFormulaRefs, findSheetByName, importedRows, parsePastedText, solveGoalSeek, valuesToTsv } from '../src/editors/sheet/sheetUiHelpers';
import { analyzeSheetData, buildPivotSheetData, collapseSpaces, extractChartDataset, extractTableRecords, parseA1Range, summaryRowFlags, textToNumber, wholeOrDecimalFormat } from '../src/editors/sheet/sheetUtils';

const DAY = 46093;
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const shown = (rows: ReturnType<typeof importedRows>) => rows.slice(1).map((row) => row.map((cell) => (typeof cell === 'object' && cell ? (cell as { v: unknown }).v : cell)));

test('a quote inside a CSV field does not swallow the following rows', () => {
  assert.deepEqual(parseCsv('Tên,SL\nỐng 5" thép,2\nVan,3'), [['Tên', 'SL'], ['Ống 5" thép', '2'], ['Van', '3']]);
});

test('imported CSV columns are typed the way opening the file types them', () => {
  const { rows } = readDelimitedTable(bytes('Mã,Giá,Tỷ lệ,Ngày,Giờ\n0012,1.234,12%,12/03/2026,08:30\n0013,2.5,5%,13/03/2026,09:00'), 'csv');
  const grid = importedRows(rows);
  assert.deepEqual(shown(grid), [['0012', 1.234, 0.12, DAY, 8.5 / 24], ['0013', 2.5, 0.05, DAY + 1, 9 / 24]]);
  assert.equal((grid[1][3] as { s: { n: { pattern: string } } }).s.n.pattern, 'dd/mm/yyyy');
});

test('an ambiguous dotted number stays text unless its column shows what the dot means, opened or imported', () => {
  assert.deepEqual(inferDelimitedCell('1.234'), { kind: 'text', value: '1.234' });
  assert.deepEqual(shown(importedRows([['Cỡ'], ['1.234']])), [['1.234']]);
  assert.deepEqual(shown(importedRows([['Giá'], ['1.234']])), [[1234]]);
  assert.deepEqual(shown(importedRows([['Giá'], ['1.234'], ['2.5']])), [[1.234], [2.5]]);
  assert.deepEqual(shown(importedRows([['Giá'], ['1.200'], ['3.400']])), [[1200], [3400]]);
});

test('names that only start with a summary word stay in the data', () => {
  const rows = [['Tổng công ty A', 100], ['Công ty B', 250], ['Tổng kho Đức Giang', 40], ['Total Gas', 5]];
  assert.deepEqual(summaryRowFlags(rows), [false, false, false, false]);
  assert.equal(extractTableRecords([['Khách', 'Tiền'], ...rows]).rows.length, 4);
  assert.deepEqual(extractChartDataset([['Khách', 'Tiền'], ...rows], 'A1:B5').labels, rows.map(([name]) => name));
  assert.deepEqual(summaryRowFlags([[1, 'A', 5], [2, 'B', 6], [3, 'Tổng công ty', 7]]), [false, false, false]);
});

test('real summary rows are still left out', () => {
  assert.deepEqual(summaryRowFlags([['HN', 1], ['Tổng HN', 1], ['SG', 2], ['SG', 3], ['Tổng khu vực Nam', 5], ['Tổng cộng (Grand Total):', 6]]), [false, true, false, false, true, true]);
  assert.deepEqual(summaryRowFlags([['A', 1], ['TỔNG SỐ', 9], ['Total', 1], ['Bình quân tháng', 1]]), [false, true, true, true]);
});

const seek = (f: (x: number) => number, x: number, target: number) => solveGoalSeek(async (value) => f(value), x, target);

test('goal seek reaches small targets precisely', async () => {
  const rate = await seek((x) => x * 2, 1, 0.005);
  assert.equal(rate.status, 'solved');
  assert.ok(Math.abs(rate.x - 0.0025) < 1e-9);
  const flat = await seek((x) => x / 1e6, 1, 0.00005);
  assert.equal(flat.status, 'solved');
  assert.ok(Math.abs(flat.x - 50) < 1e-2);
  assert.equal((await seek((x) => x * x, 3, 2)).status, 'solved');
});

test('goal seek reports impossible and invalid targets', async () => {
  assert.equal((await seek((x) => x * x + 1, 3, 0)).status, 'failed');
  assert.equal((await seek(() => Number.NaN, 3, 0)).status, 'invalid');
  assert.equal((await seek((x) => x, 3, 3)).status, 'already');
});

test('converting text to numbers leaves codes alone', () => {
  assert.deepEqual(['0912345678', '-012', '1234567890123456', 'abc'].map(textToNumber), [null, null, null, null]);
  assert.deepEqual(['1.234,5', '0,5', '-0.25', '12%'].map(textToNumber), [1234.5, 0.5, -0.25, 0.12]);
  assert.deepEqual(analyzeSheetData('S', [['0912345678', '12']], [[null, null]]).numericTextCells.map((cell) => cell.value), ['12']);
});

test('long decimals import as numbers and long integers stay text', () => {
  assert.deepEqual(inferDelimitedCell('0.3333333333333333'), { kind: 'number', value: 0.3333333333333333 });
  assert.equal(inferDelimitedCell('12.345678901234567').kind, 'number');
  assert.equal(inferDelimitedCell('1234567890123456').kind, 'text');
  assert.equal(inferDelimitedCell('1,234,567,890,123,456').kind, 'text');
});

test('one date order is used for a whole column', () => {
  const read = (values: string[]) => inferDelimitedRows(values.map((value) => [value]), 1).map(([cell]) => (cell.kind === 'date' ? cell.value.toISOString().slice(0, 10) : cell.value));
  assert.deepEqual(read(['03/04/2026', '03/25/2026']), ['2026-03-04', '2026-03-25']);
  assert.deepEqual(read(['03/04/2026', '25/03/2026']), ['2026-04-03', '2026-03-25']);
  assert.deepEqual(read(['03/04/2026']), ['2026-04-03']);
  assert.deepEqual(read(['03/04/2026', '05/05/2026', '25/03/2026', '03/25/2026']), ['03/04/2026', '2026-05-05', '2026-03-25', '2026-03-25']);
  assert.equal(columnDateOrder(['abc']), undefined);
});

test('filters compare date cells with typed dates', () => {
  const rows = [[DAY - 1], [DAY + 0.5], [DAY + 1]];
  const filter = (operator: 'eq' | 'gt' | 'lte', value: string) => filterRecords(rows, [{ column: 0, operator, value }], 'and').flat();
  assert.deepEqual(filter('eq', '12/03/2026'), [DAY + 0.5]);
  assert.deepEqual(filter('gt', '2026-03-12'), [DAY + 1]);
  assert.deepEqual(filter('lte', '12/03/2026'), [DAY - 1, DAY + 0.5]);
});

test('SQL compares date cells with typed dates and reads doubled quotes', () => {
  const headers = ['Ngày', 'Tên'];
  const rows = [[DAY, "O'Brien"], [DAY + 1, 'An']];
  const names = (where: string) => runSheetSql(headers, rows, `SELECT Tên FROM data WHERE ${where}`).rows.flat();
  assert.deepEqual(names("Ngày = '12/03/2026'"), ["O'Brien"]);
  assert.deepEqual(names("Ngày > '12/03/2026'"), ['An']);
  assert.deepEqual(names("Tên = 'O''Brien'"), ["O'Brien"]);
});

test('pivot values keep their precision and date groups read as dates', () => {
  const { sheet } = buildPivotSheetData('P', ['Ngày', 'Tỷ lệ'], [[DAY, 0.001], [DAY, 0.0002]], { rowField: 0, colField: -1, valueField: 1, aggFn: 'SUM', formats: ['dd/mm/yyyy'] });
  assert.equal(sheet.cellData[4][0].v, '12/03/2026');
  assert.equal(sheet.cellData[4][1].v, 0.0012);
});

test('subtotals keep each group together and label date groups as dates', () => {
  assert.equal(buildSubtotalGrid(['K', 'V'], [['01', 1], ['1', 2], ['01', 3]], 0, 'SUM', [1]).groupCount, 2);
  assert.equal(buildSubtotalGrid(['K', 'V'], [[DAY, 1]], 0, 'SUM', [1], true, ['dd/mm/yyyy']).grid[2][0], 'Tổng 12/03/2026');
});

test('pivot chart reads percents and Vietnamese numbers', () => {
  assert.equal(pivotChartRaw([['K', 'V'], ['a', '50%'], ['a', '1.234,5']], 0, [1], 'sum').split('\n')[1], 'a\t1235');
});

test('text that looks like an XLSX escape survives a round trip', async () => {
  const workbook = emptyWorkbook('t');
  const sheet = workbook.sheets[workbook.sheetOrder[0]];
  sheet.cellData = { 0: { 0: { v: 'ma_x0041_b', t: 1 } } };
  const read = await readSpreadsheet(await writeWorkbookXlsx(workbook), 't.xlsx');
  assert.equal(read.sheets[read.sheetOrder[0]].cellData[0][0].v, 'ma_x0041_b');
  const { blob } = await delimitedToXlsx(readDelimitedTable(bytes('a_x0041_,b\nc_x0042_,1'), 'csv'), 't');
  const strings = await (await JSZip.loadAsync(await blob.arrayBuffer())).file('xl/sharedStrings.xml')!.async('string');
  assert.ok(strings.includes('a_x005F_x0041_') && strings.includes('c_x005F_x0042_'));
});

test('negative elapsed time is shown with a sign', () => {
  assert.equal(formatSerialDateTime(-1.5 / 24, '[h]:mm'), '-1:30');
});

test('formula references keep apostrophes and whole columns', () => {
  assert.deepEqual(extractFormulaRefs("='O''Brien'!A1+SUM(B:C)+SUM(2:3)"), [
    { sheet: "O'Brien", row: 0, column: 0, endRow: 0, endColumn: 0 },
    { sheet: null, row: 0, column: 1, endRow: 1048575, endColumn: 2 },
    { sheet: null, row: 1, column: 0, endRow: 2, endColumn: 16383 },
  ]);
  assert.deepEqual(clampFormulaRef({ sheet: null, row: 0, column: 1, endRow: 1048575, endColumn: 2 }, 100, 20), { sheet: null, row: 0, column: 1, endRow: 99, endColumn: 2 });
  assert.equal(clampFormulaRef({ sheet: null, row: 200, column: 1, endRow: 200, endColumn: 1 }, 100, 20), null);
  const steps = evaluateFormulaSteps("='O''Brien'!A1+SUM(B:B)", (ref) => (ref === "'O''Brien'!A1" ? 4 : [[1], [2]]), 7);
  assert.equal(steps.at(-2)?.expression, '=4+SUM({1;2})');
});

test('copied cells with line breaks, tabs and quotes paste back into the same cells', () => {
  const grid = [['a\nb', 'x\ty'], ['"q" z', '5" ống']];
  assert.equal(valuesToTsv([['5" ống', 1]]), '5" ống\t1');
  assert.deepEqual(parsePastedText(valuesToTsv(grid)).map((row) => row.map((cell) => (cell as { v: string }).v)), grid);
  assert.equal(parsePastedText('"chưa đóng\tb\nc\td').length, 2);
});

test('cleaning spaces keeps line breaks', () => {
  assert.equal(collapseSpaces('  Dòng 1\n\nDòng   2 \u00a0x '), 'Dòng 1\n\nDòng 2 x');
  assert.deepEqual(analyzeSheetData('S', [['a\n\nb', 'a  b']], [[null, null]]).trailingSpaceCells.map((cell) => cell.value), ['a  b']);
});

test('decimal buttons change every section, scientific and optional digits', () => {
  assert.equal(adjustNumberFormatDecimals('#,##0;(#,##0)', 1), '#,##0.0;(#,##0.0)');
  assert.equal(adjustNumberFormatDecimals('0.00E+00', 1), '0.000E+00');
  assert.equal(adjustNumberFormatDecimals('0E+00', 1), '0.0E+00');
  assert.equal(adjustNumberFormatDecimals('#,##0.##', 1), '#,##0.##0');
  assert.equal(adjustNumberFormatDecimals('# ?/?', 1), '# ?/?');
  assert.equal(adjustNumberFormatDecimals('0.00;-0.00;"-"', -1), '0.0;-0.0;"-"');
});

test('small numbers are not turned into percentages', () => {
  assert.equal(numberFormatForValues([0.5, 0.25]), '#,##0.00');
  assert.equal(numberFormatForValues([0.001]), null);
  assert.equal(numberFormatForValues([1, 0]), '#,##0');
});

test('sheet names with apostrophes are read from an address', () => {
  assert.equal(parseA1Range("'O''Brien'!A1")?.sheetName, "O'Brien");
  assert.equal(parseA1Range("'''Kho'''!$A$1:B2")?.sheetName, "'Kho'");
});

test('number preview handles month names, elapsed hours, scaling and literal sections', () => {
  assert.equal(formatNumberPreview(DAY, 'dd-mmm-yyyy'), '12-Mar-2026');
  assert.equal(formatNumberPreview(1.5, '[h]:mm'), '36:00');
  assert.equal(formatNumberPreview(1234567, '#,##0,'), '1.235');
  assert.equal(formatNumberPreview(1234567, '0.0,,"M"'), '1,2M');
  assert.equal(formatNumberPreview(0, '#,##0;-#,##0;"-"'), '-');
  assert.equal(formatNumberPreview(0, '0;-0;'), '');
});

test('Vietnamese amounts become numbers when their grouping is unambiguous', () => {
  assert.deepEqual(inferDelimitedCell('1.234.567'), { kind: 'number', value: 1234567, format: '#,##0' });
  assert.deepEqual(inferDelimitedCell('1.250.000,50'), { kind: 'number', value: 1250000.5, format: '#,##0.00' });
  assert.deepEqual(inferDelimitedCell('-1.250,5'), { kind: 'number', value: -1250.5, format: '#,##0.0' });
  assert.deepEqual(shown(importedRows([['Giá'], ['250.000'], ['500.000']])), [[250000], [500000]]);
  assert.deepEqual(shown(importedRows([['Giá'], ['250.000'], ['1.500.000']])), [[250000], [1500000]]);
  assert.deepEqual(shown(importedRows([['A'], ['1,5'], ['1.234.567']])), [[1.5], [1234567]]);
  assert.deepEqual(shown(importedRows([['Mã'], ['0012'], ['0.123.456'], ['1234567890123456'], ['+8490']])), [['0012'], ['0.123.456'], ['1234567890123456'], ['+8490']]);
  assert.deepEqual(shown(importedRows([['Ngày'], ['03/04/2026'], ['13/04/2026'], ['04/13/2026']]))[0], ['03/04/2026']);
});

test('money and quantity totals are recognised by name', () => {
  const flags = (rows: unknown[][]) => summaryRowFlags(rows).map(Number).join('');
  assert.equal(flags([['A', 10], ['Tổng tiền hàng', 10]]), '01');
  assert.equal(flags([['A', 10.4], ['B', 20.4], ['Tổng tiền', 31]]), '001');
  assert.equal(flags([['A', 1000000], ['B', 3000000], ['Tổng tiền thanh toán (gồm VAT 8%)', 4320000]]), '001');
  assert.equal(flags([['A', 1], ['Tổng số lượng', 9], ['Tổng doanh thu', 9], ['Tổng chi', 9], ['Total Amount', 9], ['Tong tien', 9]]), '011111');
  assert.equal(flags([['A', 1], ['Tổng đài', 9], ['Tổng kho', 9], ['Tổng chi nhánh Huế', 9], ['Tổng thư ký', 9], ['Total Gas', 9]]), '000000');
  assert.equal(extractTableRecords([['Hàng', 'Tiền'], ['A', 10.4], ['B', 20.4], ['Tổng tiền', 31]]).rows.length, 2);
});

test('goal seek accepts the closest reachable value', async () => {
  const rounding = await solveGoalSeek(async (x) => Math.round(x * 1100) / 1000, 1, 12.3456);
  assert.equal(rounding.status, 'solved');
  assert.ok(Math.abs(rounding.y - 12.3456) <= 0.001);
  const cubic = await solveGoalSeek(async (x) => (x - 5) ** 3, 10, 0);
  assert.equal(cubic.status, 'solved');
  assert.ok(Math.abs(cubic.y) <= 0.001);
  assert.equal((await solveGoalSeek(async (x) => x * x + 1, 3, 0)).status, 'failed');
  assert.equal((await solveGoalSeek(async () => 0.0004, 1, 0.00005)).status, 'failed');
});

test('sheet names in references ignore case', () => {
  const sheets = ['Data', 'Tổng Hợp'].map((name) => ({ getSheetName: () => name }));
  assert.equal(findSheetByName(sheets, 'tổng hợp'), sheets[1]);
  assert.doesNotMatch(readFileSync(new URL('../src/editors/sheet/useSheetParity.tsx', import.meta.url), 'utf8'), /getSheetByName\(/);
});

test('a number format never hides decimals', () => {
  assert.equal(numberFormatForValues([1.234, 5]), null);
  assert.equal(numberFormatForValues([1234.5678]), null);
  assert.equal(numberFormatForValues([0.1 + 0.2, 12.34]), '#,##0.00');
  assert.equal(wholeOrDecimalFormat([300, 'x', null]), '#,##0');
  assert.equal(wholeOrDecimalFormat([300, 1.5]), '#,##0.00');
  assert.doesNotMatch(readFileSync(new URL('../src/editors/sheet/SheetEditor.tsx', import.meta.url), 'utf8'), /#,##0\.##'/);
});

test('a two column pivot shows whole numbers and its full title', () => {
  const build = (values: number[]) => buildPivotSheetData('P', ['Nhóm hàng', 'Doanh số'], values.map((value) => ['A', value]), { rowField: 0, colField: -1, valueField: 1, aggFn: 'SUM' });
  const pattern = (values: number[]) => Object.values(build(values).styles).flatMap((style) => (style.n ? [style.n.pattern] : []));
  assert.deepEqual([...new Set(pattern([100, 200]))], ['#,##0']);
  assert.deepEqual([...new Set(pattern([100, 0.5]))], ['#,##0.00']);
  const { sheet } = build([100]);
  const title = String(sheet.cellData[0][0].v);
  for (const row of [0, 1]) {
    const merge = sheet.mergeData.find((range) => range.startRow === row)!;
    const width = Array.from({ length: merge.endColumn + 1 }, (_, column) => sheet.columnData[column]?.w ?? sheet.defaultColumnWidth ?? 0).reduce((sum, value) => sum + value, 0);
    assert.ok(width >= title.length * 12, `${width} < ${title.length * 12}`);
    assert.ok(merge.endColumn < sheet.columnCount);
  }
});

test('an IP address with three-digit groups stays text while money becomes a number', async () => {
  const { inferDelimitedCell } = await import('../src/lib/delimitedTable');
  const { importedCell } = await import('../src/editors/sheet/sheetUiHelpers');
  assert.deepEqual(inferDelimitedCell('192.168.100.200'), { kind: 'text', value: '192.168.100.200' });
  assert.equal((importedCell('192.168.100.200') as { v: unknown }).v, '192.168.100.200');
  assert.equal(inferDelimitedCell('192.168.100.000').value, 192168100000);
  assert.equal(inferDelimitedCell('1.234.567').value, 1234567);
});

const flagText = (rows: unknown[][]) => summaryRowFlags(rows).map(Number).join('');
const NESTED_REGIONS = [
  ['MB', 'HN', 10], ['MB', 'HN', 12], ['Tổng nhóm HN', '', 22], ['MB', 'ND', 20], ['MB', 'ND', 1], ['Tổng nhóm ND', '', 21], ['Tổng miền Bắc', '', 43],
  ['MN', 'CT', 5], ['MN', 'CT', 7], ['Tổng nhóm CT', '', 12], ['MN', 'LA', 3], ['MN', 'LA', 4], ['Tổng nhóm LA', '', 7], ['Tổng miền Nam', '', 19], ['Tổng cộng', '', 62],
];

test('subtotals of single rows and of nested groups stay out of pivots and charts', () => {
  const single = [['A', 'Móng', 10], ['Tổng khu vực A', '', 10], ['B', 'Móng', 5], ['B', 'Cột', 7], ['Tổng khu vực B', '', 12], ['Tổng cộng', '', 22]];
  assert.equal(flagText(single), '010011');
  assert.equal(flagText(NESTED_REGIONS), '001001100100111');
  for (const [table, expected] of [[single, 22], [NESTED_REGIONS, 62]] as const) {
    const { headers, rows } = extractTableRecords([['Khu', 'Hạng mục', 'Tiền'], ...table]);
    const cells = Object.values(buildPivotSheetData('P', headers, rows, { rowField: 0, colField: -1, valueField: 2, aggFn: 'SUM' }).sheet.cellData);
    assert.equal(cells[cells.length - 1][1].v, expected);
    assert.equal(extractChartDataset([['Khu', 'Hạng mục', 'Tiền'], ...table], 'A1:C16').series[0].values.reduce((sum, value) => sum + value, 0), expected);
  }
  assert.equal(flagText([['MB', 'HN', 10], ['Tổng nhóm HN', '', 10], ['Tổng miền Bắc', '', 10], ['MN', 'CT', 5], ['Tổng nhóm CT', '', 5], ['MN', 'LA', 3], ['Tổng nhóm LA', '', 3], ['Tổng miền Nam', '', 8]]), '01101011');
  assert.equal(flagText([['Cần Thơ', 5], ['Tổng miền Nam', 5], ['Hà Nội', 10], ['Nam Định', 20], ['Tổng miền Bắc', 30]]), '01001');
});

test('subtotals are found above the group, across blank rows and in other columns', () => {
  assert.equal(flagText([['Tổng khu vực A', 10], ['A', 10], ['Tổng khu vực B', 12], ['B', 5], ['B', 7]]), '10100');
  assert.equal(flagText([...NESTED_REGIONS].reverse()), '111001001100100');
  assert.equal(flagText([['Tổng miền Bắc', '', 43], ...NESTED_REGIONS.slice(0, 6)]), '1001001');
  assert.equal(flagText([['A', 10], ['A', 5], ['Tổng khu vực A', 15], [], ['B', 5], [null, null], ['B', 7], ['Tổng khu vực B', 12]]), '00100001');
  assert.equal(flagText([[1, 'A', 'x', 10], ['', '', 'Tổng khu vực A', 10], [2, 'B', 'y', 7], ['', '', 'Tổng khu vực B', 7]]), '0101');
  assert.equal(flagText([['A', 2, 100, 200], ['A', 1, 50, 50], ['Tổng khu vực A', 3, '', 250], ['B', 1, 70, 70], ['Tổng khu vực B', 1, 70, 70]]), '00101');
  assert.equal(flagText([['HN', 'Miền Bắc', 10], ['CT', 'Miền Nam', 5], ['HP', 'Miền Bắc', 5], ['Tổng Miền Bắc', 'Miền Bắc', 15], ['Tổng Miền Nam', 'Miền Nam', 5]]), '00011');
  assert.equal(flagText([[46096, 5], ['Tổng 15/03/2026', 5], [46097, 6], ['Tổng 16/03/2026', 6]]), '0101');
});

test('subtotals may be rounded, negative or zero and labelled in English', () => {
  assert.equal(flagText([['A', 10.4], ['A', 20.4], ['Tổng khu vực A', 31], ['B', 1.4], ['Tổng khu vực B', 1]]), '00101');
  assert.equal(flagText([['A', -10], ['A', 4], ['Tổng khu vực A', -6], ['B', 5], ['B', -5], ['Tổng khu vực B', 0], ['C', 0], ['Tổng khu vực C', 0]]), '00100101');
  assert.equal(flagText([['North', 10], ['Total for North', 10], ['South', 5], ['South', 7], ['Total region South', 12], ['Grand Total', 22]]), '010011');
});

test('company names inside a grouped table stay in the data', () => {
  assert.equal(flagText([['A', 'Tổng công ty B', 10], ['Tổng khu vực A', '', 10], ['B', 'Tổng công ty B', 5], ['B', 'C', 7], ['Tổng khu vực B', '', 12]]), '01001');
  assert.equal(flagText([['Tổng công ty A', 10], ['Tổng công ty A', 5], ['Tổng Tổng công ty A', 15], ['Tổng công ty B', 15], ['Tổng Tổng công ty B', 15]]), '00101');
  assert.equal(flagText([['Công ty X', 5], ['Tổng công ty A', 5], ['Total Energies', 5]]), '000');
  assert.equal(flagText([['X', 1, 100], ['Y', 1, 900], ['Tổng công ty A', 2, 50]]), '000');
});

test('a company name is not a subtotal just because its value equals a sum', () => {
  assert.equal(flagText([['Công ty X', 5], ['Công ty Y', 7], ['Tổng công ty A', 12]]), '000');
  assert.equal(flagText([['X', 5], ['Y', 7], ['Tổng kho Đức Giang', 12], ['Tổng cục Thuế', 24], ['Tổng đài 1080', 48]]), '00000');
  assert.equal(flagText([['X', 5], ['Y', 7], ['Total Energies', 12], ['Cộng đồng Z', 24]]), '0000');
  assert.equal(flagText([['Công ty A', 5], ['Tổng công ty A', 5], ['Gas', 3], ['Total Gas', 3], ['Dầu nhớt', 4], ['Dầu nhớt Total', 4]]), '000000');
  assert.equal(flagText([['Công ty A', 'x', 10], ['Công ty A', 'y', 5], ['Tổng công ty A', 'z', 15]]), '000');
  assert.equal(flagText([['Dầu nhớt', 4], ['Dầu nhớt Total', 4], ['Gas', 3], ['Tổng cộng', 11]]), '0001');
  assert.equal(flagText([['Công ty A', 'x', 10], ['Công ty A', 'y', 5], ['Tổng công ty A', '', 15], ['Công ty B', 'x', 4], ['Tổng công ty B', '', 4], ['Tổng cộng', '', 19]]), '001011');
});

test('labels that end with the total word are recognised', () => {
  assert.equal(flagText([['North', 10], ['North', 5], ['North Total', 15], ['South', 7], ['South Total', 7], ['Grand Total', 22]]), '001011');
  assert.equal(flagText([['Grand Total', 22], ['North Total', 15], ['North', 10], ['North', 5], ['South Total', 7], ['South', 7]]), '110010');
  assert.equal(flagText([['HN', 10], ['HN', 5], ['HN Tổng', 15], ['SG', 7], ['SG Tổng', 7], ['Tổng cuối', 22]]), '001011');
  assert.equal(flagText([['HN', 10], ['HN Tổng cộng', 10], ['SG', 7], ['SG Cộng', 7], ['Cộng', 17]]), '01011');
  assert.equal(flagText([['Dầu Total', 6], ['X', 1], ['Dầu', 2], ['Y', 9], ['Dầu', 4]]), '00000');
});

test('a sum formula over neighbouring rows proves a subtotal', () => {
  const table = [['Đơn vị', 'Tiền'], ['Công ty X', 5], ['Công ty Y', 7], ['Tổng công ty A', 12], ['Tổng công ty B', 12]];
  const names = (formula: string) => extractTableRecords(table, { cells: [[], [], [], [null, formula], []], startRow: 3, startColumn: 1 }).rows.map(([name]) => name);
  for (const formula of ['=SUM(C5:C6)', '=SUBTOTAL(9,$C$5:$C$6)', '=C5+C6', '=SUM(C5,C6)']) assert.deepEqual(names(formula), ['Công ty X', 'Công ty Y', 'Tổng công ty B'], formula);
  for (const formula of ['=SUM(D7:F7)', '=SUM(Detail!C5:C6)', '=C5*2', '=C5', '=SUM(C5:C6)*1.1', '=SUM(C50:C60)', '12']) assert.equal(names(formula).length, 4, formula);
});

test('thousands of names that start with a total word are checked in linear time', () => {
  const time = (count: number) => {
    const rows = Array.from({ length: count }, (_, index) => [`Tổng công ty ${index}`, (index % 977) + 3, index * 1.7]);
    const started = performance.now();
    assert.ok(!summaryRowFlags(rows).includes(true));
    return performance.now() - started;
  };
  time(5000);
  assert.ok(Math.min(time(20000), time(20000), time(20000)) < 1500);
});
