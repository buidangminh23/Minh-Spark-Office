import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { convertOfficeFile } from '../src/lib/officeConversion';
import { readSpreadsheet } from '../src/lib/xlsxCodec';
import type { CellStyle, WorkbookData } from '../src/lib/sheetTypes';

Object.assign(globalThis, { DOMParser, XMLSerializer });

async function source() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Số liệu & "A"', { properties: { defaultRowHeight: 18 } });
  sheet.columns = [{ width: 14 }, { width: 22.5 }, { width: 8, hidden: true }, { width: 30 }];
  sheet.getCell('A1').value = 'Tiêu đề';
  sheet.getCell('A1').style = {
    font: { name: 'Times New Roman', size: 14, bold: true, italic: true, underline: 'double', strike: true, color: { argb: 'FFC00000' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } },
    border: { left: { style: 'thin', color: { argb: 'FF00B050' } }, right: { style: 'medium' }, top: { style: 'double', color: { argb: 'FF0000FF' } }, bottom: { style: 'mediumDashDot', color: { argb: 'FFFF0000' } } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true, indent: 2, textRotation: 45 },
  };
  sheet.getCell('B1').value = 46300;
  sheet.getCell('B1').numFmt = 'dd/mm/yyyy';
  sheet.getCell('B2').value = 1234567.891;
  sheet.getCell('B2').numFmt = '#,##0.00 "₫"';
  sheet.getCell('B3').value = 0.25;
  sheet.getCell('B3').numFmt = '0.00%';
  sheet.getCell('A2').value = 7;
  sheet.getCell('A3').value = { formula: 'A2*2', result: 14 };
  sheet.getCell('A3').font = { name: 'Calibri', size: 11, bold: true };
  sheet.getCell('D5').fill = { type: 'pattern', pattern: 'lightGrid', fgColor: { argb: 'FFFFFF00' }, bgColor: { argb: 'FF00FFFF' } };
  sheet.getCell('D9').border = { top: { style: 'thin' } };
  sheet.mergeCells('A7:B8');
  sheet.getCell('A7').value = 'Gộp';
  sheet.getCell('A7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } };
  sheet.getRow(1).height = 40;
  sheet.getRow(4).hidden = true;
  sheet.getRow(4).height = 20;
  book.addWorksheet('Trống').getColumn(2).width = 40;
  return new File([await book.xlsx.writeBuffer() as ArrayBuffer], 'nguon.xlsx');
}

const convert = async (file: File, target: string) => {
  const result = await convertOfficeFile(file, target);
  return { file: new File([result.files[0].blob], result.files[0].name), warnings: result.warnings };
};

type Raw = { type: number; data: DataView };
function records(bytes: Uint8Array): Raw[] {
  const found: Raw[] = [];
  const next = { at: 0 };
  const varint = (limit: number) => {
    let result = 0;
    for (let index = 0; index < limit; index += 1) {
      const byte = bytes[next.at];
      next.at += 1;
      result += (byte % 128) * 128 ** index;
      if (byte < 128) break;
    }
    return result;
  };
  while (next.at < bytes.length) {
    const type = varint(2);
    const size = varint(4);
    found.push({ type, data: new DataView(bytes.buffer, bytes.byteOffset + next.at, size) });
    next.at += size;
  }
  assert.equal(next.at, bytes.length);
  return found;
}
const between = (list: Raw[], begin: number, end: number) => list.slice(list.findIndex((item) => item.type === begin) + 1, list.findIndex((item) => item.type === end));
const wide = (data: DataView, at: number) => Array.from({ length: data.getUint32(at, true) }, (_, index) => String.fromCharCode(data.getUint16(at + 4 + index * 2, true))).join('');
const rgb = (data: DataView, at: number) => (data.getUint8(at) === 5 ? [4, 5, 6].map((step) => data.getUint8(at + step).toString(16).padStart(2, '0')).join('') : null);

test('xlsb holds fonts, fills, borders, alignment, number formats, widths and heights as BIFF12 records', async () => {
  const { file, warnings } = await convert(await source(), 'xlsb');
  assert.match(warnings[0], /kiểu ô, định dạng số và độ rộng cột/);
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const styles = records(await zip.file('xl/styles.bin')!.async('uint8array'));
  const formats = new Map(between(styles, 615, 616).map(({ data }) => [data.getUint16(0, true), wide(data, 2)]));
  const fonts = between(styles, 611, 612).map(({ data }) => data);
  const fills = between(styles, 603, 604).map(({ data }) => data);
  const borders = between(styles, 613, 614).map(({ data }) => data);
  const xfs = between(styles, 617, 618).map(({ data }) => data);
  for (const [begin, list] of [[611, fonts], [603, fills], [613, borders], [617, xfs]] as const) assert.equal(styles.find((item) => item.type === begin)!.data.getUint32(0, true), list.length);
  assert.ok(fills.every((data) => data.byteLength === 68) && borders.every((data) => data.byteLength === 51) && xfs.every((data) => data.byteLength === 16));
  const sheet = records(await zip.file('xl/worksheets/sheet1.bin')!.async('uint8array'));
  const cells = new Map<string, number>();
  const rows = new Map<number, DataView>();
  let row = -1;
  for (const { type, data } of between(sheet, 145, 146)) {
    if (type === 0) { row = data.getUint32(0, true); rows.set(row, data); continue; }
    assert.ok(type >= 1 && type <= 7);
    cells.set(`${row},${data.getUint32(0, true)}`, data.getUint32(4, true));
  }
  assert.deepEqual([...rows.keys()], [...rows.keys()].sort((a, b) => a - b));
  const xf = (row: number, column: number) => xfs[cells.get(`${row},${column}`)!];
  const head = xf(0, 0);
  const font = fonts[head.getUint16(4, true)];
  assert.deepEqual([font.getUint16(0, true), font.getUint16(2, true), font.getUint16(4, true), font.getUint8(8), rgb(font, 12), wide(font, 21)], [280, 10, 700, 2, 'c00000', 'Times New Roman']);
  const fill = fills[head.getUint16(6, true)];
  assert.deepEqual([fill.getUint32(0, true), rgb(fill, 4)], [1, '1f4e79']);
  const border = borders[head.getUint16(8, true)];
  assert.deepEqual([1, 11, 21, 31].map((at) => border.getUint8(at)), [6, 10, 1, 2]);
  assert.deepEqual([3, 13, 23, 33].map((at) => rgb(border, at)), ['0000ff', 'ff0000', '00b050', null]);
  assert.deepEqual([head.getUint8(10), head.getUint8(11), head.getUint16(12, true) & 0x7f], [45, 2, 2 | 1 << 3 | 1 << 6]);
  assert.equal(formats.get(xf(0, 1).getUint16(2, true)), 'dd/mm/yyyy');
  assert.equal(formats.get(xf(1, 1).getUint16(2, true)), '#,##0.00 "₫"');
  assert.equal(xf(2, 1).getUint16(2, true), 10);
  assert.deepEqual([fills[xf(4, 3).getUint16(6, true)].getUint32(0, true), rgb(fills[xf(4, 3).getUint16(6, true)], 12)], [15, '00ffff']);
  assert.ok(cells.has('8,3'));
  assert.deepEqual([rows.get(0)!.getUint16(8, true), rows.get(0)!.getUint8(11) & 0x20, rows.get(3)!.getUint8(11) & 0x10], [800, 0x20, 0x10]);
  const columns = between(sheet, 390, 391).map(({ data }) => [data.getUint32(0, true), data.getUint32(8, true) / 256, data.getUint16(16, true) & 1]);
  assert.deepEqual(columns.slice(0, 4), [[0, 14, 0], [1, 22.5, 0], [2, 8, 1], [3, 30, 0]]);
  assert.equal(between(sheet, 177, 178).length, 1);
});

const styleAt = (book: WorkbookData, row: number, column: number): CellStyle => {
  const cell = book.sheets[book.sheetOrder[0]].cellData[row]?.[column];
  return (typeof cell?.s === 'string' ? book.styles[cell.s] : cell?.s ?? {}) as CellStyle;
};
const assertLooks = (book: WorkbookData, format = 'dd/mm/yyyy') => {
  const head = styleAt(book, 0, 0);
  assert.deepEqual([head.ff, head.fs, head.bl, head.it, head.ul?.s, head.st?.s, head.cl?.rgb, head.bg?.rgb], ['Times New Roman', 14, 1, 1, 1, 1, '#C00000', '#1F4E79']);
  assert.deepEqual([head.bd?.l?.cl?.rgb, head.bd?.t?.s, head.bd?.b?.cl?.rgb], ['#00B050', 7, '#FF0000']);
  assert.deepEqual([head.ht, head.vt, head.tb], [2, 2, 3]);
  assert.equal(styleAt(book, 0, 1).n?.pattern, format);
  assert.match(styleAt(book, 1, 1).n?.pattern ?? '', /#,##0\.00.*₫/);
  assert.equal(styleAt(book, 6, 0).bg?.rgb, '#FFC7CE');
  assert.equal(styleAt(book, 8, 3).bd?.t?.s, 1);
  const sheet = book.sheets[book.sheetOrder[0]];
  assert.deepEqual([sheet.columnData[0].w, sheet.columnData[3].w, sheet.columnData[2].hd], [98, 210, 1]);
  assert.equal(sheet.rowData[3].hd, 1);
  assert.ok(Math.abs((sheet.rowData[0].h ?? 0) - 53) <= 1);
  assert.deepEqual(sheet.mergeData.map(({ startRow, endRow, startColumn, endColumn }) => [startRow, endRow, startColumn, endColumn]), [[6, 7, 0, 1]]);
};

test('the built-in xlsb reader and the xlsb to xlsx conversion show the styles', async () => {
  const { file } = await convert(await source(), 'xlsb');
  assertLooks(await readSpreadsheet(await file.arrayBuffer(), 'a.xlsb'));
  const back = await convert(file, 'xlsx');
  assertLooks(await readSpreadsheet(await back.file.arrayBuffer(), 'a.xlsx'));
});

test('Excel 2003 XML holds styles, widths and heights and shows them when it is opened', async () => {
  const { file } = await convert(await source(), 'xml');
  const text = await file.text();
  const document = new DOMParser().parseFromString(text, 'application/xml') as unknown as Document;
  const all = (parent: Pick<Element, 'getElementsByTagName'>, name: string) => Array.from(parent.getElementsByTagName(name)) as Element[];
  const sheet = all(document, 'Worksheet')[0];
  const cell = (row: number, column: number) => all(all(sheet, 'Row').find((item) => item.getAttribute('ss:Index') === String(row))!, 'Cell').find((item) => item.getAttribute('ss:Index') === String(column))!;
  const style = (row: number, column: number) => all(document, 'Style').find((item) => item.getAttribute('ss:ID') === cell(row, column).getAttribute('ss:StyleID'))!;
  const head = style(1, 1);
  const read = (parent: Element, name: string, ...names: string[]) => names.map((item) => all(parent, name)[0].getAttribute(`ss:${item}`));
  assert.deepEqual(read(head, 'Font', 'FontName', 'Size', 'Bold', 'Italic', 'Underline', 'StrikeThrough', 'Color'), ['Times New Roman', '14', '1', '1', 'Double', '1', '#C00000']);
  assert.deepEqual(read(head, 'Interior', 'Color', 'Pattern'), ['#1F4E79', 'Solid']);
  assert.deepEqual(read(head, 'Alignment', 'Horizontal', 'Vertical', 'WrapText', 'Indent', 'Rotate'), ['Center', 'Center', '1', '2', '45']);
  assert.deepEqual(all(head, 'Border').map((item) => ['Position', 'LineStyle', 'Weight', 'Color'].map((name) => item.getAttribute(`ss:${name}`) || null)), [['Bottom', 'DashDot', '2', '#FF0000'], ['Left', 'Continuous', '1', '#00B050'], ['Right', 'Continuous', '2', null], ['Top', 'Double', '3', '#0000FF']]);
  assert.deepEqual(read(style(1, 2), 'NumberFormat', 'Format'), ['dd/mm/yyyy']);
  assert.deepEqual(read(style(2, 2), 'NumberFormat', 'Format'), ['#,##0.00 "₫"']);
  assert.equal(cell(3, 1).getAttribute('ss:Formula'), '=R[-1]C*2');
  assert.deepEqual(all(sheet, 'Column').slice(0, 2).map((item) => item.getAttribute('ss:Width')), ['73.5', '118.13']);
  assert.equal(all(sheet, 'Row')[0].getAttribute('ss:Height'), '40');
  assert.equal(cell(7, 1).getAttribute('ss:MergeAcross'), '1');
  assert.equal(cell(7, 2), undefined);
  const opened = await convert(file, 'xlsx');
  const book = await readSpreadsheet(await opened.file.arrayBuffer(), 'a.xlsx');
  assertLooks(book);
  assert.equal(book.sheets[book.sheetOrder[0]].cellData[2][0].f, '=A2*2');
});

test('styles written by Excel 2003 itself are read, including inheritance, spans and merged borders', async () => {
  const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Bottom"/><Font ss:FontName="Calibri" ss:Size="11" ss:Color="#000000"/></Style><Style ss:ID="s62" ss:Name="Good"><Font ss:FontName="Calibri" ss:Size="11" ss:Color="#006100" ss:Bold="1"/><Interior ss:Color="#C6EFCE" ss:Pattern="Solid"/></Style><Style ss:ID="s63" ss:Parent="s62"><NumberFormat ss:Format="Short Date"/><Borders><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style></Styles><Worksheet ss:Name="T"><Table ss:DefaultRowHeight="15"><Column ss:Width="105"/><Column ss:Index="3" ss:Width="52.5" ss:Span="1"/><Row ss:Height="30" ss:AutoFitHeight="0"><Cell ss:StyleID="s63" ss:MergeAcross="1"><Data ss:Type="DateTime">2026-12-23T00:00:00.000</Data></Cell></Row></Table></Worksheet></Workbook>`;
  const { file } = await convert(new File([xml], 'a.xml'), 'xlsx');
  const book = await readSpreadsheet(await file.arrayBuffer(), 'a.xlsx');
  const style = styleAt(book, 0, 0);
  assert.deepEqual([style.bl, style.cl?.rgb, style.bg?.rgb, style.n?.pattern], [1, '#006100', '#C6EFCE', 'dd/mm/yyyy']);
  assert.equal(styleAt(book, 0, 1).bd?.r?.s, 1);
  const sheet = book.sheets[book.sheetOrder[0]];
  assert.deepEqual([sheet.columnData[0].w, sheet.columnData[2].w, sheet.columnData[3].w, sheet.rowData[0].h], [140, 70, 70, 40]);
  assert.equal(sheet.cellData[0][0].v, 46379);
});
