import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { JSONContent } from '@tiptap/react';
import { buildMediaTextResult, readPdfLines, type MediaPage } from '../src/lib/mediaConversion';
import { contentImages, fontIsBold, imagePlacements, linkLines, pageLinks } from '../src/lib/mediaConversionPdfObjects';
import { checkSourceImageSize, encodeBmp, encodeTiff, fittedImageSize, shrinkPixels } from '../src/lib/mediaConversionRaster';
import { readImageInfo, withImageResolution } from '../src/lib/imageResolution';
import { buildPdf } from '../src/lib/docPageFormats';
import { conversionDocumentHtml, conversionHtmlFragment } from '../src/lib/officeConversionDocument';
import { CONTENT_WIDTH, PAGE_HEIGHT, PAGE_MARGIN, layoutConversionPages, type LayoutOp, type TextOp } from '../src/lib/officeConversionLayout';
import { createFace, neededFaces, textSegments, type ConversionFace, type LoadedFace } from '../src/lib/officeConversionFonts';
import { createConversionPdf } from '../src/lib/officeConversionPdf';
import { paintAndErase, segmentsFromTextItems, type PixelImage } from '../src/lib/slideTextPaint';
import { readSlideOutline } from '../src/lib/slideConversionOutline';
import { narrowFonts, patchLayoutEngineFonts, useVietnameseFonts } from '../scripts/layout-engine-fonts.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const VIETNAMESE = 'ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ';
const open = (bytes: Uint8Array) => getDocument({ data: bytes, useSystemFonts: false, fontExtraProperties: true }).promise;
const pixels = (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255), colorSpace: 'srgb' }) as ImageData;
const text = (value: string, ...marks: NonNullable<JSONContent['marks']>): JSONContent => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) });
const paragraph = (value: string, attrs = {}): JSONContent => ({ type: 'paragraph', attrs, content: [text(value)] });

async function hyphenPdf(lines: string[]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  lines.forEach((line, index) => page.drawText(line, { x: 20, y: 160 - index * 30, size: 12, font }));
  await pdf.flush();
  const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfrange <20> <2C> <0020> <2E> <7E> <002E> endbfrange 1 beginbfchar <2D> <00AD> endbfchar endcmap end end`;
  (pdf.context.lookup(font.ref) as import('pdf-lib').PDFDict).set(PDFName.of('ToUnicode'), pdf.context.register(pdf.context.stream(map)));
  return pdf.save();
}

test('hyphens stored as soft hyphens keep the minus sign of numbers', async () => {
  const doc = await open(await hyphenPdf(['-300.500', '1.250 -7', 'A-B']));
  try { assert.deepEqual((await readPdfLines(doc, 1)).lines.map((line) => line.text), ['-300.500', '1.250 -7', 'A-B']); }
  finally { await doc.loadingTask.destroy(); }
});

test('font weight comes from the PDF font and link annotations reach the text', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  const [regular, bold] = [await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold)];
  page.drawText('Regular link here', { x: 20, y: 150, size: 12, font: regular });
  page.drawText('Heavy', { x: 20, y: 100, size: 12, font: bold });
  const start = 20 + regular.widthOfTextAtSize('Regular ', 12);
  page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [start, 146, start + regular.widthOfTextAtSize('link', 12), 162], A: { S: 'URI', URI: PDFString.of('https://example.com/p') } })));
  const doc = await open(await pdf.save());
  try {
    const { lines } = await readPdfLines(doc, 1, true, true, { weights: true });
    assert.deepEqual(lines.map((line) => [line.text.trim(), line.bold, line.link]), [['Regular', false, undefined], ['link', false, 'https://example.com/p'], ['here', false, undefined], ['Heavy', true, undefined]]);
  } finally { await doc.loadingTask.destroy(); }
});

test('unsafe link targets are ignored and unnamed fonts leave the weight open', () => {
  assert.deepEqual(pageLinks([{ subtype: 'Link', url: 'javascript:alert(1)', rect: [0, 0, 1, 1] }], (x, y) => [x, y]), []);
  assert.deepEqual(['ABCDEF+Arial-BoldMT', 'ArialMT', 'CIDFont+F1', undefined].map((name) => fontIsBold({ name })), [true, false, undefined, undefined]);
  const line = { text: 'plain', x: 0, y: 0, width: 50, height: 10 };
  assert.deepEqual(linkLines([line], [{ href: 'https://example.com', x: 0, y: 40, width: 50, height: 10 }]), [line]);
});

test('each slide line has one weight unless its fonts really differ', () => {
  const width = 400;
  const image: PixelImage = { width, height: 80, data: new Uint8ClampedArray(width * 80 * 4).fill(255) };
  for (let index = 0; index < 12; index++) for (let y = 20; y < 56; y++) for (let x = 0; x < (index % 2 ? 3 : 9); x++) image.data.set([0, 0, 0, 255], (y * width + 20 + index * 30 + x) * 4);
  const words = Array.from({ length: 6 }, (_, index) => ({ text: 'ab', box: { x: 18 + index * 60, y: 18, width: 44, height: 40 } }));
  const guessed = paintAndErase({ ...image, data: image.data.slice() }, [{ text: 'ab ab ab ab ab ab', box: { x: 18, y: 18, width: 345, height: 40 }, words }]);
  assert.equal(guessed[0].runs.length, 1);
  const segments = segmentsFromTextItems([{ text: 'Name:', x: 18, y: 18, width: 160, height: 40, bold: true }, { text: 'value', x: 190, y: 18, width: 170, height: 40, bold: false, link: 'https://example.com' }], 1);
  assert.deepEqual(paintAndErase(image, segments)[0].runs, [{ text: 'Name:', bold: true }, { text: ' value', bold: false, link: 'https://example.com' }]);
});

test('image placements follow nested transforms and skip page backdrops', () => {
  const ops = { save: 1, restore: 2, transform: 3, paintFormXObjectBegin: 4, paintFormXObjectEnd: 5, beginGroup: 6, endGroup: 7, paintImageXObject: 8, paintInlineImageXObject: 9, paintImageXObjectRepeat: 10 };
  const placements = imagePlacements({ fnArray: [1, 3, 8, 2, 4, 3, 8, 5, 3, 8], argsArray: [null, [600, 0, 0, 800, 0, 0], ['back'], null, [[1, 0, 0, 1, 50, 60]], [100, 0, 0, 40, 0, 0], ['photo'], null, [2, 0, 0, 2, 5, 5], ['dot']] }, ops, [1, 0, 0, -1, 0, 800]);
  assert.deepEqual(contentImages(placements, { width: 600, height: 800 }).map(({ source, x, y, width, height }) => ({ source, x, y, width, height })), [{ source: 'photo', x: 50, y: 700, width: 100, height: 40 }]);
});

test('PDF pictures and links are written to Word and HTML', async () => {
  const page: MediaPage = {
    width: 600, height: 800,
    lines: [{ text: 'Above', x: 40, y: 40, width: 60, height: 12 }, { text: 'site', x: 40, y: 400, width: 40, height: 12, link: 'https://example.com/a?b=1&c=2' }],
    pictures: [{ x: 200, y: 100, width: 200, height: 100, blob: new Blob([PNG], { type: 'image/png' }) }],
  };
  const [html, docx] = await Promise.all(['html', 'docx'].map((target) => buildMediaTextResult([page], target, 'pictures')));
  const source = await html.files[0].blob.text();
  assert.match(source, /Above<\/pre><img [^>]*src="data:image\/png;base64,[^>]+><pre><a href="https:\/\/example\.com\/a\?b=1&amp;c=2">site<\/a>/);
  const zip = await JSZip.loadAsync(await docx.files[0].blob.arrayBuffer());
  const body = await zip.file('word/document.xml')!.async('string');
  assert.ok(body.indexOf('Above') < body.indexOf('<w:drawing>') && body.indexOf('<w:drawing>') < body.indexOf('<w:hyperlink'));
  assert.match(await zip.file('word/_rels/document.xml.rels')!.async('string'), /https:\/\/example\.com\/a\?b=1&amp;c=2/);
});

test('large photos are scaled to the canvas limits instead of refused', () => {
  assert.equal(fittedImageSize(4000, 3000).scale, 1);
  for (const [width, height] of [[6000, 4000], [12000, 500]]) {
    const fitted = fittedImageSize(width, height);
    assert.ok(fitted.width * fitted.height <= 16_000_000 && Math.max(fitted.width, fitted.height) <= 8192);
    assert.ok(Math.abs(fitted.width / fitted.height - width / height) < width / height * 0.01);
  }
  assert.doesNotThrow(() => checkSourceImageSize(12000, 9000));
  assert.throws(() => checkSourceImageSize(20000, 20000), /120 triệu/);
  assert.deepEqual([...shrinkPixels(new Uint8ClampedArray([0, 0, 0, 255, 200, 200, 200, 255]), 2, 1, 1, 1)], [100, 100, 100, 255]);
});

test('PNG, JPEG, BMP and TIFF outputs carry the resolution they were drawn at', async () => {
  const png = await withImageResolution(new Blob([PNG], { type: 'image/png' }), 144);
  const files = [png, encodeBmp(pixels(20, 10), 144), await encodeTiff(pixels(20, 10), 144)];
  for (const file of files) assert.equal(Math.round(readImageInfo(new Uint8Array(await file.arrayBuffer()))!.resolutions[0]!), 144);
  const jpeg = await withImageResolution(new Blob([jpegHeader(300, 200, 1)], { type: 'image/jpeg' }), 200);
  assert.deepEqual(readImageInfo(new Uint8Array(await jpeg.arrayBuffer())), { width: 300, height: 200, orientation: 1, components: 3, resolutions: [200] });
});

function jpegHeader(width: number, height: number, orientation: number): Uint8Array<ArrayBuffer> {
  const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  return new Uint8Array([0xff, 0xd8, ...exif, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 0xff, 0xd9]);
}

test('an unchanged JPEG keeps its bytes and its EXIF turn inside the PDF', async () => {
  const bytes = jpegHeader(300, 200, 6);
  assert.equal(readImageInfo(bytes)!.orientation, 6);
  const page = { size: 'A4' as const, orientation: 'portrait' as const, margins: { top: 0, right: 0, bottom: 0, left: 0 }, header: '', footer: '', pageNumbers: false };
  const blob = await buildPdf({ pages: [{ blob: new Blob([bytes]), mime: 'image/jpeg', pixelWidth: 200, pixelHeight: 300, cssWidth: 200, cssHeight: 300, orientation: 6 }], runs: [], links: [], title: 'photo', page });
  const output = Buffer.from(await blob.arrayBuffer());
  assert.ok(output.includes(Buffer.from(bytes)));
  const doc = await open(new Uint8Array(output));
  try {
    const pdfPage = await doc.getPage(1);
    const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const operations = await pdfPage.getOperatorList();
    assert.deepEqual([...operations.argsArray[operations.fnArray.indexOf(OPS.transform)]], [0, -225, 150, 0, 0, 225]);
  } finally { await doc.loadingTask.destroy(); }
});

type FakeNode = { nodeType: number; textContent: string; childNodes: FakeNode[]; tagName?: string; getAttribute?: (name: string) => string | null; hasAttribute?: (name: string) => boolean };

function element(tag: string, attributes: Record<string, string>, ...children: (FakeNode | string)[]): FakeNode {
  const childNodes = children.map((child): FakeNode => typeof child === 'string' ? { nodeType: 3, textContent: child, childNodes: [] } : child);
  return { nodeType: 1, tagName: tag.toUpperCase(), childNodes, textContent: childNodes.map((child) => child.textContent).join(''), getAttribute: (name) => attributes[name] ?? null, hasAttribute: (name) => name in attributes };
}

const fragment = (...nodes: FakeNode[]) => conversionHtmlFragment({ childNodes: nodes, querySelectorAll: () => [] } as unknown as DocumentFragment).json;

test('tabs survive the document model and its HTML export', () => {
  const json = fragment(element('p', {}, 'Tên:\tA \t B'), element('p', {}, 'x\n\ty'));
  assert.deepEqual(json.content!.map((node) => node.content![0].text), ['Tên:\tA\tB', 'x y']);
  assert.match(conversionDocumentHtml(json, 'tabs'), /<span style="white-space:pre">\t<\/span>/);
});

test('inline colours, sizes, fonts, highlights and cell looks are read from HTML', () => {
  const json = fragment(
    element('p', {}, element('span', { style: 'color:#c00000' }, element('span', { style: "font-size:20pt;font-family:'Times New Roman',serif" }, 'a')), element('mark', {}, 'b')),
    element('table', {}, element('tr', {}, element('td', { style: 'background-color:#e2f0d9;vertical-align:middle' }, 'c'))),
  );
  assert.deepEqual(json.content![0].content!.map((node) => node.marks), [[{ type: 'textStyle', attrs: { color: '#C00000', fontFamily: 'Times New Roman', fontSize: '20pt' } }], [{ type: 'highlight', attrs: { color: '#fff3a3' } }]]);
  assert.deepEqual(json.content![1].content![0].content![0].attrs, { colspan: 1, rowspan: 1, backgroundColor: '#E2F0D9', vAlign: 'middle' });
});

const pagesOf = (content: JSONContent[]) => [...layoutConversionPages({ type: 'doc', content }, { measure: (value, style) => [...value].length * style.size * 0.5, imageSize: () => ({ width: 100, height: 50 }), pageHeight: PAGE_HEIGHT - PAGE_MARGIN * 2 })];
const texts = (ops: LayoutOp[]) => ops.filter((op): op is TextOp => op.kind === 'text');

test('reflowed pages keep marks, alignment, tabs and list markers', () => {
  const [ops] = pagesOf([
    { type: 'paragraph', content: [text('bold', { type: 'bold' }), text(' x'), text('2', { type: 'superscript' }), text('red', { type: 'textStyle', attrs: { color: '#C00000', fontSize: '15pt' } }), text('link', { type: 'link', attrs: { href: 'https://example.com' } })] },
    paragraph('mid', { textAlign: 'center' }), paragraph('end', { textAlign: 'right' }), paragraph('a\tb'),
    { type: 'orderedList', attrs: { start: 9 }, content: [{ type: 'listItem', content: [paragraph('nine')] }] },
  ]);
  const found = (value: string) => texts(ops).find((op) => op.text.trim() === value)!;
  assert.equal(found('bold').style.bold, true);
  assert.equal(found('x').style.bold, false);
  assert.ok(found('2').y < found('x').y && found('2').style.size < 16);
  assert.deepEqual([found('red').style.color, found('red').style.size, found('link').style.href], ['#C00000', 20, 'https://example.com']);
  assert.equal(found('mid').x, PAGE_MARGIN + (CONTENT_WIDTH - 24) / 2);
  assert.equal(found('end').x, PAGE_MARGIN + CONTENT_WIDTH - 24);
  assert.equal(found('b').x, PAGE_MARGIN + 48);
  assert.equal(found('9.').y, found('nine').y);
});

test('headings never stay behind on the page before their text', () => {
  for (let count = 25; count < 40; count++) {
    const pages = pagesOf([...Array.from({ length: count }, (_, index) => paragraph(`line ${index}`)), { type: 'heading', attrs: { level: 2 }, content: [text('Heading')] }, paragraph('after')]);
    const at = (value: string) => pages.findIndex((ops) => texts(ops).some((op) => op.text === value));
    assert.equal(at('Heading'), at('after'), `${count} lines`);
  }
});

test('merged cells are drawn as one box and long rows continue on the next page', () => {
  const cell = (value: string, attrs = {}): JSONContent => ({ type: 'tableCell', attrs, content: [paragraph(value)] });
  const [ops] = pagesOf([{ type: 'table', content: [{ type: 'tableRow', content: [cell('wide', { colspan: 2 }), cell('c')] }, { type: 'tableRow', content: [cell('tall', { rowspan: 2, backgroundColor: '#1F4E79' }), cell('b'), cell('c')] }, { type: 'tableRow', content: [cell('b'), cell('c')] }] }]);
  const boxes = ops.filter((op) => op.kind === 'rect');
  assert.equal(boxes.length, 7);
  const [wide, corner, tall, middle] = boxes;
  assert.ok(Math.abs(wide.width + corner.width - CONTENT_WIDTH) < 0.01 && Math.abs(wide.width - tall.width - middle.width) < 0.01);
  assert.ok(Math.abs(tall.height - middle.height * 2) < 0.01);
  assert.equal(texts(ops).find((op) => op.text === 'tall')!.style.color, '#ffffff');
  const lines = Array.from({ length: 120 }, (_, index) => paragraph(`row ${index}`));
  const pages = pagesOf([{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: lines }] }] }]);
  assert.ok(pages.length > 1);
  assert.deepEqual(pages.flatMap(texts).map((op) => op.text), lines.map((line) => line.content![0].text));
  for (const op of pages.flatMap(texts)) assert.ok(op.y <= PAGE_HEIGHT - PAGE_MARGIN);
});

test('reflowed PDFs hold selectable Vietnamese vector text and link annotations', async () => {
  const load = async (file: string) => { const bytes = await readFile(new URL(`../node_modules/dejavu-fonts-ttf/ttf/${file}.ttf`, import.meta.url)); return createFace(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer); };
  const names: Partial<Record<ConversionFace, string>> = { sans: 'DejaVuSansCondensed', 'sans-bold': 'DejaVuSansCondensed-Bold', 'sans-italic': 'DejaVuSansCondensed-Oblique', 'sans-bold-italic': 'DejaVuSansCondensed-BoldOblique', serif: 'DejaVuSerifCondensed', 'serif-bold': 'DejaVuSerifCondensed-Bold', 'serif-italic': 'DejaVuSerifCondensed-Italic', 'serif-bold-italic': 'DejaVuSerifCondensed-BoldItalic' };
  const faces = new Map<ConversionFace, LoadedFace>();
  for (const [name, file] of Object.entries(names)) faces.set(name as ConversionFace, await load(file));
  const alphabet = VIETNAMESE + VIETNAMESE.toLowerCase();
  for (const [name, face] of faces) assert.ok([...alphabet].every((letter) => face.font.hasGlyphForCodePoint(letter.codePointAt(0)!)), name);
  const json: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [text(`${alphabet} `), text('office', { type: 'bold' }, { type: 'link', attrs: { href: 'https://example.com/a?b=1' } })] }] };
  assert.deepEqual(neededFaces(json), ['sans', 'sans-bold']);
  const glyphs = async () => { throw new Error('glyph pictures are not expected'); };
  const pdf = await createConversionPdf('vector', faces, { measure: () => 1, image: glyphs, glyphs });
  for (const ops of layoutConversionPages(json, { measure: (value, style) => textSegments(value, style, faces, () => 1).reduce((sum, item) => sum + item.width, 0), imageSize: () => ({ width: 1, height: 1 }), pageHeight: 900 })) await pdf.addPage(ops);
  assert.equal(pdf.hasDrawnGlyphs(), false);
  const bytes = new Uint8Array(await (await pdf.save()).arrayBuffer());
  assert.ok(bytes.length < 120_000);
  const doc = await open(bytes);
  try {
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    assert.equal(content.items.map((item) => 'str' in item ? item.str : '').join('').replace(/\s/g, ''), `${alphabet}office`);
    assert.deepEqual((await page.getAnnotations()).map((annotation) => annotation.url), ['https://example.com/a?b=1']);
  } finally { await doc.loadingTask.destroy(); }
});

test('characters outside the embedded fonts are separated for drawing', async () => {
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  const faces = new Map([['sans', createFace(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)]] as const);
  const [ops] = pagesOf([paragraph('a')]);
  const segments = textSegments('ab中文c', texts(ops)[0].style, faces as Map<ConversionFace, LoadedFace>, () => 32);
  assert.deepEqual(segments.map(({ text: value, face }) => [value, face]), [['ab', 'sans'], ['中文', null], ['c', 'sans']]);
});

test('slide outlines keep hyperlinks and speaker notes', async () => {
  const zip = new JSZip();
  const rels = (items: string) => `<Relationships>${items}</Relationships>`;
  zip.file('ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', rels('<Relationship Id="r1" Target="slides/slide1.xml"/>'));
  zip.file('ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:rPr><a:hlinkClick r:id="r2"/></a:rPr><a:t>site</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/slides/_rels/slide1.xml.rels', rels('<Relationship Id="r2" Target="https://example.com/s" TargetMode="External"/><Relationship Id="r3" Target="../notesSlides/notesSlide1.xml"/>'));
  const shape = (type: string, value: string) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${value}</a:t></a:r></a:p></p:txBody></p:sp>`;
  zip.file('ppt/notesSlides/notesSlide1.xml', `<p:notes><p:cSld><p:spTree>${shape('sldNum', '1')}${shape('body', 'say hello')}</p:spTree></p:cSld></p:notes>`);
  const { content } = await readSlideOutline(zip, {});
  assert.deepEqual(content!.slice(1).map((node) => node.content![0]), [text('site', { type: 'link', attrs: { href: 'https://example.com/s' } }), text('Ghi chú diễn giả:', { type: 'bold' }), text('say hello')]);
});

test('the layout engine replaces Cambria and Arial Narrow with fonts that have Vietnamese letters', async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const decode = (value: Uint8Array | null) => new TextDecoder().decode(value!);
  const fonts = { Regular: btoa('narrow') };
  const names = '<family>Caladea</family><family>Liberation Sans Narrow</family><prop oor:name="SubstFonts"><value>arialnarrowmt;liberationsansnarrow;caladea</value>';
  const replaced = '<family>Gentium Book Basic</family><family>Office 23 Narrow</family><prop oor:name="SubstFonts"><value>arialnarrowmt;office23narrow;gentiumbookbasic</value>';
  assert.equal(useVietnameseFonts('/fonts/Caladea-Bold.ttf', encode('font'), fonts), null);
  assert.equal(decode(useVietnameseFonts('/fonts/LiberationSansNarrow-Regular.ttf', encode('font'), fonts)), 'narrow');
  assert.throws(() => useVietnameseFonts('/fonts/LiberationSansNarrow-Bold.ttf', encode('font'), fonts));
  assert.equal(decode(useVietnameseFonts('/etc/fonts/conf.d/30-metric-aliases.conf', encode(names), fonts)), replaced);
  assert.match(decode(useVietnameseFonts('/fonts/truetype/fc_local.conf', encode('<fontconfig></fontconfig>'), fonts)), /<family>Liberation Sans Narrow<\/family><accept><family>Office 23 Narrow<\/family><\/accept><\/alias><\/fontconfig>$/);
  assert.equal(decode(useVietnameseFonts('/program/other.txt', encode(names), fonts)), names);
  const patched = patchLayoutEngineFonts('before;Module["FS_createDataFile"](this.name,null,byteArray,true,true,true);after', fonts);
  const run = new Function('Module', 'byteArray', patched.replace('before;', '').replace('after', '')) as (module: unknown, bytes: Uint8Array) => void;
  const written: string[] = [];
  const module = { FS_createDataFile: (name: string, _: null, bytes: Uint8Array) => written.push(`${name}=${decode(bytes)}`) };
  run.call({ name: '/x/Caladea-Regular.ttf' }, module, encode('font'));
  run.call({ name: '/x/LiberationSansNarrow-Regular.ttf' }, module, encode('font'));
  run.call({ name: '/x/fc_local.conf' }, module, encode(names));
  assert.deepEqual(written, ['/x/LiberationSansNarrow-Regular.ttf=narrow', `/x/fc_local.conf=${replaced}`]);
  assert.throws(() => patchLayoutEngineFonts('nothing', fonts));
  const letters = 'ÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯư₫' + String.fromCodePoint(...Array.from({ length: 0x1efa - 0x1ea0 }, (_, index) => 0x1ea0 + index));
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  const bundled = Object.entries(narrowFonts());
  assert.equal(bundled.length, 4);
  for (const [style, data] of bundled) {
    const font = fontkit.create(Buffer.from(data, 'base64'));
    assert.equal(font.familyName, 'Office 23 Narrow');
    assert.deepEqual([...letters].filter((letter) => !font.hasGlyphForCodePoint(letter.codePointAt(0)!)), [], style);
  }
});
