import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { laterComparisons, dateReader } from '../src/lib/dateSystem1904';
import type { SheetData, WorkbookData } from '../src/lib/sheetTypes';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const RULES = `<autoFilter ref="A1:C11"><filterColumn colId="0"><customFilters><customFilter operator="greaterThan" val="44566"/></customFilters></filterColumn><filterColumn colId="1"><customFilters><customFilter operator="greaterThan" val="44566"/></customFilters></filterColumn></autoFilter>${[
  ['A2:A11', '<cfRule type="cellIs" priority="1" operator="between"><formula>44564</formula><formula>44568</formula></cfRule>'],
  ['B2:B11', '<cfRule type="cellIs" priority="2" operator="greaterThan"><formula>44568</formula></cfRule>'],
  ['C2:C11', '<cfRule type="expression" priority="3"><formula>AND($C2&gt;=44564,C2&lt;=DATE(2026,1,8),B2&gt;44566)</formula></cfRule>'],
  ['C2:C11', '<cfRule type="colorScale" priority="4"><colorScale><cfvo type="num" val="44564"/><cfvo type="percent" val="90"/><color rgb="FFFFFFFF"/><color rgb="FF63BE7B"/></colorScale></cfRule>'],
].map(([ref, rule]) => `<conditionalFormatting sqref="${ref}">${rule}</conditionalFormatting>`).join('')}<dataValidations count="1"><dataValidation type="date" operator="greaterThan" sqref="A2:A11"><formula1>44562</formula1></dataValidation></dataValidations>`;

async function book(flag: '1' | 'true' | '0'): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.properties.date1904 = true;
  const sheet = workbook.addWorksheet('S');
  sheet.addRow(['Ngày', 'Số', 'Hạn', 'Còn']);
  for (let day = 2; day < 12; day += 1) {
    sheet.addRow([new Date(Date.UTC(2026, 0, day)), 44560 + day, new Date(Date.UTC(2026, 0, day)), { formula: `IF(A${day}>44566,1,0)`, result: day > 6 ? 1 : 0 }]);
    for (const column of ['A', 'C']) sheet.getCell(`${column}${day}`).numFmt = 'dd/mm/yyyy';
  }
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  zip.file('xl/worksheets/sheet1.xml', xml.replace('</sheetData>', `</sheetData>${RULES}`));
  const main = await zip.file('xl/workbook.xml')!.async('string');
  assert.match(main, /date1904="1"/);
  zip.file('xl/workbook.xml', main.replace('date1904="1"', `date1904="${flag}"`));
  return zip.generateAsync({ type: 'arraybuffer' });
}

const written = async (data: WorkbookData) => (await (await JSZip.loadAsync(await writeWorkbookXlsx(data))).file('xl/worksheets/sheet1.xml')!.async('string'));

for (const flag of ['1', 'true'] as const) {
  test(`rules of a 1904 workbook follow its dates (${flag})`, async () => {
    const data = await readSpreadsheet(await book(flag), 'a.xlsx');
    const sheet = data.sheets[data.sheetOrder[0]];
    assert.equal(sheet.cellData[4][0].v, 46027);
    assert.equal(sheet.cellData[4][1].v, 44565);
    assert.equal(sheet.cellData[4][3].f, '=IF(A5>46028,1,0)');
    const resources = JSON.stringify(data.resources);
    assert.match(resources, /\[46026,46030\]/);
    const xml = await written(data);
    for (const expected of ['<formula>46026</formula><formula>46030</formula>', '<formula>44568</formula>', '<formula>AND($C2&gt;=46026,C2&lt;=DATE(2026,1,8),B2&gt;44566)</formula>', '<formula1>46024</formula1>']) assert.ok(xml.includes(expected), expected);
    assert.match(xml, /<cfvo[^>]*val="46026"/);
    assert.match(xml, /<cfvo[^>]*val="90"/);
    assert.deepEqual([...xml.matchAll(/<customFilter\b[^>]*val="(\d+)"/g)].map((item) => item[1]), ['46028', '44566']);
  });
}

test('rules of a 1900 workbook keep their numbers', async () => {
  const xml = await written(await readSpreadsheet(await book('0'), 'a.xlsx'));
  assert.ok(xml.includes('<formula>44564</formula><formula>44568</formula>'));
  assert.match(xml, /val="44566"/);
});

test('only literals compared with dates are moved', () => {
  const pattern = { n: { pattern: 'dd/mm/yyyy' } };
  const sheet = { id: 's', name: 'My sheet', rowCount: 100, columnCount: 26, cellData: { 1: { 0: { v: 46024, t: 2, s: 'd' }, 1: { v: 5, t: 2 } }, 2: { 0: { v: 46025, t: 2, s: 'd' } } }, rowData: {}, columnData: {}, mergeData: [] } as unknown as SheetData;
  const data = { sheetOrder: ['s'], sheets: { s: sheet }, styles: { d: pattern } } as unknown as WorkbookData;
  const move = (formula: string) => laterComparisons(formula, data, { sheet, range: { startRow: 1, endRow: 2, startColumn: 0, endColumn: 0 } }, dateReader(data));
  for (const [before, after] of [
    ['A2>44562', 'A2>46024'], ['44562 <= $A2', '46024 <= $A2'], ["'My sheet'!A2=44562", "'My sheet'!A2=46024"], ['MAX(A2:A3)>44562', 'MAX(A2:A3)>46024'], ['OR(A2<44562,INT(A2)=44563)', 'OR(A2<46024,INT(A2)=46025)'],
    ['B2>44562', 'B2>44562'], ['A2-B2>30', 'A2-B2>30'], ['TODAY()-A2>30', 'TODAY()-A2>30'], ['A2>"44562"', 'A2>"44562"'], ['A2>44562*2', 'A2>44562*2'], ['Khác!A2>44562', 'Khác!A2>44562'], ['YEAR(A2)=2026', 'YEAR(A2)=2026'],
  ]) assert.equal(move(before), after);
});
