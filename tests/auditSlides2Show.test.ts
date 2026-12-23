import test from 'node:test';
import assert from 'node:assert/strict';
import type { ElementAnimation, PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes';
import { buildAnimationTimeline, buildFullAnimationTimeline, buildTriggerSteps, hiddenElementIds } from '../src/lib/slideEffects';
import { buildShowPlan, isFinalShowSlide, resolveShowBehavior, selectShowIndices } from '../src/lib/slideShowPlan';

const anim = (id: string, patch: Partial<ElementAnimation> = {}): ElementAnimation => ({
  id,
  type: 'fade-in',
  category: 'entrance',
  duration: 0.5,
  delay: 0,
  trigger: 'on-click',
  order: 1,
  ...patch,
});

const el = (id: string, animations: ElementAnimation[] = [], patch: Partial<SlideElement> = {}): SlideElement =>
  ({ id, type: 'shape', x: 0, y: 0, width: 10, height: 10, animations, ...patch }) as SlideElement;

const slide = (id: string, patch: Partial<SlideData> = {}): SlideData =>
  ({ id, layout: 'blank', elements: [], background: { type: 'solid', value: '#fff' }, transition: { type: 'none', duration: 0.5 }, ...patch }) as SlideData;

const deck = (slides: SlideData[], patch: Partial<PresentationData> = {}): PresentationData =>
  ({ slides, aspectRatio: '16:9', themeId: 'x', ...patch }) as PresentationData;

test('triggered animations leave the click sequence and play from their trigger object', () => {
  const elements = [
    el('button'),
    el('a', [anim('a1', { order: 1 })]),
    el('b', [anim('b1', { order: 2, triggerElementId: 'button' })]),
    el('c', [anim('c1', { order: 3 })]),
  ];
  const steps = buildAnimationTimeline(elements);
  assert.equal(steps.filter((step) => !step.auto).length, 2);
  assert.deepEqual(steps.flatMap((step) => step.items.map((item) => item.elementId)), ['a', 'c']);
  const triggers = buildTriggerSteps(elements);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].triggerElementId, 'button');
  assert.deepEqual(triggers[0].step.items.map((item) => item.elementId), ['b']);
  assert.equal(buildFullAnimationTimeline(elements).flatMap((step) => step.items).length, 3);
});

test('a triggered entrance stays hidden until its trigger fires', () => {
  const elements = [el('button'), el('b', [anim('b1', { triggerElementId: 'button' })])];
  const steps = buildAnimationTimeline(elements);
  const [trigger] = buildTriggerSteps(elements);
  assert.deepEqual(hiddenElementIds(steps, 0, true, [{ step: trigger.step, fired: false }]), ['b']);
  assert.deepEqual(hiddenElementIds(steps, 0, true, [{ step: trigger.step, fired: true }]), []);
});

test('an animation whose trigger object is gone falls back to the click sequence', () => {
  const elements = [el('b', [anim('b1', { triggerElementId: 'deleted' })])];
  assert.equal(buildAnimationTimeline(elements).filter((step) => !step.auto).length, 1);
  assert.equal(buildTriggerSteps(elements).length, 0);
});

test('show range maps plan positions back to deck indices', () => {
  const slides = ['s1', 's2', 's3', 's4', 's5'].map((id) => slide(id));
  const plan = buildShowPlan(deck(slides, { showSettings: { rangeFrom: 2, rangeTo: 4 } }), { activeIndex: 3 });
  assert.deepEqual(plan.indices, [1, 2, 3]);
  assert.equal(plan.startIndex, 2);
  assert.equal(buildShowPlan(deck(slides, { showSettings: { rangeFrom: 2, rangeTo: 4 } }), { activeIndex: 0 }).startIndex, 0);
});

test('show range clamps bad numbers and swaps reversed bounds', () => {
  const slides = ['s1', 's2', 's3'].map((id) => slide(id));
  const select = (showSettings: PresentationData['showSettings']) => selectShowIndices(deck(slides, { showSettings }), {});
  assert.deepEqual(select({ rangeFrom: 3, rangeTo: 2 }), [1, 2]);
  assert.deepEqual(select({ rangeFrom: 0, rangeTo: 99 }), [0, 1, 2]);
  assert.deepEqual(select({ rangeFrom: Number.NaN }), [0, 1, 2]);
});

test('saved custom show keeps its own order and drops deleted slides', () => {
  const slides = ['s1', 's2', 's3'].map((id) => slide(id));
  const presentation = deck(slides, { customShows: [{ id: 'cs', name: 'x', slideIds: ['s3', 'gone', 's1'] }], showSettings: { customShowId: 'cs', rangeFrom: 2 } });
  assert.deepEqual(selectShowIndices(presentation, {}), [2, 0]);
  assert.deepEqual(selectShowIndices(presentation, { customSlideIds: ['s2'] }), [1]);
  assert.deepEqual(selectShowIndices(presentation, { wholeDeck: true }), [0, 1, 2]);
  assert.deepEqual(selectShowIndices(deck(slides, { showSettings: { customShowId: 'missing' } }), {}), [0, 1, 2]);
});

test('without animation and without narration only change the copy shown', () => {
  const narration = el('n', [], { type: 'audio', name: 'Thuyết minh trang 1', audioData: { url: 'data:', name: 'n', autoplay: true } });
  const music = el('m', [], { type: 'audio', name: 'Nhạc nền', audioData: { url: 'data:', name: 'm', autoplay: true } });
  const animated = el('a', [anim('a1')], { animation: { type: 'fade-in', duration: 1 } as SlideElement['animation'] });
  const slides = [slide('s1', { elements: [animated, narration, music] })];
  const presentation = deck(slides, { showSettings: { withoutAnimation: true, withoutNarration: true } });
  const plan = buildShowPlan(presentation, { activeIndex: 0 });
  assert.deepEqual(plan.slides[0].elements.map((item) => item.id), ['a', 'm']);
  assert.equal(buildAnimationTimeline(plan.slides[0].elements).filter((step) => !step.auto).length, 0);
  assert.equal(slides[0].elements.length, 3);
  assert.equal(slides[0].elements[0].animations?.length, 1);
  assert.equal(buildShowPlan(deck(slides, { showSettings: { playNarrations: false } }), { activeIndex: 0 }).slides[0].elements.length, 2);
  assert.equal(buildShowPlan(deck(slides), { activeIndex: 0 }).slides[0], slides[0]);
});

test('show behaviour follows the dialog options', () => {
  assert.deepEqual(
    { ...resolveShowBehavior({ showType: 'kiosk' }, false) },
    { ...resolveShowBehavior({ showType: 'kiosk', loop: false, advance: 'manual', useTimings: false }, false) }
  );
  assert.equal(resolveShowBehavior({ showType: 'kiosk' }, false).loop, true);
  assert.equal(resolveShowBehavior({ advance: 'manual' }, false).useTimings, false);
  assert.equal(resolveShowBehavior({ advance: 'manual', useTimings: true }, false).useTimings, true);
  assert.equal(resolveShowBehavior(undefined, false).useTimings, true);
  assert.equal(resolveShowBehavior({ loop: true }, false).loop, true);
  assert.equal(resolveShowBehavior({}, true).loop, true);
  assert.equal(resolveShowBehavior({ showType: 'window', usePresenterView: true }, false).presenterView, false);
  assert.equal(resolveShowBehavior({ showType: 'window' }, false).windowed, true);
  assert.equal(resolveShowBehavior({ penColor: 'red', laserColor: '#00FF00' }, false).penColor, null);
  assert.equal(resolveShowBehavior({ laserColor: '#00FF00' }, false).laserColor, '#00FF00');
});

test('the last visible slide counts as final even when hidden slides follow', () => {
  assert.equal(isFinalShowSlide([{}, {}, { hidden: true }], 1), true);
  assert.equal(isFinalShowSlide([{}, {}, { hidden: true }], 0), false);
});

test('starting from the top of a custom show begins at its first visible slide, not at the position of deck slide 1', () => {
  const slides = ['s1', 's2', 's3'].map((id) => slide(id));
  const presentation = deck(slides, { customShows: [{ id: 'cs', name: 'x', slideIds: ['s3', 's1'] }], showSettings: { customShowId: 'cs' } });
  assert.equal(buildShowPlan(presentation, { activeIndex: 0 }).startIndex, 1);
  assert.equal(buildShowPlan(presentation, { activeIndex: 0, fromTop: true }).startIndex, 0);
  const hiddenFirst = deck([slide('s1', { hidden: true }), slide('s2')]);
  assert.equal(buildShowPlan(hiddenFirst, { activeIndex: 0, fromTop: true }).startIndex, 1);
  assert.equal(buildShowPlan(hiddenFirst, { activeIndex: 0 }).startIndex, 0);
});

test('cloned trigger objects point at the cloned trigger, not the original', async () => {
  const { remapAnimationTriggers } = await import('../src/lib/slideEffects');
  const elements = [el('a', [anim('a1', { triggerElementId: 'button' })]), el('b', [anim('b1', { triggerElementId: 'outside' })]), el('c')];
  const mapped = remapAnimationTriggers(elements, new Map([['button', 'button-copy'], ['a', 'a-copy']]));
  assert.equal(mapped[0].animations?.[0].triggerElementId, 'button-copy');
  assert.equal(mapped[1], elements[1]);
  assert.equal(mapped[2], elements[2]);
  assert.equal(elements[0].animations?.[0].triggerElementId, 'button');
});
