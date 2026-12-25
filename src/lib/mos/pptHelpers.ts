import { masterForSlide } from '../slideHeaderFooter';
import { SLIDE_THEMES } from '../slideThemes';
import type { HeaderFooterSettings, PresentationData, SlideData, SlideElement } from '../slideTypes';

export function foldSlide(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
}

export function headerFooterScopes(presentation: PresentationData): HeaderFooterSettings[] {
  if (!presentation.slides.length) return [presentation.headerFooter ?? {}];
  return [...new Set(presentation.slides.map((slide) => slide.headerFooter ?? presentation.headerFooter))].map((settings) => settings ?? {});
}

export function bestFooterMatch(presentation: PresentationData, wanted: string, needNumber = true) {
  const master = presentation.slideMaster;
  const matches = headerFooterScopes(presentation).map((settings) => {
    const footerText = (settings.showFooter ? settings.footerText : master?.enabled ? master.footerText : settings.footerText ?? master?.footerText) ?? '';
    return {
      footerText,
      footerOk: foldSlide(footerText).includes(foldSlide(wanted)),
      numberOk: !needNumber || Boolean(settings.showSlideNumber || (master?.enabled && master.showSlideNumber)),
    };
  });
  const score = (match: (typeof matches)[number]) => Number(match.footerOk) + Number(match.numberOk);
  return matches.reduce((best, match) => (score(match) > score(best) ? match : best));
}

export function slideText(slide: SlideData): string {
  return slide.elements.map((el) => el.text ?? '').join(' ');
}

export function countAnimations(elements: SlideElement[]): number {
  return elements.reduce((sum, el) => {
    const multi = (el.animations ?? []).filter((a) => a.type !== 'none').length;
    if (multi > 0) return sum + multi;
    return sum + (el.animation && el.animation.type !== 'none' ? 1 : 0);
  }, 0);
}

export function countAnimatedObjects(elements: SlideElement[]): number {
  return elements.filter((el) => countAnimations([el]) > 0).length;
}

export function slideTitle(slide: SlideData): string {
  const texts = slide.elements.filter((el) => (el.text ?? '').trim());
  return (texts.find((el) => el.isTitle) ?? texts[0])?.text ?? '';
}

export function starterSlide(presentation: PresentationData, id: string, title: string): SlideData | undefined {
  const wanted = foldSlide(title);
  return presentation.slides.find((slide) => slide.id === id)
    ?? presentation.slides.find((slide) => foldSlide(slideTitle(slide)) === wanted)
    ?? presentation.slides.find((slide) => foldSlide(slideTitle(slide)).includes(wanted));
}

export function hasElement(slide: SlideData | undefined, type: SlideElement['type'], matches: (el: SlideElement) => boolean = () => true): boolean {
  return Boolean(slide?.elements.some((el) => el.type === type && matches(el)));
}

export function tableSize(el: SlideElement): { rows: number; cols: number } {
  const cells = el.tableData;
  return {
    rows: cells?.length ?? el.tableRows ?? 0,
    cols: cells?.length ? Math.max(...cells.map((row) => row.length)) : el.tableCols ?? 0,
  };
}

function urlKey(value: string): string {
  const raw = value.trim();
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    return `${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
  } catch {
    return raw;
  }
}

export function linksToUrl(el: SlideElement, url: string): boolean {
  const wanted = urlKey(url);
  if (el.link?.url && el.link.kind === 'url' && urlKey(el.link.url) === wanted) return true;
  return Boolean(el.textLinks?.some((link) => link.url && urlKey(link.url) === wanted));
}

export function linksToSlide(el: SlideElement, slides: SlideData[], from: SlideData): boolean {
  const opensAnother = (id?: string) => Boolean(id && id !== from.id && slides.some((slide) => slide.id === id));
  const at = slides.indexOf(from);
  const { kind, slideId } = el.link ?? {};
  if (kind === 'next' || kind === 'last') return at < slides.length - 1;
  if (kind === 'prev' || kind === 'first') return at > 0;
  if (kind === 'slide' && opensAnother(slideId)) return true;
  return Boolean(el.textLinks?.some((link) => opensAnother(link.slideId)));
}

export function hasWorkingLink(el: SlideElement, slides: SlideData[], from: SlideData): boolean {
  const usable = (url?: string) => Boolean(url?.trim());
  return linksToSlide(el, slides, from)
    || Boolean(el.link && (el.link.kind === 'url' || el.link.kind === 'email') && usable(el.link.url))
    || Boolean(el.textLinks?.some((link) => usable(link.url)));
}

export function someElement(slides: SlideData[], matches: (el: SlideElement, slide: SlideData) => boolean): boolean {
  return slides.some((slide) => slide.elements.some((el) => matches(el, slide)));
}

export function footerHiddenOnTitle(presentation: PresentationData, titleSlide: SlideData | undefined): boolean {
  if (!titleSlide) return true;
  const shown = masterForSlide(presentation, titleSlide);
  return !shown?.footerText && !shown?.showSlideNumber;
}

export function themeName(themeId: string | undefined): string {
  return (themeId && SLIDE_THEMES[themeId]?.name) || 'Office Classic';
}

export function hasCustomBackground(presentation: PresentationData, slide: SlideData | undefined): boolean {
  const background = slide?.background;
  if (!background) return false;
  if (background.type !== 'solid') return true;
  const value = background.value.toUpperCase();
  const themeColors = [SLIDE_THEMES[presentation.themeId]?.backgroundColor, presentation.themeOverrides?.colors?.backgroundColor];
  return value !== '#FFFFFF' && !themeColors.some((color) => color?.toUpperCase() === value);
}

export function baseSlide(id: string, layout: SlideData['layout'], title: string, body?: string): SlideData {
  const elements: SlideElement[] = [
    {
      id: `${id}-title`,
      type: 'text',
      x: 8,
      y: layout === 'title' ? 30 : 8,
      width: 84,
      height: layout === 'title' ? 22 : 14,
      text: title,
      fontSize: layout === 'title' ? 42 : 30,
      fontFamily: "'Segoe UI', Roboto, sans-serif",
      fontWeight: 'bold',
      color: '#1E293B',
      textAlign: layout === 'title' ? 'center' : 'left',
      isTitle: true,
    },
  ];
  if (body) {
    elements.push({
      id: `${id}-body`,
      type: 'text',
      x: 8,
      y: layout === 'title' ? 56 : 26,
      width: 84,
      height: layout === 'title' ? 18 : 60,
      text: body,
      fontSize: 20,
      fontFamily: "'Segoe UI', Roboto, sans-serif",
      color: '#475569',
      textAlign: layout === 'title' ? 'center' : 'left',
      lineHeight: 1.55,
    });
  }
  return {
    id,
    layout,
    background: { type: 'solid', value: '#FFFFFF' },
    elements,
    notes: '',
    transition: { type: 'none', duration: 0.5 },
    hidden: false,
    comments: [],
  };
}
