import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { JSONContent } from '@tiptap/react';
import { buildMediaTextResult, mediaTextRows, mediaTextTable, readPdfLines, type MediaPage, type MediaTextLine } from '../src/lib/mediaConversion';
import { isTextPicture } from '../src/lib/mediaConversionPdfObjects';
import { createFace, textSegments, type ConversionFace, type LoadedFace } from '../src/lib/officeConversionFonts';
import { PAGE_HEIGHT, PAGE_MARGIN, layoutConversionPages } from '../src/lib/officeConversionLayout';
import { createConversionPdf } from '../src/lib/officeConversionPdf';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fontBytes = async () => {
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};
const line = (text: string, x: number, y: number, width = text.length * 6, height = 12): MediaTextLine => ({ text, x, y, width, height });

async function read(bytes: Uint8Array): Promise<MediaPage[]> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false, fontExtraProperties: true }).promise;
  try { return await Promise.all(Array.from({ length: doc.numPages }, (_, index) => readPdfLines(doc, index + 1, false, false))); }
  finally { await doc.loadingTask.destroy(); }
}

async function converted(pages: MediaPage[], target: string): Promise<string> {
  const { files } = await buildMediaTextResult(pages, target, 't');
  return (await files[0].blob.text()).replace(/^\ufeff/, '').replace(/^--- Trang 1 ---\n/, '').trim();
}

async function drawnPdf(draw: (page: lib.PDFPage, font: lib.PDFFont, pdf: lib.PDFDocument) => void): Promise<Uint8Array> {
  const pdf = await lib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(await fontBytes());
  draw(pdf.addPage([600, 400]), font, pdf);
  return pdf.save();
}

test('ruled PDF tables keep neighbouring columns apart and rejoin wrapped cells', async () => {
  const edges = [80, 130, 200, 290, 380, 470];
  const bytes = await drawnPdf((page, font) => {
    const size = 12;
    const right = (value: string, edge: number, y: number) => page.drawText(value, { x: edge - 5 - font.widthOfTextAtSize(value, size), y, size, font });
    page.drawText('Căn cứ Nghị định số 10/2021/NĐ-CP về quản lý chi phí', { x: 80, y: 350, size, font });
    for (const y of [330, 310, 275, 255]) page.drawLine({ start: { x: 80, y }, end: { x: 470, y }, thickness: 0.5 });
    for (const x of edges) page.drawRectangle({ x: x - 0.25, y: 255, width: 0.5, height: 75, color: lib.rgb(0, 0, 0) });
    for (const [index, value] of ['STT', 'Tên', 'SL', 'Đơn giá', 'Tiền'].entries()) page.drawText(value, { x: edges[index] + 5, y: 316, size, font });
    page.drawText('1', { x: 85, y: 297, size, font });
    page.drawText('Cáp', { x: 135, y: 297, size, font });
    page.drawText('đồng', { x: 135, y: 282, size, font });
    right('1.250,50', 290, 297);
    right('1.085.000.000', 380, 297);
    right('1.106.292.500', 470, 297);
    right('.000', 470, 282);
    page.drawText('2', { x: 85, y: 261, size, font });
    right('12,00', 290, 261);
    right('1.000.000', 380, 261);
  });
  const pages = await read(bytes);
  assert.equal(await converted(pages, 'csv'), [
    'Căn cứ Nghị định số 10/2021/NĐ-CP về quản lý chi phí,,,,', 'STT,Tên,SL,Đơn giá,Tiền', '1,Cáp đồng,"1.250,50",1.085.000.000,1.106.292.500.000', '2,,"12,00",1.000.000,',
  ].join('\r\n'));
  assert.equal((await converted(pages, 'txt')).split('\n')[2], '1\tCáp đồng\t1.250,50\t1.085.000.000\t1.106.292.500.000');
});

test('text joined across a ruled border by the PDF reader is split at the border', async () => {
  const bytes = await drawnPdf((page, font) => {
    const size = 12;
    for (const x of [80, 200, 330]) page.drawLine({ start: { x, y: 250 }, end: { x, y: 310 }, thickness: 0.5 });
    for (const y of [250, 270, 290, 310]) page.drawLine({ start: { x: 80, y }, end: { x: 330, y }, thickness: 0.5 });
    for (const [index, [amount, name]] of [['85,000,000', 'Cáp đồng 4x16'], ['12,500,000', 'Ống nhựa'], ['7,250', 'Đầu cốt']].entries()) {
      page.drawText(amount, { x: 198.5 - font.widthOfTextAtSize(amount, size), y: 296 - index * 20, size, font });
      page.drawText(name, { x: 201.5, y: 296 - index * 20, size, font });
    }
    page.drawText('Chữ dài chạy ngang qua mép bảng vẫn giữ nguyên cả câu', { x: 85, y: 230, size, font });
  });
  assert.equal(await converted(await read(bytes), 'csv'), ['"85,000,000",Cáp đồng 4x16', '"12,500,000",Ống nhựa', '"7,250",Đầu cốt', 'Chữ dài chạy ngang qua mép bảng vẫn giữ nguyên cả câu,'].join('\r\n'));
});

test('tables without rules use gutters shared by several rows but prose and lists stay whole', () => {
  const amounts = [['1.250,50', '85.000.000', '106.292.500.000'], ['300,00', '12.500.000', '3.750.000.000'], ['12,00', '1.000.000', '12.000.000']];
  const rows = amounts.flatMap((row, index) => row.map((value, column) => line(value, [150, 222, 322][column] - value.length * 6, index * 16)));
  assert.deepEqual(mediaTextTable(rows), amounts);
  const list = [1, 2, 3, 4].flatMap((number, index) => [line(`${number}.`, 20, index * 16), line('Mục nội dung', 44, index * 16)]);
  assert.deepEqual(mediaTextRows(list), [1, 2, 3, 4].map((number) => [`${number}. Mục nội dung`]));
  const words = [['Căn', 'cứ', 'nghị', 'định'], ['của', 'chính', 'phủ', 'về'], ['quản', 'lý', 'chi', 'phí'], ['đầu', 'tư', 'xây', 'dựng']];
  const prose = words.flatMap((row, index) => { let x = 20; return row.map((word, position) => { const item = line(word, x, index * 16); x += item.width + 6 + ((index + position) % 3) * 4; return item; }); });
  assert.deepEqual(mediaTextRows(prose), words.map((row) => [row.join(' ')]));
});

test('a frame around the page or two boxes of prose does not become a table row', () => {
  const frame = [{ x0: 10, y0: 10, x1: 10, y1: 200 }, { x0: 300, y0: 10, x1: 300, y1: 200 }, { x0: 10, y0: 10, x1: 300, y1: 10 }, { x0: 10, y0: 200, x1: 300, y1: 200 }];
  const lines = [line('Dòng một', 20, 20), line('Dòng hai', 20, 40)];
  assert.deepEqual(mediaTextRows(lines, frame), [['Dòng một'], ['Dòng hai']]);
  const divided = [...frame, { x0: 10, y0: 100, x1: 300, y1: 100 }, { x0: 150, y0: 100, x1: 150, y1: 200 }];
  assert.deepEqual(mediaTextRows([...lines, line('Bên A', 20, 110), line('Bên B', 160, 110)], divided), [['Dòng một'], ['Dòng hai'], ['Bên A', 'Bên B']]);
});

test('vertical rules alone still give one row per record', () => {
  const rules = [{ x0: 10, y0: 0, x1: 300, y1: 0 }, { x0: 10, y0: 100, x1: 300, y1: 100 }, ...[10, 100, 200, 300].map((x) => ({ x0: x, y0: 0, x1: x, y1: 100 }))];
  const lines = [0, 1, 2, 3].flatMap((row) => [line(`a${row}`, 15, 5 + row * 16), line(row === 3 ? 'b3 dài gần kín ô' : `b${row}`, 105, 5 + row * 16), line(`c${row}`, 205, 5 + row * 16)]);
  assert.deepEqual(mediaTextTable([...lines, line('tiếp', 105, 69)], rules), [['a0', 'b0', 'c0'], ['a1', 'b1', 'c1'], ['a2', 'b2', 'c2'], ['a3', 'b3 dài gần kín ô tiếp', 'c3']]);
});

test('subscripts and superscripts stay in the line they belong to', () => {
  const lines = [line('Diện tích 25 m', 20, 100, 80, 13), line('2', 100, 98, 4, 7.5), line('; CO', 104, 100, 20, 13), line('2', 124, 106.7, 4, 7.5), line('thải', 131, 100, 20, 13), line('Dòng sau', 20, 116, 50, 13)];
  assert.deepEqual(mediaTextRows(lines), [['Diện tích 25 m2; CO2 thải'], ['Dòng sau']]);
});

test('scans turned by 90, 180 or 270 degrees or slightly skewed are read in upright rows', async () => {
  const upright = [['STT', 'Tên', 'Giá'], ['1', 'Cáp', '85.000'], ['2', 'Ống', '12.500']].flatMap((row, index) => row.map((text, column) => line(text, [40, 200, 420][column], 60 + index * 30)));
  const [width, height] = [600, 800];
  const expected = mediaTextRows(upright);
  assert.deepEqual(expected[1], ['1', 'Cáp', '85.000']);
  for (const angle of [0, 90, 180, 270, 3, 357]) {
    const radians = angle * Math.PI / 180;
    const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
    const size = { width: Math.abs(width * cos) + Math.abs(height * sin), height: Math.abs(width * sin) + Math.abs(height * cos) };
    const lines = upright.map((entry) => {
      const x = entry.x + entry.width / 2 - width / 2;
      const y = entry.y + entry.height / 2 - height / 2;
      const w = entry.width * Math.abs(cos) + entry.height * Math.abs(sin);
      const h = entry.width * Math.abs(sin) + entry.height * Math.abs(cos);
      return { ...entry, width: w, height: h, x: cos * x + sin * y + size.width / 2 - w / 2, y: -sin * x + cos * y + size.height / 2 - h / 2 };
    });
    const page: MediaPage = { ...size, lines, ocrLines: lines, ocrAngle: angle };
    assert.equal(await converted([page], 'txt'), expected.map((row) => row.join('\t')).join('\n'), String(angle));
  }
});

test('drawn right-to-left and complex text can be read back in logical order', async () => {
  const faces = new Map<ConversionFace, LoadedFace>([['sans', createFace(await fontBytes())]]);
  const many = String.fromCodePoint(...Array.from({ length: 300 }, (_, index) => 0x4e00 + index));
  const values = ['Việt שלום עולם 12', 'مرحبا 123 العالم (45) ABC', 'Hello مرحبا بالعالم 45 (test) end', 'ไทยน้ำ हिन्दी 中文 x\u0302y 😀', many];
  const json: JSONContent = { type: 'doc', content: values.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) };
  const measure = (text: string, style: { size: number }) => [...text].filter((character) => !/\p{M}/u.test(character)).length * style.size * 0.6;
  const pdf = await createConversionPdf('rtl', faces, { measure, image: async () => { throw new Error('unexpected'); }, glyphs: async (_text, style) => ({ bytes: PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength), ascent: style.size, height: style.size * 1.4, pad: 2 }) });
  for (const ops of layoutConversionPages(json, { measure: (text, style) => textSegments(text, style, faces, measure).reduce((sum, part) => sum + part.width, 0), imageSize: () => ({ width: 1, height: 1 }), pageHeight: PAGE_HEIGHT - PAGE_MARGIN * 2 })) await pdf.addPage(ops);
  const result = (await converted(await read(new Uint8Array(await (await pdf.save()).arrayBuffer())), 'txt')).split('\n');
  assert.deepEqual(result.slice(0, 4), values.slice(0, 4).map((value) => value.normalize('NFC')));
  assert.equal(result.slice(4).join('').replace(/\s/g, ''), many);
});

test('pictures of drawn letters are not exported next to their text', () => {
  assert.equal(isTextPicture({ x: 100, y: 50, width: 40, height: 17 }, { x: 102, y: 51, width: 30, height: 12 }), true);
  assert.equal(isTextPicture({ x: 100, y: 50, width: 200, height: 120 }, { x: 102, y: 51, width: 190, height: 12 }), false);
});

test('PDF ActualText replaces the raw letters of decomposed Vietnamese', async () => {
  const hex = (text: string) => `FEFF${[...text].map((character) => character.charCodeAt(0).toString(16).padStart(4, '0')).join('')}`;
  const bytes = await drawnPdf((page, font, pdf) => {
    const key = page.node.newFontDictionary(font.name, font.ref).asString();
    const show = (text: string) => `${font.encodeText(text)} Tj`;
    const raw = (source: string) => page.node.addContentStream(pdf.context.register(pdf.context.flateStream(source)));
    const nfd = 'ế'.normalize('NFD');
    const span = (actual: string, painted: string) => `/Span<</ActualText<${hex(actual)}>>>BDC ${painted} EMC`;
    const x = 40 + font.widthOfTextAtSize('Ti', 12);
    const after = x + font.widthOfTextAtSize('e', 12);
    raw(`% (note BDC\n/Artifact BMC q 1 0 0 1 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID x EI Q EMC BT ${key} 12 Tf 1 0 0 1 40 300 Tm ${show('Ti')} ${span(nfd, `1 0 0 1 ${x} 300 Tm ${show('e')} 1 0 0 1 ${x + 1} 300 Tm ${show(',')}`)} 1 0 0 1 ${after} 300 Tm ${show('ng')} ET`);
    raw(`BT ${key} 12 Tf 1 0 0 1 40 270 Tm ${show('a')} ${span('\u00ad', show('-'))} ${show('b')} ET`);
  });
  assert.equal(await converted(await read(bytes), 'txt'), 'Tiếng\na-b');
});

test('tight columns without rules are split only where other rows show the same column', async () => {
  const size = 11;
  const bytes = await drawnPdf((page, font) => {
    const wide = (text: string) => font.widthOfTextAtSize(text, size);
    const put = (text: string, x: number, y: number) => page.drawText(text, { x, y, size, font });
    for (const [index, cells] of [['Mã', 'Giờ', 'Số'], ['A0', '7:15', '99']].entries()) for (const [column, text] of cells.entries()) put(text, [60, 150, 195.8][column], 330 - index * 15);
    for (const [index, [code, time, name]] of [['A1', '36:00', '001234'], ['A2', '8:30', 'ab']].entries()) {
      put(code, 60, 300 - index * 15);
      put(time, 193.7 - wide(time), 300 - index * 15);
      put(name, 195.8, 300 - index * 15);
    }
    for (const [index, title] of ['Phạm vi', 'Đối tượng', 'Giải thích', 'Nguyên tắc', 'Hiệu lực', 'Thi hành'].entries()) {
      const label = `Điều ${index + 1}`;
      put(label, 60, 220 - index * 15);
      put(title, index % 2 ? 60 + wide(label) + 2.2 : 130, 220 - index * 15);
    }
    for (const [index, words] of [['Căn cứ', 'nghị định', 'của', 'chính phủ'], ['Quản lý', 'chi phí đầu', 'tư', 'xây dựng'], ['Tổng cộng', 'giá trị', 'hợp', 'đồng này']].entries()) {
      let x = 60;
      for (const word of words) { put(word, x, 100 - index * 15); x += wide(word) + 3; }
    }
  });
  const rows = (await converted(await read(bytes), 'txt')).split('\n').map((row) => row.split('\t'));
  assert.deepEqual(rows.slice(0, 4), [['Mã', 'Giờ', 'Số'], ['A0', '7:15', '99'], ['A1', '36:00', '001234'], ['A2', '8:30', 'ab']]);
  assert.deepEqual([rows[5], rows[7], rows[9]], [['Điều 2 Đối tượng'], ['Điều 4 Nguyên tắc'], ['Điều 6 Thi hành']]);
  assert.deepEqual(rows.slice(10), [['Căn cứ nghị định của chính phủ'], ['Quản lý chi phí đầu tư xây dựng'], ['Tổng cộng giá trị hợp đồng này']]);
});

test('ActualText is read from encrypted PDFs that open without a password', async () => {
  const files = {
    rc4: 'JVBERi0xLjcKJcK1wrYKJSBXcml0dGVuIGJ5IE11UERGIDEuMjguNwoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFIvSW5mbzw8L1Byb2R1Y2VyPEY1MDc2REZCNzQ2MjkxRDM0RTJDREJENj4+Pj4+CmVuZG9iagoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0NvdW50IDEvS2lkc1s0IDAgUl0+PgplbmRvYmoKCjMgMCBvYmoKPDwvRm9udDw8L2hlbHYgNSAwIFI+Pi9Qcm9wZXJ0aWVzPDwvUDE8PC9BY3R1YWxUZXh0PEQ0OUE5QTVCPj4+Pj4+PgplbmRvYmoKCjQgMCBvYmoKPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCA1OTUgODQyXS9Sb3RhdGUgMC9SZXNvdXJjZXMgMyAwIFIvUGFyZW50IDIgMCBSL0NvbnRlbnRzWzYgMCBSXT4+CmVuZG9iagoKNSAwIG9iago8PC9UeXBlL0ZvbnQvU3VidHlwZS9UeXBlMS9CYXNlRm9udC9IZWx2ZXRpY2EvRW5jb2RpbmcvV2luQW5zaUVuY29kaW5nPj4KZW5kb2JqCgo2IDAgb2JqCjw8L0xlbmd0aCAxMDgvRmlsdGVyL0ZsYXRlRGVjb2RlPj4Kc3RyZWFtCl1XkWlChPoHaPGCGCrI9VxG4/j8/8Wuq+gmjdtMMpTdB6tMYoRZPJXTZLGQzlyphOy3yTv+qBZSpZNCSnmCgtf6LPQegWUzHS58Am6I3JU05HmhFA3e2uEaixJckNzC0EataMah11/x8CFvbwplbmRzdHJlYW0KZW5kb2JqCgp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNDIgMDAwMDAgbiAKMDAwMDAwMDEzMiAwMDAwMCBuIAowMDAwMDAwMTg0IDAwMDAwIG4gCjAwMDAwMDAyNjggMDAwMDAgbiAKMDAwMDAwMDM3NSAwMDAwMCBuIAowMDAwMDAwNDY0IDAwMDAwIG4gCgp0cmFpbGVyCjw8L1NpemUgNy9Sb290IDEgMCBSL0lEWzxDMzgwNDMwMjRBM0ZDMkI0QzI4OEMyQTVDM0ExN0YwMz48MUEzMTgzRTE5MDJEMzVGMzY1MTRCNTNDNjU4Nzk0MzA+XS9FbmNyeXB0PDwvRmlsdGVyL1N0YW5kYXJkL1IgMy9WIDIvTGVuZ3RoIDEyOC9QIC00L0VuY3J5cHRNZXRhZGF0YSB0cnVlL088NjVGQkVFQjc2RTQ2OTFCN0RDNEJBQkU1QjkxMUNFODcxOTZGMzlEMENGREEwRjAwOTIwODM4MzI3NDEzQTcxND4vVTw2NUZBMkIzQjlDNEY4QUJDNTU0NkYyOTUyMTgxMzgyMDI4QkY0RTVFNEU3NThBNDE2NDAwNEU1NkZGRkEwMTA4Pj4+Pj4Kc3RhcnR4cmVmCjY0MQolJUVPRgo=',
    aes256: 'JVBERi0xLjcKJcK1wrYKJSBXcml0dGVuIGJ5IE11UERGIDEuMjguNwoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFIvSW5mbzw8L1Byb2R1Y2VyPDZGMTgzMDY0NDdENjMxRDdGMkMzNEVGRjM5RThBMzk2NDdGMTI2NEQ1QkE2NkQzNjM1Q0U5M0NDODczN0ExMjE+Pj4+PgplbmRvYmoKCjYgMCBvYmoKPDwvTGVuZ3RoIDEyOC9GaWx0ZXIvRmxhdGVEZWNvZGU+PgpzdHJlYW0KJ2vrf7ZMdfGAfu5CEdAiZiE1bwH2Rz9ZjGxVHn1OVHSl5opuXJaVsjspTgwC64ApKh9PfUUyaeDW0WzQf/fqysOAQx+fQxw6lciO/jCeJAmOSXraPaGfeQCsWEwB+3DwWloW5/GYEe7HXAdgnkCBRmtaU1jwBo8GKuhkNh+0VRQKZW5kc3RyZWFtCmVuZG9iagoKNyAwIG9iago8PC9UeXBlL09ialN0bS9GaXJzdCAyMS9OIDQvTGVuZ3RoIDI0MC9GaWx0ZXIvRmxhdGVEZWNvZGU+PgpzdHJlYW0KzPwkxglQGVSMrfFxDYWFQeX+jzX05aAVGTZofEGAf9AFJuossb1ic1Ab4oUXVDv8ug19ejxSY7x9fj09XUDSfcWmXvHQ+DKt3hq6ftdHO0F0twLB0wXw3tHohYvYC1lvPFTfMQL6ngpVNEYl+gEuBqPhdie1Odkrk7T5Q1i5oCoztK5bSz/IRhbKuLpCaUrk12HkhIdMJYrEbTeqQdvodoCOsZtsm/OnwA3oW0WnbLKF374YDeZFnpUPktOjbEq+tpksQtxZHP8bK0qVBp+cHBCTH3qPhKmakEFWGu7pS8opq5PBTqoqrANynpv4l3SdCmVuZHN0cmVhbQplbmRvYmoKCjggMCBvYmoKPDwvVHlwZS9YUmVmL1Jvb3QgMSAwIFIvSURbPEMzODA0MzAyNEEzRkMyQjRDMjg4QzJBNUMzQTE3RjAzPjxDMjFDRUU5MDNCNUJDQjdCQTA1RTJGRjQ4ODY3NDBDQj5dL0VuY3J5cHQ8PC9GaWx0ZXIvU3RhbmRhcmQvUiA2L1YgNS9MZW5ndGggMjU2L1AgLTQvRW5jcnlwdE1ldGFkYXRhIHRydWUvU3RtRi9TdGRDRi9TdHJGL1N0ZENGL0NGPDwvU3RkQ0Y8PC9BdXRoRXZlbnQvRG9jT3Blbi9DRk0vQUVTVjMvTGVuZ3RoIDMyPj4+Pi9PPEE5QkIwNzkxRDZDQzc4NkJCRTZGNDFBREVFNTdCNzJGMzJBOEIyQTY2M0U4MjM5NTU5N0RBRDc0NjQ2RUYyMEIwQjFBMjgyMTc4ODQ4RDkyNzdFQjNCODQ5NjIyNDhDNT4vVTxDRTUzMkM2OEExQ0Y0NDRENDdBMjg4MzdEMEQ2NjUwOEZDQTNCNkM2NTIzRjI3MDIzOUY3QkY0NTk1RkQ2NTJCNjE1MzM0RkYwRkU5QkVENzU1MDE5QTkyRDdDRjg4QjQ+L09FPDhCRkQ4M0JDNjA1NzMzMjM3QUVCN0FCNEZENzRCN0YwMUUzOEZENjJDNUZENjhFQzQ3QzVDNzI3MUQxQ0M3MTA+L1VFPEExQzQyMDQ4NURBNThDQTJERkZENUUwNjJCMTUwRjRDMEJFQ0RERUNFODUyRDhDMUNDNDZEQURGRTE4M0U2QTQ+L1Blcm1zPDI0MTFGRjJFQTA3RTI0RkEyNzRBQjFEN0ZFOEVCRUFGPj4+L1NpemUgOS9XWzEgNCAxXS9JbmRleFswIDldL0xlbmd0aCA0MS9GaWx0ZXIvRmxhdGVEZWNvZGU+PgpzdHJlYW0KeJxjYACC/4xAQouBCUiyQ0hGMMkEJplBsmsYgCRjIYhk2s8AAEvMAzcKZW5kc3RyZWFtCmVuZG9iagoKc3RhcnR4cmVmCjcwMwolJUVPRgo=',
  };
  for (const [name, source] of Object.entries(files)) {
    const [page] = await read(new Uint8Array(Buffer.from(source, 'base64')));
    assert.deepEqual(page.lines.map((entry) => entry.text), ['Ti', 'ế', 'ng', 'B', 'ế', 'n'], name);
  }
});
