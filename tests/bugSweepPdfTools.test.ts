import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, PDFStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { addPageNumbers, addWatermark, cropPdf, deletePages, insertBlankPage, insertImagePage, readProperties, visibleBox, writeProperties } from '../src/editors/pdf/pdfTools.ts';
import { jpegOrientation } from '../src/editors/pdf/jpegOrientation.ts';
import { pdfBaseName } from '../src/editors/pdf/pdfBytes.ts';

type Matrix = [number, number, number, number, number, number];
const name = PDFName.of;
const LETTER_BOX = [0, 0, 600, 800];

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];

function pageContent(page: PDFPage) {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => page.doc.context.lookup(ref, PDFStream)) : [contents];
  return streams.map((stream) => new TextDecoder('latin1').decode(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream!.getContents())).join('\n');
}

function imageCorners(page: PDFPage) {
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  for (const line of pageContent(page).split('\n')) {
    if (line.endsWith(' cm')) matrix = multiply(line.split(' ').slice(0, 6).map(Number) as Matrix, matrix);
    if (line.endsWith(' Do')) break;
  }
  const at = (x: number, y: number) => ({ x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] });
  return { topLeft: at(0, 1), topRight: at(1, 1), bottomLeft: at(0, 0), bottomRight: at(1, 0) };
}

function jpeg(width: number, height: number, orientation: number, little = false) {
  const u16 = (value: number) => (little ? [value & 255, value >> 8] : [value >> 8, value & 255]);
  const u32 = (value: number) => (little ? [...u16(value), 0, 0] : [0, 0, ...u16(value)]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const frame = [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0];
  const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  return new Uint8Array([0xff, 0xd8, ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0]), ...segment(0xe1, exif), ...segment(0xc0, frame), 0xff, 0xd9]);
}

const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS5sAAAAASUVORK5CYII=', 'base64'));

async function blankPdf(width: number, height: number, pages = 1) {
  const doc = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) doc.addPage([width, height]);
  return doc;
}

test('the EXIF orientation is read from both byte orders and defaults to upright', () => {
  for (let orientation = 1; orientation <= 8; orientation += 1) {
    assert.equal(jpegOrientation(jpeg(4, 2, orientation)), orientation);
    assert.equal(jpegOrientation(jpeg(4, 2, orientation, true)), orientation);
  }
  assert.equal(jpegOrientation(jpeg(4, 2, 9)), 1);
  assert.equal(jpegOrientation(PNG), 1);
  const photo = jpeg(4, 2, 6);
  for (let length = 0; length < photo.length; length += 1) assert.ok([1, 6].includes(jpegOrientation(photo.slice(0, length))));
});

test('a phone photo inserted as a page is upright for every EXIF orientation', async () => {
  const corners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft', 'topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
  const topRights = ['topRight', 'topLeft', 'bottomLeft', 'bottomRight', 'bottomLeft', 'bottomRight', 'topRight', 'topLeft'];
  const bytes = await (await blankPdf(600, 800)).save();
  for (let orientation = 1; orientation <= 8; orientation += 1) {
    const result = await insertImagePage(bytes, { bytes: jpeg(300, 200, orientation), format: 'jpeg' }, 0);
    const drawn = imageCorners((await PDFDocument.load(result.bytes)).getPage(1));
    const [width, height] = orientation >= 5 ? [200, 300] : [300, 200];
    const left = (600 - width) / 2;
    const bottom = (800 - height) / 2;
    const expected: Record<string, number[]> = { topLeft: [left, bottom + height], topRight: [left + width, bottom + height], bottomLeft: [left, bottom], bottomRight: [left + width, bottom] };
    for (const [point, corner] of [[drawn.topLeft, corners[orientation - 1]], [drawn.topRight, topRights[orientation - 1]]] as const) {
      assert.ok(Math.hypot(point.x - expected[corner][0], point.y - expected[corner][1]) < 0.01, `orientation ${orientation} ${corner}`);
    }
  }
});

test('a phone photo used as a watermark keeps its upright proportions', async () => {
  const bytes = await (await blankPdf(600, 800)).save();
  const result = await addWatermark(bytes, { kind: 'image', image: { bytes: jpeg(300, 200, 6), format: 'jpeg' }, layout: 'horizontal' });
  const drawn = imageCorners((await PDFDocument.load(result.bytes)).getPage(0));
  assert.ok(Math.abs((drawn.topLeft.x - drawn.bottomLeft.x) / (drawn.topLeft.y - drawn.topRight.y) - 200 / 300) < 0.001);
  assert.ok(Math.abs((drawn.topLeft.x + drawn.bottomRight.x) / 2 - 300) < 0.01);
  assert.ok(Math.abs((drawn.topLeft.y + drawn.bottomRight.y) / 2 - 400) < 0.01);
});

test('an image inserted into a tiny page is drawn upright inside the page', async () => {
  for (const [width, height] of [[60, 60], [72, 72], [70, 300]]) {
    const bytes = await (await blankPdf(width, height)).save();
    const page = (await PDFDocument.load((await insertImagePage(bytes, { bytes: jpeg(300, 200, 1), format: 'jpeg' }, 0)).bytes)).getPage(1);
    const { topLeft, bottomRight } = imageCorners(page);
    assert.ok(bottomRight.x - topLeft.x > width / 2);
    assert.ok(topLeft.y > bottomRight.y);
    assert.ok(topLeft.x >= 0 && bottomRight.y >= 0 && bottomRight.x <= width && topLeft.y <= height);
  }
});

test('page tools use the visible area when the crop box is oversized, reversed or outside', async () => {
  for (const [crop, expected] of [
    [[-100, -100, 700, 900], LETTER_BOX],
    [[600, 800, 0, 0], LETTER_BOX],
    [[900, 900, 1000, 1000], LETTER_BOX],
    [[50, 60, 700, 500], [50, 60, 550, 440]],
  ]) {
    const doc = await blankPdf(600, 800);
    doc.getPage(0).node.set(name('CropBox'), doc.context.obj(crop));
    assert.deepEqual(Object.values(visibleBox(doc.getPage(0))), expected);
  }
  const doc = await blankPdf(600, 800);
  doc.getPage(0).node.set(name('CropBox'), doc.context.obj([-100, -100, 700, 900]));
  const bytes = await doc.save();
  const numbered = await PDFDocument.load((await addPageNumbers(bytes, 'bottom-right', 'number')).bytes);
  const [, x, y] = /1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/.exec(pageContent(numbered.getPage(0)))!.map(Number);
  assert.ok(x > 500 && x < 600 && y > 0 && y < 100);
  const cropped = await PDFDocument.load((await cropPdf(bytes, { top: 50, right: 50, bottom: 50, left: 50 }, null)).bytes);
  assert.deepEqual(cropped.getPage(0).getCropBox(), { x: 50, y: 50, width: 500, height: 700 });
  const blank = await PDFDocument.load((await insertBlankPage(bytes, 0)).bytes);
  assert.deepEqual(blank.getPage(1).getSize(), { width: 600, height: 800 });
});

test('UTF-8 document properties are readable and untouched fields are written back unchanged', async () => {
  const doc = await blankPdf(100, 100);
  doc.setTitle('x');
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  const title = PDFHexString.of(Buffer.from('\ufeffBáo cáo tháng', 'utf8').toString('hex'));
  info.set(name('Title'), title);
  const bytes = await doc.save();
  const properties = await readProperties(bytes);
  assert.equal(properties.title, 'Báo cáo tháng');
  const saved = await writeProperties(bytes, { ...properties, author: 'Nguyễn Văn A' });
  assert.deepEqual(await readProperties(saved), { ...properties, author: 'Nguyễn Văn A' });
  const reloaded = await PDFDocument.load(saved, { updateMetadata: false });
  assert.equal(String(reloaded.context.lookup(reloaded.context.trailerInfo.Info, PDFDict).get(name('Title'))), String(title));
  assert.equal((await readProperties(await writeProperties(saved, { ...properties, title: '' }))).title, '');
});

type Bookmark = { title: string; page?: number; action?: boolean; open?: boolean; children?: Bookmark[] };

function addOutline(doc: PDFDocument, bookmarks: Bookmark[]) {
  const write = (parent: PDFDict, parentRef: PDFRef, items: Bookmark[]) => {
    const refs = items.map(() => doc.context.nextRef());
    items.forEach((item, index) => {
      const destination = item.page === undefined ? null : [doc.getPage(item.page).ref, 'Fit'];
      const node = doc.context.obj({ Title: PDFString.of(item.title), Parent: parentRef, ...(destination ? item.action ? { A: { S: 'GoTo', D: destination } } : { Dest: destination } : {}) }) as PDFDict;
      if (index) node.set(name('Prev'), refs[index - 1]);
      if (index < items.length - 1) node.set(name('Next'), refs[index + 1]);
      if (item.children) {
        write(node, refs[index], item.children);
        node.set(name('Count'), PDFNumber.of(item.open ? item.children.length : -item.children.length));
      }
      doc.context.assign(refs[index], node);
    });
    parent.set(name('First'), refs[0]);
    parent.set(name('Last'), refs[refs.length - 1]);
  };
  const root = doc.context.obj({ Type: 'Outlines' }) as PDFDict;
  const rootRef = doc.context.register(root);
  write(root, rootRef, bookmarks);
  doc.catalog.set(name('Outlines'), rootRef);
}

function readOutline(doc: PDFDocument, parent: PDFDict): Bookmark[] {
  const items: Bookmark[] = [];
  let ref = parent.get(name('First')) as PDFRef | undefined;
  let previous: PDFRef | undefined;
  while (ref) {
    const node = doc.context.lookup(ref, PDFDict);
    assert.equal(node.get(name('Prev')), previous);
    const destination = node.lookupMaybe(name('Dest'), PDFArray) ?? node.lookupMaybe(name('A'), PDFDict)?.lookup(name('D'), PDFArray);
    const children = readOutline(doc, node);
    items.push({
      title: node.lookup(name('Title'), PDFString).asString(),
      ...(destination ? { page: doc.getPages().findIndex((page) => page.ref === destination.get(0)) } : {}),
      ...(children.length ? { open: node.lookup(name('Count'), PDFNumber).asNumber() > 0, children } : {}),
    });
    previous = ref;
    ref = node.get(name('Next')) as PDFRef | undefined;
  }
  assert.equal(parent.get(name('Last')), previous);
  return items;
}

test('deleting a page keeps the bookmarks of the remaining pages', async () => {
  const doc = await blankPdf(200, 200, 4);
  addOutline(doc, [
    { title: 'One', page: 0 },
    { title: 'Two', page: 1, open: true, children: [{ title: 'Two A', page: 1 }, { title: 'Two B', page: 2, action: true }] },
    { title: 'Three', page: 2, children: [{ title: 'Three A', page: 1 }, { title: 'Three B', page: 3 }] },
    { title: 'Gone', page: 1 },
  ]);
  const edited = await PDFDocument.load((await deletePages(await doc.save(), [1], { keepAttributes: true })).bytes);
  const root = edited.catalog.lookup(name('Outlines'), PDFDict);
  assert.deepEqual(readOutline(edited, root), [
    { title: 'One', page: 0 },
    { title: 'Two', open: true, children: [{ title: 'Two B', page: 1 }] },
    { title: 'Three', page: 1, open: false, children: [{ title: 'Three B', page: 2 }] },
  ]);
  assert.equal(root.lookup(name('Count'), PDFNumber).asNumber(), 4);
});

test('deleting every bookmarked page leaves no empty outline', async () => {
  const doc = await blankPdf(200, 200, 2);
  addOutline(doc, [{ title: 'Gone', page: 1 }]);
  const edited = await PDFDocument.load((await deletePages(await doc.save(), [1])).bytes);
  assert.equal(edited.catalog.has(name('Outlines')), false);
});

test('a dot inside a document title is not treated as a file extension', () => {
  assert.equal(pdfBaseName('Báo cáo v1.2 ngày 05.12.2026'), 'Báo cáo v1.2 ngày 05.12.2026');
  assert.equal(pdfBaseName('Hợp đồng.PDF'), 'Hợp đồng');
  assert.equal(pdfBaseName('.pdf'), 'tai-lieu');
});
