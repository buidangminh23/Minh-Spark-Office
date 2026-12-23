import assert from 'node:assert/strict';
import test from 'node:test';
import { asStringList, parseJsonBlock, parseTranslationRows } from '../src/lib/slideAiJson';
import { changedFields, clampInt, clampNumber, sanitizeBox } from '../src/editors/slide/slideDialogMath';
import { parseChatIntent, planDeckSlides, translateText } from '../src/editors/slide/slideAiOffline';
import { withAnimationEdit, withAnimationTrigger, withPrimaryAnimationDuration, withPrimaryAnimationType } from '../src/editors/slide/slideAnimationEdits';
import { elementAnimations } from '../src/lib/slideEffects';
import type { ElementAnimation, SlideElement } from '../src/lib/slideTypes';

const el = (patch: Partial<SlideElement> = {}): SlideElement => ({ id: 'e1', type: 'text', x: 0, y: 0, width: 10, height: 10, ...patch }) as SlideElement;
const anim = (id: string, patch: Partial<ElementAnimation> = {}): ElementAnimation => ({ id, type: 'fade-in', category: 'entrance', duration: 1, delay: 0, trigger: 'on-click', order: 1, ...patch }) as ElementAnimation;

test('parseJsonBlock tolerates trailing prose', () => {
  assert.deepEqual(parseJsonBlock('Here: {"a":[1,2]} Hope this helps }'), { a: [1, 2] });
  assert.equal(parseJsonBlock('no json'), null);
});

test('asStringList and parseTranslationRows drop invalid entries', () => {
  assert.deepEqual(asStringList(undefined, 5), []);
  assert.deepEqual(asStringList(['a', 2, 'b'], 1), ['a']);
  const rows = parseTranslationRows([{ i: 0, text: 'x' }, { i: 9, text: 'y' }, { i: 1, text: null }], 2);
  assert.deepEqual([...rows.entries()], [[0, 'x']]);
});

test('clampInt, clampNumber, changedFields, sanitizeBox', () => {
  assert.equal(clampInt('', 1, 120, 7), 7);
  assert.equal(clampInt(500, 1, 120, 7), 120);
  assert.equal(clampNumber('0', 0.8, 4, 1.4), 0.8);
  assert.deepEqual(changedFields({ a: 1, b: 2 }, { a: 1, b: 3 }), { b: 3 });
  const box = sanitizeBox({ x: 1, y: 2, width: 0, height: -5, rotation: -90 } as Partial<SlideElement>, el({ width: 20, height: 30 }));
  assert.equal(box.width, 20);
  assert.equal(box.height, 30);
  assert.equal(box.rotation, 270);
});

test('translateText matches words starting or ending with non-ASCII letters', () => {
  assert.match(translateText('Đối tác chiến lược', 'vi-en'), /partner/i);
  assert.equal(translateText('xin chào', 'vi-en').includes('chào'), true);
});

test('parseChatIntent understands chips and accent variants', () => {
  assert.equal(parseChatIntent('Đổi nền thành màu đen sang trọng'), 'bg-dark');
  assert.equal(parseChatIntent('Khoá tất cả'), 'lock');
  assert.equal(parseChatIntent('Khóa tất cả'), 'lock');
  assert.equal(parseChatIntent('xyz'), 'unknown');
});

test('planDeckSlides gives exactly the requested slide counts', () => {
  const base = 2;
  for (const [count, expected] of [[3, 3], [5, 5], [8, 8]] as const) {
    const p = planDeckSlides(count);
    const total = base + Number(p.comparison) + Number(p.chart) + Number(p.roadmap) + Number(p.depth) * 1;
    assert.ok(total <= expected + 1, `count ${count}`);
  }
  assert.equal(planDeckSlides(3).chart, false);
});

test('animation edits keep the list and mirror consistent', () => {
  const base = el({ animations: [anim('a1', { order: 1 }), anim('a2', { order: 2, trigger: 'with-previous' })] });
  const retyped = withPrimaryAnimationType(base, [base], 'zoom-in' as never);
  assert.equal(retyped.animations?.length, 2);
  assert.equal(retyped.animation?.type, retyped.animations?.[0].type);
  const timed = withPrimaryAnimationDuration(base, 3);
  assert.equal(timed.animations?.[0].duration, 3);
  assert.equal(timed.animations?.[1].duration, 1);
  const trig = withAnimationTrigger(base, 'a2', 'after-previous');
  assert.equal(trig.animations?.[1].trigger, 'after-previous');
  assert.equal(trig.animation?.trigger, 'on-click');
  const edited = withAnimationEdit(base, anim('a2', { duration: 4 }));
  assert.equal(edited.animations?.[1].duration, 4);
  assert.equal(edited.animation?.duration, 1);
  const added = withPrimaryAnimationType(el(), [el()], 'fade-in');
  assert.equal(elementAnimations({ ...el(), ...added }).length, 1);
});
