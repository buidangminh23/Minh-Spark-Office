import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeZOrder, applyPatch, customShowSlides, elementsInRect } from '../src/lib/slideArrange';
import { buildAnimationTimeline, collectSlideAnimations, hiddenElementIds, moveAnimationOrder } from '../src/lib/slideEffects';
import type { ElementAnimation, SlideElement } from '../src/lib/slideTypes';

const box = (id: string, extra: Partial<SlideElement> = {}): SlideElement => ({ id, type: 'shape', x: 0, y: 0, width: 10, height: 10, ...extra }) as SlideElement;
const zOrderOf = (elements: SlideElement[]) => [...elements].sort((a, b) => (a.zIndex ?? 10) - (b.zIndex ?? 10)).map((e) => e.id);
const arrange = (elements: SlideElement[], ids: string[], mode: Parameters<typeof arrangeZOrder>[2]) => applyPatch(elements, arrangeZOrder(elements, ids, mode));

test('arrangeZOrder backward moves exactly one step when zIndex is unset', () => {
  const els = [box('a'), box('b'), box('c')];
  assert.deepEqual(zOrderOf(arrange(els, ['c'], 'backward')), ['a', 'c', 'b']);
});

test('arrangeZOrder forward moves exactly one step when zIndex is unset', () => {
  const els = [box('a'), box('b'), box('c')];
  assert.deepEqual(zOrderOf(arrange(els, ['a'], 'forward')), ['b', 'a', 'c']);
});

test('arrangeZOrder front and back keep distinct ranks and repeat safely', () => {
  let els = [box('a'), box('b'), box('c')];
  els = arrange(els, ['c'], 'back');
  els = arrange(els, ['b'], 'back');
  assert.deepEqual(zOrderOf(els), ['b', 'c', 'a']);
  assert.equal(new Set(els.map((e) => e.zIndex)).size, 3);
  els = arrange(els, ['b'], 'front');
  assert.deepEqual(zOrderOf(els), ['c', 'a', 'b']);
});

test('arrangeZOrder handles multi selection and no-ops at the edges', () => {
  const els = [box('a'), box('b'), box('c'), box('d')];
  assert.deepEqual(zOrderOf(arrange(els, ['a', 'b'], 'forward')), ['c', 'a', 'b', 'd']);
  assert.deepEqual(arrangeZOrder(applyPatch(els, arrangeZOrder(els, ['d'], 'front')), ['d'], 'front'), {});
  assert.deepEqual(arrangeZOrder(els, ['zzz'], 'front'), {});
});

test('elementsInRect ignores hidden elements', () => {
  const els = [box('a'), box('b', { hidden: true })];
  assert.deepEqual(elementsInRect(els, { x: 0, y: 0, width: 50, height: 50 }), ['a']);
});

test('customShowSlides keeps the custom show order and ignores deleted slides', () => {
  const slides = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
  assert.deepEqual(customShowSlides(slides, ['s3', 'gone', 's1']).map((s) => s.id), ['s3', 's1']);
  assert.deepEqual(customShowSlides(slides, ['gone']).map((s) => s.id), ['s1', 's2', 's3']);
});

const fx = (id: string, order: number, extra: Partial<ElementAnimation> = {}): ElementAnimation => ({ id, type: 'fade', category: 'entrance', duration: 0.5, delay: 0, trigger: 'on-click', order, ...extra }) as ElementAnimation;

test('hiddenElementIds does not treat a clone sharing an animation id as played', () => {
  const els = [box('a', { animations: [fx('same', 1)] }), box('b', { animations: [fx('same', 2)] })];
  const steps = buildAnimationTimeline(els);
  assert.deepEqual(hiddenElementIds(steps, 1, true).sort(), ['b']);
  assert.deepEqual(hiddenElementIds(steps, 2, true), []);
});

test('moveAnimationOrder swaps with the neighbouring effect of another element', () => {
  const els = [box('a', { animations: [fx('x', 1)] }), box('b', { animations: [fx('y', 2)] }), box('c', { animations: [fx('z', 3)] })];
  const moved = moveAnimationOrder(els, 'c', 'earlier');
  assert.ok(moved);
  const next = applyPatch(els, Object.fromEntries(Object.entries(moved).map(([id, animations]) => [id, { animations }])));
  assert.deepEqual(collectSlideAnimations(next).map((e) => e.element.id), ['a', 'c', 'b']);
  assert.deepEqual(collectSlideAnimations(next).map((e) => e.anim.order), [1, 2, 3]);
  assert.equal(moveAnimationOrder(els, 'a', 'earlier'), null);
  assert.equal(moveAnimationOrder(els, 'c', 'later'), null);
});

test('moveAnimationOrder returns null at the ends of the sequence', () => {
  const els = [box('a', { animations: [fx('x', 1), fx('y', 2)] })];
  const moved = moveAnimationOrder(els, 'a', 'earlier');
  assert.equal(moved, null);
  const later = moveAnimationOrder(els, 'a', 'later');
  assert.equal(later, null);
});
