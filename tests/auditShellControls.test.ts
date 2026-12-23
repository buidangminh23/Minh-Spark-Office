import assert from 'node:assert/strict';
import test from 'node:test';
import { clampNumberInput } from '../src/components/settings/controls.tsx';

test('number input keeps partial typing and clamps only on commit', () => {
  assert.equal(clampNumberInput('', 3, 150), null);
  assert.equal(clampNumberInput('abc', 3, 150), null);
  assert.equal(clampNumberInput('1', 3, 150), 3);
  assert.equal(clampNumberInput('10', 3, 150), 10);
  assert.equal(clampNumberInput('999', 3, 150), 150);
});
