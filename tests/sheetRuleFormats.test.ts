import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as CFB from 'cfb';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { carrySourceRules, engineMissesRules, readFileRules } from '../src/lib/bookRules';
import { convertOfficeFile } from '../src/lib/officeConversion';
import { lossWarnings, ruleLosses } from '../src/lib/ruleLosses';
import { fromR1C1, toR1C1 } from '../src/lib/spreadsheetMlRules';
import type { WorkbookData } from '../src/lib/sheetTypes';
import { exportWorkbookToXlsx, importSpreadsheet } from '../src/lib/xlsxConvert';
import { readBiffRecords, type BiffRecord } from '../src/lib/xlsBiff';
import { repairEngineXls } from '../src/lib/xlsEngineSource';
import { readXlsRules, writeXlsRules } from '../src/lib/xlsRules';
import { writeXlsbRules } from '../src/lib/xlsbRules';
import type { BookRules, ColumnFilter, SheetRule } from '../src/lib/xlsxRuleModel';
import en from '../src/lib/i18n/en.json';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const SHEET = 'Số liệu';
const OTHER = "Kế 'A' hoạch";
const red = { font: { bold: true, italic: false, color: '#9C0006' }, fill: { back: '#FFC7CE' } };
const framed = { font: { strike: true, underline: 'double' }, border: { left: { style: 'thin', color: '#FF0000' }, bottom: { style: 'double', color: '#112233' } }, format: { id: 164, code: '#,##0.00 "đ"' } };
const RULES: [string, Omit<SheetRule, 'priority'>[]][] = [
  ['B2:B13 J2:J5', [
    { type: 'cellIs', operator: 'greaterThan', formulas: ['8000'], look: red, stop: true },
    { type: 'cellIs', operator: 'between', formulas: ['$A$2', 'B1+1.5'], look: framed },
    { type: 'expression', formulas: ['AND(MOD(ROW(),2)=0,B2<>"")'], look: { fill: { pattern: 'solid', front: '#FFFF00', back: '#FFEE00' } } },
    { type: 'expression', formulas: ['SUM($B$2:$B$13)/COUNT(B:B)>B2'], look: red },
    { type: 'uniqueValues', formulas: [], look: red },
  ]],
  ['A2:A13', [
    { type: 'containsText', text: 'An "x"', formulas: ['NOT(ISERROR(SEARCH("An ""x""",A2)))'], look: red },
    { type: 'notContainsText', text: 'B', formulas: ['ISERROR(SEARCH("B",A2))'], look: red },
    { type: 'beginsWith', text: 'C', formulas: ['LEFT(A2,LEN("C"))="C"'], look: red },
    { type: 'endsWith', text: 'Đ', formulas: ['RIGHT(A2,LEN("Đ"))="Đ"'], look: red },
    { type: 'containsBlanks', formulas: ['LEN(TRIM(A2))=0'], look: red },
    { type: 'notContainsErrors', formulas: ['NOT(ISERROR(A2))'], look: red },
  ]],
  ['C2:C13', [
    { type: 'colorScale', formulas: [], scale: { thresholds: [{ type: 'min' }, { type: 'percentile', value: '50' }, { type: 'max' }], colors: ['#F8696B', '#FFEB84', '#63BE7B'] } },
    { type: 'top10', formulas: [], rank: 3, look: red },
    { type: 'top10', formulas: [], rank: 20, percent: true, bottom: true, look: red },
    { type: 'aboveAverage', formulas: [], look: red },
    { type: 'aboveAverage', formulas: [], below: true, equal: true, look: red },
    { type: 'aboveAverage', formulas: [], deviations: 2, look: red },
  ]],
  ['D2:D13', [{ type: 'dataBar', formulas: [], bar: { thresholds: [{ type: 'num', value: '-5.5' }, { type: 'formula', value: '$C$2' }], color: '#638EC6', min: 10, max: 90, hideValue: true } }]],
  ['E2:E13', [{ type: 'iconSet', formulas: [], icons: { set: '4Rating', reverse: true, hideValue: true, thresholds: [{ type: 'percent', value: '0' }, { type: 'percent', value: '25' }, { type: 'num', value: '5', strict: true }, { type: 'percentile', value: '90' }] } }]],
  ['F2:F13', [{ type: 'timePeriod', period: 'lastMonth', formulas: ['AND(MONTH(F2)=MONTH(EDATE(TODAY(),0-1)),YEAR(F2)=YEAR(EDATE(TODAY(),0-1)))'], look: red }, { type: 'duplicateValues', formulas: [], look: red }]],
];
const COLUMNS: ColumnFilter[] = [
  { column: 0, values: { blank: true, texts: ['An', 'Bình', 'Chi*'], dates: [] } },
  { column: 1, custom: { and: true, items: [{ operator: 'greaterThanOrEqual', value: '10.5' }, { operator: 'lessThan', value: '9000' }] } },
  { column: 2, top: { percent: true, value: 25, limit: 7 } },
  { column: 3, dynamic: { type: 'aboveAverage', value: 12.5 } },
  { column: 4, icon: { set: '4Rating', index: 2 } },
  { column: 5, values: { texts: [], dates: [{ year: 2026, month: 3, grouping: 'month' }, { year: 2025, grouping: 'year' }] } },
  { column: 6, color: { look: { fill: { pattern: 'solid', front: '#FFFF00' } } } },
  { column: 7, custom: { items: [{ operator: 'equal', value: 'A*' }, { operator: 'notEqual', value: ' ' }] } },
];

function wanted(): BookRules {
  let priority = 0;
  const blocks = RULES.map(([sqref, rules]) => ({ sqref, rules: rules.map((rule) => ({ ...rule, priority: priority += 1 }) as SheetRule) }));
  return new Map([[SHEET, { blocks, filter: { ref: 'A1:H13', columns: COLUMNS }, tables: [] }], [OTHER, { blocks: [], filter: { ref: 'B2:D5', columns: [{ column: 1, values: { texts: ['Một'], dates: [] } }] }, tables: [] }]]);
}

function plainBook(bookType: 'biff8' | 'xlsb', filtered = false) {
  const book = XLSX.utils.book_new();
  for (const name of [SHEET, OTHER]) {
    const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: 13 }, (_, row) => Array.from({ length: 10 }, (_, column) => (row && column ? row * column : `Cột ${column + 1}`))));
    if (filtered) sheet['!autofilter'] = { ref: name === SHEET ? 'A1:H13' : 'B2:D5' };
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType, bookSST: true }) as ArrayBuffer);
}

const streamOf = (bytes: Uint8Array) => Uint8Array.from(CFB.find(CFB.read(bytes, { type: 'array' }), 'Workbook')!.content as unknown as ArrayLike<number>);
const flat = (rules: BookRules) => [...rules].map(([name, { blocks, filter }]) => ({
  name, filter: filter && { ref: filter.ref, columns: filter.columns },
  rules: blocks.flatMap(({ sqref, rules: own }) => own.map(({ look, ...rule }) => ({ sqref, ...rule, formulas: rule.period ? [] : rule.formulas, look: look?.format ? { ...look, format: look.format.code } : look }))).sort((a, b) => a.priority - b.priority),
}));

function sheetStream(records: BiffRecord[], name: string) {
  const bound = records.filter(({ type }) => type === 0x85).find(({ data }) => {
    const wide = data[7] & 1;
    return Buffer.from(data.subarray(8)).toString(wide ? 'utf16le' : 'latin1') === name;
  })!;
  const start = new DataView(bound.data.buffer, bound.data.byteOffset).getUint32(0, true);
  const first = records.findIndex(({ at }) => at === start);
  assert.equal(records[first]?.type, 0x809);
  return records.slice(first, records.findIndex(({ type }, index) => index > first && type === 0x0a) + 1);
}

test('xls keeps every rule and filter kind in valid BIFF8 records', async () => {
  const losses = ruleLosses();
  const rules = wanted();
  const bytes = await repairEngineXls(plainBook('biff8'), rules, losses);
  assert.deepEqual(lossWarnings(losses), []);
  const stream = streamOf(bytes);
  const records = readBiffRecords(stream);
  assert.equal(records.reduce((size, { data }) => size + data.length + 4, 0), stream.length);
  assert.ok(records.every(({ data, type }) => data.length <= 8224 && type !== 0xffff));
  const sheet = sheetStream(records, SHEET);
  const types = sheet.map(({ type }) => type);
  const at = (type: number) => types.indexOf(type);
  assert.ok(at(0x9b) < at(0x9d) && at(0x9d) < at(0x9e) && at(0x9d) < at(0x200));
  assert.ok(at(0x23e) < at(0x1b0) && Math.max(types.lastIndexOf(0x1b1), types.lastIndexOf(0x879)) < at(0x87b));
  const priorities: number[] = [];
  sheet.forEach(({ type, data }, index) => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (type === 0x1b0) assert.ok(types.slice(index + 1, index + 1 + view.getUint16(0, true)).every((next) => next === 0x1b1) && view.getUint16(0, true) <= 3);
    if (type === 0x879) assert.ok(types.slice(index + 1, index + 1 + view.getUint16(12, true)).every((next) => next === 0x87a));
    if (type >= 0x879 && type <= 0x87f) assert.equal(view.getUint16(0, true), type);
    if (type === 0x87b && view.getUint32(12, true) === 1) assert.ok(data.length === 18 && types[index + 1] === 0x87a);
    if (type === 0x87b && view.getUint32(12, true) === 0) priorities.push(view.getUint16(22, true));
    if (type === 0x87e) assert.equal(view.getUint32(26, true) + view.getUint32(30, true), types.slice(index + 1).findIndex((next) => next !== 0x87f));
  });
  assert.equal(new Set(priorities).size, priorities.length);
  assert.deepEqual(flat(readXlsRules(stream, losses)), flat(rules));
  assert.deepEqual(readXlsRules(stream).get(SHEET)!.blocks.flatMap((block) => block.rules).find(({ period }) => period)!.formulas, ['AND(MONTH(F2)=MONTH(TODAY()-DAY(TODAY())),YEAR(F2)=YEAR(TODAY()-DAY(TODAY())))']);
  assert.deepEqual(lossWarnings(losses), []);
  const book = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(book.SheetNames, [SHEET, OTHER]);
  assert.equal(book.Sheets[SHEET].C3.v, 4);
  assert.deepEqual(book.Workbook!.Names!.filter(({ Name }) => /_FilterDatabase$/i.test(Name)).map(({ Ref, Sheet }) => [Ref.split('!').at(-1), Sheet]), [['$A$1:$H$13', 0], ['$B$2:$D$5', 1]]);
});

test('xls writing twice gives the same rules and leaves an unknown workbook alone', async () => {
  const once = streamOf(await repairEngineXls(plainBook('biff8'), wanted()));
  const twice = writeXlsRules(once, wanted(), ruleLosses());
  assert.deepEqual(flat(readXlsRules(twice)), flat(wanted()));
  assert.equal(readBiffRecords(twice).filter(({ type }) => type === 0x9d).length, 2);
  assert.equal(readBiffRecords(twice).filter(({ type }) => type === 0x18).length, readBiffRecords(once).filter(({ type }) => type === 0x18).length);
  const junk = Uint8Array.of(1, 2, 3, 4, 5, 6, 7);
  assert.equal(writeXlsRules(junk, wanted(), ruleLosses()), junk);
});

test('xls clips rules to its grid and names what it cannot hold', async () => {
  const losses = ruleLosses();
  const look = red;
  const rules: BookRules = new Map([[SHEET, { tables: [], blocks: [
    { sqref: 'A1:A1048576', rules: [{ type: 'expression', priority: 1, formulas: ['A1=1'], look }] },
    { sqref: 'XFD1', rules: [{ type: 'expression', priority: 2, formulas: ['A1=1'], look }] },
    { sqref: 'G1:G9', rules: [{ type: 'expression', priority: 3, formulas: ['XLOOKUP(G1,A:A,B:B)=1'], look }] },
    { sqref: 'H1:H9', rules: [{ type: 'iconSet', priority: 4, formulas: [], icons: { set: '3Stars', thresholds: [{ type: 'percent', value: '0' }, { type: 'percent', value: '33' }, { type: 'percent', value: '67' }] } }] },
  ] }]]);
  const read = readXlsRules(streamOf(await repairEngineXls(plainBook('biff8'), rules, losses)));
  assert.deepEqual(read.get(SHEET)!.blocks.map(({ sqref }) => sqref), ['A1:A65536']);
  const warnings = lossWarnings(losses);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Số liệu!G1:G9/);
  assert.match(warnings[1], /Số liệu!H1:H9/);
});

test('damaged xls rule records never lose the rest of the workbook', async () => {
  const bytes = await repairEngineXls(plainBook('biff8'), wanted());
  const stream = streamOf(bytes);
  for (const [index, { type, data, at }] of readBiffRecords(stream).entries()) {
    if (![0x1b0, 0x1b1, 0x879, 0x87a, 0x87b, 0x87e, 0x87f, 0x9e].includes(type)) continue;
    const broken = stream.slice();
    for (let place = at + 4 + (index % 11); place < at + 4 + data.length; place += 3) broken[place] = 0xff;
    assert.doesNotThrow(() => readXlsRules(broken, ruleLosses()));
  }
});

test('xlsb keeps every rule and filter kind between the right sheet records', async () => {
  const losses = ruleLosses();
  const zip = await JSZip.loadAsync(plainBook('xlsb', true));
  await writeXlsbRules(zip, wanted(), losses);
  assert.deepEqual(lossWarnings(losses), []);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  assert.deepEqual(flat(await readFileRules(bytes, losses)), flat(wanted()));
  assert.deepEqual(lossWarnings(losses), []);
  const part = await zip.file('xl/worksheets/sheet1.bin')!.async('uint8array');
  const types: number[] = [];
  let at = 0;
  while (at < part.length) {
    let type = part[at++];
    if (type & 0x80) type = (type & 0x7f) | (part[at++] & 0x7f) << 7;
    let size = 0;
    for (let shift = 0; shift < 28; shift += 7) { const byte = part[at++]; size |= (byte & 0x7f) << shift; if (!(byte & 0x80)) break; }
    types.push(type);
    at += size;
  }
  assert.equal(at, part.length);
  assert.equal(types.at(-1), 0x82);
  const order = [0x92, 0xa1, 0xa2, 0x1cd].map((type) => types.indexOf(type));
  assert.ok(order.every((place, index) => place > (order[index - 1] ?? 0)), order.join());
  for (const [open, close] of [[0xa1, 0xa2], [0xa3, 0xa4], [0x1cd, 0x1ce], [0x1cf, 0x1d0]]) assert.equal(types.filter((type) => type === open).length, types.filter((type) => type === close).length);
  assert.equal(XLSX.read(bytes, { type: 'array' }).Sheets[SHEET].C3.v, 4);
});

async function richWorkbook() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(SHEET);
  for (let row = 1; row <= 13; row += 1) sheet.addRow(row === 1 ? ['Tên', 'Tiền', 'Điểm', 'Lệch', 'Mức'] : [['An', 'Bình', 'Chi', 'Dũng'][row % 4], row * 1000, row, row % 2 ? -row : row, row]);
  sheet.autoFilter = 'A1:E13';
  const style = { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } }, font: { color: { argb: 'FF9C0006' } } } as ExcelJS.Style;
  sheet.addConditionalFormatting({ ref: 'B2:B13', rules: [{ type: 'cellIs', operator: 'greaterThan', formulae: [8000], priority: 1, style }, { type: 'expression', formulae: ['B1>B2'], priority: 2, style }] });
  sheet.addConditionalFormatting({ ref: 'C2:C13', rules: [{ type: 'colorScale', priority: 3, cfvo: [{ type: 'min' }, { type: 'max' }], color: [{ argb: 'FFFF0000' }, { argb: 'FF00FF00' }] }] });
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer() as ArrayBuffer);
  const path = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(path, xml.replace(/<autoFilter ref="A1:E13"\s*\/>/, '<autoFilter ref="A1:E13"><filterColumn colId="0"><filters><filter val="An"/><filter val="Bình"/></filters></filterColumn></autoFilter>'));
  return zip.generateAsync({ type: 'uint8array' });
}

const converted = async (bytes: Uint8Array, name: string, target: string) => {
  const { files, warnings } = await convertOfficeFile(new File([Uint8Array.from(bytes)], name), target);
  return { bytes: new Uint8Array(await files[0].blob.arrayBuffer()), warnings };
};

test('conversion carries rules through xlsb and back to xlsx', async () => {
  const source = await richWorkbook();
  const binary = await converted(source, 'a.xlsx', 'xlsb');
  assert.ok(!binary.warnings.some((text) => /bộ lọc|có điều kiện/i.test(text)));
  const back = await converted(binary.bytes, 'a.xlsb', 'xlsx');
  const expected = flat(await readFileRules(source));
  assert.equal(expected[0].rules.length, 3);
  assert.deepEqual(flat(await readFileRules(binary.bytes)), expected);
  assert.deepEqual(flat(await readFileRules(back.bytes)), expected);
  for (const [bytes, name] of [[binary.bytes, 'a.xlsb'], [await repairEngineXls(plainBook('biff8'), await readFileRules(source)), 'a.xls']] as const) {
    const opened = await importSpreadsheet(Uint8Array.from(bytes).buffer, name);
    const resources = new Map((opened.resources as { name: string; data: string }[]).map((entry) => [entry.name, JSON.parse(entry.data)]));
    const id = opened.sheetOrder[0];
    assert.equal(resources.get('SHEET_CONDITIONAL_FORMATTING_PLUGIN')[id].length, 3);
    assert.deepEqual(resources.get('SHEET_FILTER_PLUGIN')[id].ref, { startRow: 0, startColumn: 0, endRow: 12, endColumn: 4 });
  }
});

test('Excel XML keeps what the 2003 format can express and names the rest', async () => {
  const source = await richWorkbook();
  const { bytes, warnings } = await converted(source, 'a.xlsx', 'xml');
  assert.equal(warnings.filter((text) => /Số liệu!C2:C13/.test(text)).length, 1);
  assert.ok(!warnings.some((text) => /điều kiện bộ lọc/.test(text)));
  const text = new TextDecoder().decode(bytes);
  assert.equal(new DOMParser().parseFromString(text, 'text/xml').documentElement!.localName, 'Workbook');
  assert.match(text, /<Value1>R\[-1\]C&gt;RC<\/Value1>/);
  assert.match(text, /<AutoFilterOr><AutoFilterCondition x:Operator="Equals" x:Value="An"\/><AutoFilterCondition x:Operator="Equals" x:Value="Bình"\/><\/AutoFilterOr>/);
  const back = flat(await readFileRules((await converted(bytes, 'a.xml', 'xlsx')).bytes))[0];
  const before = flat(await readFileRules(source))[0];
  assert.deepEqual(back.filter, before.filter);
  assert.deepEqual(back.rules.map(({ type, sqref, formulas }) => [type, sqref, formulas]), before.rules.slice(0, 2).map(({ type, sqref, formulas }) => [type, sqref, formulas]));
});

test('R1C1 references convert both ways and leave text alone', () => {
  const origin = { row: 4, column: 2 };
  for (const [a1, r1c1] of [['$A$1+C5', 'R1C1+RC'], ['SUM(B4:$D6)', 'SUM(R[-1]C[-1]:R[1]C4)'], ['COUNTIF($A:$B,"R1C1")', 'COUNTIF(C1:C2,"R1C1")'], ["'Tờ R1C1'!C5&C$9", "'Tờ R1C1'!RC&R9C"], ['SUM($3:$3)', 'SUM(R3)'], ['ROUND(C5,2)', 'ROUND(RC,2)']]) {
    assert.equal(toR1C1(a1, origin), r1c1);
    assert.equal(fromR1C1(r1c1, origin), a1);
  }
  assert.equal(fromR1C1('R[-9]C', origin), null);
});

test('the engine output of an old workbook gets the rules the engine dropped', async () => {
  const source = await repairEngineXls(plainBook('biff8'), wanted());
  const engine = new Uint8Array(XLSX.write(XLSX.read(source, { type: 'array' }), { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
  const carried = await carrySourceRules(engine, source);
  const kinds = (rules: BookRules) => flat(rules).map(({ rules: own, filter }) => ({ own: own.map(({ type, priority, sqref }) => [type, priority, sqref]), filter }));
  assert.deepEqual(kinds(await readFileRules(carried)), kinds(wanted()));
  const names = [...(await (await JSZip.loadAsync(carried)).file('xl/workbook.xml')!.async('string')).matchAll(/<definedName name="_xlnm._FilterDatabase" localSheetId="(\d)" hidden="1">([^<]*)</g)].map(([, index, ref]) => [index, ref.split('!').at(-1)]);
  assert.deepEqual(names, [['0', '$A$1:$H$13'], ['1', '$B$2:$D$5']]);
  assert.equal(await carrySourceRules(engine, plainBook('biff8')), engine);
  assert.equal(await engineMissesRules(source), true);
  assert.equal(await engineMissesRules(plainBook('biff8')), false);
});

const FILTERED = (ref: string, value: string) => `<autoFilter ref="${ref}"><filterColumn colId="0"><filters><filter val="${value}"/></filters></filterColumn></autoFilter>`;

async function tabledWorkbook() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Bảng');
  for (const [index, ref] of ['A1', 'E1', 'I1'].entries()) sheet.addTable({ name: `Bang${index + 1}`, ref, headerRow: true, columns: [{ name: `Tên${index}`, filterButton: true }, { name: `Số${index}`, filterButton: true }], rows: [['An', 1], ['Bình', 2], ['Chi', 3]] });
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer() as ArrayBuffer);
  for (const [index, ref] of ['A1:B4', 'E1:F4', 'I1:J4'].entries()) {
    const path = `xl/tables/table${index + 1}.xml`;
    zip.file(path, (await zip.file(path)!.async('string')).replace(/<autoFilter\b[\s\S]*?<\/autoFilter>|<autoFilter\b[^>]*\/>/, FILTERED(ref, ['An', 'Bình', 'Chi'][index])));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

test('filters of every table survive an editor save although one is shown', async () => {
  const source = await tabledWorkbook();
  const opened: WorkbookData = await importSpreadsheet(Uint8Array.from(source).buffer, 'b.xlsx');
  const saved = new Uint8Array(await (await exportWorkbookToXlsx(opened)).arrayBuffer());
  const { tables } = (await readFileRules(saved)).get('Bảng')!;
  assert.deepEqual(tables.map(({ ref, columns }) => [ref, columns[0].values?.texts]), [['A1:B4', ['An']], ['E1:F4', ['Bình']], ['I1:J4', ['Chi']]]);
  const { warnings } = await converted(source, 'b.xlsx', 'xlsb');
  assert.equal(warnings.filter((text) => /Mỗi trang tính chỉ giữ được một bộ lọc/.test(text)).length, 1);
});

test('every loss warning has an English entry', () => {
  const losses = ruleLosses();
  for (const places of Object.values(losses)) places.add('PLACE');
  const known = Object.keys(en).map((key) => key.replace('{0}', 'PLACE'));
  for (const text of lossWarnings(losses)) assert.ok(known.includes(text), text);
});
