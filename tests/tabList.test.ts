import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTabIndex } from '../src/lib/tabList';

test('arrow keys wrap around a tab list', () => {
  assert.equal(nextTabIndex('ArrowRight', 2, 3), 0);
  assert.equal(nextTabIndex('ArrowLeft', 0, 3), 2);
  assert.equal(nextTabIndex('Home', 2, 3), 0);
  assert.equal(nextTabIndex('End', 0, 3), 2);
});

test('other keys and unknown tabs are ignored', () => {
  assert.equal(nextTabIndex('Enter', 0, 3), null);
  assert.equal(nextTabIndex('toString', 0, 3), null);
  assert.equal(nextTabIndex('ArrowRight', -1, 3), null);
});
