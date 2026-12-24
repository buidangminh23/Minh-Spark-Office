import type { SlideData, SlideElement } from './slideTypes';

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function countOccurrences(text: string, find: string, matchCase: boolean): number {
  if (!find) return 0;
  return text.match(new RegExp(escapeRegExp(find), matchCase ? 'g' : 'gi'))?.length ?? 0;
}

export interface SlideTextMatch {
  slideIndex: number;
  text: string;
  count: number;
}

const searchableTexts = (el: SlideElement): string[] => [el.text ?? '', ...(el.tableData ?? []).flat()];

export function findInSlides(slides: SlideData[], find: string, matchCase: boolean): SlideTextMatch[] {
  if (!find) return [];
  return slides.flatMap((slide, slideIndex) =>
    slide.elements.flatMap(searchableTexts).flatMap((text) => {
      const count = countOccurrences(text, find, matchCase);
      return count > 0 ? [{ slideIndex, text, count }] : [];
    }),
  );
}

export function replaceWholeWord(text: string, word: string, replacement: string): { text: string; count: number } {
  const target = word.trim().normalize('NFC');
  if (!target) return { text, count: 0 };
  const before = /^[\p{L}\p{N}]/u.test(target) ? '(?<![\\p{L}\\p{M}\\p{N}])' : '';
  const after = /[\p{L}\p{N}]$/u.test(target) ? '(?![\\p{L}\\p{M}\\p{N}])' : '';
  let count = 0;
  const next = text.normalize('NFC').replace(new RegExp(`${before}${escapeRegExp(target)}${after}`, 'gu'), () => {
    count += 1;
    return replacement;
  });
  return count > 0 ? { text: next, count } : { text, count };
}
