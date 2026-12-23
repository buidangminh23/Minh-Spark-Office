import type { PresentationData, ShowSettings, SlideData, SlideElement, SlideLink } from './slideTypes';
import { nextShowIndex } from './settings/slideOptions';
import { safeSlideLinkUrl } from './slideTextLinks';

const NARRATION_PREFIX = 'Thuyết minh';

export interface ShowPlan {
  slides: SlideData[];
  indices: number[];
  startIndex: number;
}

export interface ShowPlanOptions {
  activeIndex: number;
  customSlideIds?: string[] | null;
  wholeDeck?: boolean;
  fromTop?: boolean;
  dropNarrations?: boolean;
}

export interface ShowBehavior {
  kiosk: boolean;
  windowed: boolean;
  loop: boolean;
  useTimings: boolean;
  presenterView: boolean;
  subtitles: boolean;
  subtitleLanguage: string;
  subtitlePosition: 'bottom' | 'top' | 'overlay-bottom' | 'overlay-top';
  penColor: string | null;
  laserColor: string | null;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isNarrationElement(element: SlideElement): boolean {
  return element.type === 'audio' && (element.name ?? '').startsWith(NARRATION_PREFIX);
}

function allIndices(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

function indicesForSlideIds(slides: readonly SlideData[], ids: readonly string[]): number[] {
  const byId = new Map(slides.map((slide, index) => [slide.id, index]));
  return ids.flatMap((id) => {
    const index = byId.get(id);
    return index === undefined ? [] : [index];
  });
}

function rangeIndices(count: number, settings: ShowSettings): number[] | null {
  if (settings.rangeFrom === undefined && settings.rangeTo === undefined) return null;
  const clamp = (value: number | undefined, fallback: number) => {
    const number = Number(value);
    const whole = Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback;
    return Math.min(count, Math.max(1, whole));
  };
  const from = clamp(settings.rangeFrom, 1);
  const to = clamp(settings.rangeTo, count);
  const first = Math.min(from, to);
  const last = Math.max(from, to);
  return Array.from({ length: last - first + 1 }, (_, offset) => first - 1 + offset);
}

export function selectShowIndices(presentation: PresentationData, options: Pick<ShowPlanOptions, 'customSlideIds' | 'wholeDeck'>): number[] {
  const count = presentation.slides.length;
  if (options.wholeDeck) return allIndices(count);
  const settings = presentation.showSettings ?? {};
  if (options.customSlideIds && options.customSlideIds.length > 0) {
    const picked = indicesForSlideIds(presentation.slides, options.customSlideIds);
    if (picked.length > 0) return picked;
  }
  const saved = settings.customShowId ? presentation.customShows?.find((show) => show.id === settings.customShowId) : undefined;
  if (saved) {
    const picked = indicesForSlideIds(presentation.slides, saved.slideIds);
    if (picked.length > 0) return picked;
  }
  if (!saved) {
    const range = rangeIndices(count, settings);
    if (range) return range;
  }
  return allIndices(count);
}

function prepareSlide(slide: SlideData, stripAnimations: boolean, stripNarrations: boolean): SlideData {
  const hasAnimations = stripAnimations && slide.elements.some((element) => element.animation || (element.animations && element.animations.length > 0));
  const hasNarrations = stripNarrations && slide.elements.some(isNarrationElement);
  if (!hasAnimations && !hasNarrations) return slide;
  const elements = slide.elements
    .filter((element) => !(stripNarrations && isNarrationElement(element)))
    .map((element) => (stripAnimations && (element.animation || element.animations) ? { ...element, animation: undefined, animations: undefined } : element));
  return { ...slide, elements };
}

export function buildShowPlan(presentation: PresentationData, options: ShowPlanOptions): ShowPlan {
  const settings = presentation.showSettings ?? {};
  const indices = selectShowIndices(presentation, options);
  const stripAnimations = Boolean(settings.withoutAnimation);
  const stripNarrations = Boolean(settings.withoutNarration) || settings.playNarrations === false || Boolean(options.dropNarrations);
  const slides = indices.map((index) => prepareSlide(presentation.slides[index], stripAnimations, stripNarrations));
  const position = indices.indexOf(options.activeIndex);
  const firstVisible = slides.findIndex((slide) => !slide.hidden);
  const startIndex = options.fromTop ? Math.max(0, firstVisible) : Math.max(0, position);
  return { slides, indices, startIndex };
}

export function resolveShowBehavior(settings: ShowSettings | undefined, appLoop: boolean): ShowBehavior {
  const saved = settings ?? {};
  const kiosk = saved.showType === 'kiosk';
  const useTimings = kiosk ? true : saved.useTimings ?? saved.advance !== 'manual';
  const position = saved.subtitlePosition;
  return {
    kiosk,
    windowed: saved.showType === 'window',
    loop: appLoop || Boolean(saved.loop) || kiosk,
    useTimings,
    presenterView: Boolean(saved.usePresenterView) && !kiosk && saved.showType !== 'window',
    subtitles: Boolean(saved.alwaysSubtitles),
    subtitleLanguage: saved.subtitleLanguage || 'vi-VN',
    subtitlePosition: position === 'top' || position === 'overlay-top' || position === 'bottom' ? position : 'overlay-bottom',
    penColor: saved.penColor && HEX_COLOR.test(saved.penColor) ? saved.penColor : null,
    laserColor: saved.laserColor && HEX_COLOR.test(saved.laserColor) ? saved.laserColor : null,
  };
}

export function keepsShowDock(behavior: Pick<ShowBehavior, 'kiosk'>, touchOnly: boolean): boolean {
  return !behavior.kiosk || touchOnly;
}

export function isFinalShowSlide(slides: ReadonlyArray<{ hidden?: boolean }>, index: number): boolean {
  return nextShowIndex(slides, index, false) === null;
}

export function previousShowIndex(slides: ReadonlyArray<{ hidden?: boolean }>, index: number): number | null {
  for (let candidate = index - 1; candidate >= 0; candidate -= 1) if (!slides[candidate].hidden) return candidate;
  return null;
}

export interface Rehearsal {
  index: number | null;
  enteredAt: number;
  totals: Map<number, number>;
}

export function createRehearsal(): Rehearsal {
  return { index: null, enteredAt: 0, totals: new Map() };
}

export function finishRehearsal(rehearsal: Rehearsal, now: number): Map<number, number> {
  if (rehearsal.index !== null) rehearsal.totals.set(rehearsal.index, (rehearsal.totals.get(rehearsal.index) ?? 0) + (now - rehearsal.enteredAt));
  rehearsal.index = null;
  return rehearsal.totals;
}

export function enterRehearsalSlide(rehearsal: Rehearsal, index: number, now: number): void {
  if (rehearsal.index === index) return;
  finishRehearsal(rehearsal, now);
  rehearsal.index = index;
  rehearsal.enteredAt = now;
}

export type SlideLinkAction = { type: 'goto'; index: number } | { type: 'url'; url: string } | { type: 'end' };

export function resolveSlideLink(link: SlideLink, slides: ReadonlyArray<{ id: string; hidden?: boolean }>, current: number): SlideLinkAction | null {
  const goto = (index: number | null): SlideLinkAction | null => (index === null || index < 0 ? null : { type: 'goto', index });
  switch (link.kind) {
    case 'url':
    case 'email': {
      const url = safeSlideLinkUrl(link.url);
      return url ? { type: 'url', url } : null;
    }
    case 'slide':
      return goto(slides.findIndex((slide) => slide.id === link.slideId));
    case 'next':
      return goto(nextShowIndex(slides, current, false));
    case 'prev':
      return goto(previousShowIndex(slides, current));
    case 'first':
      return goto(slides.findIndex((slide) => !slide.hidden));
    case 'last':
      return goto(previousShowIndex(slides, slides.length));
    case 'end':
      return { type: 'end' };
  }
}
