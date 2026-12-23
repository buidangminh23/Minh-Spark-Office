import test from 'node:test';
import assert from 'node:assert/strict';
import type { ElementAnimation, SlideElement } from '../src/lib/slideTypes';
import { SlideFxPlayer, playSlideTransition } from '../src/editors/slide/slideFx';
import * as effects from '../src/lib/slideEffects';

class FakeAnimation {
  playState = 'running';
  cancelled = false;
  finished: Promise<void>;
  private resolve!: () => void;
  timing: KeyframeAnimationOptions;
  constructor(timing: KeyframeAnimationOptions) {
    this.timing = timing;
    this.finished = new Promise<void>((resolve) => {
      this.resolve = resolve;
    });
  }
  finish() {
    if (this.timing.iterations === Infinity) throw new Error('InvalidStateError');
    this.playState = 'finished';
    this.resolve();
  }
  cancel() {
    this.cancelled = true;
    this.playState = 'idle';
  }
}

class FakeNode {
  style: Record<string, string> = {};
  animations: FakeAnimation[] = [];
  animate(_frames: unknown, timing: KeyframeAnimationOptions) {
    const animation = new FakeAnimation(timing);
    this.animations.push(animation);
    return animation;
  }
}

Object.assign(globalThis, {
  window: { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout },
  CSS: { escape: (value: string) => value },
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const anim = (id: string, patch: Partial<ElementAnimation> = {}): ElementAnimation => ({ id, type: 'fade-in', category: 'entrance', duration: 0.5, delay: 0, trigger: 'on-click', order: 1, ...patch });
const el = (id: string, animations: ElementAnimation[] = [], patch: Partial<SlideElement> = {}): SlideElement => ({ id, type: 'shape', x: 0, y: 0, width: 10, height: 10, animations, ...patch }) as SlideElement;

function stage(ids: string[]) {
  const nodes = new Map(ids.map((id) => [id, new FakeNode()]));
  const root = { querySelector: (selector: string) => nodes.get(/data-el-id="([^"]+)"/.exec(selector)?.[1] ?? '') ?? null } as unknown as ParentNode;
  return { nodes, player: new SlideFxPlayer(() => root, () => ({ width: 960, height: 540 })) };
}

test('cancelling a slide transition does not start the animations of the next slide', () => {
  const incoming = new FakeNode();
  const outgoing = new FakeNode();
  let done = 0;
  const run = playSlideTransition({ outgoing: outgoing as never, incoming: incoming as never, transition: { type: 'fade', duration: 1 }, onDone: () => done++ });
  run.cancel();
  assert.equal(done, 0);
  assert.ok(incoming.animations.every((animation) => animation.cancelled));
  assert.notEqual(outgoing.style.visibility, 'hidden');
  run.finish();
  assert.equal(done, 0);
});

test('finishing a slide transition reports done once', () => {
  let done = 0;
  const run = playSlideTransition({ outgoing: null, incoming: new FakeNode() as never, transition: { type: 'fade', duration: 1 }, onDone: () => done++ });
  run.finish();
  run.finish();
  assert.equal(done, 1);
});

test('a reused outgoing layer becomes visible again for the next transition', () => {
  const outgoing = new FakeNode();
  outgoing.style.visibility = 'hidden';
  const run = playSlideTransition({ outgoing: outgoing as never, incoming: new FakeNode() as never, transition: { type: 'fade', duration: 1 }, onDone: () => {} });
  assert.equal(outgoing.style.visibility, '');
  run.cancel();
});

test('until end of slide keeps running after the next click, until next click stops', () => {
  const elements = [el('a', [anim('a1', { repeat: 'until-end-of-slide', category: 'emphasis', type: 'pulse' })]), el('b', [anim('b1', { repeat: 'until-next-click', category: 'emphasis', type: 'pulse' })])];
  const { nodes, player } = stage(['a', 'b']);
  for (const step of effects.buildAnimationTimeline(elements)) if (!step.auto) player.playStep(step, elements);
  player.flush();
  assert.equal(nodes.get('a')!.animations[0].cancelled, false);
  assert.equal(nodes.get('b')!.animations[0].cancelled, true);
  player.flush();
  assert.equal(nodes.get('a')!.animations[0].cancelled, false);
  player.reset();
  assert.equal(nodes.get('a')!.animations[0].cancelled, true);
});

test('stepping back restores animations that run until the end of the slide', () => {
  const elements = [el('a', [anim('a1', { repeat: 'until-end-of-slide', category: 'emphasis', type: 'pulse' })]), el('b', [anim('b1', { repeat: 'until-next-click', category: 'emphasis', type: 'pulse' })])];
  const { nodes, player } = stage(['a', 'b']);
  player.applyPlayed(effects.playedItems(effects.buildAnimationTimeline(elements), 2, true), elements);
  assert.equal(nodes.get('a')!.animations.length, 1);
  assert.equal(nodes.get('a')!.animations[0].cancelled, false);
  assert.equal(nodes.get('b')!.animations.length, 0);
});

test('an element that left can enter again', async () => {
  const elements = [el('a', [anim('out', { category: 'exit', type: 'fade-out', order: 1 }), anim('in', { order: 2 })])];
  const { nodes, player } = stage(['a']);
  const steps = effects.buildAnimationTimeline(elements).filter((step) => !step.auto);
  player.playStep(steps[0], elements);
  player.flush();
  player.playStep(steps[1], elements);
  await tick();
  assert.equal(nodes.get('a')!.animations[0].cancelled, true);
});

test('hide on next click removes the object one click after its animation', () => {
  const steps = effects.buildAnimationTimeline([el('a', [anim('a1', { afterAnimation: 'hide-on-next-click', order: 1 })]), el('b', [anim('b1', { order: 2 })])]);
  assert.deepEqual(effects.hiddenElementIds(steps, 1, true), ['b']);
  assert.deepEqual(effects.hiddenElementIds(steps, 2, true), ['a']);
  const auto = effects.buildAnimationTimeline([el('a', [anim('a1', { trigger: 'with-previous', afterAnimation: 'hide-on-next-click', category: 'emphasis', type: 'pulse' })]), el('b', [anim('b1')])]);
  assert.deepEqual(effects.hiddenElementIds(auto, 0, true), ['b']);
  assert.deepEqual(effects.hiddenElementIds(auto, 1, true), ['a']);
});

test('dim to color recolours text and shapes from the next click on', () => {
  const elements = [el('a', [anim('a1', { afterAnimation: 'dim', dimColor: '#999999', order: 1 })], { type: 'text', text: 'x', color: '#000000' }), el('b', [anim('b1', { afterAnimation: 'dim', dimColor: '#888888', order: 2 })], { fill: '#FF0000' }), el('c', [anim('c1', { order: 3 })])];
  const steps = effects.buildAnimationTimeline(elements);
  assert.equal(effects.dimPlayedElements(elements, steps, 1, true), elements);
  assert.equal(effects.dimPlayedElements(elements, steps, 2, true)[0].color, '#999999');
  const last = effects.dimPlayedElements(elements, steps, 3, true);
  assert.equal(last[1].fill, '#888888');
  assert.equal(last[2], elements[2]);
});

test('text played by word, letter or paragraph lengthens the timeline', () => {
  const text = (mode: ElementAnimation['animateText'], patch: Partial<SlideElement> = {}) => el('t', [anim('t1', { animateText: mode, duration: 1 })], { type: 'text', text: 'Xin chào\ncác bạn', ...patch });
  const span = (element: SlideElement) => effects.buildAnimationTimeline([element]).find((step) => !step.auto)!.duration;
  assert.equal(span(text('all')), 1);
  assert.ok(Math.abs(span(text('word')) - 1.3) < 1e-9);
  assert.ok(Math.abs(span(text('letter')) - (1 + 12 * 0.1)) < 1e-9);
  assert.equal(span(text('paragraph')), 2);
  assert.equal(span(text('word', { type: 'shape' })), 1);
  assert.equal(span(text('word', { textGradient: 'linear-gradient(red, blue)' })), 1);
});

test('decomposed Vietnamese letters stay in one piece', () => {
  assert.deepEqual(effects.splitTextUnits('Việt Nam'.normalize('NFD'), 'letter').filter((unit) => unit.trim()).length, 7);
  assert.deepEqual(effects.splitTextUnits('  a  bc ', 'word'), ['  ', 'a', '  ', 'bc', ' ']);
});
