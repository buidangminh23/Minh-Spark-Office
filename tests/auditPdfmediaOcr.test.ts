import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenBackground, uprightAngle, type GrayImage } from '../src/lib/ocr/pagePrep.ts';

function tiltedText(inkValue: number, degrees: number): GrayImage {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const width = 700;
  const height = 700;
  const slope = Math.tan((degrees * Math.PI) / 180);
  const data = new Uint8ClampedArray(width * height).fill(255);
  for (let line = 0; line < 16; line++) {
    const top = 60 + line * 38;
    let x = 60;
    while (x < width - 80) {
      const length = 15 + Math.floor(random() * 60);
      for (let column = x; column < Math.min(width - 60, x + length); column++) {
        const start = Math.round(top + column * slope);
        for (let y = start; y < start + 12; y++) if (y >= 0 && y < height && random() > 0.2) data[y * width + column] = inkValue;
      }
      x += length + 8 + Math.floor(random() * 10);
    }
  }
  return { width, height, data };
}

test('bilevel scans with a single ink value still report their skew', () => {
  for (const ink of [0, 40]) {
    const cleaned = flattenBackground(tiltedText(ink, 5));
    const angle = uprightAngle(cleaned);
    assert.ok(Math.abs(angle + 5) < 0.6, `ink ${ink} gave ${angle}`);
  }
});
