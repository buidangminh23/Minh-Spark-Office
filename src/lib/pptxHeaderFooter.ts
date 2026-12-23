import { DATE_FORMATS } from './slideTextOps';
import type { HeaderFooterSettings, PresentationData, SlideData } from './slideTypes';

export type FooterKind = 'date' | 'footer' | 'number';
export const FOOTER_NAMES: Record<FooterKind, string> = { date: 'MinhDate', footer: 'MinhFooter', number: 'MinhSlideNumber' };
const PLACEHOLDERS: Record<FooterKind, { ph: string; label: string }> = {
  date: { ph: 'type="dt" sz="half" idx="10"', label: 'Date Placeholder' },
  footer: { ph: 'type="ftr" sz="quarter" idx="11"', label: 'Footer Placeholder' },
  number: { ph: 'type="sldNum" sz="quarter" idx="12"', label: 'Slide Number Placeholder' },
};
const MASTER_INDEX: Record<FooterKind, number> = { date: 2, footer: 3, number: 4 };
const FIELD_IDS = { number: '{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}', date: '{5B1C7E9A-3D42-4F0B-9C61-8A7E2D5F1B34}' };

const DATE_TYPES: Record<string, number> = {
  'dd/MM/yyyy': 1, 'd/M/yy': 4, 'EEEE, dd MMMM yyyy': 2, 'dd MMMM yyyy': 3, 'MMMM yyyy': 7, 'yyyy-MM-dd': 1, 'HH:mm': 12, 'dd/MM/yyyy HH:mm': 8, 'HH:mm:ss': 13,
};
const TYPE_FORMATS: Record<number, string> = {
  2: 'EEEE, dd MMMM yyyy', 3: 'dd MMMM yyyy', 4: 'd/M/yy', 5: 'd/M/yy', 6: 'MMMM yyyy', 7: 'MMMM yyyy', 8: 'dd/MM/yyyy HH:mm', 9: 'dd/MM/yyyy HH:mm', 10: 'HH:mm', 11: 'HH:mm:ss', 12: 'HH:mm', 13: 'HH:mm:ss',
};

export const dateFieldType = (format?: string) => `datetime${DATE_TYPES[format || DATE_FORMATS[0]] ?? 1}`;

export function dateFieldFormat(type: string | undefined, shown: string): string | undefined {
  const match = /^datetime(\d+|FigureOut)$/i.exec(type ?? '');
  if (!match) return undefined;
  if (/^\d{4}-\d\d-\d\d$/.test(shown.trim())) return 'yyyy-MM-dd';
  return TYPE_FORMATS[Number(match[1])] ?? DATE_FORMATS[0];
}

const RUN = /<a:r>(<a:rPr\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/a:rPr>))<a:t>([^<]*)<\/a:t><\/a:r>/;

export function numberFieldRun(xml: string): string {
  return xml.replace(RUN, (whole, props: string, shown: string) => {
    const match = /^(.*?)(\d+)$/.exec(shown);
    if (!match) return whole;
    return `${match[1] ? `<a:r>${props}<a:t>${match[1]}</a:t></a:r>` : ''}<a:fld id="${FIELD_IDS.number}" type="slidenum">${props}<a:t>${match[2]}</a:t></a:fld>`;
  });
}

export function dateFieldRun(xml: string, format?: string): string {
  return xml.replace(RUN, (_, props: string, shown: string) =>
    `<a:fld id="${FIELD_IDS.date}" type="${dateFieldType(format)}">${props.replace(/\blang="[^"]*"/, 'lang="vi-VN"')}<a:t>${shown}</a:t></a:fld>`);
}

export function autoDateFormat(presentation: PresentationData, slide: SlideData): string | undefined {
  const settings = slide.headerFooter ?? presentation.headerFooter;
  return settings?.showDate && settings.dateMode !== 'fixed' ? settings.dateFormat || DATE_FORMATS[0] : undefined;
}

export function footerPlaceholder(xml: string, name: string, id: number, dateFormat?: string): string | undefined {
  const kind = (Object.keys(FOOTER_NAMES) as FooterKind[]).find((key) => FOOTER_NAMES[key] === name);
  if (!kind) return undefined;
  const { ph, label } = PLACEHOLDERS[kind];
  const placed = xml
    .replace(`name="${name}"`, `name="${label} ${id}"`)
    .replace(/<p:cNvSpPr\b[^>]*?(?:\/>|>[\s\S]*?<\/p:cNvSpPr>)\s*<p:nvPr\s*(?:\/>|>[\s\S]*?<\/p:nvPr>)/, `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr>`);
  if (kind === 'number') return numberFieldRun(placed);
  return kind === 'date' && dateFormat ? dateFieldRun(placed, dateFormat) : placed;
}

const layoutFrame = (kind: FooterKind, cx: number, cy: number) => {
  const box = { date: [0.04, 0.3], footer: [0.35, 0.3], number: [0.66, 0.3] }[kind];
  return `<a:xfrm><a:off x="${Math.round(cx * box[0])}" y="${Math.round(cy * 0.94)}"/><a:ext cx="${Math.round(cx * box[1])}" cy="${Math.round(cy * 0.05)}"/></a:xfrm>`;
};

export function withFooterPlaceholders(xml: string, layer: 'layout' | 'master', cx: number, cy: number): string {
  if (/<p:ph\b[^>]*type="(?:dt|ftr|sldNum)"/.test(xml)) return xml;
  let id = Math.max(1, ...[...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((match) => Number(match[1])));
  const shapes = (Object.keys(PLACEHOLDERS) as FooterKind[]).map((kind) => {
    const { ph, label } = PLACEHOLDERS[kind];
    id += 1;
    const master = layer === 'master';
    const align = { date: 'l', footer: 'ctr', number: 'r' }[kind];
    const field = kind === 'number' ? `<a:fld id="${FIELD_IDS.number}" type="slidenum"><a:rPr lang="vi-VN"/><a:t>‹#›</a:t></a:fld>` : '';
    const style = master ? `<a:lstStyle><a:lvl1pPr algn="${align}"><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>` : '<a:lstStyle/>';
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${label} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${master ? ph.replace(/idx="\d+"/, `idx="${MASTER_INDEX[kind]}"`) : ph}/></p:nvPr></p:nvSpPr><p:spPr>${master ? `${layoutFrame(kind, cx, cy)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` : ''}</p:spPr><p:txBody><a:bodyPr${master ? ' lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"' : ''}/>${style}<a:p>${field}<a:endParaRPr lang="vi-VN"/></a:p></p:txBody></p:sp>`;
  });
  return xml.replace('</p:spTree>', () => `${shapes.join('')}</p:spTree>`);
}

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function withNotesHeaderFooter(xml: string, header: string | undefined, footer: string | undefined): string {
  let id = Math.max(1, ...[...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((match) => Number(match[1])));
  const shape = (label: string, ph: string, value: string | undefined) => {
    if (!value) return '';
    id += 1;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${label} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="vi-VN"/><a:t>${escapeXml(value)}</a:t></a:r></a:p></p:txBody></p:sp>`;
  };
  const added = shape('Header Placeholder', 'type="hdr" sz="quarter"', header) + shape('Footer Placeholder', 'type="ftr" sz="quarter" idx="4"', footer);
  return added ? xml.replace('</p:spTree>', () => `${added}</p:spTree>`) : xml;
}

const HIDDEN: HeaderFooterSettings = { showDate: false, showFooter: false, showSlideNumber: false };

export function shareHeaderFooter(slides: SlideData[], found: (HeaderFooterSettings | undefined)[], notes: Pick<HeaderFooterSettings, 'notesHeader' | 'notesFooter'>): HeaderFooterSettings | undefined {
  const keys = found.map((settings) => (settings ? JSON.stringify(settings) : ''));
  const counts = new Map<string, number>();
  for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  const shared = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const hasNotes = Boolean(notes.notesHeader || notes.notesFooter);
  if (!shared) return hasNotes ? notes : undefined;
  const hideOnTitle = !keys[0] && slides[0]?.layout === 'title' && slides.length > 1;
  const absent = keys.filter((key) => !key).length - (hideOnTitle ? 1 : 0);
  if (absent >= counts.get(shared)! && absent > 0) {
    slides.forEach((slide, index) => {
      if (found[index]) slide.headerFooter = found[index];
    });
    return hasNotes ? notes : undefined;
  }
  slides.forEach((slide, index) => {
    if (keys[index] !== shared && !(index === 0 && hideOnTitle)) slide.headerFooter = found[index] ?? { ...HIDDEN };
  });
  return { ...(JSON.parse(shared) as HeaderFooterSettings), ...(hideOnTitle ? { hideOnTitle } : {}), ...(hasNotes ? notes : {}) };
}
