import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signedAngle, turnBox, turnedSize } from '../src/lib/ocr/uprightPage';
import { isBoldStroke, pageTypeface, strokeProfile } from '../src/lib/ocr/typeface';
import { prepareEditableBackground } from '../src/lib/ocr/editableBackground';

function raster(width: number, height: number) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}
function fill(image: ReturnType<typeof raster>, x0: number, y0: number, x1: number, y1: number, color: number[] = [15, 15, 15]) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) image.data.set([...color, 255], (y * image.width + x) * 4);
}
const prepare = (image: ReturnType<typeof raster>, boxes: number[][]) => prepareEditableBackground(image, boxes.map(([x0, y0, x1, y1], index) => ({ text: `Dòng ${index}`, confidence: 95, bbox: { x0, y0, x1, y1 } })), image.width, image.height);

test('a slightly skewed page keeps its size and a sideways page swaps it', () => {
  assert.deepEqual(turnedSize(595, 842, 1.6), { width: 595, height: 842 });
  const sideways = turnedSize(842, 595, 90.5);
  assert.ok(Math.abs(sideways.width - 595) < 1e-6 && Math.abs(sideways.height - 842) < 1e-6);
  assert.ok(turnedSize(595, 842, 8).width > 595);
  assert.equal(signedAngle(358.4).toFixed(1), '-1.6');
  assert.equal(signedAngle(180), -180);
});

test('boxes follow a half and a quarter turn exactly', () => {
  const round = (box: object) => Object.values(box).map((value) => Math.round(value as number));
  assert.deepEqual(round(turnBox({ x0: 10, y0: 20, x1: 110, y1: 40 }, 600, 800, 180)), [490, 760, 590, 780]);
  assert.deepEqual(round(turnBox({ x0: 10, y0: 20, x1: 110, y1: 40 }, 600, 800, 90)), [760, 10, 780, 110]);
});

test('overlapping boxes of neighboring lines keep each line at its own height', () => {
  const image = raster(200, 100);
  for (let x = 20; x < 180; x += 12) { fill(image, x, 20, x + 5, 38); fill(image, x, 48, x + 5, 66); }
  const { lines, pixels } = prepare(image, [[15, 10, 185, 53], [15, 32, 185, 76]]);
  assert.deepEqual(lines.map(({ y, height }) => [y, height]), [[20, 18], [48, 18]]);
  assert.ok(pixels.every((value) => value === 255));
});

test('text covered by a stamp keeps the color of the text', () => {
  const image = raster(200, 60);
  for (let x = 20; x < 180; x += 16) fill(image, x, 20, x + 4, 38);
  fill(image, 60, 14, 110, 19, [200, 30, 40]);
  fill(image, 60, 39, 130, 44, [200, 30, 40]);
  const { lines } = prepare(image, [[15, 12, 185, 46]]);
  assert.ok(lines[0].color.every((value) => value < 0.1));
});

test('a table rule beside a cell does not widen its text', () => {
  const image = raster(200, 80);
  fill(image, 12, 0, 14, 80);
  fill(image, 150, 0, 152, 80);
  for (let x = 24; x < 130; x += 12) fill(image, x, 30, x + 5, 48);
  const { lines, pixels } = prepare(image, [[10, 24, 154, 54]]);
  assert.deepEqual([lines[0].x, lines[0].width], [24, 101]);
  assert.equal(pixels[(40 * 200 + 12) * 4], 15);
  assert.equal(pixels[(40 * 200 + 26) * 4], 255);
});

test('stroke contrast tells serif from sans and stem width tells bold from regular', () => {
  const letters = (stem: number, bar: number) => {
    const values = new Float32Array(240 * 24).fill(250);
    for (let left = 4; left < 220; left += 20) for (let y = 0; y < 24; y++) for (let x = 0; x < 14; x++) {
      if (x < stem || x >= 14 - stem || y < bar) values[y * 240 + left + x] = 10;
    }
    return strokeProfile(values, 240, 24);
  };
  const serif = letters(3, 1), sans = letters(3, 3), heavy = letters(5, 5);
  assert.equal(pageTypeface([{ profile: serif, weight: 10 }]), 'serif');
  assert.equal(pageTypeface([{ profile: sans, weight: 10 }, { profile: null, weight: 60 }]), 'sans');
  assert.equal(isBoldStroke(sans, 30), false);
  assert.equal(isBoldStroke(heavy, 30), true);
  assert.equal(strokeProfile(new Float32Array(100).fill(250), 10, 10), null);
});
