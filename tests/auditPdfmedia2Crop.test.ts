import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cropPercentsForAspect } from '../src/editors/image/cropMath.ts';

test('square crop of a wide image trims left and right equally', () => {
  assert.deepEqual(cropPercentsForAspect(1000, 500, '1:1'), { top: 0, bottom: 0, left: 25, right: 25 });
});

test('portrait crop of a tall image trims top and bottom', () => {
  const result = cropPercentsForAspect(500, 1000, '16:9');
  assert.equal(result.left, 0);
  assert.equal(result.right, 0);
  const keptHeight = 1000 * (1 - (result.top + result.bottom) / 100);
  assert.ok(Math.abs(500 / keptHeight - 16 / 9) < 0.01);
});

test('image already at the ratio is not cropped', () => {
  assert.deepEqual(cropPercentsForAspect(400, 300, '4:3'), { top: 0, bottom: 0, left: 0, right: 0 });
});

test('extreme sizes stay inside the slider range and bad input crops nothing', () => {
  const extreme = cropPercentsForAspect(10000, 100, '9:16');
  assert.ok(extreme.left <= 45 && extreme.right <= 45);
  assert.deepEqual(cropPercentsForAspect(0, 100, '1:1'), { top: 0, bottom: 0, left: 0, right: 0 });
  assert.deepEqual(cropPercentsForAspect(100, 100, 'free'), { top: 0, bottom: 0, left: 0, right: 0 });
});

import { strokeMarkupPath } from '../src/editors/image/markupMath.ts';

test('a click without drag is drawn as a zero length round-cap segment that strokes once', () => {
  const calls: string[] = [];
  const ctx = {
    globalAlpha: 1, fillStyle: '', font: '',
    beginPath() { calls.push('beginPath'); },
    moveTo(x: number, y: number) { calls.push(`moveTo ${x},${y}`); },
    lineTo(x: number, y: number) { calls.push(`lineTo ${x},${y}`); },
    stroke() { calls.push('stroke'); },
    fillText() { calls.push('fillText'); },
  };
  strokeMarkupPath(ctx, [{ x: 7, y: 9 }, { x: 7, y: 9 }]);
  assert.deepEqual(calls, ['beginPath', 'moveTo 7,9', 'lineTo 7,9', 'stroke']);
});
