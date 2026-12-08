import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { decodeTextFile, importConversionOf, importTargetOf } from '../src/lib/importTarget';
import { convertForImport, importConversionError } from '../src/lib/importConversion';
import { conversionTargets } from '../src/lib/conversionRegistry';
import { conversionPlan } from '../src/lib/officeLayoutRoutes';
import { createBlankPdf } from '../src/editors/pdf/pdfTools';

const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
const ZIP = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
const ascii = (text: string) => new TextEncoder().encode(text);

test('legacy binary Word and PowerPoint files are converted before import', () => {
  assert.deepEqual(importConversionOf('Báo cáo.DOC', OLE), { source: 'doc', target: 'docx' });
  assert.deepEqual(importConversionOf('slide.ppt', OLE), { source: 'ppt', target: 'pptx' });
  assert.equal(importConversionOf('renamed.doc', ZIP), null);
  assert.equal(importConversionOf('renamed.ppt', ZIP), null);
  assert.deepEqual(importConversionOf('word-rtf.doc', ascii('{\\rtf1\\ansi hello}')), { source: 'rtf', target: 'docx' });
  assert.equal(importConversionOf('modern.docx', ZIP), null);
  assert.equal(importConversionOf('book.xls', OLE), null);
});

test('formats the README lists open in the matching editor instead of being rejected', () => {
  const cases: [string, string, string | null][] = [
    ['a.odt', 'doc', 'docx'], ['a.rtf', 'doc', 'docx'], ['a.epub', 'doc', 'docx'],
    ['a.xlsb', 'sheet', null], ['a.ods', 'sheet', null],
    ['a.odp', 'slide', 'pptx'], ['a.ppsx', 'slide', 'pptx'], ['a.potx', 'slide', 'pptx'],
  ];
  for (const [name, editor, target] of cases) {
    assert.equal(importTargetOf(name)?.editor, editor, name);
    assert.equal(importConversionOf(name, ZIP)?.target ?? null, target, name);
  }
});

test('every import conversion has a route in the existing converter', () => {
  for (const name of ['a.doc', 'a.rtf', 'a.odt', 'a.epub', 'a.ppt', 'a.odp', 'a.ppsx', 'a.potx']) {
    const conversion = importConversionOf(name, name.endsWith('.doc') || name.endsWith('.ppt') ? OLE : ZIP);
    assert.ok(conversion, name);
    assert.ok(conversionTargets(name).some((format) => format.id === conversion.target), name);
    assert.ok(conversionPlan(name, conversion.target, 'editable').length > 0, name);
  }
});

test('convertForImport hands the converter the right file and returns its bytes', async () => {
  const seen: string[] = [];
  const bytes = await convertForImport('word-rtf.doc', ascii('{\\rtf1 x}'), { source: 'rtf', target: 'docx' }, {}, async (file, target) => {
    seen.push(file.name, target);
    return { files: [{ name: 'word-rtf.docx', blob: new Blob([ZIP]) }], warnings: [] };
  });
  assert.deepEqual(seen, ['word-rtf.rtf', 'docx']);
  assert.deepEqual([...bytes], [...ZIP]);
});

test('a failed import conversion reports a clear Vietnamese message, never a zip error', async () => {
  const zipFailure = async () => { throw new Error("Can't find end of central directory : is this a zip file ?"); };
  await assert.rejects(convertForImport('cũ.doc', OLE, { source: 'doc', target: 'docx' }, {}, zipFailure), (error: Error) => {
    assert.equal(error.message, 'Không chuyển được tệp DOC "cũ.doc" sang DOCX để mở. Hãy mở tệp bằng ứng dụng gốc, lưu lại dạng DOCX rồi thử lại.');
    assert.ok(!/zip|central directory/i.test(error.message));
    return true;
  });
  const empty = async () => ({ files: [], warnings: [] });
  await assert.rejects(convertForImport('a.ppt', OLE, { source: 'ppt', target: 'pptx' }, {}, empty), /Không chuyển được tệp PPT "a\.ppt" sang PPTX/);
  const known = importConversionError('a.odt', { source: 'odt', target: 'docx' }, new Error('Hãy cho phép Office 23 mở cửa sổ giữ bố cục rồi chuyển đổi lại.'));
  assert.ok(known.message.endsWith('Hãy cho phép Office 23 mở cửa sổ giữ bố cục rồi chuyển đổi lại.'));
});

test('text files in UTF-16 and Windows-1258 decode without mojibake', () => {
  const text = 'Đà Nẵng';
  const little = new Uint8Array(2 + text.length * 2);
  const big = new Uint8Array(2 + text.length * 2);
  little.set([0xff, 0xfe]);
  big.set([0xfe, 0xff]);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    little.set([code & 0xff, code >> 8], 2 + i * 2);
    big.set([code >> 8, code & 0xff], 2 + i * 2);
  }
  assert.equal(decodeTextFile(little), text);
  assert.equal(decodeTextFile(big), text);
  assert.equal(decodeTextFile(new Uint8Array([0xd0, 0xe0, 0x20, 0x4e, 0xe3, 0xde, 0x6e, 0x67])).normalize('NFC'), text);
  assert.equal(decodeTextFile(new TextEncoder().encode(text)), text);
  const padded = new Uint8Array([0, 0, ...new TextEncoder().encode(text)]);
  assert.equal(decodeTextFile(padded.subarray(2)), text);
});

test('a new PDF is a real one-page blank A4 document', async () => {
  const blank = await createBlankPdf();
  assert.equal(new TextDecoder().decode(blank.bytes.subarray(0, 5)), '%PDF-');
  assert.equal(blank.pageCount, 1);
  const doc = await PDFDocument.load(blank.bytes);
  assert.equal(doc.getPageCount(), 1);
  const { width, height } = doc.getPage(0).getSize();
  assert.deepEqual([width, height], [595.28, 841.89]);
});
