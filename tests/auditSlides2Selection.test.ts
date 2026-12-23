import test from 'node:test';
import assert from 'node:assert/strict';
import type { SlideElement } from '../src/lib/slideTypes';
import { buildSelectionStylePatch, isSharedStylePatch } from '../src/lib/slideSelectionStyle';

const el = (id: string, patch: Partial<SlideElement> = {}): SlideElement =>
  ({ id, type: 'text', x: 0, y: 0, width: 10, height: 10, ...patch }) as SlideElement;

test('a font change reaches every selected unlocked element', () => {
  const elements = [el('a'), el('b'), el('c', { locked: true }), el('d')];
  const result = buildSelectionStylePatch(elements, ['a', 'b', 'c'], 'a', { fontWeight: 'bold' });
  assert.deepEqual(Object.keys(result).sort(), ['a', 'b']);
});

test('geometry and content patches stay on the primary element', () => {
  const elements = [el('a'), el('b')];
  assert.equal(isSharedStylePatch({ width: 40 }), false);
  assert.deepEqual(Object.keys(buildSelectionStylePatch(elements, ['a', 'b'], 'a', { width: 40 })), ['a']);
  assert.deepEqual(Object.keys(buildSelectionStylePatch(elements, ['a', 'b'], 'a', { text: 'x' })), ['a']);
});

test('no primary element means nothing changes', () => {
  assert.deepEqual(buildSelectionStylePatch([el('a')], [], null, { color: '#fff' }), {});
});
