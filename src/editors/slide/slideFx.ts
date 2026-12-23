import type { ElementAnimation, SlideElement, SlideTransition } from '../../lib/slideTypes';
import {
  FX_ANGLE,
  FX_PROGRESS,
  animationEasing,
  animationIterations,
  buildAnimationPlan,
  buildFullAnimationTimeline,
  buildTransitionPlan,
  splitTextUnits,
  textUnitDelay,
  textUnitMode,
  transitionDurationOf,
  type FxContext,
  type FxFrame,
  type TextUnitMode,
  type TimelineItem,
  type TimelineStep,
} from '../../lib/slideEffects';

export interface SlideSize {
  width: number;
  height: number;
}

const MIN_DURATION_MS = 10;
const PREVIEW_STEP_GAP_MS = 150;
const PREVIEW_HOLD_MS = 500;

let propertiesRegistered = false;

function registerProperty(name: string, syntax: string, initialValue: string) {
  try {
    CSS.registerProperty({ name, syntax, inherits: false, initialValue });
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

export function ensureFxProperties() {
  if (propertiesRegistered) return;
  propertiesRegistered = true;
  if (typeof CSS === 'undefined' || typeof CSS.registerProperty !== 'function') return;
  registerProperty(FX_PROGRESS, '<percentage>', '100%');
  registerProperty(FX_ANGLE, '<angle>', '360deg');
}

export function findElementNode(root: ParentNode | null, elementId: string): HTMLElement | null {
  if (!root) return null;
  return root.querySelector<HTMLElement>(`[data-el-id="${CSS.escape(elementId)}"]`);
}

function contextFor(element: SlideElement, size: SlideSize): FxContext {
  return {
    slideW: size.width,
    slideH: size.height,
    x: (element.x / 100) * size.width,
    y: (element.y / 100) * size.height,
    w: (element.width / 100) * size.width,
    h: (element.height / 100) * size.height,
  };
}

const isEndless = (anim: ElementAnimation) =>
  anim.repeat === 'until-next-click' || anim.repeat === 'until-end-of-slide';

export interface ElementPlayback {
  readonly finished: Promise<unknown>;
  readonly playState: AnimationPlayState;
  cancel: () => void;
  finish: () => void;
}

interface TextUnits {
  nodes: HTMLElement[];
  restore: () => void;
}

function inlineSpan(text: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.style.display = 'inline-block';
  span.textContent = text;
  return span;
}

function wordSpan(word: string, mode: TextUnitMode, units: HTMLElement[]): HTMLSpanElement {
  if (mode === 'word') {
    const span = inlineSpan(word);
    units.push(span);
    return span;
  }
  const holder = inlineSpan('');
  for (const letter of splitTextUnits(word, 'letter')) {
    const span = inlineSpan(letter);
    units.push(span);
    holder.append(span);
  }
  return holder;
}

function collectTextUnits(node: HTMLElement, mode: TextUnitMode): TextUnits {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text.data.trim() !== '') texts.push(text);
  }
  const lineOf = (text: Text) => {
    let current = text.parentElement;
    while (current && current !== node && getComputedStyle(current).display !== 'block') current = current.parentElement;
    return current;
  };
  if (mode === 'paragraph') {
    const lines = [...new Set(texts.map(lineOf))].filter((line): line is HTMLElement => line !== null && line !== node);
    return { nodes: lines, restore: () => {} };
  }
  const units: HTMLElement[] = [];
  const undo: (() => void)[] = [];
  for (const text of texts) {
    const original = text.data;
    const parts = splitTextUnits(original, 'word').map((part) => (part.trim() === '' ? document.createTextNode(part) : wordSpan(part, mode, units)));
    text.before(...parts);
    text.data = '';
    undo.push(() => {
      for (const part of parts) part.remove();
      if (text.data === '') text.data = original;
    });
  }
  return { nodes: units, restore: () => undo.forEach((run) => run()) };
}

function groupPlayback(animations: Animation[], restore: () => void): ElementPlayback {
  return {
    get finished() {
      return Promise.all(animations.map((animation) => animation.finished));
    },
    get playState() {
      return animations.every((animation) => animation.playState === 'finished') ? 'finished' : 'running';
    },
    cancel: () => {
      for (const animation of animations) animation.cancel();
      restore();
    },
    finish: () => {
      for (const animation of animations) animation.finish();
    },
  };
}

export function playElementAnimation(
  node: HTMLElement,
  element: SlideElement,
  anim: ElementAnimation,
  size: SlideSize
): { animation: ElementPlayback; persist: boolean } | null {
  ensureFxProperties();
  const plan = buildAnimationPlan(anim, contextFor(element, size));
  if (!plan) return null;
  const timing: KeyframeAnimationOptions = {
    duration: Math.max(MIN_DURATION_MS, (anim.duration || 0.5) * 1000),
    iterations: isEndless(anim) ? Infinity : animationIterations(anim),
    direction: anim.autoReverse ? 'alternate' : 'normal',
    easing: animationEasing(anim, plan.easing ?? 'linear'),
    fill: 'both',
  };
  const mode = textUnitMode(anim, element);
  const units = mode ? collectTextUnits(node, mode) : null;
  if (mode && units && units.nodes.length > 0) {
    const stagger = textUnitDelay(anim, mode) * 1000;
    const animations = units.nodes.map((unit, index) => unit.animate(plan.frames as Keyframe[], { ...timing, delay: index * stagger }));
    return { animation: groupPlayback(animations, units.restore), persist: Boolean(plan.persist) };
  }
  return { animation: node.animate(plan.frames as Keyframe[], timing), persist: Boolean(plan.persist) };
}

export interface FxStepHooks {
  onStart?: (item: TimelineItem) => void;
  onFinish?: (item: TimelineItem) => void;
  onStepDone?: () => void;
}

interface PendingStart {
  timer: number;
  fire: () => void;
}

const fxKey = (item: TimelineItem) => `${item.elementId}:${item.anim.id}`;

export class SlideFxPlayer {
  private readonly running = new Map<string, ElementPlayback>();
  private readonly endless = new Map<string, ElementAnimation['repeat']>();
  private readonly departed = new Map<string, string>();
  private pending: PendingStart[] = [];
  private stepToken = 0;

  private readonly getRoot: () => ParentNode | null;
  private readonly getSize: () => SlideSize;

  constructor(getRoot: () => ParentNode | null, getSize: () => SlideSize) {
    this.getRoot = getRoot;
    this.getSize = getSize;
  }

  playStep(step: TimelineStep, elements: SlideElement[], hooks: FxStepHooks = {}) {
    const token = ++this.stepToken;
    let remaining = step.items.length;
    const settle = () => {
      remaining--;
      if (remaining === 0 && token === this.stepToken) hooks.onStepDone?.();
    };
    if (remaining === 0) {
      hooks.onStepDone?.();
      return;
    }
    for (const item of step.items) {
      const fire = () => this.startItem(item, elements, hooks, settle);
      const startDelay = Math.max(0, item.start * 1000);
      if (startDelay === 0) {
        fire();
        continue;
      }
      const entry: PendingStart = {
        timer: window.setTimeout(() => {
          this.pending = this.pending.filter((candidate) => candidate !== entry);
          fire();
        }, startDelay),
        fire,
      };
      this.pending.push(entry);
    }
  }

  private startItem(item: TimelineItem, elements: SlideElement[], hooks: FxStepHooks, settle: () => void) {
    const element = elements.find((candidate) => candidate.id === item.elementId);
    const node = findElementNode(this.getRoot(), item.elementId);
    this.clearDeparture(item.elementId);
    hooks.onStart?.(item);
    const played = element && node ? playElementAnimation(node, element, item.anim, this.getSize()) : null;
    if (!played) {
      hooks.onFinish?.(item);
      settle();
      return;
    }
    const { animation, persist } = played;
    this.running.get(fxKey(item))?.cancel();
    this.running.set(fxKey(item), animation);
    if (item.anim.category === 'exit') this.departed.set(item.elementId, fxKey(item));
    if (isEndless(item.anim)) {
      this.endless.set(fxKey(item), item.anim.repeat);
      settle();
      return;
    }
    animation.finished
      .then(() => {
        hooks.onFinish?.(item);
        if (!persist && item.anim.category !== 'exit') {
          animation.cancel();
          if (this.running.get(fxKey(item)) === animation) this.running.delete(fxKey(item));
        }
        settle();
      })
      .catch(() => settle());
  }

  private clearDeparture(elementId: string) {
    const key = this.departed.get(elementId);
    if (!key || this.running.get(key)?.playState !== 'finished') return;
    this.departed.delete(elementId);
    this.running.get(key)?.cancel();
    this.running.delete(key);
  }

  flush() {
    const queued = this.pending;
    this.pending = [];
    for (const entry of queued) {
      window.clearTimeout(entry.timer);
      entry.fire();
    }
    for (const [id, animation] of this.running) {
      if (this.endless.get(id) === 'until-end-of-slide') continue;
      if (this.endless.has(id)) {
        animation.cancel();
        this.running.delete(id);
        this.endless.delete(id);
      } else if (animation.playState !== 'finished') {
        animation.finish();
      }
    }
  }

  applyPlayed(items: TimelineItem[], elements: SlideElement[]) {
    for (const item of items) {
      const element = elements.find((candidate) => candidate.id === item.elementId);
      const node = findElementNode(this.getRoot(), item.elementId);
      if (!element || !node || item.anim.repeat === 'until-next-click') continue;
      const played = playElementAnimation(node, element, item.anim, this.getSize());
      if (!played) continue;
      if (isEndless(item.anim)) {
        this.endless.set(fxKey(item), item.anim.repeat);
        this.running.set(fxKey(item), played.animation);
        continue;
      }
      if (!played.persist) {
        played.animation.cancel();
        continue;
      }
      played.animation.finish();
      this.running.set(fxKey(item), played.animation);
    }
  }

  reset() {
    this.stepToken++;
    for (const entry of this.pending) window.clearTimeout(entry.timer);
    this.pending = [];
    for (const animation of this.running.values()) animation.cancel();
    this.running.clear();
    this.endless.clear();
    this.departed.clear();
  }
}

function reverseFrames(frames: FxFrame[]): FxFrame[] {
  return [...frames].reverse().map((frame) =>
    typeof frame.offset === 'number' ? { ...frame, offset: 1 - frame.offset } : frame
  );
}

interface TransitionOptions {
  outgoing: HTMLElement | null;
  incoming: HTMLElement;
  transition: SlideTransition | undefined;
  onDone: () => void;
}

export interface TransitionRun {
  finish: () => void;
  cancel: () => void;
}

export function playSlideTransition({ outgoing, incoming, transition, onDone }: TransitionOptions): TransitionRun {
  ensureFxProperties();
  const plan = buildTransitionPlan(transition);
  const duration = transitionDurationOf(transition) * 1000;
  if (!plan || duration <= 0) {
    onDone();
    return { finish: () => {}, cancel: () => {} };
  }
  const timing: KeyframeAnimationOptions = { duration, easing: plan.easing, fill: 'both' };
  const animations: Animation[] = [];
  if (outgoing) {
    outgoing.style.visibility = '';
    outgoing.style.zIndex = plan.outgoingOnTop ? '2' : '1';
    incoming.style.zIndex = plan.outgoingOnTop ? '1' : '2';
    if (plan.outgoing.length > 0) animations.push(outgoing.animate(plan.outgoing as Keyframe[], timing));
    if (plan.incoming.length > 0) animations.push(incoming.animate(plan.incoming as Keyframe[], timing));
  } else {
    const frames = plan.incoming.length > 0 ? plan.incoming : reverseFrames(plan.outgoing);
    animations.push(incoming.animate(frames as Keyframe[], timing));
  }
  let settled = false;
  const settle = (completed: boolean) => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    if (outgoing && completed) outgoing.style.visibility = 'hidden';
    for (const animation of animations) animation.cancel();
    incoming.style.zIndex = '';
    if (completed) onDone();
  };
  const timer = window.setTimeout(() => settle(true), duration + 60);
  return { finish: () => settle(true), cancel: () => settle(false) };
}

interface PreviewOptions {
  root: ParentNode | null;
  elements: SlideElement[];
  size: SlideSize;
  onlyElementId?: string | null;
  onlyAnimationId?: string | null;
  onDone?: () => void;
}

export function previewSlideAnimations({
  root,
  elements,
  size,
  onlyElementId,
  onlyAnimationId,
  onDone,
}: PreviewOptions): () => void {
  const keep = (item: TimelineItem) =>
    (!onlyElementId || item.elementId === onlyElementId) && (!onlyAnimationId || item.anim.id === onlyAnimationId);
  const steps = buildFullAnimationTimeline(elements)
    .map((step) => ({ ...step, items: step.items.filter(keep) }))
    .filter((step) => step.items.length > 0);
  const animations: ElementPlayback[] = [];
  const timers: number[] = [];
  let cursor = 0;
  for (const step of steps) {
    const base = Math.min(...step.items.map((item) => item.start));
    let stepEnd = 0;
    for (const item of step.items) {
      const element = elements.find((candidate) => candidate.id === item.elementId);
      const node = findElementNode(root, item.elementId);
      if (!element || !node) continue;
      const anim = isEndless(item.anim) ? { ...item.anim, repeat: 2 } : item.anim;
      const startMs = cursor + (item.start - base) * 1000;
      const span = item.end - item.start + (anim.duration || 0.5) * (animationIterations(anim) - animationIterations(item.anim));
      stepEnd = Math.max(stepEnd, (item.start - base + span) * 1000);
      timers.push(
        window.setTimeout(() => {
          const played = playElementAnimation(node, element, anim, size);
          if (played) animations.push(played.animation);
        }, startMs)
      );
    }
    cursor += stepEnd + PREVIEW_STEP_GAP_MS;
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const timer of timers) window.clearTimeout(timer);
    for (const animation of animations) animation.cancel();
    onDone?.();
  };
  timers.push(window.setTimeout(stop, cursor + PREVIEW_HOLD_MS));
  return stop;
}
