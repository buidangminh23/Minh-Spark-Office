import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { parsePageRanges, splitPdf, zipFiles } from '../src/editors/pdf/pdfTools.ts';

test('splitting repeated page ranges keeps every part in the zip', async () => {
  const doc = await PDFDocument.create();
  doc.addPage(); doc.addPage();
  const bytes = await doc.save();
  const ranges = parsePageRanges('1,1,2', 2);
  const parts = await splitPdf(bytes, ranges);
  const zipped = await zipFiles(parts.map((part, index) => ({ name: `file_trang_${ranges[index].label}.pdf`, bytes: part })));
  const names = Object.keys((await JSZip.loadAsync(zipped)).files).sort();
  assert.equal(names.length, 3);
  assert.deepEqual(names, ['file_trang_1 (2).pdf', 'file_trang_1.pdf', 'file_trang_2.pdf']);
});

import { PDFName } from 'pdf-lib';
import { mergePdfs } from '../src/editors/pdf/pdfTools.ts';

async function taggedPdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  const tree = doc.context.register(doc.context.obj({ Type: 'StructTreeRoot', K: [doc.getPage(0).ref] }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), tree);
  doc.catalog.set(PDFName.of('MarkInfo'), doc.context.obj({ Marked: true }));
  doc.catalog.set(PDFName.of('Lang'), doc.context.obj('vi-VN'));
  const outline = doc.context.register(doc.context.obj({ Type: 'Outlines', Count: 0 }));
  doc.catalog.set(PDFName.of('Outlines'), outline);
  return doc.save();
}

test('tagged Word and PowerPoint style PDFs can be split and merged', async () => {
  const bytes = await taggedPdf(3);
  const parts = await splitPdf(bytes, parsePageRanges('2,2-3', 3));
  assert.equal(parts.length, 2);
  assert.deepEqual(await Promise.all(parts.map(async (part) => (await PDFDocument.load(part)).getPageCount())), [1, 2]);
  const kept = await PDFDocument.load(parts[0]);
  assert.equal(kept.catalog.has(PDFName.of('StructTreeRoot')), false);
  assert.equal(kept.catalog.has(PDFName.of('Lang')), true);
  const merged = await mergePdfs([bytes, bytes]);
  assert.equal(merged.pageCount, 6);
});
