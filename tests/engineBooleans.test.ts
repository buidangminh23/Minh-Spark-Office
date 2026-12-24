import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as CFB from 'cfb';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { carrySourceBooleans } from '../src/lib/engineBooleans.ts';
import { localizeXls, repairEngineXls } from '../src/lib/xlsEngineSource.ts';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const workbook = (cells: Record<string, XLSX.CellObject>, bookType: XLSX.BookType) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, { '!ref': 'A1:C3', ...cells }, 'Vật tư');
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType }));
};
const flag = (v: boolean, f?: string): XLSX.CellObject => ({ t: 'b', v, ...(f && { f }) });
const number = (v: number, f?: string): XLSX.CellObject => ({ t: 'n', v, ...(f && { f }) });
const read = (bytes: Uint8Array) => XLSX.read(bytes, { type: 'array', cellNF: true }).Sheets['Vật tư'];
const kinds = (sheet: XLSX.WorkSheet, addresses: string[]) => addresses.map((address) => [sheet[address].t, sheet[address].v, sheet[address].f]);
const expected = [['b', true, undefined], ['b', false, '1=2'], ['n', 1, undefined]];
const engineCells = { A1: number(1, 'TRUE()'), B2: number(0, '1=2'), C3: number(1) };

test('logical values the engine turned into numbers or formulas are restored from the source', async () => {
  const source = workbook({ A1: flag(true), B2: flag(false, '1=2'), C3: number(1) }, 'xlsx');
  for (const format of ['xlsx', 'ods'] as const) {
    const bytes = await carrySourceBooleans(workbook(engineCells, format) as Uint8Array<ArrayBuffer>, format, source, 'xlsx');
    assert.deepEqual(kinds(read(bytes), ['A1', 'B2', 'C3']), expected, format);
  }
  const plain = workbook({ A1: flag(true), C3: number(1) }, 'biff8');
  const upgraded = await carrySourceBooleans(workbook({ A1: number(1, 'TRUE()'), C3: number(1) }, 'xlsx') as Uint8Array<ArrayBuffer>, 'xlsx', plain, 'xls');
  assert.deepEqual(kinds(read(upgraded), ['A1', 'C3']), [expected[0], expected[2]]);
});

test('repeated ods cells and rows do not shift the restored logical values', async () => {
  const source = workbook({ C3: flag(true), A3: flag(false) }, 'xlsx');
  const zip = new JSZip();
  const cell = '<table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>';
  zip.file('content.xml', `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><table:table table:name="Vật tư"><table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="3"/></table:table-row><table:table-row>${cell}<table:table-cell/>${cell}</table:table-row></table:table></office:document-content>`);
  const bytes = await carrySourceBooleans(await zip.generateAsync({ type: 'uint8array' }) as Uint8Array<ArrayBuffer>, 'ods', source, 'xlsx');
  const xml = await (await JSZip.loadAsync(bytes)).file('content.xml')!.async('string');
  assert.deepEqual([...xml.matchAll(/office:boolean-value="(\w+)"[^>]*><text:p>(\w+)</g)].map(([, value, text]) => [value, text]), [['false', 'FALSE'], ['true', 'TRUE']]);
});

test('logical cells of an xls file are drawn as TRUE and FALSE without touching numbers', async () => {
  const sheet = read(await localizeXls(workbook({ A1: flag(true), B2: flag(false), C3: number(1) }, 'biff8'), true));
  assert.deepEqual(['A1', 'B2', 'C3'].map((address) => [sheet[address].t, sheet[address].w]), [['n', 'TRUE'], ['n', 'FALSE'], ['n', '1']]);
  const kept = read(await localizeXls(workbook({ A1: flag(true) }, 'biff8'), false));
  assert.deepEqual([kept.A1.t, kept.A1.z], ['b', 'General']);
});

test('a plain logical cell written as a formula becomes a plain cell again in the xls file', async () => {
  const record = (type: number, data: number[]) => [type & 255, type >> 8, data.length, 0, ...data];
  const bof = record(0x809, [0, 6, 5, 0]);
  const heads = (at: number) => [...bof, ...record(0x85, [at, 0, 0, 0, 0, 0, 1, 0, 83]), ...record(0x0a, [])];
  const sheet = [...bof, ...record(6, [0, 0, 0, 0, 15, 0, 1, 0, 1, 0, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 2, 0, 0x1d, 1]), ...record(0x0a, [])];
  const file = CFB.utils.cfb_new();
  CFB.utils.cfb_add(file, '/Workbook', Uint8Array.from([...heads(heads(0).length), ...sheet]));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, { '!ref': 'A1', A1: flag(true) }, 'S');
  const original = { bytes: new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), extension: 'xlsx' };
  const bytes = await repairEngineXls(Uint8Array.from(CFB.write(file, { type: 'array', fileType: 'cfb' }) as number[]), undefined, undefined, original);
  const { A1 } = XLSX.read(bytes, { type: 'array' }).Sheets.S;
  assert.deepEqual([A1.t, A1.v, A1.f], ['b', true, undefined]);
});
