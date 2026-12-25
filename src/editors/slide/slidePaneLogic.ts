import type { HeaderFooterSettings, PresentationData, ShowSettings, SlideData, SlideElement, SlideTheme } from '../../lib/slideTypes';
import { contrastRatio } from '../../lib/slideAccessibility';

const MIN_READABLE_CONTRAST = 4.5;
const LIGHT_INK = '#F8FAFC';
const DARK_INK = '#0F172A';

export function chartNeedsPlot(el: Pick<SlideElement, 'chartType' | 'chartGrouping' | 'chartSeries'>): boolean {
  if (el.chartType === 'scatter') return true;
  if (el.chartType === 'column' && el.chartGrouping) return true;
  return Boolean(el.chartSeries?.some((series) => series.values.some((value) => value < 0)));
}

export type PrintLayout = 'full' | 'notes' | 'h2' | 'h3' | 'h4' | 'h6' | 'h9';
const HANDOUT_LAYOUT: Record<number, PrintLayout> = { 2: 'h2', 3: 'h3', 4: 'h4', 6: 'h6', 9: 'h9' };

export function printLayoutFor(handout: { slidesPerPage?: number } | undefined): PrintLayout {
  return HANDOUT_LAYOUT[handout?.slidesPerPage ?? 1] ?? 'full';
}

export interface BrandColors {
  primary: string;
  secondary: string;
  accent: string;
  dark: string;
  light: string;
}

export function readableInk(background: string, preferred: string): string {
  const ratio = (ink: string) => contrastRatio(ink, background) ?? 0;
  if (ratio(preferred) >= MIN_READABLE_CONTRAST) return preferred;
  return ratio(LIGHT_INK) >= ratio(DARK_INK) ? LIGHT_INK : DARK_INK;
}

export function brandTheme(colors: BrandColors): Partial<SlideTheme> {
  const ink = readableInk(colors.light, colors.dark);
  return {
    primaryColor: colors.primary,
    secondaryColor: colors.secondary,
    accentColor: colors.accent,
    backgroundColor: colors.light,
    cardBackground: colors.light.toUpperCase() === '#F8FAFC' ? '#FFFFFF' : colors.light,
    titleColor: ink,
    textColor: ink,
  };
}

const DEFAULT_COLORS = { penColor: '#EF4444', laserColor: '#FF0033' } as const;

export function usesSavedTimings(settings: ShowSettings): boolean {
  return settings.showType === 'kiosk' || (settings.useTimings ?? settings.advance !== 'manual');
}

export function showSettingsDraft(stored: ShowSettings | undefined): ShowSettings {
  const draft: ShowSettings = { showType: 'speaker', loop: false, advance: 'timings', ...DEFAULT_COLORS, ...stored };
  return { ...draft, advance: usesSavedTimings(draft) ? 'timings' : 'manual' };
}

export function finishShowSettings(draft: ShowSettings, stored: ShowSettings | undefined, slideCount: number): ShowSettings {
  const next = { ...draft };
  for (const key of ['penColor', 'laserColor'] as const) {
    if (stored?.[key] === undefined && draft[key]?.toUpperCase() === DEFAULT_COLORS[key]) delete next[key];
  }
  if (next.rangeFrom) {
    const to = next.rangeTo ?? slideCount;
    next.rangeTo = Math.max(next.rangeFrom, to);
    next.rangeFrom = Math.min(next.rangeFrom, to);
  }
  return next;
}

export function keepBodyTexts(elements: SlideElement[], texts: string[]): SlideElement[] {
  const carries = (el: SlideElement, text: string) => el.text === text || Boolean(el.text?.endsWith(`\n${text}`));
  const hosts = elements.slice(1);
  const missing = texts.filter((text) => !hosts.some((el) => carries(el, text)));
  if (missing.length === 0) return elements;
  const surplus = missing.join('\n');
  let host = -1;
  elements.forEach((el, index) => {
    if (index > 0 && texts.some((text) => carries(el, text))) host = index;
  });
  if (host >= 0) return elements.map((el, index) => (index === host ? { ...el, text: `${el.text}\n${surplus}` } : el));
  return [...elements, { id: `body-${elements[0]?.id ?? 'design'}`, type: 'text', x: 8, y: 82, width: 84, height: 14, text: surplus, fontSize: 14, color: '#334155', textAlign: 'center' }];
}

export interface SlideDiff {
  previous: SlideData | null;
  changedIds: string[];
  removed: number;
}

const DIFF_KEYS = ['x', 'y', 'width', 'height', 'rotation', 'text', 'src', 'fill', 'color', 'fontSize', 'hidden', 'zIndex'] as const;

export function diffSlide(current: SlideData, previousSlides: SlideData[] | undefined): SlideDiff {
  const previous = previousSlides?.find((slide) => slide.id === current.id) ?? null;
  if (!previous) return { previous, changedIds: [], removed: 0 };
  const before = new Map(previous.elements.map((el) => [el.id, el]));
  const changedIds = current.elements
    .filter((el) => {
      const old = before.get(el.id);
      return !old || DIFF_KEYS.some((key) => old[key] !== el[key]) || JSON.stringify([old.tableData, old.tableMerges, old.chartSeries, old.textMarks, old.textParagraphs]) !== JSON.stringify([el.tableData, el.tableMerges, el.chartSeries, el.textMarks, el.textParagraphs]);
    })
    .map((el) => el.id);
  const kept = new Set(current.elements.map((el) => el.id));
  return { previous, changedIds, removed: previous.elements.filter((el) => !kept.has(el.id)).length };
}

export function scopeHeaderFooter(presentation: PresentationData, activeIndex: number, settings: HeaderFooterSettings, everySlide: boolean): PresentationData {
  const all = everySlide || presentation.slides.length === 1;
  const { notesHeader, notesFooter } = settings;
  return {
    ...presentation,
    headerFooter: all || presentation.headerFooter || notesHeader || notesFooter ? (all ? settings : { ...presentation.headerFooter, notesHeader, notesFooter }) : undefined,
    slides: presentation.slides.map((slide, index) => {
      const own = all ? undefined : index === activeIndex ? settings : slide.headerFooter;
      return slide.headerFooter === own ? slide : { ...slide, headerFooter: own };
    }),
  };
}

export function toggleSelection(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
}

export function offlineHtmlName(title: string | undefined): string {
  const stem = (title ?? '').trim().replace(/\.(pptx?|ppsx?|odp|key)$/i, '').trim();
  return `${stem || 'Bai-Thuyet-Trinh'}-Offline.html`;
}

const TEXT_CARRIERS = new Set<SlideElement['type']>(['text', 'shape', 'table', 'chart']);
export const carriesFont = (el: SlideElement) => Boolean(el.fontFamily) || TEXT_CARRIERS.has(el.type);

export function replaceFontInSlides(slides: SlideData[], labelOf: (family: string | undefined) => string, from: string, to: string): { slides: SlideData[]; count: number } {
  let count = 0;
  const next = slides.map((slide) => ({
    ...slide,
    elements: slide.elements.map((el) => {
      const whole = carriesFont(el) && labelOf(el.fontFamily) === from;
      const inRuns = Boolean(el.textMarks?.some((mark) => mark?.fontFamily && labelOf(mark.fontFamily) === from));
      if (!whole && !inRuns) return el;
      count += 1;
      const fontFamily = `'${to}', sans-serif`;
      return {
        ...el,
        ...(whole ? { fontFamily } : {}),
        ...(inRuns ? { textMarks: el.textMarks!.map((mark) => (mark?.fontFamily && labelOf(mark.fontFamily) === from ? { ...mark, fontFamily } : mark)) } : {}),
      };
    }),
  }));
  return { slides: next, count };
}

export function applyTranslations(slides: SlideData[], rows: ReadonlyMap<string, ReadonlyMap<string, string>>, update: (elements: SlideElement[], patch: Record<string, Partial<SlideElement>>) => SlideElement[]): SlideData[] {
  return slides.map((slide) => {
    const texts = rows.get(slide.id);
    if (!texts) return slide;
    return { ...slide, elements: update(slide.elements, Object.fromEntries(Array.from(texts, ([id, text]) => [id, { text }]))) };
  });
}
