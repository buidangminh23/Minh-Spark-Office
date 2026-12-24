import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import type { JSONContent } from '@tiptap/react';
import { bidiLevels, isRtlParagraph, visualOrder } from '../src/lib/bidiText';
import { buildPdf } from '../src/lib/docPageFormats';
import { imagePageScale } from '../src/lib/mediaConversion';
import { decodeImageFrames } from '../src/lib/mediaConversionFrames';
import { sourceImages } from '../src/lib/mediaConversionImage';
import { encodeTiff, joinEncodedTiffPages } from '../src/lib/mediaConversionRaster';
import { createFace, textSegments, type ConversionFace, type LoadedFace } from '../src/lib/officeConversionFonts';
import { PAGE_HEIGHT, PAGE_MARGIN, PAGE_WIDTH, layoutConversionPages, type TextOp, type TextStyle } from '../src/lib/officeConversionLayout';
import { createConversionPdf } from '../src/lib/officeConversionPdf';
import { pdfUri, savedPdf } from '../src/lib/pdfLibPages';
import { basePage } from '../src/lib/storage';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const HREFS = ['https://vi.wikipedia.org/wiki/A)', 'https://example.com/((\\', 'https://example.com/\ud800)', 'https://example.com/%E1%BA%BFt(ế)'];
const WRITTEN = ['https://vi.wikipedia.org/wiki/A)', 'https://example.com/((%5C', 'https://example.com/%EF%BF%BD)', 'https://example.com/%E1%BA%BFt(%E1%BA%BF)'];

const linksOf = async (bytes: ArrayBuffer) => (await lib.PDFDocument.load(bytes, { throwOnInvalidObject: true })).getPages().flatMap((page) =>
  (page.node.Annots()?.asArray() ?? []).map((ref) => page.doc.context.lookup(ref, lib.PDFDict).lookup(lib.PDFName.of('A'), lib.PDFDict).lookup(lib.PDFName.of('URI'), lib.PDFString).decodeText()));
const face = async () => {
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  return new Map<ConversionFace, LoadedFace>([['sans', createFace(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)]]);
};
const visual = (text: string) => {
  const characters = [...text];
  const levels = bidiLevels(characters, isRtlParagraph(text));
  return visualOrder(characters.map((character, index) => ({ character, level: levels[index] }))).map(({ character }) => character).join('');
};
const lines = (content: JSONContent[], attrs = {}): TextOp[] => [...layoutConversionPages({ type: 'doc', content: [{ type: 'paragraph', attrs, content }] }, { measure: (value, style) => [...value].length * style.size * 0.5, imageSize: () => ({ width: 1, height: 1 }), pageHeight: PAGE_HEIGHT - PAGE_MARGIN * 2 })].flat().filter((op): op is TextOp => op.kind === 'text');

test('link addresses with brackets, backslashes and broken characters keep the PDF intact', async () => {
  const blob = new Blob([PNG], { type: 'image/png' });
  const paged = await buildPdf({ title: 'a)(\\', page: { ...basePage(), language: 'vi)' }, runs: [], pages: [{ blob, mime: blob.type, pixelWidth: 1, pixelHeight: 1, cssWidth: 100, cssHeight: 100 }], links: HREFS.map((href) => ({ page: 0, x: 1, y: 1, w: 5, h: 5, href })) }, {});
  assert.deepEqual(await linksOf(await paged.arrayBuffer()), WRITTEN);
  const missing = async () => { throw new Error('pictures are not expected'); };
  const pdf = await createConversionPdf('a)(\\', await face(), { measure: () => 1, image: missing, glyphs: missing });
  const content = HREFS.map((href) => ({ type: 'text', text: 'link ', marks: [{ type: 'link', attrs: { href } }] }));
  for (const ops of layoutConversionPages({ type: 'doc', content: [{ type: 'paragraph', content }] }, { measure: () => 10, imageSize: () => ({ width: 1, height: 1 }), pageHeight: 900 })) await pdf.addPage(ops);
  assert.deepEqual([...new Set(await linksOf(await (await pdf.save()).arrayBuffer()))], WRITTEN);
});

test('a PDF that cannot be reopened with every page is not reported as finished', async () => {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([100, 100]);
  page.node.set(lib.PDFName.of('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ A: { URI: pdfUri(lib, HREFS[0]) } }))]));
  assert.ok((await savedPdf(pdf)).length);
  page.node.set(lib.PDFName.of('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ A: { URI: lib.PDFString.of(HREFS[0]) } }))]));
  await assert.rejects(savedPdf(pdf), /không mở lại được/);
});

test('right-to-left and mixed text is placed in reading order', () => {
  assert.equal(visual('אבג 123 (abc)'), ')abc( 123 גבא');
  assert.equal(visual('abc אבג 45 (דה) x'), 'abc )הד( 45 גבא x');
  assert.equal(visual('مر 1,234.5 20% -7'), '7- %20 1,234.5 رم');
  assert.equal(visual('Tiếng Việt (a) 12%'), 'Tiếng Việt (a) 12%');
});

test('Arabic runs stay whole, start at the right margin and keep their styles apart', () => {
  const written = lines([{ type: 'text', text: 'مرحبا بكم 123 (abc) ' }, { type: 'text', text: 'نهاية', marks: [{ type: 'bold' }] }]);
  assert.deepEqual(written.map((op) => op.text.trim()).filter(Boolean), ['مرحبا بكم', '123', '(', 'abc', ')', 'نهاية']);
  const ops = [...written].sort((a, b) => a.x - b.x);
  assert.deepEqual(ops.map((op) => [op.text.trim(), Boolean(op.style.rtl), op.style.bold]).filter(([value]) => value), [
    ['نهاية', true, true], [')', true, false], ['abc', false, false], ['(', true, false], ['123', false, false], ['مرحبا بكم', true, false],
  ]);
  for (let index = 1; index < ops.length; index += 1) assert.ok(Math.abs(ops[index].x - ops[index - 1].x - ops[index - 1].width) < 0.01);
  const last = ops.at(-1)!;
  assert.ok(Math.abs(last.x + last.width - (PAGE_WIDTH - PAGE_MARGIN)) < 0.01);
  assert.ok(Math.abs(lines([{ type: 'text', text: 'مرحبا' }], { textAlign: 'left' })[0].x - PAGE_MARGIN) < 0.01);
});

test('scripts that need shaping are drawn as whole pictures instead of loose glyphs', async () => {
  const faces = await face();
  const style = lines([{ type: 'text', text: 'a' }])[0].style;
  const parts = (value: string, extra: Partial<TextStyle> = {}) => textSegments(value, { ...style, ...extra }, faces, () => 9).map((part) => [part.text, part.face]);
  assert.deepEqual(parts('مرحبا', { rtl: true }), [['مرحبا', null]]);
  assert.deepEqual(parts('مرحبا'), [['مرحبا', null]]);
  assert.deepEqual(parts('น้ำผึ้ง'), [['น้ำผึ้ง', null]]);
  assert.deepEqual(parts('क्षत्रिय'), [['क्षत्रिय', null]]);
  assert.deepEqual(parts('ax\u0302b'), [['a', 'sans'], ['x\u0302', null], ['b', 'sans']]);
  assert.deepEqual(parts('Tiếng Việt'), [['Tiếng Việt', 'sans']]);
});

test('long unbroken text never splits a letter from its marks', () => {
  const ops = lines([{ type: 'text', text: 'ที่'.repeat(200) }]);
  assert.ok(ops.length > 1);
  for (const op of ops) assert.match(op.text, /^(ที่)+$/);
});

test('every page of a TIFF reports its own size, scale and resolution', async () => {
  const page = (width: number, height: number) => encodeTiff({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) } as ImageData, 300);
  const tiff = await joinEncodedTiffPages([await page(5000, 4000), await page(100, 80)]);
  const frames = await Array.fromAsync(decodeImageFrames(await tiff.arrayBuffer(), 'tiff'));
  assert.ok(frames[0].width < 5000 && Math.abs(frames[0].scale! - frames[0].width / 5000) < 1e-3);
  assert.deepEqual([frames[1].width, frames[1].height, frames[1].scale ?? 1], [100, 80, 1]);
  const placed = frames.map((frame, index) => imagePageScale(frame.width, frame.height, frame.scale ?? 1, [300, 150], index));
  assert.ok(Math.abs(frames[0].width * placed[0].pointsPerPixel - 1200) < 0.5);
  assert.deepEqual([placed[1].dpi, frames[1].width * placed[1].pointsPerPixel], [150, 48]);
});

test('every frame of an oversized animation is read and scaled', async () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { ImageDecoder: scope.ImageDecoder, document: scope.document };
  let closed = 0;
  scope.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, fillRect() {}, scale() {} }) }) };
  scope.ImageDecoder = class {
    static async isTypeSupported() { return true; }
    tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 2 } };
    completed = Promise.resolve();
    async decode() { return { image: { displayWidth: 5000, displayHeight: 4000, duration: 100000, close: () => { closed += 1; } } }; }
    close() {}
  };
  const chunk = (name: string, body: number[]) => [...Buffer.from(name), body.length, 0, 0, 0, ...body];
  const body = [...Buffer.from('WEBP'), ...chunk('VP8X', [2, 0, 0, 0, 0x87, 0x13, 0, 0x9f, 0x0f, 0]), ...chunk('ANIM', [0, 0, 0, 0, 0, 0]), ...chunk('ANMF', new Array(16).fill(0)), ...chunk('ANMF', new Array(16).fill(0))];
  const file = new File([new Uint8Array([...Buffer.from('RIFF'), body.length, 0, 0, 0, ...body])], 'an.webp');
  try {
    const seen: number[][] = [];
    for await (const { canvas, scale } of sourceImages(file, {}, false, [], undefined, async () => { throw new Error('the still picture path was used'); })) seen.push([canvas.width, canvas.height, Math.round(scale * 1000)]);
    assert.equal(seen.length, 2);
    for (const [width, height, scale] of seen) assert.ok(width * height <= 16_000_000 && Math.abs(width / 5 - scale) < 1.5);
    assert.equal(closed, 2);
  } finally { Object.assign(scope, saved); }
});
