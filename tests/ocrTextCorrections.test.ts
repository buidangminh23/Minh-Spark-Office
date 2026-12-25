import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySuperscript, correctOcrText, restoreAreaUnits } from '../src/lib/ocr/textCorrections';
import { lineTypefaces } from '../src/lib/ocr/typeface';

const TWO = ['.####.', '##..##', '....##', '....##', '...##.', '..##..', '.##...', '##....', '######', '######'];
const THREE = ['.####.', '##..##', '....##', '..###.', '..###.', '....##', '....##', '....##', '##..##', '.####.'];
const BLOCK = ['######', '######', '######', '######', '######', '######', '######', '######', '######', '######'];

function unitImage(glyph: string[]) {
  const image = { width: 50, height: 30, data: new Uint8ClampedArray(1500).fill(255) };
  const ink = (x: number, y: number) => { image.data[y * image.width + x] = 10; };
  for (let y = 12; y < 26; y++) for (const x of [5, 6, 12, 13, 19, 20]) ink(x, y);
  for (let x = 5; x < 21; x++) ink(x, 12);
  glyph.forEach((row, y) => [...row].forEach((cell, x) => { if (cell === '#') ink(24 + x, 5 + y); }));
  return image;
}
const box = { x0: 0, y0: 0, x1: 50, y1: 30 };

test('area and volume units recover the superscript drawn in the scan', () => {
  assert.equal(restoreAreaUnits({ text: '40 m?', confidence: 0.8 }, unitImage(TWO), box).text, '40 m²');
  assert.equal(restoreAreaUnits({ text: '40 m?', confidence: 0.8 }, unitImage(THREE), box).text, '40 m³');
});

test('an unclear superscript is never guessed and lowers the confidence', () => {
  const result = restoreAreaUnits({ text: '40 m?', confidence: 0.9 }, unitImage(BLOCK), box);
  assert.equal(result.text, '40 m?');
  assert.ok(result.confidence < 0.6);
  assert.equal(classifySuperscript(unitImage(TWO), { x0: 24, y0: 5, x1: 30, y1: 9 }), null);
});

test('a real question mark stays as it was read', () => {
  const reading = { text: 'Anh đi mấy km?', confidence: 0.9 };
  assert.deepEqual(restoreAreaUnits(reading, unitImage([]), box), reading);
});

test('text corrections only touch unambiguous patterns', () => {
  assert.equal(correctOcrText('dvt'), 'ĐVT');
  assert.equal(correctOcrText('Đá Ix2 xây dựng'), 'Đá 1x2 xây dựng');
  assert.equal(correctOcrText('Tổng 27.750.000 a'), 'Tổng 27.750.000 đ');
  assert.equal(correctOcrText('27.000 ạ'), '27.000 đ');
  assert.equal(correctOcrText('Dạ 1.250.000 ạ.'), 'Dạ 1.250.000 ạ.');
  for (const text of ['Lô 12 a', 'Khu 1.250 ao', 'Ixora', 'dvt khác']) assert.equal(correctOcrText(text), text);
});

test('columns set in different fonts keep their own typeface', () => {
  const column = (x: number, contrast: number) => Array.from({ length: 8 }, (_, index) => ({ profile: { stem: 5, contrast }, weight: 24, x, y: index * 20, width: 200, height: 12 }));
  const faces = lineTypefaces([...column(40, 0.85), ...column(320, 0.4)]);
  assert.deepEqual(faces, [...Array(8).fill('sans'), ...Array(8).fill('serif')]);
  const outlier = [...column(40, 0.4)];
  outlier[3].profile = { stem: 5, contrast: 0.9 };
  assert.deepEqual(lineTypefaces(outlier), Array(8).fill('serif'));
});

test('a measured or lone unit without a readable superscript stays an image instead of showing a question mark', () => {
  for (const text of ['m?', '45,75 m?', 'Dài 12 km? cáp']) assert.ok(restoreAreaUnits({ text, confidence: 0.93 }, unitImage([]), box).confidence < 0.6, text);
});
