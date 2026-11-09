import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument, degrees } from 'pdf-lib';
import { contentBounds, parsePageGroups, viewRectToPdf, viewToPdf, viewSize } from '../src/editors/pdf/pdfGeometry';
import {
  addWatermark,
  createBlankPdf,
  cropMargins,
  deletePages,
  drawShapes,
  extractPages,
  insertPdfs,
  pageCountOf,
  pageViewSizes,
  rasterPagesToPdf,
  rotatePages,
  stampImage,
} from '../src/editors/pdf/pdfOps';

const require = createRequire(import.meta.url);
const ONE_PIXEL_PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

async function samplePdf(sizes: [number, number][], rotation = 0) {
  const doc = await PDFDocument.create();
  for (const size of sizes) doc.addPage(size).setRotation(degrees(rotation));
  return doc.save();
}

test('parsePageGroups reads ranges, singles and reversed ranges', () => {
  assert.deepEqual(parsePageGroups('1-3, 5', 6), [[1, 2, 3], [5]]);
  assert.deepEqual(parsePageGroups('4-2', 6), [[4, 3, 2]]);
  assert.equal(parsePageGroups('0-2', 6), null);
  assert.equal(parsePageGroups('7', 6), null);
  assert.equal(parsePageGroups('a', 6), null);
  assert.equal(parsePageGroups('  ', 6), null);
});

test('viewToPdf maps every rotation back to the unrotated page space', () => {
  const crop = { x: 10, y: 20, width: 100, height: 200 };
  assert.deepEqual(viewToPdf({ u: 0, v: 0 }, crop, 0), { x: 10, y: 220 });
  assert.deepEqual(viewToPdf({ u: 0, v: 0 }, crop, 90), { x: 10, y: 20 });
  assert.deepEqual(viewToPdf({ u: 0, v: 0 }, crop, 180), { x: 110, y: 20 });
  assert.deepEqual(viewToPdf({ u: 0, v: 0 }, crop, 270), { x: 110, y: 220 });
  for (const angle of [0, 90, 180, 270]) {
    const size = viewSize(crop, angle);
    const box = viewRectToPdf({ u: 0, v: 0, w: size.width, h: size.height }, crop, angle);
    assert.deepEqual(box, crop, `full page at ${angle}`);
  }
});

test('contentBounds finds the non-white area', () => {
  const width = 4, height = 3;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const dark = (x: number, y: number) => data.set([0, 0, 0, 255], (y * width + x) * 4);
  dark(1, 1);
  dark(2, 2);
  assert.deepEqual(contentBounds(data, width, height), { left: 1, top: 1, right: 3, bottom: 3 });
  assert.equal(contentBounds(new Uint8ClampedArray(16).fill(255), 2, 2), null);
});

test('extractPages, insertPdfs, deletePages and rotatePages change the page list', async () => {
  const base = await samplePdf([[100, 100], [200, 200], [300, 300]]);
  const extra = await samplePdf([[400, 400]]);
  const picked = await extractPages(base, [3, 1]);
  assert.deepEqual((await pageViewSizes(picked)).map((s) => s.width), [300, 100]);
  const merged = await insertPdfs(base, [extra], 1);
  assert.deepEqual((await pageViewSizes(merged)).map((s) => s.width), [100, 400, 200, 300]);
  const fewer = await deletePages(base, [2]);
  assert.equal(await pageCountOf(fewer), 2);
  await assert.rejects(deletePages(base, [1, 2, 3]));
  const turned = await rotatePages(base, [1], 90);
  assert.equal((await PDFDocument.load(turned)).getPage(0).getRotation().angle, 90);
});

test('cropMargins shrinks the visible page on rotated pages too', async () => {
  const mm = 72 / 25.4;
  for (const rotation of [0, 90]) {
    const base = await samplePdf([[595, 842]], rotation);
    const cropped = await cropMargins(base, [1], { top: 10, right: 0, bottom: 0, left: 20 });
    const [size] = await pageViewSizes(cropped);
    const before = rotation ? { width: 842, height: 595 } : { width: 595, height: 842 };
    assert.ok(Math.abs(size.width - (before.width - 20 * mm)) < 0.01, `width at ${rotation}`);
    assert.ok(Math.abs(size.height - (before.height - 10 * mm)) < 0.01, `height at ${rotation}`);
  }
  await assert.rejects(cropMargins(await samplePdf([[100, 100]]), [1], { top: 30, right: 0, bottom: 30, left: 0 }));
});

test('drawShapes, stampImage and addWatermark write page content', async () => {
  const base = await samplePdf([[595, 842]]);
  const marks = new Map([[1, [
    { kind: 'rect' as const, rect: { u: 10, v: 10, w: 50, h: 40 }, color: '#ff0000', width: 2 },
    { kind: 'highlight' as const, rect: { u: 10, v: 60, w: 50, h: 10 }, color: '#ffff00', width: 1 },
    { kind: 'line' as const, rect: { u: 0, v: 0, w: 100, h: 100 }, color: '#000000', width: 1 },
    { kind: 'ellipse' as const, rect: { u: 100, v: 100, w: 80, h: 40 }, color: '#0000ff', width: 1 },
  ]]]);
  const drawn = await drawShapes(base, marks);
  assert.ok(drawn.length > base.length);
  const stamped = await stampImage(base, ONE_PIXEL_PNG, [{ page: 1, rect: { u: 400, v: 700, w: 120, h: 60 } }]);
  assert.ok(stamped.length > base.length);
  const fontBytes = readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  const marked = await addWatermark(base, { text: 'BẢN SAO', fontBytes, color: '#dc2626', opacity: 0.2, size: 60, pages: [1] }, { title: 'Hồ sơ', keep: true });
  const reloaded = await PDFDocument.load(marked);
  assert.equal(reloaded.getTitle(), 'Hồ sơ');
});

test('rasterPagesToPdf and createBlankPdf build valid documents', async () => {
  const fromImages = await rasterPagesToPdf([{ bytes: ONE_PIXEL_PNG, mime: 'image/png', widthPt: 200, heightPt: 100 }], { title: 'x', keep: false });
  const [size] = await pageViewSizes(fromImages);
  assert.deepEqual(size, { width: 200, height: 100 });
  assert.ok(!(await PDFDocument.load(fromImages)).getTitle());
  assert.equal(await pageCountOf(await createBlankPdf(2)), 2);
});
