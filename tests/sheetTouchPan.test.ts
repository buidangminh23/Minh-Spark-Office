import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseSpeed, touchIntent } from '../src/editors/sheet/sheetTouchPan';

test('a small wobble stays a tap and a swipe becomes a pan', () => {
  const start = { x: 100, y: 100, time: 0 };
  assert.equal(touchIntent(start, { x: 104, y: 103, time: 20 }), 'wait');
  assert.equal(touchIntent(start, { x: 100, y: 120, time: 20 }), 'pan');
});

test('release speed uses only the last moments of the swipe', () => {
  assert.deepEqual(releaseSpeed([{ x: 0, y: 900, time: 0 }, { x: 0, y: 100, time: 1000 }, { x: 0, y: 50, time: 1050 }]), { x: 0, y: -1 });
  assert.deepEqual(releaseSpeed([{ x: 5, y: 5, time: 3 }]), { x: 0, y: 0 });
});
