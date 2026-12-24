import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as XLSX from 'xlsx';
import { convertOfficeFile } from '../src/lib/officeConversion.ts';
import { hiddenCellsList, markOdsHiddenLines } from '../src/lib/hiddenCells.ts';

Object.assign(globalThis, { DOMParser, XMLSerializer });

function priceList() {
  const sheet = XLSX.utils.aoa_to_sheet([['Tên', 'GIAVON', 'Giá bán', 'Ghi chú'], ['Giấy', 50, 75, 'a'], ['LUONG', 1, 2, 'b'], ['Mực', 60, 90, 'c'], ['Gộp', null, null, 'd']]);
  sheet['!cols'] = [{ wch: 10 }, { wch: 10, hidden: true }, { wch: 20 }];
  sheet['!rows'] = [{}, {}, { hidden: true }];
  sheet['!merges'] = [XLSX.utils.decode_range('B5:C5'), XLSX.utils.decode_range('D2:D4')];
  sheet.B5 = { t: 's', v: 'TONG' };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Giá');
  return new File([XLSX.write(book, { type: 'array', bookType: 'xlsx', cellStyles: true })], 'bang-gia.xlsx');
}

test('hidden rows and columns stay out of page targets and are named in a warning', async () => {
  for (const target of ['html', 'md', 'docx']) {
    const { files, warnings } = await convertOfficeFile(priceList(), target);
    assert.ok(warnings.includes('Đã bỏ hàng và cột đang ẩn trong tệp gốc: Giá (3:3, B:B).'), target);
    if (target === 'docx') continue;
    const text = await files[0].blob.text();
    assert.doesNotMatch(text, /GIAVON|LUONG/, target);
    for (const shown of ['Giá bán', 'Mực', 'TONG']) assert.ok(text.includes(shown), `${target} ${shown}`);
  }
  const html = await (await convertOfficeFile(priceList(), 'html')).files[0].blob.text();
  const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) => [...row.matchAll(/<t[dh] colspan="(\d+)" rowspan="(\d+)"[^>]*>(.*?)<\/t[dh]>/gs)].map(([, columns, lines, cell]) => `${cell.replace(/<[^>]+>/g, '')}:${columns}x${lines}`));
  assert.deepEqual(rows, [['Tên:1x1', 'Giá bán:1x1', 'Ghi chú:1x1'], ['Giấy:1x1', '75:1x1', 'a:1x2'], ['Mực:1x1', '90:1x1'], ['Gộp:1x1', 'TONG:1x1', 'd:1x1']]);
});

test('data targets keep hidden cells with a warning and workbook targets keep them hidden', async () => {
  for (const target of ['csv', 'txt', 'json', 'slk']) {
    const { files, warnings } = await convertOfficeFile(priceList(), target);
    assert.match(await files[0].blob.text(), /GIAVON[\s\S]*LUONG/, target);
    assert.ok(warnings.includes('Kết quả gồm cả hàng và cột đang ẩn trong tệp gốc: Giá (3:3, B:B).'), target);
  }
  const { files, warnings } = await convertOfficeFile(priceList(), 'xlsb');
  const sheet = Object.values(XLSX.read(await files[0].blob.arrayBuffer(), { cellStyles: true }).Sheets)[0];
  assert.ok(sheet['!rows']![2].hidden && sheet['!cols']![1].hidden && sheet.B1.v === 'GIAVON');
  assert.ok(!warnings.some((warning) => warning.includes('đang ẩn')));
});

test('OpenDocument visibility marks hidden and filtered lines', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 1, 1]]), 'A');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1]]), 'B');
  markOdsHiddenLines('<table:table table:name="A"><table:table-column/><table:table-column table:visibility="collapse" table:number-columns-repeated="2"/><table:table-row/><table:table-row table:visibility="filter"/><table:table-row/><table:table-row table:visibility="collapse" table:number-rows-repeated="1048573"/></table:table><table:table table:name="B"><table:table-row/></table:table>', book);
  assert.equal(hiddenCellsList(book), 'A (2:2, 4:4, B:C)');
});
