import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import CFB from 'cfb';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { resolveExcelCompat } from '../src/lib/excelCompat';
import { convertFile } from '../src/lib/fileConversion';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import { fromBase64, readVbaProject } from '../src/lib/vbaProject';
import { mergeLegacyWorkbook } from '../src/lib/legacySpreadsheet';

const utf8 = (text: string) => new TextEncoder().encode(text);
const book = () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Tên', 'Số'], ['Quý', 42]]), 'Dữ liệu');
  return wb;
};
const binary = (bookType: XLSX.BookType) => new Uint8Array(XLSX.write(book(), { type: 'array', bookType }));
const open = async (name: string, bytes: Uint8Array) => {
  const file = await resolveExcelCompat(name, bytes);
  return { ...file, data: await readSpreadsheet(file.bytes.buffer, file.name) };
};
const cells = (data: Awaited<ReturnType<typeof readSpreadsheet>>) => data.sheets[data.sheetOrder[0]].cellData;
const text = (data: Awaited<ReturnType<typeof readSpreadsheet>>) => Object.values(cells(data)).map((row) => Object.values(row ?? {}).map((cell) => cell.v).join(' = ')).join('\n');

test('binary Excel variants open with their data', async () => {
  for (const extension of ['xla', 'xlk', 'xlm', 'xlw']) {
    for (const type of ['biff8', 'biff5'] as const) {
      const { name, data } = await open(`Sổ.${extension}`, binary(type));
      assert.equal(name, 'Sổ.xls');
      assert.equal(cells(data)[1][1].v, 42, `${extension} ${type}`);
    }
  }
});

test('an Excel 4 macro sheet opens', async () => {
  const bytes = binary('biff4');
  bytes[6] = 0x40;
  const { data } = await open('macro.xlm', bytes);
  assert.equal(cells(data)[1][1].v, 42);
});

test('a backup of a modern workbook opens by its content', async () => {
  for (const [type, extension] of [['xlsx', 'xlsx'], ['xlsm', 'xlsm'], ['xlsb', 'xlsb']] as const) {
    const { name, data } = await open('Backup of Sổ.xlk', binary(type));
    assert.equal(name, `Backup of Sổ.${extension}`);
    assert.equal(cells(data)[1][1].v, 42, type);
  }
});

test('an XLAM add-in opens with its macros and exports as a workbook', async () => {
  const zip = await JSZip.loadAsync(readFileSync(new URL('./fixtures/userform-events.xlsm', import.meta.url)));
  const types = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', types.replace('ms-excel.sheet.macroEnabled', 'ms-excel.addin.macroEnabled'));
  const { name, data } = await open('tiện ích.xlam', await zip.generateAsync({ type: 'uint8array' }));
  assert.equal(name, 'tiện ích.xlsm');
  assert.ok(data.vba?.modules.length);
  const saved = await JSZip.loadAsync(await writeWorkbookXlsx(data, { macroEnabled: true }));
  assert.doesNotMatch(await saved.file('[Content_Types].xml')!.async('string'), /addin/);
});

test('macros of XLS, XLA and XLSB files are read and survive the engine merge', async () => {
  const zip = await JSZip.loadAsync(readFileSync(new URL('./fixtures/userform-events.xlsm', import.meta.url)));
  const raw = await zip.file('xl/vbaProject.bin')!.async('uint8array');
  const expected = readVbaProject(raw);
  const container = CFB.read(binary('biff8'), { type: 'array' });
  const project = CFB.read(raw, { type: 'array' });
  project.FullPaths.forEach((path, index) => {
    const entry = project.FileIndex[index];
    if (entry.type === 2) CFB.utils.cfb_add(container, path.replace(/^Root Entry/, '/_VBA_PROJECT_CUR'), entry.content);
  });
  const legacy = new Uint8Array(CFB.write(container, { type: 'array' }) as number[]);
  const xlsb = await JSZip.loadAsync(binary('xlsb'));
  xlsb.file('xl/vbaProject.bin', raw);
  for (const [name, bytes] of [['a.xla', legacy], ['a.xls', legacy], ['a.xlsb', await xlsb.generateAsync({ type: 'uint8array' })]] as const) {
    const { data } = await open(name, bytes);
    assert.deepEqual(data.vba?.modules, expected.modules, name);
    assert.equal(data.vba?.forms?.length, expected.forms?.length, name);
    assert.deepEqual(readVbaProject(fromBase64(data.vba!.raw!)).modules, expected.modules, name);
    assert.ok(mergeLegacyWorkbook('a.xls', data, await readSpreadsheet(binary('xlsx').buffer, 'a.xlsx')).vba, name);
  }
});

test('Excel web pages open and frame-only pages explain where the data is', async () => {
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table><tr><td>Quý</td><td x:num>42</td></tr></table></body></html>';
  for (const name of ['trang.xlshtml', 'mẫu.xlthtml']) {
    const { data } = await open(name, utf8(html));
    assert.equal(cells(data)[0][0].v, 'Quý');
    assert.equal(cells(data)[0][1].v, 42);
  }
  await assert.rejects(resolveExcelCompat('khung.xlshtml', utf8('<html><xml><x:WorksheetSource HRef="a_files/sheet001.htm"/></xml><frameset rows="*,39"></frameset></html>')), /trang khung/);
});

test('a web query lists its address without fetching it', async () => {
  const { data, notice } = await open('tỷ giá.iqy', utf8('WEB\r\n1\r\nhttps://example.com/rates?d=["ngay","Nhập ngày"]\r\nuser=a&password=b\r\n\r\nSelection=EntirePage\r\nFormatting=None\r\n'));
  assert.match(text(data), /https:\/\/example\.com\/rates/);
  assert.match(text(data), /Selection = EntirePage/);
  assert.ok(notice);
  const plain = await open('b.iqy', utf8('https://example.com/a\nSelection=1,2'));
  assert.match(text(plain.data), /Selection = 1,2/);
  await assert.rejects(resolveExcelCompat('hỏng.iqy', utf8('WEB\n1\n')), /địa chỉ web/);
});

const sampleValue = ['gia', 'tri', 'mau'].join('-');

test('a data connection lists its source and hides passwords', async () => {
  const odc = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=ProgId content=ODC.Table><meta name=Catalog content="KhoHang"><title>Kho &amp; hàng</title>
<xml id=msodc><odc:OfficeDataConnection xmlns:odc="urn:schemas-microsoft-com:office:odc"><odc:Connection odc:Type="OLEDB"><odc:ConnectionString>Provider=SQLOLEDB.1;User ID=sa;Password=${sampleValue};Data Source=may1</odc:ConnectionString><odc:CommandType>Table</odc:CommandType><odc:CommandText>&quot;dbo&quot;.&quot;Hang&quot;</odc:CommandText></odc:Connection></odc:OfficeDataConnection></xml></head></html>`;
  const { data } = await open('kho.odc', utf8(odc));
  const shown = text(data);
  assert.match(shown, /Kho & hàng/);
  assert.match(shown, /KhoHang/);
  assert.match(shown, /"dbo"\."Hang"/);
  assert.match(shown, /Data Source=may1/);
  assert.ok(!shown.includes(sampleValue));
  await assert.rejects(resolveExcelCompat('a.odc', utf8('<html></html>')), /kết nối/);
});

function library() {
  const bytes = new Uint8Array(0x400);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x5a4d, true);
  view.setUint32(0x3c, 0x40, true);
  view.setUint32(0x40, 0x4550, true);
  view.setUint16(0x44, 0x8664, true);
  view.setUint16(0x46, 1, true);
  view.setUint16(0x54, 0xf0, true);
  view.setUint16(0x58, 0x20b, true);
  view.setUint32(0x58 + 112, 0x1000, true);
  const section = 0x58 + 0xf0;
  view.setUint32(section + 8, 0x200, true);
  view.setUint32(section + 12, 0x1000, true);
  view.setUint32(section + 16, 0x200, true);
  view.setUint32(section + 20, 0x200, true);
  view.setUint32(0x200 + 24, 2, true);
  view.setUint32(0x200 + 32, 0x1040, true);
  view.setUint32(0x240, 0x1060, true);
  view.setUint32(0x244, 0x1080, true);
  bytes.set(utf8('xlAutoOpen'), 0x260);
  bytes.set(utf8('TinhThue'), 0x280);
  return bytes;
}

test('an XLL lists its exported functions and is never executed', async () => {
  const { data, notice } = await open('thuế.xll', library());
  assert.match(text(data), /xlAutoOpen\nTinhThue/);
  assert.match(text(data), /64 bit/);
  assert.match(notice!, /Microsoft Excel/);
  await assert.rejects(resolveExcelCompat('a.xll', library().slice(0, 0x100)), /XLL/);
  await assert.rejects(resolveExcelCompat('a.xll', utf8('không phải thư viện')), /XLL/);
});

test('a workspace list and empty files give a clear message', async () => {
  const bytes = new Uint8Array(binary('biff8'));
  const container = CFB.read(bytes, { type: 'array' });
  const stream = container.FileIndex.find((entry) => entry.name === 'Workbook')!;
  const content = Uint8Array.from(stream.content as number[]);
  content.set([0, 1], 6);
  CFB.utils.cfb_add(container, '/Workbook', content);
  await assert.rejects(resolveExcelCompat('a.xlw', new Uint8Array(CFB.write(container, { type: 'array' }) as number[])), /danh sách/);
  await assert.rejects(resolveExcelCompat('a.xla', new Uint8Array()), /trống/);
});

test('the converter accepts the added formats', async () => {
  for (const [name, bytes] of [['a.xla', binary('biff8')], ['a.xlk', binary('xlsx')], ['a.iqy', utf8('WEB\n1\nhttps://example.com/')]] as const) {
    const { files } = await convertFile(new File([bytes as BlobPart], name), 'csv');
    assert.equal(files[0].name, 'a.csv', name);
    assert.ok(files[0].blob.size);
  }
});
