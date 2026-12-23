import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cssLengthToPx } from '../src/editors/doc/extensions';
import { parseDocListAttr } from '../src/editors/doc/extensionsExtra';

test('empty and numeric-looking titles of a document list stay text', () => {
  assert.equal(parseDocListAttr('', null), '');
  assert.equal(parseDocListAttr('007', null), '007');
  assert.equal(parseDocListAttr('Infinity', null), 'Infinity');
  assert.equal(parseDocListAttr('true', null), 'true');
  assert.equal(parseDocListAttr(null, null), null);
});

test('typed attributes of a document list keep their type', () => {
  assert.equal(parseDocListAttr('2', 1), 2);
  assert.equal(parseDocListAttr('', 3), 3);
  assert.equal(parseDocListAttr('abc', 3), 3);
  assert.equal(parseDocListAttr('false', true), false);
  assert.equal(parseDocListAttr('true', false), true);
  assert.equal(parseDocListAttr('dots', 'dots'), 'dots');
});

test('css lengths in any unit convert to pixels', () => {
  assert.equal(cssLengthToPx('12pt'), 16);
  assert.equal(cssLengthToPx('1in'), 96);
  assert.equal(cssLengthToPx('0'), 0);
  assert.equal(cssLengthToPx('20px'), 20);
  assert.equal(cssLengthToPx('auto'), null);
  assert.equal(cssLengthToPx(''), null);
  assert.equal(cssLengthToPx('50%'), null);
  assert.ok(Math.abs((cssLengthToPx('2.54cm') ?? 0) - 96) < 1e-9);
});

import { symbolForCommand } from '../src/editors/doc/mathInput';

test('math symbol shortcuts ignore names inherited from Object.prototype', () => {
  assert.equal(symbolForCommand('alpha'), 'α');
  assert.equal(symbolForCommand('constructor'), null);
  assert.equal(symbolForCommand('toString'), null);
});
