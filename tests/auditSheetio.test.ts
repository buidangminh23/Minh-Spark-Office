import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { inferDelimitedCell, readDelimitedTable } from '../src/lib/delimitedTable';
import { delimitedToXlsx } from '../src/lib/delimitedToXlsx';
import { decodeXmlEntities } from '../src/lib/miniXml';
import { readDataValidations, readDefinedNames } from '../src/lib/xlsxExtras';
import { applyTint, odsFormulaToExcel, readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { emptySheet, exportSheetToCsv, exportSheetToJson, formatCellDisplay } from '../src/lib/xlsxConvert';
import type { WorkbookData } from '../src/lib/sheetTypes';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

const book = (sheets: Array<{ name: string; cells?: Record<number, Record<number, unknown>>; merges?: unknown[] }>) => {
  const data = { id: 'wb', name: 'b', appVersion: '0', locale: 'viVN', styles: {}, sheetOrder: [], sheets: {} } as unknown as WorkbookData;
  for (const item of sheets) {
    const sheet = emptySheet(item.name, 20, 20);
    Object.assign(sheet.cellData, item.cells ?? {});
    sheet.mergeData.push(...((item.merges ?? []) as never[]));
    data.sheetOrder.push(sheet.id);
    data.sheets[sheet.id] = sheet;
  }
  return data;
};

test('delimited dates before 1900 or with two-digit years stay text', () => {
  assert.equal(inferDelimitedCell('0001-01-01', ',').kind, 'text');
  assert.equal(inferDelimitedCell('1850-05-05', ',').kind, 'text');
  assert.equal(inferDelimitedCell('2024-05-05', ',').kind, 'date');
});

test('delimited numbers that overflow stay text and never write Infinity', async () => {
  assert.equal(inferDelimitedCell('1e400', ',').kind, 'text');
  const out = await delimitedToXlsx(readDelimitedTable(bytes('a\n1e400\n'), 'csv'), 'x');
  const zip = await JSZip.loadAsync(await out.blob.arrayBuffer());
  assert.ok(!(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).includes('Infinity'));
});

test('tab files read decimal commas as numbers but keep 1,234 shaped groups out', () => {
  assert.deepEqual(inferDelimitedCell('7,5', '\t'), { kind: 'number', value: 7.5, format: '0.0' });
  assert.equal(inferDelimitedCell('24001,000', '\t').kind, 'number');
  assert.equal(inferDelimitedCell('1,500', '\t').kind, 'number');
  assert.equal((inferDelimitedCell('1,500', '\t') as { value: number }).value, 1500);
});

test('table headers stay unique even when a generated suffix already exists', async () => {
  const out = await delimitedToXlsx(readDelimitedTable(bytes('A,A,A (2)\n1,2,3\n'), 'csv'), 'x');
  const zip = await JSZip.loadAsync(await out.blob.arrayBuffer());
  const names = [...(await zip.file('xl/tables/table1.xml')!.async('string')).matchAll(/<tableColumn [^>]*name="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length);
});

test('an empty delimited file converts to a one column table instead of throwing', async () => {
  const out = await delimitedToXlsx(readDelimitedTable(bytes('\n'), 'csv'), 'x');
  assert.ok(out.blob.size > 0);
});

test('out of range numeric character references do not throw', () => {
  assert.equal(decodeXmlEntities('&#x110000;'), '&#x110000;');
  assert.equal(decodeXmlEntities('&#65;'), 'A');
});

test('data validation flags written as true and numeric newline entities are honoured', () => {
  const [rule] = readDataValidations('<dataValidations><dataValidation type="list" allowBlank="true" showErrorMessage="true" showInputMessage="true" error="a&#10;b" sqref="A1"><formula1>"x,y"</formula1></dataValidation></dataValidations>', 5, 5, 'v');
  assert.equal(rule.allowBlank, true);
  assert.equal(rule.showErrorMessage, true);
  assert.equal(rule.showInputMessage, true);
  assert.equal(rule.error, 'a\nb');
  const [name] = Object.values(readDefinedNames('<definedNames><definedName name="N" hidden="true">Sheet1!$A$1</definedName></definedNames>', []));
  assert.equal(name.hidden, true);
});

test('tint follows the Office luminance rule', () => {
  const close = (actual: string, expected: string) => [0, 2, 4].every((i) => Math.abs(parseInt(actual.slice(i, i + 2), 16) - parseInt(expected.slice(i, i + 2), 16)) <= 1);
  assert.ok(close(applyTint('ED7D31', -0.249977111117893), 'C55A11'));
  assert.ok(close(applyTint('4472C4', -0.249977111117893), '2F5597'));
  assert.ok(close(applyTint('4472C4', 0.7999816888943144), 'DAE3F3'));
});

test('theme colours come from the workbook theme and not a fixed palette', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('S');
  sheet.getCell('A1').value = 'x';
  sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 4 } as never };
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const theme = (await zip.file('xl/theme/theme1.xml')!.async('string')).replace(/(<a:accent1>)[\s\S]*?(<\/a:accent1>)/, '$1<a:srgbClr val="123456"/>$2');
  zip.file('xl/theme/theme1.xml', theme);
  const imported = await readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'a.xlsx');
  assert.equal(Object.values(imported.styles).find((style) => style.bg)?.bg?.rgb, '#123456');
});

test('merged range keeps the border of every covered cell on export', async () => {
  const side = (s: number) => ({ t: { s }, b: { s }, l: { s }, r: { s } });
  const data = book([{ name: 'S', cells: { 0: { 0: { v: 'm', t: 1, s: { bd: side(1) } }, 1: { s: { bd: side(13) } } }, 1: { 0: { s: { bd: side(4) } }, 1: { s: { bd: side(7) } } } }, merges: [{ startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 }] }]);
  const zip = await JSZip.loadAsync(await writeWorkbookXlsx(data));
  const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  const styleIds = ['A1', 'B1', 'A2', 'B2'].map((ref) => new RegExp(`<c r="${ref}" s="(\\d+)"`).exec(sheetXml)?.[1]);
  assert.equal(new Set(styleIds).size, 4);
});

test('sheet names that Excel rejects are made valid instead of failing the whole save', async () => {
  const data = book([{ name: 'A/B' }, { name: 'History' }, { name: 'a' }, { name: 'A' }, { name: `${'x'.repeat(31)}1` }, { name: `${'x'.repeat(31)}2` }]);
  const zip = await JSZip.loadAsync(await writeWorkbookXlsx(data));
  const names = [...(await zip.file('xl/workbook.xml')!.async('string')).matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(names.length, 6);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 6);
  assert.ok(names.every((n) => n.length <= 31 && !/[\\/?*[\]:]/.test(n)));
});

test('formula results keep their error, boolean and finite types', async () => {
  const data = book([{ name: 'S', cells: { 0: { 0: { f: '=1/0', v: '#DIV/0!' }, 1: { f: '=1=1', v: 1, t: 3 }, 2: { v: Infinity, t: 2 } } } }]);
  const xml = await (await JSZip.loadAsync(await writeWorkbookXlsx(data))).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(xml, /<c r="A1" t="e"><f>1\/0<\/f><v>#DIV\/0!<\/v>/);
  assert.match(xml, /<c r="B1" t="b"><f>/);
  assert.ok(!xml.includes('Infinity'));
});

test('ods error cells no longer block opening and cross sheet references become Excel syntax', async () => {
  assert.equal(odsFormulaToExcel('[Dữ_liệu.D7]+SUM([Data.A1:.B2])'), "'Dữ_liệu'!D7+SUM('Data'!A1:B2)");
  assert.equal(odsFormulaToExcel('$TONG*$A$1+$B2'), 'TONG*$A$1+$B2');
});

test('csv export keeps cell text exactly and general format keeps decimals', async () => {
  const data = book([{ name: 'S', cells: { 0: { 0: { v: '=HYPERLINK("x")', t: 1 }, 1: { v: '-5', t: 1 }, 2: { v: -5, t: 2 }, 3: { v: '- Mục một', t: 1 }, 4: { v: '@nhóm', t: 1 } } } }]);
  const text = await exportSheetToCsv(Object.values(data.sheets)[0], data).text();
  assert.equal(text.replace('\uFEFF', ''), `"=HYPERLINK(""x"")",-5,-5,- Mục một,@nhóm`);
  const general = { v: 3.14159, t: 2, s: { n: { pattern: 'General' } } };
  assert.equal(formatCellDisplay(undefined, general as never), '3,14159');
});

test('json export keeps columns whose headers repeat', async () => {
  const data = book([{ name: 'S', cells: { 0: { 0: { v: 'Ghi chú', t: 1 }, 1: { v: 'Ghi chú', t: 1 } }, 1: { 0: { v: 'a', t: 1 }, 1: { v: 'b', t: 1 } } } }]);
  const rows = JSON.parse(await exportSheetToJson(Object.values(data.sheets)[0], data).text());
  assert.deepEqual(rows, [{ 'Ghi chú': 'a', 'Ghi chú (2)': 'b' }]);
});
