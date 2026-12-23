import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { WorkbookData } from '../src/lib/sheetTypes';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { emptySheet, exportSheetToCsv } from '../src/lib/xlsxConvert';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

type SheetPart = { name: string; xml: string; rels?: string };
type BookParts = { sheets: SheetPart[]; workbook?: string; bookRels?: string; styles?: string; types?: string; parts?: Record<string, string> };

const toBuffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const encode = (text: string) => toBuffer(new TextEncoder().encode(text));
const relationship = (id: string, type: string, target: string, extra = '') => `<Relationship Id="${id}" Type="${REL_NS}/${type}" Target="${target}"${extra}/>`;
const rels = (items: string) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
const worksheet = (inner: string) => `${HEAD}<worksheet ${MAIN_NS} xmlns:r="${REL_NS}">${inner}</worksheet>`;
const STYLES = `${HEAD}<styleSheet ${MAIN_NS}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font></dxf></dxfs></styleSheet>`;

async function build({ sheets, workbook = '', bookRels = '', styles = STYLES, types = '', parts = {} }: BookParts): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const main = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${main}.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${main}.worksheet+xml"/>`).join('')}${types}</Types>`);
  zip.file('_rels/.rels', rels(relationship('rId1', 'officeDocument', 'xl/workbook.xml')));
  zip.file('xl/workbook.xml', `${HEAD}<workbook ${MAIN_NS} xmlns:r="${REL_NS}"><sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 5}" r:id="rId${index + 1}"/>`).join('')}</sheets>${workbook}</workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', rels(sheets.map((_, index) => relationship(`rId${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`)).join('') + relationship('rId90', 'styles', 'styles.xml') + bookRels));
  zip.file('xl/styles.xml', styles);
  for (const [index, sheet] of sheets.entries()) {
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheet.xml);
    if (sheet.rels) zip.file(`xl/worksheets/_rels/sheet${index + 1}.xml.rels`, rels(sheet.rels));
  }
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'arraybuffer' });
}

const blank = (cells: Record<number, Record<number, unknown>> = {}, name = 'Trang tính 1') => {
  const sheet = emptySheet(name, 50, 20);
  sheet.id = 'sheet-a';
  Object.assign(sheet.cellData, cells);
  return { id: 'wb', name: 'b', appVersion: '0', locale: 'viVN', styles: {}, sheetOrder: ['sheet-a'], sheets: { 'sheet-a': sheet } } as unknown as WorkbookData;
};

const resource = (name: string, data: unknown) => ({ name, data: JSON.stringify(data) });
const area = (startRow: number, endRow: number, startColumn: number, endColumn: number) => ({ startRow, endRow, startColumn, endColumn });
const firstSheet = (data: WorkbookData) => data.sheets[data.sheetOrder[0]];
const save = async (data: WorkbookData) => JSZip.loadAsync(await writeWorkbookXlsx(data));
const part = async (zip: JSZip, path: string) => (await zip.file(path)?.async('string')) ?? '';
const sheetXml = (zip: JSZip, index = 1) => part(zip, `xl/worksheets/sheet${index}.xml`);
const allParts = async (zip: JSZip, pattern: RegExp) => (await Promise.all(zip.file(pattern).map((file) => file.async('string')))).join('\n');
const cellXml = (xml: string, address: string) => new RegExp(`<c\\b[^>]*\\br="${address}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(xml)?.[0] ?? '';

function insertRows(data: WorkbookData, at: number, count: number) {
  const sheet = firstSheet(data);
  const move = <T,>(entries: Record<number, T>) => Object.fromEntries(Object.entries(entries).map(([key, value]) => [Number(key) >= at ? Number(key) + count : key, value])) as Record<number, T>;
  sheet.cellData = move(sheet.cellData);
  sheet.rowData = move(sheet.rowData);
  sheet.rowCount += count;
  return data;
}

const cells = (rows: number, columns = 'ABC') => Array.from({ length: rows }, (_, row) => `<row r="${row + 1}">${[...columns].map((letter, index) => `<c r="${letter}${row + 1}"><v>${row * 10 + index}</v></c>`).join('')}</row>`).join('');

test('a date-formatted number outside the calendar keeps its value', async () => {
  const source = await build({ sheets: [{ name: 'S', xml: worksheet('<sheetData><row r="1"><c r="A1" s="1"><v>9000000000</v></c><c r="B1" s="1"><v>-5</v></c><c r="C1" s="1"><v>45000</v></c></row></sheetData>') }] });
  const row = firstSheet(await readSpreadsheet(source, 'a.xlsx')).cellData[0];
  assert.deepEqual([row[0]?.v, row[1]?.v, row[2]?.v], [9000000000, -5, 45000]);
});

test('typed error values are saved as error cells and other text stays text', async () => {
  const xml = await sheetXml(await save(blank({ 0: { 0: { v: '#N/A', t: 1 }, 1: { v: '#DIV/0!' }, 2: { v: '#khong', t: 1 } } })));
  assert.match(cellXml(xml, 'A1'), /t="e".*<v>#N\/A<\/v>/);
  assert.match(cellXml(xml, 'B1'), /t="e".*<v>#DIV\/0!<\/v>/);
  assert.doesNotMatch(cellXml(xml, 'C1'), /t="e"/);
});

test('exported csv text equals the cell text', async () => {
  const data = blank({ 0: { 0: { v: '- Muc mot', t: 1 }, 1: { v: '@nhom', t: 1 }, 2: { v: '+ Ghi chu', t: 1 } } });
  assert.match(await exportSheetToCsv(firstSheet(data), data).text(), /- Muc mot,@nhom,\+ Ghi chu/);
});

test('validations made in the app are written to xlsx', async () => {
  const data = blank({ 0: { 0: { v: 1, t: 2 } } });
  data.resources = [resource('SHEET_DATA_VALIDATION_PLUGIN', { 'sheet-a': [
    { uid: 'a', type: 'list', ranges: [area(0, 2, 1, 1)], formula1: JSON.stringify(['Có', 'Không']) },
    { uid: 'b', type: 'whole', ranges: [area(3, 3, 1, 1)], operator: 'between', formula1: '1', formula2: '9', errorStyle: 2, error: 'Sai' },
    { uid: 'c', type: 'custom', ranges: [area(4, 4, 1, 1)], formula1: '=A1>1' },
  ] })];
  const xml = await sheetXml(await save(data));
  assert.match(xml, /<dataValidations count="3">/);
  assert.match(xml, /type="list"[^>]*sqref="B1:B3"[^>]*><formula1>&quot;Có,Không&quot;<\/formula1>/);
  assert.match(xml, /type="whole"[\s\S]*?<formula1>1<\/formula1><formula2>9<\/formula2>/);
  assert.match(xml, /type="custom"[\s\S]*?<formula1>A1&gt;1<\/formula1>/);
  await new ExcelJS.Workbook().xlsx.load(await writeWorkbookXlsx(data));
});

test('deleting every validation in the app does not bring imported ones back', async () => {
  const source = await build({ sheets: [{ name: 'S', xml: worksheet(`<sheetData>${cells(3)}</sheetData><dataValidations count="1"><dataValidation type="whole" sqref="A1:A2"><formula1>1</formula1><formula2>5</formula2></dataValidation></dataValidations>`) }] });
  const data = await readSpreadsheet(source, 'a.xlsx');
  assert.match(await sheetXml(await save(data)), /sqref="A1:A2"/);
  data.resources = [resource('SHEET_DATA_VALIDATION_PLUGIN', { [data.sheetOrder[0]]: [] })];
  assert.doesNotMatch(await sheetXml(await save(data)), /<dataValidation\b/);
});

test('conditional formats, filters, notes, pictures and names made in the app are written to xlsx', async () => {
  const data = blank({ 0: { 0: { v: 'Tên', t: 1 } }, 1: { 0: { v: 5, t: 2 } }, 2: { 0: { v: 1, t: 2 } } });
  const range = area(1, 2, 0, 0);
  data.resources = [
    resource('SHEET_CONDITIONAL_FORMATTING_PLUGIN', { 'sheet-a': [
      { cfId: '1', ranges: [range], stopIfTrue: true, rule: { type: 'highlightCell', subType: 'number', operator: 'greaterThan', value: 3, style: { bg: { rgb: '#ff0000' } } } },
      { cfId: '2', ranges: [range], rule: { type: 'colorScale', config: [{ index: 0, color: '#ffffff', value: { type: 'min' } }, { index: 1, color: '#00ff00', value: { type: 'max' } }] } },
    ] }),
    resource('SHEET_FILTER_PLUGIN', { 'sheet-a': { ref: area(0, 2, 0, 0), filterColumns: [{ colId: 0, filters: { filters: ['5'] } }], cachedFilteredOut: [2] } }),
    resource('SHEET_NOTE_PLUGIN', { 'sheet-a': { 1: { 0: { id: 'n', row: 1, col: 0, note: 'Ghi <chú>', width: 100, height: 50, show: false } } } }),
    resource('SHEET_DRAWING_PLUGIN', { 'sheet-a': { data: { p: { drawingId: 'p', source: `data:image/png;base64,${PNG}`, imageSourceType: 'BASE64', sheetTransform: { from: { row: 4, rowOffset: 0, column: 1, columnOffset: 0 }, to: { row: 8, rowOffset: 0, column: 3, columnOffset: 0 } } } }, order: ['p'] } }),
    resource('SHEET_DEFINED_NAME_PLUGIN', { a: { id: 'a', name: 'VungSL', formulaOrRefString: "'Trang tính 1'!$A$2:$A$3", localSheetId: 'AllDefaultWorkbook' } }),
  ];
  const zip = await save(data);
  const xml = await sheetXml(zip);
  assert.match(xml, /<cfRule type="cellIs"[^>]*dxfId="0"[^>]*>|<cfRule type="cellIs"/);
  assert.match(xml, /<colorScale>/);
  assert.match(await part(zip, 'xl/styles.xml'), /<dxfs count="1">/);
  assert.match(xml, /<autoFilter ref="A1:A3">/);
  assert.match(/<row\b[^>]*\br="3"[^>]*>/.exec(xml)?.[0] ?? '', /hidden="1"/);
  assert.match(await allParts(zip, /^xl\/comments[^/]*\.xml$/), /Ghi &lt;chú&gt;/);
  assert.match(await allParts(zip, /^xl\/drawings\/drawing[^/]*\.xml$/), /<xdr:row>4<\/xdr:row>/);
  assert.equal(zip.file(/^xl\/media\//).length, 1);
  assert.match(await part(zip, 'xl/workbook.xml'), /name="VungSL"[^>]*>'Trang tính 1'!\$A\$2:\$A\$3</);
  await new ExcelJS.Workbook().xlsx.load(await writeWorkbookXlsx(data));
});

const richSource = () => build({
  sheets: [
    {
      name: 'Data',
      xml: worksheet(`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ten</t></is></c><c r="B1" t="inlineStr"><is><t>SL</t></is></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2"><f>BangHang[[#This Row],[Ten]]*2</f><v>2</v></c></row><row r="3"><c r="A3"><v>2</v></c><c r="B3"><f>BangHang[[#This Row],[Ten]]*2</f><v>4</v></c></row></sheetData><conditionalFormatting sqref="A2:A3"><cfRule type="expression" dxfId="0" priority="1"><formula>$B2&gt;1</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation type="whole" operator="greaterThan" sqref="A2:A3"><formula1>0</formula1></dataValidation></dataValidations><hyperlinks><hyperlink ref="A3" r:id="rId1"/></hyperlinks><rowBreaks count="1" manualBreakCount="1"><brk id="2" max="16383" man="1"/></rowBreaks><tableParts count="1"><tablePart r:id="rId2"/></tableParts>`),
      rels: relationship('rId1', 'hyperlink', 'https://example.com/', ' TargetMode="External"') + relationship('rId2', 'table', '../tables/table1.xml'),
    },
    { name: 'Khac', xml: worksheet('<sheetData><row r="1"><c r="A1"><f>Data!A3</f><v>2</v></c></row></sheetData><dataValidations count="1"><dataValidation type="list" sqref="B1"><formula1>Data!$A$2:$A$3</formula1></dataValidation></dataValidations>') },
  ],
  workbook: '<definedNames><definedName name="Kho">Data!$A$2:$A$3</definedName></definedNames>',
  types: '<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>',
  parts: { 'xl/tables/table1.xml': `${HEAD}<table ${MAIN_NS} id="1" name="BangHang" displayName="BangHang" ref="A1:B3" totalsRowShown="0"><autoFilter ref="A1:B3"/><tableColumns count="2"><tableColumn id="1" name="Ten"/><tableColumn id="2" name="SL"><calculatedColumnFormula>BangHang[[#This Row],[Ten]]*2</calculatedColumnFormula></tableColumn></tableColumns></table>` },
});

test('preserved content follows inserted rows', async () => {
  const data = insertRows(await readSpreadsheet(await richSource(), 'a.xlsx'), 1, 2);
  data.resources = data.resources?.filter((item) => item.name !== 'SHEET_DATA_VALIDATION_PLUGIN' && item.name !== 'SHEET_DEFINED_NAME_PLUGIN');
  const zip = await save(data);
  const xml = await sheetXml(zip);
  assert.match(xml, /<conditionalFormatting sqref="A4:A5">[\s\S]*?<formula>\$B4&gt;1<\/formula>/);
  assert.match(xml, /<dataValidation [^>]*sqref="A4:A5"/);
  assert.match(xml, /<hyperlink [^>]*ref="A5"/);
  assert.match(xml, /<brk id="4"/);
  assert.match(await allParts(zip, /^xl\/tables\//), /ref="A1:B5"/);
  assert.match(await sheetXml(zip, 2), /<formula1>Data!\$A\$4:\$A\$5<\/formula1>/);
});

test('conditional format styles and tables survive a plain round trip', async () => {
  const zip = await save(await readSpreadsheet(await richSource(), 'a.xlsx'));
  assert.match(await part(zip, 'xl/styles.xml'), /<dxf>\s*<font>\s*<color rgb="FF9C0006"\/>/);
  assert.match(await sheetXml(zip), /dxfId="0"/);
  assert.match(await allParts(zip, /^xl\/tables\//), /displayName="BangHang"/);
});

test('renaming a table header updates the table and every formula that uses it', async () => {
  const data = await readSpreadsheet(await richSource(), 'a.xlsx');
  firstSheet(data).cellData[0][0] = { v: 'Số lượng', t: 1 };
  const zip = await save(data);
  const table = await allParts(zip, /^xl\/tables\//);
  assert.match(table, /<tableColumn id="1" name="Số lượng"/);
  assert.match(table, /<calculatedColumnFormula>BangHang\[\[#This Row\],\[Số lượng\]\]\*2</);
  assert.match(cellXml(await sheetXml(zip), 'B2'), /\[Số lượng\]/);
});

test('formulas follow a sheet whose name had to change on save', async () => {
  const data = blank({ 0: { 0: { v: 1, t: 2 }, 1: { f: "='a/b'!A1", v: 1, t: 2 } } }, 'a/b');
  const zip = await save(data);
  const name = /<sheet [^>]*name="([^"]*)"/.exec(await part(zip, 'xl/workbook.xml'))![1];
  assert.notEqual(name, 'a/b');
  assert.ok(cellXml(await sheetXml(zip), 'B1').includes(name.replaceAll("'", "''")), cellXml(await sheetXml(zip), 'B1'));
});

test('slicers keep pointing at their pivot sheet and vanish with it', async () => {
  const slicerRel = 'http://schemas.microsoft.com/office/2007/relationships/slicerCache';
  const source = await build({
    sheets: [{ name: 'A', xml: worksheet(`<sheetData>${cells(2)}</sheetData>`) }, { name: 'Pivot', xml: worksheet(`<sheetData>${cells(2)}</sheetData>`) }],
    bookRels: `<Relationship Id="rId70" Type="${slicerRel}" Target="slicerCaches/slicerCache1.xml"/>`,
    workbook: '<extLst><ext uri="{BBE1A952-AA13-448e-AADC-164F8A28A991}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:slicerCaches><x14:slicerCache r:id="rId70"/></x14:slicerCaches></ext></extLst>',
    types: '<Override PartName="/xl/slicerCaches/slicerCache1.xml" ContentType="application/vnd.ms-excel.slicerCache+xml"/>',
    parts: { 'xl/slicerCaches/slicerCache1.xml': `${HEAD}<slicerCacheDefinition xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" name="Slicer_Ten" sourceName="Ten"><pivotTables><pivotTable tabId="6" name="PT1"/></pivotTables></slicerCacheDefinition>` },
  });
  const drop = async (index: number) => {
    const data = await readSpreadsheet(source.slice(0), 'a.xlsx');
    const [id] = data.sheetOrder.splice(index, 1);
    delete data.sheets[id];
    return save(data);
  };
  const kept = await drop(0);
  const sheetId = /<sheet [^>]*sheetId="(\d+)"/.exec(await part(kept, 'xl/workbook.xml'))![1];
  assert.match(await allParts(kept, /^xl\/slicerCaches\/[^/]+\.xml$/), new RegExp(`tabId="${sheetId}"`));
  const gone = await drop(1);
  assert.equal(gone.file(/^xl\/slicerCaches\//).length, 0);
  assert.doesNotMatch(await part(gone, 'xl/workbook.xml'), /slicerCache/);
});

test('blank hidden rows and outline levels survive a round trip', async () => {
  const source = await build({ sheets: [{ name: 'S', xml: worksheet('<cols><col min="2" max="2" width="9" outlineLevel="1" customWidth="1"/></cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2" outlineLevel="1"><c r="A2"><v>1</v></c></row><row r="4" hidden="1"/></sheetData>') }] });
  const xml = await sheetXml(await save(await readSpreadsheet(source, 'a.xlsx')));
  assert.match(/<row\b[^>]*\br="2"[^>]*>/.exec(xml)?.[0] ?? '', /outlineLevel="1"/);
  assert.match(/<row\b[^>]*\br="4"[^>]*>/.exec(xml)?.[0] ?? '', /hidden="1"/);
  assert.match(/<col\b[^>]*\bmin="2"[^>]*>/.exec(xml)?.[0] ?? '', /outlineLevel="1"/);
});

test('hidden unused rows and columns stay hidden and far columns keep their width', async () => {
  const source = await build({ sheets: [{ name: 'S', xml: worksheet('<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/><cols><col min="40" max="40" width="22" customWidth="1"/><col min="60" max="16384" width="0" hidden="1" customWidth="1"/></cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"/></sheetData>') }] });
  const data = await readSpreadsheet(source, 'a.xlsx');
  const sheet = firstSheet(data);
  assert.equal(sheet.rowData[5].hd, 1);
  assert.ok(sheet.columnData[39].w! > 100);
  const xml = await sheetXml(await save(data));
  assert.match(xml, /<sheetFormatPr[^>]*zeroHeight="1"/);
  assert.match(xml, /<col\b[^>]*max="16384"[^>]*hidden="1"/);
  assert.match(xml, /<col\b[^>]*min="40"[^>]*width="22/);
});

test('rich text, rotation, indent, shrink, diagonal and unlocked cells survive a round trip', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('S');
  sheet.getCell('A1').value = { richText: [{ text: 'Dam', font: { bold: true, name: 'Arial', size: 11 } }, { text: '\nthuong', font: { name: 'Arial', size: 11, color: { argb: 'FFFF0000' } } }] };
  sheet.getCell('A2').value = 'xoay';
  sheet.getCell('A2').alignment = { textRotation: 45, indent: 2, horizontal: 'left', shrinkToFit: true };
  sheet.getCell('A3').value = 'doc';
  sheet.getCell('A3').alignment = { textRotation: 'vertical' };
  sheet.getCell('A3').font = { underline: 'double' };
  sheet.getCell('B1').protection = { locked: false };
  sheet.getCell('B2').value = 1;
  sheet.getCell('B2').border = { diagonal: { up: true, down: false, style: 'thin', color: { argb: 'FF000000' } } };
  const data = await readSpreadsheet(await book.xlsx.writeBuffer() as ArrayBuffer, 'a.xlsx');
  const cells = firstSheet(data).cellData;
  const styleOf = (row: number, column: number) => data.styles[cells[row][column].s as string];
  assert.equal(styleOf(1, 0).tr?.a, -45);
  assert.equal(cells[0][0].p?.body?.textRuns?.length, 2);
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(await writeWorkbookXlsx(data));
  const result = reopened.worksheets[0];
  const rich = (result.getCell('A1').value as ExcelJS.CellRichTextValue).richText;
  assert.deepEqual(rich.map((run) => [run.text, Boolean(run.font?.bold), run.font?.color?.argb]), [['Dam', true, undefined], ['\nthuong', false, 'FFFF0000']]);
  assert.deepEqual({ ...result.getCell('A2').alignment }, { horizontal: 'left', textRotation: 45, indent: 2, shrinkToFit: true });
  assert.equal(result.getCell('A3').alignment.textRotation, 'vertical');
  assert.equal(result.getCell('A3').font.underline, 'double');
  assert.equal(result.getCell('B1').protection.locked, false);
  assert.equal((result.getCell('B2').border.diagonal as { up?: boolean }).up, true);
});

test('shared formulas stored by the editor are written for every cell', async () => {
  const xml = await sheetXml(await save(blank({ 0: { 0: { v: 1, t: 2 }, 1: { f: '=A1*2', si: 'k', v: 2, t: 2 } }, 1: { 0: { v: 2, t: 2 }, 1: { si: 'k', v: 4, t: 2 } } })));
  assert.match(cellXml(xml, 'B2'), /<f>A2\*2<\/f><v>4<\/v>/);
});

test('newer functions get the prefix Excel needs and lose it on open', async () => {
  const data = blank({ 0: { 0: { v: 1, t: 2 }, 1: { f: '=XLOOKUP(1,A1:A1,A1:A1)', v: 1, t: 2 } } });
  const bytes = await writeWorkbookXlsx(data);
  assert.match(cellXml(await sheetXml(await JSZip.loadAsync(bytes)), 'B1'), /_xlfn\.XLOOKUP\(/);
  assert.equal(firstSheet(await readSpreadsheet(bytes, 'a.xlsx')).cellData[0][1].f, '=XLOOKUP(1,A1:A1,A1:A1)');
});

test('spilled arrays are written as dynamic arrays', async () => {
  const zip = await save(blank({ 0: { 0: { v: 1, t: 2 }, 1: { f: '=UNIQUE(A1:A3)', v: 1, t: 2 } } }));
  assert.match(cellXml(await sheetXml(zip), 'B1'), /cm="1"/);
  assert.match(await part(zip, 'xl/metadata.xml'), /fDynamic="1"/);
});

test('saved relationships use relative targets other readers accept', async () => {
  const zip = await save(await readSpreadsheet(await richSource(), 'a.xlsx'));
  assert.doesNotMatch(await allParts(zip, /^xl\/.*\.rels$/), /Target="\//);
});

test('an ods file with error cells opens and keeps the errors', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([['a', 'x'], [1, 2]]);
  const zip = await JSZip.loadAsync(XLSX.write({ SheetNames: ['S'], Sheets: { S: sheet } }, { type: 'array', bookType: 'ods' }));
  const content = await part(zip, 'content.xml');
  zip.file('content.xml', content.replace(/office:value-type="string"([^>]*)>\s*<text:p>x<\/text:p>/, 'office:value-type="error"$1><text:p>#N/A</text:p>'));
  assert.match(await part(zip, 'content.xml'), /value-type="error"/);
  const data = await readSpreadsheet(await zip.generateAsync({ type: 'arraybuffer' }), 'a.ods');
  assert.equal(firstSheet(data).cellData[0][1].v, '#N/A');
});

function biff5(codepage: number, text: number[]) {
  const record = (id: number, body: number[]) => [id & 255, id >> 8, body.length & 255, body.length >> 8, ...body];
  const start = [...record(0x0809, [0, 5, 5, 0, 0, 0, 0, 0]), ...record(0x0042, [codepage & 255, codepage >> 8])];
  const end = record(0x000a, []);
  const offset = start.length + 4 + 8 + end.length;
  const label = record(0x0204, [0, 0, 0, 0, 0, 0, text.length, 0, ...text]);
  return toBuffer(new Uint8Array([...start, ...record(0x0085, [offset & 255, offset >> 8, 0, 0, 0, 0, 1, 0x53]), ...end, ...record(0x0809, [0, 5, 16, 0, 0, 0, 0, 0]), ...label, ...end]));
}

test('a legacy xls file is decoded with its own codepage', async () => {
  const read = async (codepage: number, last: number) => firstSheet(await readSpreadsheet(biff5(codepage, [0x63, 0x61, 0x66, last]), 'a.xls')).cellData[0][0].v;
  assert.equal(await read(1252, 0xe9), 'café');
  assert.equal(await read(1258, 0xfd), 'cafư');
});

test('corrupt spreadsheets are reported in Vietnamese', async () => {
  const zipped = new Uint8Array(await build({ sheets: [{ name: 'S', xml: worksheet('<sheetData/>') }] }));
  const ole = new Uint8Array(3000);
  ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  for (const [name, bytes] of [['a.xlsx', zipped.slice(0, 300)], ['a.ods', zipped.slice(0, 300)], ['a.xlsb', zipped.slice(0, 300)], ['a.xls', ole]] as const) {
    await assert.rejects(readSpreadsheet(toBuffer(bytes), name), (error: Error) => /[À-ỹ]/.test(error.message) && !/undefined|Unsupported|Cannot/.test(error.message), name);
  }
});

test('html tables saved as xls honour their declared charset', async () => {
  const head = encode('<html><head><meta charset="windows-1252"></head><body><table><tr><td>qu');
  const tail = encode('</td></tr></table></body></html>');
  const bytes = new Uint8Array([...new Uint8Array(head), 0xfd, ...new Uint8Array(tail)]);
  assert.equal(firstSheet(await readSpreadsheet(toBuffer(bytes), 'a.xls')).cellData[0][0].v, 'quý');
});

test('utf-16 text without a byte order mark is recognised', async () => {
  const { readDelimitedTable } = await import('../src/lib/delimitedTable');
  const text = 'ten,so\na,1\n';
  const bytes = new Uint8Array(text.length * 2);
  [...text].forEach((letter, index) => { bytes[index * 2] = letter.charCodeAt(0); });
  assert.deepEqual(readDelimitedTable(toBuffer(bytes), 'csv').rows[0], ['ten', 'so']);
});

test('a watermark keeps the header text already on the sheet', async () => {
  const { injectXlsxWatermark } = await import('../src/lib/watermarkXlsx');
  const picture = { bytes: Uint8Array.from(atob(PNG), (letter) => letter.charCodeAt(0)), width: 10, height: 10 };
  const zip = await JSZip.loadAsync(await build({ sheets: [{ name: 'S', xml: worksheet('<sheetData/><headerFooter differentFirst="1"><oddHeader>&amp;LTrai&amp;C&amp;"Arial,Bold"Tieu de &amp;D&amp;RPhai</oddHeader><oddFooter>&amp;CChan</oddFooter></headerFooter>') }] }));
  await injectXlsxWatermark(zip, picture);
  const xml = await sheetXml(zip);
  assert.ok(xml.includes('<oddHeader>&amp;LTrai&amp;C&amp;G&amp;"Arial,Bold"Tieu de &amp;D&amp;RPhai</oddHeader><oddFooter>&amp;CChan</oddFooter><firstHeader>&amp;C&amp;G</firstHeader>'), xml);
});

test('a converted sheet name cut at 31 characters never ends with an apostrophe', async () => {
  const { delimitedToXlsx } = await import('../src/lib/delimitedToXlsx');
  const { readDelimitedTable } = await import('../src/lib/delimitedTable');
  const out = await delimitedToXlsx(readDelimitedTable(encode('a,b\n1,2\n'), 'csv'), `${'x'.repeat(30)}'y`);
  assert.match(await part(await JSZip.loadAsync(await out.blob.arrayBuffer()), 'xl/workbook.xml'), new RegExp(`name="${'x'.repeat(30)}"`));
});

test('merging Excel files accepts #REF! names and dynamic arrays', async () => {
  const { DOMParser, XMLSerializer } = await import('@xmldom/xmldom');
  Object.assign(globalThis, { DOMParser, XMLSerializer });
  const { splitExcelFile, mergeExcelFiles } = await import('../src/lib/excelFileParts');
  const broken = await build({ sheets: [{ name: 'A', xml: worksheet(`<sheetData>${cells(1)}</sheetData>`) }, { name: 'B', xml: worksheet(`<sheetData>${cells(1)}</sheetData>`) }], workbook: '<definedNames><definedName name="Cu">#REF!</definedName></definedNames>' });
  const [split] = await splitExcelFile(new File([broken], 'a.xlsx'), [[0]]);
  assert.match(await part(await JSZip.loadAsync(split), 'xl/workbook.xml'), />#REF!</);
  const dynamic = () => writeWorkbookXlsx(blank({ 0: { 0: { v: 1, t: 2 }, 1: { f: '=UNIQUE(A1:A3)', v: 1, t: 2 } } }));
  const merged = await JSZip.loadAsync(await mergeExcelFiles([new File([await dynamic()], '1.xlsx'), new File([await dynamic()], '2.xlsx')]));
  assert.match(await part(merged, 'xl/metadata.xml'), /fDynamic="1"/);
  assert.match(await part(merged, 'xl/_rels/workbook.xml.rels'), /sheetMetadata/);
});

test('files saved by different Excel builds can be merged and keep their calculation settings apart', async () => {
  const { DOMParser, XMLSerializer } = await import('@xmldom/xmldom');
  Object.assign(globalThis, { DOMParser, XMLSerializer });
  const { mergeExcelFiles } = await import('../src/lib/excelFileParts');
  const modern = (calc: string) => build({ sheets: [{ name: 'A', xml: worksheet(`<sheetData>${cells(1)}</sheetData>`) }], workbook: `<calcPr ${calc}/><extLst><ext uri="{140A7094-0E35-4892-8432-C4D2E57EDEB5}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:workbookPr chartTrackingRefBase="1"/></ext><ext uri="{D14903EA-33C4-47F7-8F05-3474C54BE107}" xmlns:w="http://schemas.microsoft.com/office/spreadsheetml/2024/workbookCompatibilityVersion"><w:version setVersion="2"/></ext></extLst>` });
  const file = async (calc: string) => new File([await modern(calc)], 'a.xlsx');
  const merged = await JSZip.loadAsync(await mergeExcelFiles([await file('calcId="191029"'), await file('calcId="171027" fullCalcOnLoad="1"')]));
  assert.equal((await part(merged, 'xl/workbook.xml')).match(/<sheet /g)?.length, 2);
  await assert.rejects(mergeExcelFiles([await file('calcId="1"'), await file('calcId="1" calcMode="manual"')]), /không tương thích/);
});

test('a watermark is not placed inside a conditional format extension', async () => {
  const { injectXlsxWatermark } = await import('../src/lib/watermarkXlsx');
  const zip = await JSZip.loadAsync(await build({ sheets: [{ name: 'S', xml: worksheet('<sheetData/><conditionalFormatting sqref="A1"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext uri="x"/></extLst></cfRule></conditionalFormatting>') }] }));
  await injectXlsxWatermark(zip, { bytes: new Uint8Array([1]), width: 10, height: 10 });
  const xml = await sheetXml(zip);
  assert.ok(xml.indexOf('</conditionalFormatting>') < xml.indexOf('<headerFooter>'), xml);
});

test('legacy spreadsheets are upgraded through the engine and fall back to the original bytes', async () => {
  const { upgradeLegacySpreadsheet } = await import('../src/lib/legacySpreadsheet');
  const book = { SheetNames: ['Một'], Sheets: { 'Một': XLSX.utils.aoa_to_sheet([[1]]) } };
  const legacy = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xls' }));
  const engine = (sheet: string) => async () => ({ files: [{ name: 'a.xlsx', blob: new Blob([await writeWorkbookXlsx(blank({ 0: { 0: { v: 1, t: 2 } } }, sheet))]) }], warnings: [] });
  const upgraded = await upgradeLegacySpreadsheet('a.xls', legacy, {}, engine('Một') as never);
  assert.deepEqual([upgraded.name, upgraded.upgraded, upgraded.bytes[0]], ['a.xlsx', true, 0x50]);
  const failures = [engine('Khác'), async () => { throw new Error('popup'); }, async () => ({ files: [], warnings: [] })];
  for (const convert of failures) {
    const result = await upgradeLegacySpreadsheet('a.xls', legacy, {}, convert as never);
    assert.deepEqual([result.name, result.upgraded, result.bytes.length], ['a.xls', false, legacy.length]);
  }
  assert.equal((await upgradeLegacySpreadsheet('a.xls', legacy)).upgraded, false);
  const aborted = async () => { throw new DOMException('stop', 'AbortError'); };
  assert.equal((await upgradeLegacySpreadsheet('a.xls', legacy, {}, aborted as never)).upgraded, false);
  await assert.rejects(upgradeLegacySpreadsheet('a.xls', legacy, { signal: AbortSignal.abort() }, aborted as never), { name: 'AbortError' });
});

test('a damaged part no longer drops the styles of the whole workbook', async () => {
  const source = await JSZip.loadAsync(await richSource());
  source.file('xl/worksheets/_rels/sheet1.xml.rels', (await part(source, 'xl/worksheets/_rels/sheet1.xml.rels')).replace('</Relationships>', `${relationship('rId9', 'comments', '/xl/comments/comment1.xml')}</Relationships>`));
  source.file('xl/comments/comment1.xml', `${HEAD}<comments ${MAIN_NS}><authors><author/></authors><commentList><comment ref="A2" authorId="0"><text><r><t>x</t></r></text></comment></commentList></comments>`);
  source.file('xl/worksheets/sheet1.xml', (await part(source, 'xl/worksheets/sheet1.xml')).replace('<c r="A2">', '<c r="A2" s="1">'));
  const data = await readSpreadsheet(await source.generateAsync({ type: 'arraybuffer' }), 'a.xlsx');
  assert.ok(data.styles[firstSheet(data).cellData[1][0].s as string]?.ff);
});
