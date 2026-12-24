import { proofreadText } from '../editors/doc/docTools';
import { updateTextLinks } from './slideTextLinks';
import { SLIDE_THEMES } from './slideThemes';
import { applyThemeOverrides, remapSlideTheme, resolveTheme } from './slideThemeOps';
import type { PresentationData, SlideData, SlideElement, SlideTheme } from './slideTypes';

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

export function replaceInSlides(slides: SlideData[], find: string, replaceWith: string, matchCase: boolean): { slides: SlideData[]; count: number } {
  if (!find) return { slides, count: 0 };
  const pattern = new RegExp(find.replace(REGEX_SPECIALS, '\\$&'), matchCase ? 'g' : 'gi');
  let count = 0;
  const replaceInElement = (element: SlideElement): SlideElement => {
    const source = element.text;
    const matches = source ? [...source.matchAll(pattern)] : [];
    if (!source || matches.length === 0) return element;
    count += matches.length;
    let text = source;
    let textLinks = element.textLinks;
    for (const match of matches.reverse()) {
      const next = text.slice(0, match.index) + replaceWith + text.slice(match.index + match[0].length);
      if (textLinks?.length) textLinks = updateTextLinks(text, next, textLinks);
      text = next;
    }
    return textLinks === element.textLinks ? { ...element, text } : { ...element, text, textLinks };
  };
  const replaceInCell = (cell: string) => {
    const found = cell ? cell.match(pattern)?.length ?? 0 : 0;
    count += found;
    return found ? cell.replace(pattern, () => replaceWith) : cell;
  };
  const replaceInTable = (element: SlideElement): SlideElement => {
    if (!element.tableData) return element;
    const before = count;
    const tableData = element.tableData.map((row) => row.map(replaceInCell));
    return count > before ? { ...element, tableData } : element;
  };
  const next = slides.map((slide) => {
    const elements = slide.elements.map((element) => replaceInTable(replaceInElement(element)));
    return elements.some((element, index) => element !== slide.elements[index]) ? { ...slide, elements } : slide;
  });
  return count > 0 ? { slides: next, count } : { slides, count };
}

function matchPlaceholders(elements: SlideElement[], layout: readonly SlideElement[]) {
  const free = layout.filter((placeholder) => placeholder.type === 'text');
  const matched = elements.map((element) => {
    if (element.type !== 'text') return undefined;
    const position = free.findIndex((placeholder) => Boolean(placeholder.isTitle) === Boolean(element.isTitle));
    return position < 0 ? undefined : free.splice(position, 1)[0];
  });
  return { matched, free };
}

const placedAt = ({ x, y, width, height }: SlideElement) => ({ x, y, width, height });

export function changeSlideLayout(slide: SlideData, next: SlideData, previous: SlideData): SlideData {
  const sampleTexts = new Set(previous.elements.filter((element) => element.type === 'text' && !element.isTitle).map((element) => element.text));
  const { matched, free } = matchPlaceholders(slide.elements, next.elements);
  const kept = slide.elements.flatMap((element, index) => {
    const ref = matched[index];
    if (ref) return [{ ...element, ...placedAt(ref) }];
    return element.type === 'text' && !element.isTitle && sampleTexts.has(element.text) ? [] : [element];
  });
  return { ...slide, layout: next.layout, elements: [...kept, ...free] };
}

export function resetSlideElements(elements: SlideElement[], layout: readonly SlideElement[]): SlideElement[] {
  const { matched } = matchPlaceholders(elements, layout);
  return elements.map((element, index) => {
    const ref = matched[index];
    if (!ref) return element;
    return {
      ...element,
      ...placedAt(ref),
      fontFamily: ref.fontFamily,
      fontSize: ref.fontSize,
      color: ref.color,
      fontWeight: ref.fontWeight,
      textAlign: ref.textAlign,
    };
  });
}

function withSolidBackground(presentation: PresentationData, color: string): PresentationData {
  return { ...presentation, slides: presentation.slides.map((slide) => ({ ...slide, background: { type: 'solid', value: color } })) };
}

export function applyDeckTheme(presentation: PresentationData, themeId: string): PresentationData | null {
  if (!SLIDE_THEMES[themeId]) return null;
  const from = resolveTheme(presentation);
  const next: PresentationData = { ...presentation, themeId, themeOverrides: undefined };
  const to = resolveTheme(next);
  return withSolidBackground({ ...next, slides: presentation.slides.map((slide) => remapSlideTheme(slide, from, to)) }, to.backgroundColor);
}

export function applyBrandColors(presentation: PresentationData, colors: Partial<SlideTheme>): PresentationData {
  const overrides = presentation.themeOverrides;
  const themed = applyThemeOverrides(presentation, { ...overrides, colors: { ...overrides?.colors, ...colors } });
  return colors.backgroundColor ? withSolidBackground(themed, colors.backgroundColor) : themed;
}

export interface SlideSpellingFinding {
  slideNumber: number;
  text: string;
  message: string;
  suggestion: string | null;
}

export function checkSlideSpelling(slides: SlideData[]): SlideSpellingFinding[] {
  return slides.flatMap((slide, index) =>
    slide.elements
      .flatMap((element) => [element.text ?? '', ...(element.tableData ?? []).flat()])
      .flatMap((text) => proofreadText(text))
      .filter((issue) => issue.kind !== 'style')
      .map(({ text, message, suggestion }) => ({ slideNumber: index + 1, text, message, suggestion }))
  );
}
