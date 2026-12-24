import { useSyncExternalStore } from 'react';
import { mergeStrings } from '../../lib/live/textMerge';
import { movedTextRanges, type TextRanges } from '../../lib/slideTextMarks';
import type { PresentationData, SlideData } from '../../lib/slideTypes';

export type SlideDraftText = { elementId: string; text: string; ranges?: TextRanges };

let draft: SlideDraftText | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setSlideDraftText(elementId: string, text: string, ranges?: TextRanges) {
  if (draft?.elementId === elementId && draft.text === text && draft.ranges === ranges) return;
  draft = { elementId, text, ...(ranges ? { ranges } : {}) };
  emit();
}

export function clearSlideDraftText(elementId?: string) {
  if (!draft || (elementId && draft.elementId !== elementId)) return;
  draft = null;
  emit();
}

export function subscribeSlideDraftText(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const currentSlideDraftText = () => draft;

export function useSlideDraftText() {
  return useSyncExternalStore(subscribeSlideDraftText, currentSlideDraftText, currentSlideDraftText);
}

export function withDraftText(slide: SlideData, current: SlideDraftText | null): SlideData {
  if (!current) return slide;
  const target = slide.elements.find((el) => el.id === current.elementId);
  if (!target || (target.text === current.text && !current.ranges)) return slide;
  const ranges = current.ranges ?? movedTextRanges(target, target.text ?? '', current.text);
  return { ...slide, elements: slide.elements.map((el) => (el === target ? { ...el, ...ranges, text: current.text } : el)) };
}

export function withPendingText(presentation: PresentationData, current: SlideDraftText | null = draft): PresentationData {
  const slides = presentation.slides.map((slide) => withDraftText(slide, current));
  return slides.some((slide, index) => slide !== presentation.slides[index]) ? { ...presentation, slides } : presentation;
}

export function createTextCommit(opened: string) {
  let base = opened;
  return (typed: string, stored: string) => {
    const committed = mergeStrings(base, typed, stored);
    base = typed;
    return committed;
  };
}
