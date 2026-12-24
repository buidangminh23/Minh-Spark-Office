import { useSyncExternalStore } from 'react';
import type { PresentationData, SlideData } from '../../lib/slideTypes';

export type SlideDraftText = { elementId: string; text: string };

let draft: SlideDraftText | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setSlideDraftText(elementId: string, text: string) {
  if (draft?.elementId === elementId && draft.text === text) return;
  draft = { elementId, text };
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
  if (!target || target.text === current.text) return slide;
  return { ...slide, elements: slide.elements.map((el) => (el === target ? { ...el, text: current.text } : el)) };
}

export function withPendingText(presentation: PresentationData, current: SlideDraftText | null = draft): PresentationData {
  const slides = presentation.slides.map((slide) => withDraftText(slide, current));
  return slides.some((slide, index) => slide !== presentation.slides[index]) ? { ...presentation, slides } : presentation;
}
