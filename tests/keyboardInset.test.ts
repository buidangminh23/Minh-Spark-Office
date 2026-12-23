import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleHeight } from '../src/lib/keyboardInset';

test('the part of the frame above the on-screen keyboard is what stays visible', () => {
  assert.equal(visibleHeight(40, 596, 0, 300), 260);
  assert.equal(visibleHeight(40, 596, 25, 300), 285);
});

test('without a keyboard the whole frame is visible', () => {
  assert.equal(visibleHeight(40, 596, 0, 636), 596);
  assert.equal(visibleHeight(400, 200, 0, 300), 0);
});
