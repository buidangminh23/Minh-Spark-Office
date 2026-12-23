import { decodeXmlEntities } from './miniXml';
import type { PresentationData, SlideSection } from './slideTypes';

export type SectionPlan = { name: string; id?: string; slides: number[] };

export const SECTION_LIST_URI = '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}';
const P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
const DEFAULT_SECTION = 'Phần mặc định';

export function contiguousSections(wanted: (number | undefined)[]): (number | undefined)[] {
  const known = wanted.flatMap((section, index) => (section === undefined ? [] : [index]));
  const length = new Map<number, number>();
  const previous = new Map<number, number>();
  let best: number | undefined;
  for (const index of known) {
    length.set(index, 1);
    for (const earlier of known) {
      if (earlier >= index) break;
      if (wanted[earlier]! <= wanted[index]! && length.get(earlier)! + 1 > length.get(index)!) {
        length.set(index, length.get(earlier)! + 1);
        previous.set(index, earlier);
      }
    }
    if (best === undefined || length.get(index)! > length.get(best)!) best = index;
  }
  const anchors = new Set<number>();
  for (let index = best; index !== undefined; index = previous.get(index)) anchors.add(index);
  let current: number | undefined;
  return wanted.map((section, index) => {
    if (anchors.has(index)) current = section;
    return current;
  });
}

export function planSections(names: Pick<SectionPlan, 'name' | 'id'>[], wanted: (number | undefined)[]): SectionPlan[] {
  if (!names.length) return [];
  const placed = contiguousSections(wanted);
  const leading = placed.flatMap((section, index) => (section === undefined ? [index] : []));
  const plans = names.map((section, position): SectionPlan => ({ ...section, slides: placed.flatMap((value, index) => (value === position ? [index] : [])) }));
  return leading.length ? [{ name: DEFAULT_SECTION, slides: leading }, ...plans] : plans;
}

export function presentationSections(presentation: Pick<PresentationData, 'sections' | 'slides'>): SectionPlan[] {
  const sections: SlideSection[] = presentation.sections ?? [];
  const order: SlideSection[] = [];
  for (const slide of presentation.slides) {
    const section = sections.find((item) => item.id === slide.sectionId);
    if (section && !order.includes(section)) order.push(section);
  }
  const position = (section: SlideSection) => {
    if (order.includes(section)) return order.indexOf(section);
    const before = sections.slice(0, sections.indexOf(section)).reverse().find((item) => order.includes(item));
    return before ? order.indexOf(before) + 0.5 : -1;
  };
  const sorted = sections.map((section, index) => ({ section, index })).sort((a, b) => position(a.section) - position(b.section) || a.index - b.index).map((item) => item.section);
  const at = new Map(sorted.map((section, index) => [section.id, index]));
  return planSections(sorted.map(({ name }) => ({ name })), presentation.slides.map((slide) => at.get(slide.sectionId ?? '')));
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function sectionGuid(index: number, name: string) {
  let hash = 2166136261 ^ index;
  let result = '';
  while (result.length < 32) {
    for (const char of `${name}#${index}#${result.length}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    result += hash.toString(16).padStart(8, '0');
  }
  const hex = result.toUpperCase();
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-A${hex.slice(17, 20)}-${hex.slice(20, 32)}}`;
}

export function sectionListXml(plans: SectionPlan[], slideIds: number[]): string {
  const used = new Set<string>();
  const body = plans.map((plan, index) => {
    const id = plan.id && !used.has(plan.id) ? plan.id : sectionGuid(index, plan.name);
    used.add(id);
    const slides = plan.slides.map((slide) => `<p14:sldId id="${slideIds[slide]}"/>`).join('');
    return `<p14:section name="${escapeAttribute(plan.name)}" id="${id}">${slides ? `<p14:sldIdLst>${slides}</p14:sldIdLst>` : '<p14:sldIdLst/>'}</p14:section>`;
  });
  return `<p14:sectionLst xmlns:p14="${P14}">${body.join('')}</p14:sectionLst>`;
}

const SECTION_LIST = /<p14:sectionLst\b(?:[^>]*\/>|[\s\S]*?<\/p14:sectionLst>)/;

export function withSectionList(presentationXml: string, plans: SectionPlan[], slideIds: number[]): string {
  const list = sectionListXml(plans, slideIds);
  if (SECTION_LIST.test(presentationXml)) return plans.length ? presentationXml.replace(SECTION_LIST, () => list) : presentationXml;
  if (!plans.length) return presentationXml;
  const extension = `<p:ext uri="${SECTION_LIST_URI}">${list}</p:ext>`;
  if (/<\/p:extLst>\s*<\/p:presentation>/.test(presentationXml)) return presentationXml.replace(/<\/p:extLst>(\s*<\/p:presentation>)/, (_, end: string) => `${extension}</p:extLst>${end}`);
  return presentationXml.replace('</p:presentation>', () => `<p:extLst>${extension}</p:extLst></p:presentation>`);
}

export function readSectionList(presentationXml: string): { name: string; id: string; slideIds: number[] }[] {
  const list = SECTION_LIST.exec(presentationXml)?.[0] ?? '';
  return [...list.matchAll(/<p14:section\b([^>]*?)(?:\/>|>([\s\S]*?)<\/p14:section>)/g)].map(([, attrs, body]) => ({
    name: decodeXmlEntities(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? ''),
    id: /\bid="([^"]*)"/.exec(attrs)?.[1] ?? '',
    slideIds: [...(body ?? '').matchAll(/<p14:sldId\b[^>]*\bid="(\d+)"/g)].map((match) => Number(match[1])),
  }));
}
