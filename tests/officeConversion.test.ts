import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { convertOfficeFile, exportConversionDocument } from '../src/lib/officeConversion.ts';
import { conversionTableGrid } from '../src/lib/officeConversionTables.ts';
import type { JSONContent } from '@tiptap/react';
import { officeConversionTargets, officeFileKind } from '../src/lib/officeConversionFormats.ts';
import { conversionDocumentHtml, textConversionDocument } from '../src/lib/officeConversionDocument.ts';
import { wrapConversionText } from '../src/lib/officeConversionRender.ts';

const textFile = (name = 'Tiếng Việt.txt') => new File(['Tiếng Việt: Nguyễn Văn A\nDòng thứ hai & <script>'], name, { type: 'text/plain' });

function workbookFile() {
  const book = XLSX.utils.book_new();
  const first = XLSX.utils.aoa_to_sheet([['Mã', 'Giá trị'], ['00123', 10], ['Tổng', 20]]);
  first.B3 = { t: 'n', v: 20, f: 'B2*2' };
  first['!merges'] = [XLSX.utils.decode_range('A5:B5')];
  XLSX.utils.book_append_sheet(book, first, 'Dữ liệu');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Phụ'], ['Nội dung']]), 'Phụ');
  return new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'Data.xlsx');
}

test('Office matrix exposes native legacy document and presentation conversion', () => {
  assert.equal(officeFileKind('TEST.XLSM'), 'sheet');
  assert.equal(officeFileKind('legacy.doc'), 'document');
  assert.deepEqual(officeConversionTargets('unknown.exe'), []);
  for (const source of ['document.docx', 'data.xlsx', 'slides.pptx']) {
    assert.ok(officeConversionTargets(source).some((target) => target.id === 'pdf'));
    for (const ext of ['doc', 'xls', 'ppt']) assert.ok(officeConversionTargets(source).some(target => target.id === ext));
  }
});

test('text conversion creates real DOCX preserving Vietnamese and escaped text', async () => {
  const result = await convertOfficeFile(textFile(), 'docx');
  const zip = await JSZip.loadAsync(await result.files[0].blob.arrayBuffer());
  const xml = await zip.file('word/document.xml')!.async('string');
  assert.match(xml, /Nguyễn Văn A/);
  assert.match(xml, /&lt;script&gt;/);
  assert.equal(result.files[0].blob.type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const original = new File([result.files[0].blob], 'Original.docx');
  const copy = await convertOfficeFile(original, 'docx');
  assert.deepEqual(new Uint8Array(await copy.files[0].blob.arrayBuffer()), new Uint8Array(await original.arrayBuffer()));
  assert.deepEqual(copy.warnings, []);
});

test('UTF-16 text with a BOM retains Vietnamese characters during conversion', async () => {
  for (const bigEndian of [false, true]) {
    const source = Buffer.from('\uFEFFTiếng Việt: Đặng', 'utf16le');
    if (bigEndian) source.swap16();
    const result = await convertOfficeFile(new File([source], 'note.txt'), 'html');
    assert.match(await result.files[0].blob.text(), /Tiếng Việt: Đặng/);
  }
});

test('spreadsheet to delimited formats preserves embedded newlines even without commas or quotes', async () => {
  const book = XLSX.utils.book_new();
  const rows = [['Code', 'Text'], ['A', 'Line1\nLine2'], ['B', 'one\rtwo'], ['C', 'A\r\nB'], ['D', 'ok']];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Sample');
  const file = new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'sample.xlsx');
  const imported = XLSX.read(await file.arrayBuffer());
  const expected = XLSX.utils.sheet_to_json(imported.Sheets.Sample, { header: 1 });
  for (const format of ['csv', 'tsv']) {
    const output = (await convertOfficeFile(file, format)).files[0];
    assert.match(await output.blob.text(), /"Line1\nLine2"/);
    const reopened = await convertOfficeFile(new File([output.blob], output.name), 'json');
    assert.deepEqual(JSON.parse(await reopened.files[0].blob.text()), expected);
  }
});

test('text conversion writes valid OpenDocument, EPUB and PowerPoint packages', async () => {
  for (const [target, path, expected] of [
    ['odt', 'content.xml', /Nguyễn Văn A/],
    ['epub', 'mimetype', /^application\/epub\+zip$/],
    ['pptx', 'ppt/presentation.xml', /p:sldIdLst/],
  ] as const) {
    const result = await convertOfficeFile(textFile(), target);
    const zip = await JSZip.loadAsync(await result.files[0].blob.arrayBuffer());
    assert.match(await zip.file(path)!.async('string'), expected);
  }
});

test('RTF output encodes Vietnamese and HTML escapes literal source markup', async () => {
  const rtf = await convertOfficeFile(textFile(), 'rtf');
  assert.match(await rtf.files[0].blob.text(), /^\{\\rtf1/);
  assert.match(await rtf.files[0].blob.text(), /\\u/);
  const html = conversionDocumentHtml(textConversionDocument('<script>alert(1)</script>'), 'A < B');
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<title>A &lt; B<\/title>/);
});

test('workbook identity preserves every byte and cross format keeps sheets formulas and merges', async () => {
  const original = workbookFile();
  const copy = await convertOfficeFile(original, 'xlsx');
  assert.deepEqual(new Uint8Array(await copy.files[0].blob.arrayBuffer()), new Uint8Array(await original.arrayBuffer()));
  const result = await convertOfficeFile(original, 'ods');
  const book = XLSX.read(await result.files[0].blob.arrayBuffer(), { type: 'array', cellFormula: true });
  assert.deepEqual(book.SheetNames, ['Dữ liệu', 'Phụ']);
  assert.equal(book.Sheets['Dữ liệu'].A2.v, '00123');
  assert.equal(book.Sheets['Dữ liệu'].B3.f, 'B2*2');
  assert.deepEqual(book.Sheets['Dữ liệu']['!merges'], [XLSX.utils.decode_range('A5:B5')]);
  assert.ok(result.warnings.length > 0);
});

test('CSV and JSON conversion includes every worksheet and preserves stored values', async () => {
  const csv = await convertOfficeFile(workbookFile(), 'csv');
  assert.equal(csv.files.length, 2);
  assert.match(await csv.files[0].blob.text(), /00123,10/);
  assert.match(await csv.files[1].blob.text(), /Nội dung/);
  const json = await convertOfficeFile(workbookFile(), 'json');
  assert.deepEqual(JSON.parse(await json.files[1].blob.text()), [['Phụ'], ['Nội dung']]);
  const imported = await convertOfficeFile(new File(['Mã,Số\r\n00123,12345678901234567890'], 'Input.csv'), 'xlsx');
  const book = XLSX.read(await imported.files[0].blob.arrayBuffer(), { type: 'array' });
  assert.equal(book.Sheets[book.SheetNames[0]].A2.v, '00123');
  assert.equal(book.Sheets[book.SheetNames[0]].B2.v, '12345678901234567890');
});

test('slide outline follows presentation relationship order without inventing placeholder content', async () => {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>');
  zip.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Cuối &amp; kết</a:t></a:r></a:p></p:sld>');
  zip.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Đầu tiên</a:t></a:r></a:p></p:sld>');
  const file = new File([await zip.generateAsync({ type: 'uint8array' })], 'Ordered.pptx');
  const result = await convertOfficeFile(file, 'txt');
  const text = await result.files[0].blob.text();
  assert.ok(text.indexOf('Đầu tiên') < text.indexOf('Cuối & kết'));
  assert.ok(!text.includes('Nội dung trang chiếu'));
  const copy = await convertOfficeFile(file, 'pptx');
  assert.deepEqual(new Uint8Array(await copy.files[0].blob.arrayBuffer()), new Uint8Array(await file.arrayBuffer()));
});

test('conversion rejects text-free extraction, malformed files, oversized data and cancellation', async () => {
  await assert.rejects(convertOfficeFile(new File(['   \n\n'], 'Blank.txt'), 'xlsx'), /không có nội dung chữ/);
  await assert.rejects(convertOfficeFile(new File([], 'Empty.txt'), 'docx'), /trống/);
  await assert.rejects(convertOfficeFile(new File(['bad'], 'Broken.docx'), 'docx'));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(convertOfficeFile(textFile(), 'docx', { signal: controller.signal }), { name: 'AbortError' });
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['data']]);
  sheet['!ref'] = 'A1:A50001';
  XLSX.utils.book_append_sheet(book, sheet, 'Too big');
  const file = new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'Oversized.xlsx');
  await assert.rejects(convertOfficeFile(file, 'csv'), /quá lớn/);
});

test('page wrapping retains Unicode and splits long words without dropping characters', () => {
  assert.deepEqual(wrapConversionText('Nguyễn Văn A\nDòng hai', 12, (value) => value.length), ['Nguyễn Văn A', 'Dòng hai']);
  assert.equal(wrapConversionText('abcdefghijklmnop', 5, (value) => value.length).join(''), 'abcdefghijklmnop');
  assert.equal(wrapConversionText('😀😀😀😀', 4, (value) => value.length).join(''), '😀😀😀😀');
});

test('document table extraction preserves vertical merges, leading zero IDs and long numbers', async () => {
  const cell = (text: string, attrs = {}): JSONContent => ({ type: 'tableCell', attrs, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const table: JSONContent = { type: 'table', content: [
    { type: 'tableRow', content: [cell('00123', { rowspan: 2 }), cell('12345678901234567890'), cell('Tiếng Việt')] },
    { type: 'tableRow', content: [cell('=SUM(A1:A2)'), cell('Cuối')] },
  ] };
  assert.deepEqual(conversionTableGrid(table).rows, [['00123', '12345678901234567890', 'Tiếng Việt'], ['', '=SUM(A1:A2)', 'Cuối']]);
  const result = await exportConversionDocument({ type: 'doc', content: [table] }, 'Data', 'xlsx', [], {});
  const book = XLSX.read(await result.files[0].blob.arrayBuffer(), { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.A1.v, '00123');
  assert.equal(sheet.B1.v, '12345678901234567890');
  assert.equal(sheet.B2.v, '=SUM(A1:A2)');
  assert.equal(sheet.B2.t, 's');
  assert.equal(sheet.B2.f, undefined);
  assert.deepEqual(sheet['!merges'], [XLSX.utils.decode_range('A1:A2')]);
  const multiline: JSONContent = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [cell('Dòng một').content![0], cell('Dòng hai').content![0]] }] }] };
  assert.deepEqual(conversionTableGrid(multiline).rows, [['Dòng một\nDòng hai']]);
});

test('spreadsheet conversion retains merges and column widths in DOCX and HTML', async () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Mã', 'Giá trị'], ['00123', 'Dòng hai'], ['', 'Dòng ba']]);
  sheet['!merges'] = [XLSX.utils.decode_range('A2:A3')];
  sheet['!cols'] = [{ wpx: 160 }, { wpx: 240 }];
  XLSX.utils.book_append_sheet(book, sheet, 'Bảng');
  const file = new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'Merged.xlsx');
  const html = await convertOfficeFile(file, 'html');
  assert.match(await html.files[0].blob.text(), /rowspan="2"/);
  assert.match(await html.files[0].blob.text(), /style="width:160px"/);
  const docx = await convertOfficeFile(file, 'docx');
  const zip = await JSZip.loadAsync(await docx.files[0].blob.arrayBuffer());
  const xml = await zip.file('word/document.xml')!.async('string');
  assert.match(xml, /<w:vMerge w:val="restart"/);
  assert.match(xml, /<w:vMerge w:val="continue"/);
  assert.match(xml, /<w:gridCol w:w="2400"/);
  assert.match(xml, /Dòng ba/);
});

test('Office template and slideshow conversion preserves every package part', async () => {
  for (const [source, target, part, before, after] of [
    ['dotx', 'docx', 'word/document.xml', 'wordprocessingml.template', 'wordprocessingml.document'],
    ['ppsx', 'pptx', 'ppt/presentation.xml', 'presentationml.slideshow', 'presentationml.presentation'],
    ['potx', 'pptx', 'ppt/presentation.xml', 'presentationml.template', 'presentationml.presentation'],
  ] as const) {
    const input = new JSZip();
    input.file('[Content_Types].xml', `<Types><Override ContentType="application/vnd.openxmlformats-officedocument.${before}.main+xml"/></Types>`);
    input.file(part, '<original-layout>Nguyễn Văn A</original-layout>');
    input.file('preserved-part.bin', new Uint8Array([0, 1, 2, 3, 255]));
    const result = await convertOfficeFile(new File([await input.generateAsync({ type: 'uint8array' })], `Original.${source}`), target);
    const output = await JSZip.loadAsync(await result.files[0].blob.arrayBuffer());
    assert.match(await output.file('[Content_Types].xml')!.async('string'), new RegExp(after));
    assert.equal(await output.file(part)!.async('string'), '<original-layout>Nguyễn Văn A</original-layout>');
    assert.deepEqual(await output.file('preserved-part.bin')!.async('uint8array'), new Uint8Array([0, 1, 2, 3, 255]));
    assert.deepEqual(result.warnings, []);
  }
});

test('Word without tables converts to Excel with one paragraph per row', async () => {
  const result = await convertOfficeFile(new File(['Báo cáo tháng 11\n\nKhách hàng Nguyễn Văn A\n'], 'Bao cao.txt'), 'xlsx');
  const book = XLSX.read(await result.files[0].blob.arrayBuffer(), { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.A1.v, 'Nội dung');
  assert.equal(sheet.A2.v, 'Báo cáo tháng 11');
  assert.equal(sheet.A3.v, 'Khách hàng Nguyễn Văn A');
  assert.match(result.warnings.join(' '), /mỗi đoạn văn/);
});

test('document spreadsheet keeps paragraphs, inline images and merged table cells in source order', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII=';
  const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const image = { type: 'image', attrs: { src: `data:image/png;base64,${png}`, width: 1, height: 1, alt: 'Chữ ký' } };
  const json = { type: 'doc', content: [
    { type: 'heading', content: [{ type: 'text', text: 'Biên bản' }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [paragraph('00123'), image] }] }] },
    paragraph('Người duyệt'), image, { type: 'pageBreak' }, paragraph('Phụ lục'),
  ] };
  const result = await exportConversionDocument(json, 'Form', 'xlsx', [], {});
  const buffer = await result.files[0].blob.arrayBuffer();
  const book = XLSX.read(buffer, { type: 'array' });
  assert.deepEqual(book.SheetNames, ['Trang 1', 'Trang 2']);
  const sheet = book.Sheets['Trang 1'];
  assert.deepEqual([sheet.A1.v, sheet.A2.v, sheet.A3.v], ['Biên bản', '00123', 'Người duyệt']);
  assert.deepEqual(sheet['!merges'], [XLSX.utils.decode_range('A2:B2')]);
  assert.equal(book.Sheets['Trang 2'].A1.v, 'Phụ lục');
  const pkg = await JSZip.loadAsync(buffer);
  const drawing = await pkg.file('xl/drawings/drawing1.xml')!.async('string');
  assert.deepEqual([...drawing.matchAll(/<xdr:row>(\d+)<\/xdr:row>/g)].map((match) => match[1]), ['1', '3']);
  assert.equal(await pkg.file('xl/media/image1.png')!.async('base64'), png);
  const csv = await exportConversionDocument(json, 'Form', 'csv', [], {});
  assert.equal(csv.files.length, 2);
  assert.match(await csv.files[0].blob.text(), /Biên bản\r\n00123 \[Chữ ký\],\r\nNgười duyệt\r\n\[Chữ ký\]/);
});

test('Excel exports embedded drawings, links, formatting and values together into editable Word and HTML', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Form');
  const cell = sheet.getCell('B2');
  cell.value = { text: 'Giấy phép', hyperlink: 'https://example.org/form' };
  cell.font = { bold: true, color: { argb: 'FF123456' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDCB98' } };
  cell.alignment = { horizontal: 'center' };
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1kAAAAASUVORK5CYII=';
  const id = workbook.addImage({ base64: png, extension: 'png' });
  sheet.addImage(id, { tl: { col: 1, row: 1 }, ext: { width: 48, height: 32 } });
  const file = new File([await workbook.xlsx.writeBuffer()], 'Form.xlsx');
  const html = await (await convertOfficeFile(file, 'html')).files[0].blob.text();
  assert.ok(html.includes('data:image/png;base64,' + png));
  assert.match(html, /<a href="https:\/\/example.org\/form">/);
  assert.match(html, /<strong>Giấy phép<\/strong>/);
  assert.match(html, /background-color:#EDCB98/);
  assert.match(html, /color:#123456/);
  assert.match(html, /text-align:center/);
  const out = await convertOfficeFile(file, 'docx');
  const pkg = await JSZip.loadAsync(await out.files[0].blob.arrayBuffer());
  const xml = await pkg.file('word/document.xml')!.async('string');
  assert.match(xml, /w:fill="EDCB98"/);
  assert.match(xml, /w:color w:val="123456"/);
  assert.match(xml, /<w:drawing>/);
  const picture = Object.keys(pkg.files).find((name) => name.startsWith('word/media/') && name.endsWith('.png'));
  assert.ok(picture);
  assert.equal(await pkg.file(picture)!.async('base64'), png);
});
