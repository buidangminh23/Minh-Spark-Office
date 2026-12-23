import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { readDataExchangeWorkbook, writeDataExchangeWorkbook } from '../src/lib/dataExchangeConversion';
import { upgradeLegacySpreadsheet } from '../src/lib/legacySpreadsheet';
import type { WorkbookData } from '../src/lib/sheetTypes';
import { resolveCellStyle } from '../src/lib/xlsxShared';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { delimitedToXlsx } from '../src/lib/delimitedToXlsx';
import { detachSheet, withSpilledValues } from '../src/lib/detachSheet';
import { emptySheet, exportSheetToCsv, exportSheetToStyledHtml, formatCellDisplay } from '../src/lib/xlsxConvert';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const toBuffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const encode = (text: string) => toBuffer(new TextEncoder().encode(text));
const firstSheet = (data: WorkbookData) => data.sheets[data.sheetOrder[0]];
const styleOf = (data: WorkbookData, row: number, column: number) => resolveCellStyle(data, firstSheet(data).cellData[row]?.[column]?.s);
const partOf = async (bytes: ArrayBuffer | Uint8Array, path: string) => (await JSZip.loadAsync(bytes)).file(path)!.async('string');
const only = (book: XLSX.WorkBook) => book.Sheets[book.SheetNames[0]];

const book = (cells: WorkbookData['sheets'][string]['cellData'], extra: Partial<WorkbookData> = {}): WorkbookData => ({
  id: 'b', name: 'B', sheetOrder: ['s'], styles: {}, sheets: { s: { ...emptySheet('Số liệu'), id: 's', cellData: cells } }, ...extra,
} as WorkbookData);

const DEFAULTS = { orientation: 'landscape', paperSize: 'A4', margins: 'normal', fitToPage: true, showGridlines: true, printArea: '' } as never;

test('system number formats show the Vietnamese pattern and keep their id through a save', async () => {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet('S');
  const zip = await JSZip.loadAsync(await (async () => {
    sheet.addRow([46358.5, 46358.5, 46358.5, 1234.5]);
    ['yyyy', 'yyyy-mm', 'yyyy-mm-dd', '0.000'].forEach((format, index) => { sheet.getCell(1, index + 1).numFmt = format; });
    return source.xlsx.writeBuffer();
  })());
  const styles = await zip.file('xl/styles.xml')!.async('string');
  const ids = [...styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]+)"/g)].map(([, id, code]) => [code, id]);
  const swap = Object.fromEntries(ids.map(([code, id]) => [id, { yyyy: '14', 'yyyy-mm': '22', 'yyyy-mm-dd': '30', '0.000': '7' }[code]!]));
  zip.file('xl/styles.xml', styles.replace(/<numFmts[\s\S]*?<\/numFmts>/, '').replace(/numFmtId="(\d+)"/g, (tag, id) => swap[id] ? `numFmtId="${swap[id]}"` : tag));
  const data = await readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'a.xlsx');
  assert.deepEqual([0, 1, 2].map((column) => styleOf(data, 0, column)?.n?.pattern), ['dd/mm/yyyy', 'dd/mm/yyyy h:mm', 'dd/mm/yyyy']);
  const written = await partOf(await writeWorkbookXlsx(data), 'xl/styles.xml');
  for (const id of [14, 22, 30, 7]) assert.match(written, new RegExp(`<xf [^>]*numFmtId="${id}"`));
  assert.doesNotMatch(written, /office23/);
  const cell = firstSheet(data).cellData[0]![0]!;
  data.styles.own = { ...resolveCellStyle(data, cell.s), n: { pattern: 'yyyy' } };
  cell.s = 'own';
  assert.match(await partOf(await writeWorkbookXlsx(data), 'xl/styles.xml'), /formatCode="yyyy"/);
});

test('whole columns and rows in ods formulas do not become fixed ranges', async () => {
  const source = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[1, 2, 0]]);
  sheet.C1 = { t: 'n', v: 1, f: 'SUM(A1:A1048576)+SUM(A2:XFD2)' };
  XLSX.utils.book_append_sheet(source, sheet, 'S');
  const data = await readSpreadsheet(XLSX.write(source, { type: 'array', bookType: 'ods' }) as ArrayBuffer, 'a.ods');
  assert.equal(firstSheet(data).cellData[0]![2]!.f, '=SUM(A:A)+SUM(2:2)');
});

test('a legacy workbook takes values from its own file and the look from the engine', async () => {
  const { mergeLegacyWorkbook } = await import('../src/lib/legacySpreadsheet');
  const original = book({ 0: { 0: { v: 5, t: 2, f: '=TRUE()' }, 1: { v: 'a', t: 1 }, 2: {} } }, { name: 'gốc.xls', resources: [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: '{"n":{"id":"n","name":"GIA","formulaOrRefString":"A1"}}' }] } as never);
  const upgraded = book({ 0: { 0: { v: 9, t: 2, f: '=TRUE()()', s: { bg: { rgb: '#FF0000' } } }, 1: { v: 'khác', t: 1 }, 2: { s: { n: { pattern: '#,##0' } } } } }, { name: 'gốc.xlsx' });
  const merged = mergeLegacyWorkbook('gốc.xls', original, upgraded);
  assert.equal(merged.name, 'gốc.xls');
  assert.deepEqual([firstSheet(merged).cellData[0]![0]!.v, firstSheet(merged).cellData[0]![0]!.f, firstSheet(merged).cellData[0]![1]!.v], [5, '=TRUE()', 'a']);
  assert.equal(resolveCellStyle(merged, firstSheet(merged).cellData[0]![0]!.s)?.bg?.rgb, '#FF0000');
  assert.equal(resolveCellStyle(merged, firstSheet(merged).cellData[0]![2]!.s)?.n?.pattern, '#,##0');
  assert.match(JSON.stringify(merged.resources), /GIA/);
});

test('an ods name stays global when the engine splits it into wrong sheet-level copies', async () => {
  const { mergeLegacyWorkbook } = await import('../src/lib/legacySpreadsheet');
  const names = (entries: object) => [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify(entries) }] as never;
  const merged = mergeLegacyWorkbook('a.ods',
    book({}, { resources: names({ a: { id: 'a', name: 'GIA', formulaOrRefString: 'Số_liệu!$A$2:$A$9' } }) }),
    book({}, { resources: names({ x: { id: 'x', name: 'THUE', formulaOrRefString: '=1/10' }, y: { id: 'y', name: 'GIA', formulaOrRefString: 'Khác!$A$2:$A$9', localSheetId: 's' } }) }));
  const list = Object.values(JSON.parse((merged.resources as { data: string }[])[0].data)) as { name: string; formulaOrRefString: string; localSheetId?: string }[];
  assert.deepEqual(list.map((entry) => [entry.name, entry.formulaOrRefString, entry.localSheetId]), [['GIA', 'Số_liệu!$A$2:$A$9', undefined], ['THUE', '=1/10', undefined]]);
});

test('a General formula keeps the General format instead of taking the one of the cell it reads', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('A');
  sheet.getCell('A1').value = 0.08;
  sheet.getCell('A1').numFmt = '0%';
  sheet.getCell('B1').value = { formula: 'A1', result: 0.08 };
  const buffer = await book.xlsx.writeBuffer() as ArrayBuffer;
  const legacy = XLSX.write(XLSX.read(buffer, { cellNF: true, cellFormula: true }), { type: 'array', bookType: 'ods' }) as ArrayBuffer;
  for (const [content, name] of [[buffer, 'a.xlsx'], [legacy, 'a.ods']] as const) {
    const data = await readSpreadsheet(content, name);
    const cell = data.sheets[data.sheetOrder[0]].cellData[0][1]!;
    const style = (typeof cell.s === 'string' ? data.styles[cell.s] : cell.s) as { n?: { pattern: string } } | undefined;
    assert.equal(style?.n?.pattern, 'General', name);
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.load(await writeWorkbookXlsx(data));
    assert.ok([undefined, 'General'].includes(saved.worksheets[0].getCell('B1').numFmt), name);
  }
});

test('an ods named range stays absolute', async () => {
  const source = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([[1], [2]]), 'Số_liệu');
  const zip = await JSZip.loadAsync(XLSX.write(source, { type: 'array', bookType: 'ods' }) as ArrayBuffer);
  const content = await zip.file('content.xml')!.async('string');
  zip.file('content.xml', content.replace('</office:spreadsheet>', '<table:named-expressions><table:named-range table:name="GIA" table:cell-range-address="Số_liệu.$A$2:Số_liệu.$A$9" table:base-cell-address="Số_liệu.$A$1"/></table:named-expressions></office:spreadsheet>'));
  const data = await readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'a.ods');
  assert.match(JSON.stringify(data.resources), /Số_liệu!\$A\$2:\$A\$9/);
});

test('any engine failure falls back to the built-in reader without an error', async () => {
  const { readLegacySpreadsheet } = await import('../src/lib/legacySpreadsheet');
  const source = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([['x', 1]]), 'Một');
  const bytes = new Uint8Array(XLSX.write(source, { type: 'array', bookType: 'biff8' }) as ArrayBuffer);
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const failure of [new Error('popup blocked'), new DOMException('closed', 'AbortError')]) {
      const data = await readLegacySpreadsheet('a.xls', bytes, readSpreadsheet, {}, (async () => { throw failure; }) as never);
      assert.equal(firstSheet(data).cellData[0]![0]!.v, 'x');
    }
    const broken = await readLegacySpreadsheet('a.xls', bytes, readSpreadsheet, {}, (async () => ({ files: [{ name: 'a.xlsx', blob: new Blob(['hỏng']) }], warnings: [] })) as never);
    assert.equal(firstSheet(broken).cellData[0]![1]!.v, 1);
  } finally { console.warn = warn; }
});

test('a damaged encrypted file gets one clear message', async () => {
  const { encryptedFileError } = await import('../src/lib/importConversion');
  assert.match(encryptedFileError(new RangeError('Offset is outside the bounds')).message, /bị hỏng/);
  assert.match(encryptedFileError(new Error('UNSUPPORTED_CIPHER')).message, /chưa được hỗ trợ/);
});

test('print settings and app outline groups reach the exported file', async () => {
  const settings = { ...(DEFAULTS as object), orientation: 'portrait', paperSize: 'A3', printTitleRows: 2, printArea: 'A1:B5', pageBreaks: { s: [6] }, header: { left: 'A & B', center: '&[Sheet]', right: '' }, footer: { left: '', center: '&[Page] / &[Pages]', right: '' } } as never;
  const bytes = await writeWorkbookXlsx(book({ 0: { 0: { v: 1, t: 2 } }, 9: { 1: { v: 2, t: 2 } } }, {
    pageSetup: { settings, defaults: DEFAULTS, activeSheetId: 's' },
    outlines: { s: { rows: [{ start: 1, end: 5, collapsed: false }, { start: 2, end: 3, collapsed: false }], cols: [{ start: 1, end: 1, collapsed: false }] } },
  }));
  const sheet = await partOf(bytes, 'xl/worksheets/sheet1.xml');
  assert.match(sheet, /<pageSetup [^>]*orientation="portrait"/);
  assert.match(sheet, /<pageSetup [^>]*paperSize="8"/);
  assert.match(sheet, /<oddHeader>&amp;LA &amp;&amp; B&amp;C&amp;A<\/oddHeader>/);
  assert.match(sheet, /<oddFooter>&amp;C&amp;P \/ &amp;N<\/oddFooter>/);
  assert.match(sheet, /<rowBreaks /);
  assert.match(sheet, /<row r="3"[^>]*outlineLevel="2"/);
  assert.match(sheet, /<col [^>]*outlineLevel="1"/);
  const workbook = await partOf(bytes, 'xl/workbook.xml');
  assert.match(workbook, /_xlnm\.Print_Area"[^>]*>[^<]*!\$A\$1:\$B\$5</);
  assert.match(workbook, /_xlnm\.Print_Titles"[^>]*>[^<]*!\$1:\$2</);
});

test('an imported page setup survives when the app settings were never changed', async () => {
  const source = new ExcelJS.Workbook();
  source.addWorksheet('S', { pageSetup: { orientation: 'portrait', paperSize: 8 } }).getCell('A1').value = 1;
  const data = await readSpreadsheet(await source.xlsx.writeBuffer() as ArrayBuffer, 'a.xlsx');
  const sheet = await partOf(await writeWorkbookXlsx({ ...data, pageSetup: { settings: DEFAULTS, defaults: DEFAULTS, activeSheetId: data.sheetOrder[0] } }), 'xl/worksheets/sheet1.xml');
  assert.match(sheet, /<pageSetup [^>]*orientation="portrait"/);
});

test('a very hidden worksheet stays very hidden', async () => {
  const source = new ExcelJS.Workbook();
  source.addWorksheet('S');
  source.addWorksheet('Mật', { state: 'veryHidden' });
  const data = await readSpreadsheet(await source.xlsx.writeBuffer() as ArrayBuffer, 'a.xlsx');
  assert.match(await partOf(await writeWorkbookXlsx(data), 'xl/workbook.xml'), /<sheet [^>]*state="veryHidden"/);
});

test('exported value filters keep the displayed decimal comma that Excel matches', async () => {
  const filter = { s: { ref: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 }, filterColumns: [{ colId: 0, filters: { filters: ['1,5'] } }], cachedFilteredOut: [2] } };
  const bytes = await writeWorkbookXlsx(book({ 0: { 0: { v: 'x', t: 1 } }, 1: { 0: { v: 1.5, t: 2 } }, 2: { 0: { v: 2.5, t: 2 } } }, { resources: [{ name: 'SHEET_FILTER_PLUGIN', data: JSON.stringify(filter) }] } as never));
  assert.match(await partOf(bytes, 'xl/worksheets/sheet1.xml'), /<filters><filter val="1,5"\/><\/filters>/);
});

test('splitting a workbook with a global name keeps its sheets', async () => {
  const { splitExcelFile } = await import('../src/lib/excelFileParts');
  const source = new ExcelJS.Workbook();
  source.addWorksheet('A').getCell('A1').value = 1;
  source.addWorksheet('B').getCell('A1').value = 2;
  const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
  const workbook = await zip.file('xl/workbook.xml')!.async('string');
  zip.file('xl/workbook.xml', workbook.replace(/<definedNames>[\s\S]*?<\/definedNames>|<calcPr[^>]*\/>/g, '').replace('</sheets>', '</sheets><definedNames><definedName name="GIA">A!$A$1</definedName></definedNames><calcPr calcId="191029"/>'));
  zip.file('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Excel</Application><HeadingPairs><vt:vector size="4" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>2</vt:i4></vt:variant><vt:variant><vt:lpstr>Named Ranges</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="3" baseType="lpstr"><vt:lpstr>A</vt:lpstr><vt:lpstr>B</vt:lpstr><vt:lpstr>GIA</vt:lpstr></vt:vector></TitlesOfParts></Properties>');
  const [part] = await splitExcelFile(new File([await zip.generateAsync({ type: 'arraybuffer' })], 'a.xlsx'), [[0, 1]]);
  const written = await partOf(part as never, 'xl/workbook.xml');
  assert.match(written, /<definedName name="GIA">/);
  assert.ok(written.indexOf('<definedNames') < written.indexOf('<calcPr'));
});

test('SYLK saved by a Vietnamese Excel keeps decimals, dates and formulas', async () => {
  const text = ['ID;PWXL;N;E', 'P;PGeneral', 'P;P#.##0,00', 'P;Pdd/mm/yyyy', 'P;P#,##000', 'C;Y1;X1;K"a;;b"', 'C;X2;K1234,5', 'F;P2;FG0G;Y2;X1', 'C;K46358,5', 'F;P2;FG0G;Y3', 'C;K46359', 'F;P3;FG0G;X2', 'C;K2,5;ESUM(C[-1])+IF(R1C2>1,5;;R[-1]C[-1];;"x;;1,5")', 'E', ''].join('\r\n');
  const sheet = only(await readDataExchangeWorkbook(encode(text), 'slk', XLSX));
  assert.deepEqual([sheet.A1.v, sheet.B1.v, sheet.A2.v, sheet.B3.v], ['a;b', 1234.5, 46358.5, 2.5]);
  assert.deepEqual([sheet.A2.w, sheet.A3.w], ['02/12/2026', '03/12/2026']);
  assert.equal(sheet.B3.f, 'SUM(A:A)+IF($B$1>1.5,A2,"x;1,5")');
});

test('SYLK with dot decimals is untouched', async () => {
  const sheet = only(await readDataExchangeWorkbook(encode('ID;PWXL;N;E\nP;PGeneral\nP;P#,##0.00\nF;P1;FG0G;Y1;X1\nC;K1234.5;EMAX(1,5)\nE\n'), 'slk', XLSX));
  assert.deepEqual([sheet.A1.v, sheet.A1.f, sheet.A1.w], [1234.5, 'MAX(1,5)', '1,234.50']);
});

const dif = (rows: string[][]) => `TABLE\r\n0,1\r\n"EXCEL"\r\nVECTORS\r\n0,${rows.length}\r\n""\r\nTUPLES\r\n0,${rows[0].length}\r\n""\r\nDATA\r\n0,0\r\n""\r\n${rows.map((row) => `-1,0\r\nBOT\r\n${row.map((cell) => `${cell}\r\n`).join('')}`).join('')}-1,0\r\nEOD\r\n`;

test('DIF reads decimal commas, day-first dates, times and error cells', async () => {
  const value = (text: string) => `0,${text}\r\nV`;
  const sheet = only(await readDataExchangeWorkbook(encode(dif([[value('1234,5'), value('02/12/2026 12:00'), value('18:00:00')], ['0,0\r\nNA', '0,1\r\nTRUE', '1,0\r\n"He said ""hi"""']])), 'dif', XLSX));
  assert.deepEqual([sheet.A1.v, sheet.B1.v, sheet.C1.v], [1234.5, 46358.5, 0.75]);
  assert.deepEqual([sheet.A2.t, sheet.A2.v, sheet.B2.v, sheet.C2.v], ['e', 42, true, 'He said "hi"']);
  const english = only(await readDataExchangeWorkbook(encode(dif([[value('1.5'), value('1,234')]])), 'dif', XLSX));
  assert.deepEqual([english.A1.v, english.B1.v], [1.5, 1234]);
});

const dated = (date1904 = false) => {
  const source = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[46358.5, 0.256]]);
  sheet.A1.z = 'dd/mm/yyyy hh:mm';
  sheet.A1.w = '02/12/2026 12:00';
  sheet.B1.z = '0%';
  sheet.B1.w = '26%';
  if (date1904) sheet.A1.v = 44896.5;
  XLSX.utils.book_append_sheet(source, sheet, 'S');
  source.Workbook = { WBProps: { date1904 } } as never;
  return source;
};

test('DIF and Numbers exports keep the exact date and the full number', async () => {
  for (const date1904 of [false, true]) {
    const saved = await writeDataExchangeWorkbook(dated(date1904), 'dif', 'a', {}, XLSX);
    assert.match(await saved.files[0].blob.text(), /0,2026-12-02 12:00:00\r\nV/);
    assert.match(await saved.files[0].blob.text(), /0,0\.256\r\nV/);
    assert.equal(only(await readDataExchangeWorkbook(await saved.files[0].blob.arrayBuffer(), 'dif', XLSX)).A1.v, 46358.5);
    const numbers = await writeDataExchangeWorkbook(dated(date1904), 'numbers', 'a', {}, XLSX);
    const back = await readDataExchangeWorkbook(await numbers.files[0].blob.arrayBuffer(), 'numbers', XLSX);
    assert.equal(only(back).A1.v + (back.Workbook?.WBProps?.date1904 ? 1462 : 0), 46358.5);
  }
});

test('blank DBF dates and numbers stay blank and old dates stay readable', async () => {
  const fields: [string, string, number][] = [['NGAY', 'D', 8], ['SO', 'F', 6]];
  const records = [' 20261202  1.50', '               ', ' 18900815  2.00'];
  const header = 33 + fields.length * 32;
  const stride = 15;
  const bytes = new Uint8Array(header + records.length * stride + 1).fill(0);
  const view = new DataView(bytes.buffer);
  bytes.set([3, 126, 1, 1]);
  view.setUint32(4, records.length, true);
  view.setUint16(8, header, true);
  view.setUint16(10, stride, true);
  fields.forEach(([name, type, width], index) => {
    bytes.set(new TextEncoder().encode(name), 32 + index * 32);
    bytes[43 + index * 32] = type.charCodeAt(0);
    bytes[48 + index * 32] = width;
  });
  bytes[header - 1] = 13;
  records.forEach((record, index) => bytes.set(new TextEncoder().encode(record), header + index * stride));
  bytes[bytes.length - 1] = 26;
  const sheet = only(await readDataExchangeWorkbook(bytes.buffer, 'dbf', XLSX));
  assert.deepEqual([sheet.A2.v, sheet.B2.v], [46358, 1.5]);
  assert.deepEqual([sheet.A3, sheet.B3], [undefined, undefined]);
  assert.equal(sheet.A4.v, '15/08/1890');
});

test('printed and HTML cells match the grid text', () => {
  const show = (v: number, pattern: string) => formatCellDisplay(undefined, { v, t: 2, s: { n: { pattern } } } as never);
  assert.equal(show(1234567, '#,##0 "đ"'), '1.234.567 đ');
  assert.equal(show(-1234.5, '#,##0.00;(#,##0.00)'), '(1.234,50)');
  assert.equal(show(0.256, '0.0%'), '25,6%');
  assert.equal(show(46358, 'dd/mm/yyyy'), '02/12/2026');
});

test('a live reload releases the old listeners before the workbook goes away', async () => {
  const { reloadLiveWorkbook } = await import('../src/editors/sheet/useSheetLive');
  const calls: string[] = [];
  const active = { getId: () => 'u', getActiveSheet: () => null, getSheetBySheetId: () => null };
  reloadLiveWorkbook({ getActiveWorkbook: () => active, disposeUnit: () => { calls.push('dispose'); return true; }, createWorkbook: () => { calls.push('create'); return active; } } as never, book({}), () => calls.push('release'));
  assert.deepEqual(calls, ['release', 'dispose', 'create']);
});

test('a watermark keeps an escaped ampersand in the page header', async () => {
  const { injectXlsxWatermark } = await import('../src/lib/watermarkXlsx');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types></Types>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><headerFooter><oddHeader>&amp;LR&amp;&amp;L Việt&amp;RNăm</oddHeader></headerFooter></worksheet>');
  await injectXlsxWatermark(zip, { bytes: new Uint8Array([1]), width: 1, height: 1 });
  assert.match(await zip.file('xl/worksheets/sheet1.xml')!.async('string'), /<oddHeader>&amp;LR&amp;&amp;L Việt&amp;C&amp;G&amp;RNăm<\/oddHeader>/);
});

test('a split sheet keeps the calculated values of formulas that read the sheets left behind', () => {
  const data: WorkbookData = {
    id: 'w', name: 'w', appVersion: '0', locale: 'viVN', styles: {}, sheetOrder: ['a', 'b'],
    sheets: {
      a: { ...emptySheet('Số liệu'), id: 'a', cellData: { 0: { 0: { v: 5, t: 2 } } } },
      b: { ...emptySheet('Tổng'), id: 'b', cellData: {
        0: { 0: { f: "='Số liệu'!A1*2", v: 10, t: 2, s: 'x' }, 1: { f: '=GIA+1', v: 6, t: 2 }, 2: { f: '=Tổng!A1+THUE', v: 10.1, t: 2 }, 3: { f: '="Số liệu!A1"', v: 'Số liệu!A1', t: 1 } },
        1: { 0: { f: "='Số liệu'!A1", si: 'k', v: 5, t: 2 }, 1: { si: 'k', v: 0, t: 2 } },
        2: { 0: { f: "='Số liệu'!A1:A2*1", v: 5, t: 2 }, 1: { f: '=SEQUENCE(2)', v: 1, t: 2 } },
      } },
    },
    resources: [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify({ 1: { id: '1', name: 'GIA', formulaOrRefString: "'Số liệu'!$A$1" }, 2: { id: '2', name: 'THUE', formulaOrRefString: '=1/10' } }) }],
  };
  const spill = (startRow: number, startColumn: number) => ({ startRow, startColumn, endRow: startRow + 1, endColumn: startColumn });
  const { sheets, sheetOrder } = detachSheet(data, 'b', { ranges: { 2: { 0: spill(2, 0), 1: spill(2, 1) } }, cells: { 2: { 0: { v: 5, t: 2 }, 1: { v: 1, t: 2 } }, 3: { 0: { v: 7, t: 2 }, 1: { v: 2, t: 2 } } } });
  assert.deepEqual(sheetOrder, ['b']);
  assert.deepEqual(sheets.b.cellData, {
    0: { 0: { v: 10, t: 2, s: 'x' }, 1: { v: 6, t: 2 }, 2: { f: '=Tổng!A1+THUE', v: 10.1, t: 2 }, 3: { f: '="Số liệu!A1"', v: 'Số liệu!A1', t: 1 } },
    1: { 0: { v: 5, t: 2 }, 1: { v: 0, t: 2 } },
    2: { 0: { v: 5, t: 2 }, 1: { f: '=SEQUENCE(2)', v: 1, t: 2 } },
    3: { 0: { v: 7, t: 2 } },
  });
});

test('a dropdown list written by a comma-decimal Excel does not block splitting', async () => {
  const { splitExcelFile } = await import('../src/lib/excelFileParts');
  Object.assign(globalThis, { DOMParser, XMLSerializer });
  const book = new ExcelJS.Workbook();
  book.addWorksheet('A').getCell('A1').dataValidation = { type: 'list', allowBlank: true, formulae: ['"x,y"'] };
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer() as ArrayBuffer);
  const path = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(path)!.async('string');
  const block = '<mc:AlternateContent xmlns:x12ac="http://schemas.microsoft.com/office/spreadsheetml/2011/1/ac" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="x12ac"><x12ac:list>x,"1,5"</x12ac:list></mc:Choice><mc:Fallback><formula1>"x,1,5"</formula1></mc:Fallback></mc:AlternateContent>';
  zip.file(path, xml.replace(/<formula1>.*?<\/formula1>/, block));
  const [part] = await splitExcelFile(new File([await zip.generateAsync({ type: 'arraybuffer' })], 'a.xlsx'), [[0]]);
  assert.match(await partOf(part.buffer as ArrayBuffer, path), /x,"1,5"/);
});

const loose = (cellData: object, extra: object = {}) => {
  const data = book(cellData as never, {} as never);
  const id = data.sheetOrder[0];
  data.sheets[id] = { ...data.sheets[id], ...extra };
  return { data, sheet: data.sheets[id] };
};

test('CSV keeps numbers with a quoted percent sign and dates before March 1900', async () => {
  const { data, sheet } = loose({ 0: { 0: { v: 5, t: 2, s: { n: { pattern: '0"%"' } } }, 1: { v: 0.05, t: 2, s: { n: { pattern: '0%' } } }, 2: { v: 2, t: 2, s: { n: { pattern: 'dd/mm/yyyy' } } }, 3: { v: 61, t: 2, s: { n: { pattern: 'dd/mm/yyyy' } } } } });
  assert.equal((await exportSheetToCsv(sheet, data).text()).replace(/^\uFEFF/, ''), '5,5%,02/01/1900,01/03/1900');
});

test('a merged cell crossing hidden rows or columns keeps the printed grid aligned', () => {
  const text = (v: string) => ({ v, t: 1 });
  const cells = { 0: { 0: text('M'), 1: text('b1') }, 1: { 1: text('b2') }, 2: { 1: text('b3') }, 3: { 0: text('a4'), 1: text('b4') } };
  const print = (hidden: number) => {
    const { data, sheet } = loose(cells, { mergeData: [{ startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 }], rowData: { [hidden]: { hd: 1 } } });
    return [...exportSheetToStyledHtml(data, sheet).matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) => [...row.matchAll(/<td([^>]*)>([^<]*)/g)].map(([, attributes, value]) => value + (/rowspan="(\d+)"/.exec(attributes)?.[1] ?? '')));
  };
  assert.deepEqual(print(1), [['M2', 'b1'], ['b3'], ['a4', 'b4']]);
  assert.deepEqual(print(0), [['M2', 'b2'], ['b3'], ['a4', 'b4']]);
});

test('values spilled by an array formula reach the text exports', async () => {
  const { data, sheet } = loose({ 0: { 0: { f: '=SEQUENCE(3)', v: 1, t: 2 }, 1: { v: 'x', t: 1 } }, 1: { 0: null } });
  const filled = withSpilledValues(data, () => ({ cells: { 0: { 0: { v: 1, t: 2 } }, 1: { 0: { v: 2, t: 2 } }, 2: { 0: { v: 3, t: 2 } } } }));
  assert.equal((await exportSheetToCsv(filled.sheets[sheet.id], filled).text()).replace(/^\uFEFF/, ''), '1,x\r\n2,\r\n3,');
  assert.equal(sheet.cellData[2], undefined);
});

test('text longer than an Excel cell is refused instead of writing a file Excel cannot open', async () => {
  const long = 'x'.repeat(32_768);
  await assert.rejects(writeWorkbookXlsx(book({ 0: { 1: { v: long, t: 1 } } })), /Ô B1 .*32\.767/);
  await assert.rejects(delimitedToXlsx({ rows: [['a', 'b'], ['1', long]], delimiter: ',', encoding: 'UTF-8', columns: 2 }, 'A'), /Ô B2 .*32\.767/);
  await writeWorkbookXlsx(book({ 0: { 1: { v: long.slice(1), t: 1 } } }));
});

test('the engine receives measured widths for the border keywords Excel writes in ods', async () => {
  const source = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([[1]]), 'A');
  const zip = await JSZip.loadAsync(XLSX.write(source, { type: 'array', bookType: 'ods' }) as ArrayBuffer);
  const content = await zip.file('content.xml')!.async('string');
  zip.file('content.xml', content.replace('</office:automatic-styles>', '<style:style style:name="b1" style:family="table-cell"><style:table-cell-properties fo:border="thin solid #000000" fo:border-left="thin double #000000"/></style:style></office:automatic-styles>'));
  let sent = '';
  await upgradeLegacySpreadsheet('a.ods', new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })), {}, async (file) => {
    sent = await partOf(await file.arrayBuffer(), 'content.xml');
    throw new Error('stop');
  });
  assert.match(sent, /fo:border="0\.75pt solid #000000" fo:border-left="0\.75pt double #000000"/);
});
