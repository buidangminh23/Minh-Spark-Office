import type { AnimationType, ElementAnimation, SlideElement } from '../../lib/slideTypes';
import { animationCategoryOf, collectSlideAnimations, elementAnimations, getAnimationDef } from '../../lib/slideEffects';

const DEFAULT_DURATION = 0.5;

export function animationMirror(anim: ElementAnimation): NonNullable<SlideElement['animation']> {
  return { type: anim.type, duration: anim.duration, delay: anim.delay, direction: anim.direction, trigger: anim.trigger };
}

export function withPrimaryAnimationType(element: SlideElement, slideElements: SlideElement[], type: AnimationType): Partial<SlideElement> {
  const list = elementAnimations(element);
  if (type === 'none') {
    const rest = list.slice(1);
    return { animations: rest, animation: rest[0] ? animationMirror(rest[0]) : { type: 'none', duration: DEFAULT_DURATION, delay: 0 } };
  }
  const def = getAnimationDef(type);
  if (list.length === 0) {
    const lastOrder = Math.max(0, ...collectSlideAnimations(slideElements).map(({ anim }) => anim.order || 0));
    const created: ElementAnimation = {
      id: `anim-${element.id}-${lastOrder + 1}`,
      type,
      category: animationCategoryOf(type),
      duration: element.animation?.duration || def?.duration || DEFAULT_DURATION,
      delay: element.animation?.delay || 0,
      trigger: element.animation?.trigger || 'on-click',
      direction: def?.direction as ElementAnimation['direction'],
      order: lastOrder + 1,
    };
    return { animations: [created], animation: animationMirror(created) };
  }
  const [first, ...rest] = list;
  const replaced: ElementAnimation = {
    ...first,
    type,
    category: animationCategoryOf(type),
    direction: (def?.direction as ElementAnimation['direction']) ?? first.direction,
  };
  return { animations: [replaced, ...rest], animation: animationMirror(replaced) };
}

export function withPrimaryAnimationDuration(element: SlideElement, duration: number): Partial<SlideElement> {
  const list = elementAnimations(element);
  if (list.length === 0) return element.animation ? { animation: { ...element.animation, duration } } : {};
  const updated = list.map((anim, index) => (index === 0 ? { ...anim, duration } : anim));
  return { animations: updated, animation: animationMirror(updated[0]) };
}

export function withAnimationEdit(element: SlideElement, updated: ElementAnimation): Partial<SlideElement> {
  const raw = element.animations && element.animations.length > 0 ? element.animations : elementAnimations(element);
  const next = raw.some((anim) => anim.id === updated.id) ? raw.map((anim) => (anim.id === updated.id ? updated : anim)) : [...raw, updated];
  const primary = next.find((anim) => anim.type !== 'none') ?? next[0];
  return { animations: next, animation: animationMirror(primary) };
}

export function withAnimationTrigger(element: SlideElement, animId: string, trigger: ElementAnimation['trigger']): Partial<SlideElement> {
  const raw = element.animations && element.animations.length > 0 ? element.animations : elementAnimations(element);
  const next = raw.map((anim) => (anim.id === animId ? { ...anim, trigger } : anim));
  const primary = next.find((anim) => anim.type !== 'none') ?? next[0];
  return primary ? { animations: next, animation: animationMirror(primary) } : {};
}
