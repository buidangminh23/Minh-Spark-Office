import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { JSONContent } from '@tiptap/react';
import { blobZip } from '../src/lib/blobZip';
import { MAX_BLOB_OUTPUT_BYTES, checkOutputBytes, conversionPacer } from '../src/lib/conversionLimits';
import { buildPdf } from '../src/lib/docPageFormats';
import { readImageInfo } from '../src/lib/imageResolution';
import { buildMediaLayoutResult, buildMediaTextResult, type MediaPage } from '../src/lib/mediaConversion';
import { decodeImageFrames } from '../src/lib/mediaConversionFrames';
import { contentImages, type ImagePlacement } from '../src/lib/mediaConversionPdfObjects';
import { encodeTiff, joinEncodedTiffPages } from '../src/lib/mediaConversionRaster';
import { createFace, type ConversionFace, type LoadedFace } from '../src/lib/officeConversionFonts';
import { PAGE_HEIGHT, PAGE_MARGIN, layoutConversionPages, type LayoutOp, type TextOp } from '../src/lib/officeConversionLayout';
import { createConversionPdf } from '../src/lib/officeConversionPdf';
import { createEditablePdfFromDocument } from '../src/lib/pdfEditableOcr';
import { basePage } from '../src/lib/storage';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const paragraph = (value: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
const cell = (content: JSONContent[], attrs = {}): JSONContent => ({ type: 'tableCell', attrs, content });
const table = (rows: JSONContent[][]): JSONContent => ({ type: 'doc', content: [{ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) }] });
const layout = (json: JSONContent) => [...layoutConversionPages(json, { measure: (value, style) => [...value].length * style.size * 0.5, imageSize: () => ({ width: 1, height: 1 }), pageHeight: PAGE_HEIGHT - PAGE_MARGIN * 2 })];
const texts = (ops: LayoutOp[]) => ops.filter((op): op is TextOp => op.kind === 'text').map((op) => op.text);
const mediaPage = (index: number): MediaPage => ({ width: 200, height: 300, lines: [{ text: `page ${index}`, x: 10, y: 10, width: 80, height: 12 }] });

test('a table far longer than 200 pages is laid out completely and in order', () => {
  const rows = Array.from({ length: 12_000 }, (_, index) => `row ${index}`);
  const pages = layout(table(rows.map((row) => [cell([paragraph(row)])])));
  assert.ok(pages.length > 300);
  assert.deepEqual(pages.flatMap(texts), rows);
});

test('a merged block spanning hundreds of pages keeps every line once and closes its box on each page', () => {
  const rows = Array.from({ length: 900 }, (_, row) => [...(row ? [] : [cell([paragraph('merged')], { rowspan: 900 })]), cell(Array.from({ length: 12 }, (_, line) => paragraph(`${row}.${line}`)))]);
  const pages = layout(table(rows));
  assert.ok(pages.length > 200);
  assert.deepEqual(pages.flatMap(texts).filter((value) => value !== 'merged'), rows.flatMap((_, row) => Array.from({ length: 12 }, (_, line) => `${row}.${line}`)));
  for (const ops of pages) {
    const boxes = ops.filter((op) => op.kind === 'rect');
    assert.ok(boxes.length >= 2);
    for (const op of ops) assert.ok(op.y >= PAGE_MARGIN - 0.01 && op.y + (op.kind === 'text' ? 0 : op.height) <= PAGE_HEIGHT - PAGE_MARGIN + 0.02);
  }
});

test('TIFF files with more than 200 pages keep every page and resolution', async () => {
  const pages = await Promise.all(Array.from({ length: 260 }, (_, index) => encodeTiff({ width: 1, height: 1, data: new Uint8ClampedArray([index % 256, 0, 0, 255]), colorSpace: 'srgb' } as ImageData, 100 + index)));
  const buffer = await (await joinEncodedTiffPages(pages)).arrayBuffer();
  const info = readImageInfo(new Uint8Array(buffer))!;
  assert.deepEqual([info.resolutions.length, info.resolutions[259]], [260, 359]);
  const frames = await Array.fromAsync(decodeImageFrames(buffer, 'tiff'));
  assert.deepEqual([frames.length, frames[0].data[0], frames[255].data[0], frames[259].data[0]], [260, 0, 255, 3]);
});

test('TIFF directories that loop, are empty or overlap are rejected at once', async () => {
  const directories = (count: number, entries: number, step: number) => {
    const view = new DataView(new ArrayBuffer(8 + count * step + 6 + entries * 12));
    view.setUint16(0, 0x4949);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    for (let index = 0; index < count; index++) view.setUint16(8 + index * step, entries, true);
    return view;
  };
  const loop = directories(1, 1, 18);
  loop.setUint32(22, 8, true);
  const overlapping = new DataView(new ArrayBuffer(200_000));
  overlapping.setUint16(0, 0x4949);
  overlapping.setUint16(2, 42, true);
  overlapping.setUint32(4, 8, true);
  for (let offset = 8; offset < 60_000; offset += 2) overlapping.setUint16(offset, 8000, true);
  for (let offset = 8 + 2 + 96_000; offset < 180_000; offset += 4) overlapping.setUint32(offset, 8 + (offset % 50_000 & ~1), true);
  for (const view of [loop, directories(1, 0, 6), overlapping]) {
    const started = performance.now();
    await assert.rejects(Array.fromAsync(decodeImageFrames(view.buffer, 'tiff')), /TIFF/);
    assert.ok(performance.now() - started < 2000);
  }
});

test('every picture on a crowded PDF page is kept', () => {
  const placements = Array.from({ length: 700 }, (_, index): ImagePlacement => ({ x: index % 25 * 20, y: Math.floor(index / 25) * 20, width: 15, height: 15, source: `img_${index}`, matrix: [15, 0, 0, 15, 0, 0] }));
  assert.equal(contentImages(placements, { width: 600, height: 800 }).length, 700);
});

test('image PDFs keep more than 200 pages with links on the right page', async () => {
  const blob = new Blob([PNG], { type: 'image/png' });
  const steps: string[] = [];
  const pdf = await buildPdf({
    title: 'long', page: basePage(), runs: [], links: [{ page: 249, x: 1, y: 1, w: 5, h: 5, href: 'https://example.com/' }],
    pages: Array.from({ length: 250 }, (_, index) => ({ blob, mime: blob.type, pixelWidth: 1, pixelHeight: 1, cssWidth: 100 + index, cssHeight: 100 })),
  }, { onProgress: (message) => steps.push(message) });
  const pages = (await PDFDocument.load(await pdf.arrayBuffer())).getPages();
  assert.deepEqual([pages.length, pages[249].getWidth(), steps.length], [250, 349 * 0.75, 250]);
  assert.deepEqual(pages.flatMap((page, index) => page.node.Annots()?.size() ? [index] : []), [249]);
});

test('reflowed PDF pages register each font once and stay readable after being sealed', async () => {
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  const faces = new Map<ConversionFace, LoadedFace>([['sans', createFace(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)]]);
  const missing = async () => { throw new Error('pictures are not expected'); };
  const pdf = await createConversionPdf('sealed', faces, { measure: () => 1, image: missing, glyphs: missing });
  for (const ops of layout({ type: 'doc', content: Array.from({ length: 90 }, (_, index) => paragraph(`line ${index}`)) })) await pdf.addPage(ops);
  const pages = (await PDFDocument.load(await (await pdf.save()).arrayBuffer())).getPages();
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.equal(page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict).keys().length, 1);
    assert.equal(page.node.Contents()!.asArray().length, 1);
  }
});

test('OCR accepts selections longer than 200 pages and still rejects empty or unknown ones', async () => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 230; index++) pdf.addPage([20, 20]);
  const source = (await pdf.save()).slice().buffer;
  const doc = { numPages: 230, getPage: async () => { throw new Error('page reached'); } } as unknown as PDFDocumentProxy;
  await assert.rejects(createEditablePdfFromDocument(doc, source), /page reached/);
  for (const pageNumbers of [[], [231]]) await assert.rejects(createEditablePdfFromDocument(doc, source, { pageNumbers }), /ít nhất một trang/);
});

test('the streamed ZIP keeps names, order and bytes and stores packed pictures as they are', async () => {
  const text = 'dòng '.repeat(5000);
  const zip = await blobZip([{ name: 'Trang số 1.png', blob: new Blob([PNG], { type: 'image/png' }) }, { name: 'a/b.txt', blob: new Blob([text], { type: 'text/plain' }) }, { name: 'empty.txt', blob: new Blob([]) }]);
  const read = await JSZip.loadAsync(await zip.arrayBuffer(), { checkCRC32: true });
  assert.deepEqual(Object.values(read.files).filter((entry) => !entry.dir).map((entry) => entry.name), ['Trang số 1.png', 'a/b.txt', 'empty.txt']);
  assert.deepEqual(Buffer.from(await read.file('Trang số 1.png')!.async('uint8array')), PNG);
  assert.equal(await read.file('a/b.txt')!.async('string'), text);
  assert.ok(zip.size < 1500);
});

test('page pictures reach Word, PowerPoint and Excel files unchanged', async () => {
  const pictures = [1, 2].map((value) => new Blob([PNG, new Uint8Array(64).fill(value)], { type: 'image/png' }));
  const pages = pictures.map((image, index) => ({ ...mediaPage(index), image }));
  for (const target of ['docx', 'pptx', 'xlsx']) {
    const { files: [{ blob }] } = await buildMediaLayoutResult(pages, target, 'pictures');
    if (target !== 'pptx') assert.match(blob.type, /officedocument/);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
    const media = await Promise.all(zip.file(/media\//).map(async (entry) => Buffer.from(await entry.async('uint8array')).toString('hex')));
    assert.deepEqual(media.sort(), (await Promise.all(pictures.map(async (picture) => Buffer.from(await picture.arrayBuffer()).toString('hex')))).sort(), target);
  }
});

test('text results keep more than 200 pages and stop when cancelled', async () => {
  const pages = Array.from({ length: 320 }, (_, index) => mediaPage(index));
  for (const [target, mark] of [['txt', 'page 319'], ['html', '<h2>Trang 320</h2><pre>page 319</pre>']] as const) {
    const { files: [{ blob }] } = await buildMediaTextResult(pages, target, 'long');
    assert.ok((await blob.text()).includes(mark), target);
  }
  assert.equal((await buildMediaTextResult(pages, 'csv', 'long')).files.at(-1)!.name, 'long - trang 320.csv');
  await assert.rejects(buildMediaTextResult(pages, 'txt', 'long', { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('long jobs yield between slices, notice cancellation and stop at the real output size', async () => {
  const controller = new AbortController();
  const pace = conversionPacer({ signal: controller.signal });
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(async () => { for (;;) await pace(); }, { name: 'AbortError' });
  checkOutputBytes(300 * 1024 * 1024, MAX_BLOB_OUTPUT_BYTES);
  assert.throws(() => checkOutputBytes(300 * 1024 * 1024), /200 MB/);
  assert.throws(() => checkOutputBytes(MAX_BLOB_OUTPUT_BYTES + 1, MAX_BLOB_OUTPUT_BYTES), /1 GB/);
});
