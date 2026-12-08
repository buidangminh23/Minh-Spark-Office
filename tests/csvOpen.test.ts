import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptySheet, exportSheetToCsv, importSpreadsheet } from '../src/lib/xlsxConvert';
import { columnDotUsage, inferDelimitedRows } from '../src/lib/delimitedTable';
import type { WorkbookData } from '../src/lib/sheetTypes';

const csvSheet = async (text: string | Uint8Array, name = 'data.csv') => {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const wb = await importSpreadsheet(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, name);
  const sheet = wb.sheets[wb.sheetOrder[0]];
  const pattern = (r: number, c: number) => wb.styles[sheet.cellData[r][c].s as string]?.n?.pattern;
  return { wb, sheet, pattern };
};

test('opening a CSV types grouped numbers, percentages and dates and keeps codes as text', async () => {
  const { sheet, pattern } = await csvSheet('code,qty,amount,share,iso,vn\n007,"1,234","1,234.50",50%,2026-01-05,25/12/2026\n12345678901234567890,2,3,4%,x,y\n');
  assert.deepEqual(sheet.cellData[1][0], { v: '007', t: 1 });
  assert.deepEqual(sheet.cellData[2][0], { v: '12345678901234567890', t: 1 });
  assert.equal(sheet.cellData[1][1].v, 1234);
  assert.equal(pattern(1, 1), '#,##0');
  assert.equal(sheet.cellData[1][2].v, 1234.5);
  assert.equal(pattern(1, 2), '#,##0.00');
  assert.equal(sheet.cellData[1][3].v, 0.5);
  assert.equal(pattern(1, 3), '0%');
  assert.equal(sheet.cellData[1][4].v, 46027);
  assert.equal(pattern(1, 4), 'yyyy-mm-dd');
  assert.equal(sheet.cellData[1][5].v, 46381);
  assert.equal(sheet.cellData[1][5].t, 2);
  assert.equal(pattern(1, 5), 'dd/mm/yyyy');
});

test('a semicolon CSV reads one column of dot-grouped numbers consistently', async () => {
  const { sheet } = await csvSheet('ten;tien;do\nA;1.234;1.234\nB;1.234.567;2.5\nC;12,5;0.125\n');
  assert.deepEqual([1, 2, 3].map((r) => sheet.cellData[r][1].v), [1234, 1234567, 12.5]);
  assert.deepEqual([1, 2, 3].map((r) => sheet.cellData[r][2].v), [1.234, 2.5, 0.125]);
  const lone = await csvSheet('a,b\n1.500,x\n');
  assert.deepEqual(lone.sheet.cellData[1][0], { v: '1.500', t: 1 });
});

test('column dot usage needs proof before it reads an ambiguous value as a number', () => {
  assert.equal(columnDotUsage(['1.234', '1.234.567'], ';'), 'thousands');
  assert.equal(columnDotUsage(['1.234', '1.234.567'], ','), undefined);
  assert.equal(columnDotUsage(['1.234', '2.5'], ','), 'decimal');
  assert.equal(columnDotUsage(['1.234', '5.678'], ';'), undefined);
  assert.equal(columnDotUsage(['1.234.567', '2.5'], ';'), undefined);
  const typed = inferDelimitedRows([['1.234'], ['1.234.567']], 1, ';');
  assert.deepEqual(typed.map((row) => row[0]), [{ kind: 'number', value: 1234, format: '#,##0' }, { kind: 'number', value: 1234567, format: '#,##0' }]);
});

test('CSV files in UTF-16 and Windows-1258 open without mojibake', async () => {
  const text = 'Họ tên,Thành phố\nNguyễn Đình,Đà Nẵng\n';
  const utf16 = new Uint8Array(2 + text.length * 2);
  utf16.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    utf16[2 + i * 2] = text.charCodeAt(i) & 0xff;
    utf16[3 + i * 2] = text.charCodeAt(i) >> 8;
  }
  const wide = await csvSheet(utf16);
  assert.equal(wide.sheet.cellData[0][0].v, 'Họ tên');
  assert.equal(wide.sheet.cellData[1][1].v, 'Đà Nẵng');
  const legacy = await csvSheet(new Uint8Array([0x54, 0x50, 0x2c, 0x78, 0x0a, 0xd0, 0xe0, 0x20, 0x4e, 0xe3, 0xde, 0x6e, 0x67, 0x2c, 0x31, 0x0a]));
  assert.equal(legacy.sheet.cellData[1][0].v, 'Đà Nẵng');
  assert.equal(legacy.sheet.cellData[1][1].v, 1);
});

test('numeric cells survive a CSV export and re-import as numbers', async () => {
  const source = emptySheet('S1');
  source.cellData = {
    0: { 0: { v: 'k', t: 1 }, 1: { v: 'v', t: 1 } },
    1: { 0: { v: 1234.567, t: 2, s: 'g' }, 1: { v: 1235, t: 2, s: 'm' } },
    2: { 0: { v: 0.505, t: 2, s: 'p' }, 1: { v: 46381, t: 2, s: 'd' } },
    3: { 0: { v: '007', t: 1 }, 1: { v: 1, t: 3 } },
  } as WorkbookData['sheets'][string]['cellData'];
  const wb: WorkbookData = {
    id: 'wb', name: 'wb', appVersion: '0', locale: 'viVN', sheetOrder: [source.id], sheets: { [source.id]: source },
    styles: { g: { n: { pattern: '#,##0' } }, m: { n: { pattern: '$#,##0.00' } }, p: { n: { pattern: '0%' } }, d: { n: { pattern: 'dd/mm/yyyy' } } },
  };
  const text = await exportSheetToCsv(source, wb).text();
  assert.equal(text, 'k,v\r\n1234.567,1235\r\n50.5%,25/12/2026\r\n007,TRUE');
  const { sheet } = await csvSheet(text);
  const numeric = [sheet.cellData[1][0], sheet.cellData[1][1], sheet.cellData[2][0], sheet.cellData[2][1]];
  assert.deepEqual(numeric.map((cell) => cell.v), [1234.567, 1235, 0.505, 46381]);
  assert.ok(numeric.every((cell) => cell.t === 2));
  assert.deepEqual(sheet.cellData[3][0], { v: '007', t: 1 });
  assert.deepEqual(sheet.cellData[3][1], { v: 1, t: 3 });
});
