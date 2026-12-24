import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import type { ChartSeries, PresentationData, SlideBackground, SlideElement, SlideTextMark } from './slideTypes';
import { approximateGradientColor, cssAlpha, parseCssColor } from './pptxColor';
import { capsToken, elementToken, equationToken, finishSlideXml } from './pptxSlideXml';
import { FOOTER_NAMES, autoDateFormat, withFooterPlaceholders, withNotesHeaderFooter } from './pptxHeaderFooter';
import { presentationSections, withSectionList } from './pptxSections';
import { masterForSlide } from './slideHeaderFooter';
import { displayText } from './slideTextOps';
import { PIE_COLORS, escapeHtml } from './slideChartSvg';
import { iconDataUrl } from './slideIconImage';
import { tableSpanLookup } from './slideTableMerge';
import { cleanXmlParts } from './xmlText';
import { linkedPictureTarget } from './linkedPictures';
import { downloadBlob } from './download';
import { hasComments, writePptxComments } from './pptxComments';
import { sourceSlideName } from './pptxPreserve';
import { orderPackage } from './ooxmlOrder';
import { buildPptxKeepingSource, shapeKey, type PptxShapeIds } from './sourceExport';
import { activeGeometry, getShapeDef, parseSimplePath } from './slideShapes';
import { slideAspectInfo } from './settings/slideOptions';
import { tableCellStyle, tableFractions } from './slideTable';
import { safeSlideLinkUrl } from './slideTextLinks';
import { lineFormats, markBaseline, runFormat, slideTextPieces, usableMarks } from './slideTextMarks';
import { clampOpacity, decodeDataUrl, estimateTextWidth, fitBox, imageSize, slideWatermarkSpec, watermarkColorHex, WATERMARK_ANGLE, type WatermarkSpec } from './watermark';

const DEFAULT_SHAPE_FILL = '0284C7';
const WHITE = 'FFFFFF';
export { approximateGradientColor, parseCssColor } from './pptxColor';
export { transitionXml } from './pptxTransitions';

function colorOr(color: string | undefined, fallback: string) {
  return parseCssColor(color) ?? fallback;
}

function extractImageSource(value: string): string {
  const match = /^url\(\s*(['"]?)(.*?)\1\s*\)/i.exec(value.trim());
  return match ? match[2] : value.trim();
}

export function mapSlideBackground(background: SlideBackground | undefined): PptxGenJS.BackgroundProps {
  if (!background?.value) return { color: WHITE };
  if (background.type === 'image') {
    const source = extractImageSource(background.value);
    if (source.startsWith('data:image')) return { data: source };
    if (/^https?:\/\//i.test(source)) return { path: source };
    return { color: WHITE };
  }
  if (background.type === 'gradient') {
    return { color: approximateGradientColor(background.value) ?? parseCssColor(background.value) ?? WHITE };
  }
  return { color: parseCssColor(background.value) ?? approximateGradientColor(background.value) ?? WHITE };
}

export function mapShapeFill(el: SlideElement): PptxGenJS.ShapeFillProps | undefined {
  if (el.fillType === 'none') return undefined;
  if (el.fillType === 'gradient' && el.gradient) {
    const approx = approximateGradientColor(el.gradient);
    return approx ? { color: approx } : undefined;
  }
  if (el.fill === undefined) return { color: DEFAULT_SHAPE_FILL };
  const color = parseCssColor(el.fill) ?? approximateGradientColor(el.fill);
  return color ? { color } : undefined;
}

export function mapShapeLine(el: SlideElement): PptxGenJS.ShapeLineProps | undefined {
  const color = parseCssColor(el.stroke);
  if (!color || el.strokeWidth === 0) return undefined;
  const dashType = el.borderStyle === 'dashed' ? 'dash' : el.borderStyle === 'dotted' ? 'sysDot' : undefined;
  return { color, width: el.strokeWidth || 1, ...(dashType ? { dashType } : {}) };
}

const SLIDE_HEIGHT_IN = 7.5;

type CropFrame = { x: number; y: number; w: number; h: number; sizing: { type: 'crop'; x: number; y: number; w: number; h: number } };

export function croppedImageFrame(el: SlideElement, x: number, y: number, w: number, h: number): CropFrame | undefined {
  const crop = el.crop;
  if (!crop) return undefined;
  const side = (value: number | undefined) => Math.min(95, Math.max(0, Number.isFinite(value) ? (value as number) : 0)) / 100;
  const [top, right, bottom, left] = [side(crop.top), side(crop.right), side(crop.bottom), side(crop.left)];
  if (!top && !right && !bottom && !left) return undefined;
  if (left + right >= 0.98 || top + bottom >= 0.98) return undefined;
  const cw = w * (1 - left - right);
  const ch = h * (1 - top - bottom);
  const dx = ((left - right) * w * (el.flipH ? -1 : 1)) / 2;
  const dy = ((top - bottom) * h * (el.flipV ? -1 : 1)) / 2;
  const angle = ((el.rotation ?? 0) * Math.PI) / 180;
  const centerX = x + w / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
  const centerY = y + h / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
  return { x: centerX - cw / 2, y: centerY - ch / 2, w, h, sizing: { type: 'crop', x: left * w, y: top * h, w: cw, h: ch } };
}

export function fittedImageFrame(el: Pick<SlideElement, 'src' | 'objectFit'>, x: number, y: number, w: number, h: number): Partial<CropFrame> | undefined {
  if (el.objectFit === 'fill' || !el.src?.startsWith('data:image')) return undefined;
  const image = decodeDataUrl(el.src);
  const natural = image && imageSize(image.bytes);
  if (!natural?.width || !natural.height || w <= 0 || h <= 0) return undefined;
  const contain = el.objectFit === 'contain';
  const scale = contain ? Math.min(w / natural.width, h / natural.height) : Math.max(w / natural.width, h / natural.height);
  const fullW = natural.width * scale;
  const fullH = natural.height * scale;
  if (Math.abs(fullW - w) / w < 0.005 && Math.abs(fullH - h) / h < 0.005) return undefined;
  if (contain) return { x: x + (w - fullW) / 2, y: y + (h - fullH) / 2, w: fullW, h: fullH };
  return { w: fullW, h: fullH, sizing: { type: 'crop', x: (fullW - w) / 2, y: (fullH - h) / 2, w, h } };
}

function slideWidthIn(presentation: PresentationData): number {
  return slideAspectInfo(presentation.aspectRatio).widthIn;
}

function fontFace(el: Pick<SlideElement, 'fontFamily'>, fallback = 'Segoe UI'): string {
  return el.fontFamily?.replace(/['"]/g, '').split(',')[0].trim() || fallback;
}

function isBold(el: SlideElement): boolean {
  return el.fontWeight === 'bold' || Number(el.fontWeight) >= 600;
}

const BULLET_CODES: Record<string, string> = { circle: '25CB', square: '25A0', check: '2714', arrow: '27A4' };
const NUMBER_STYLES: Record<string, string> = { '1)': 'arabicParenR', 'I.': 'romanUcPeriod', 'A.': 'alphaUcPeriod', 'a)': 'alphaLcParenR', 'i.': 'romanLcPeriod' };

function listBullet(el: SlideElement): NonNullable<PptxGenJS.TextPropsOptions['bullet']> {
  if (el.bulletStyle === 'number') return { type: 'number', indent: 24, style: (NUMBER_STYLES[el.fieldFormat ?? ''] ?? 'arabicPeriod') as 'arabicPeriod' };
  const code = BULLET_CODES[el.bulletStyle ?? ''];
  return { indent: 18, ...(code ? { characterCode: code } : {}) };
}

function numberedLines(lines: string[]): Map<number, { start: number; text: string; level: number }> {
  const result = new Map<number, { start: number; text: string; level: number }>();
  const runs = new Map<number, { start: number; next: number; lines: { index: number; text: string }[] }>();
  const close = (level: number) => {
    const run = runs.get(level);
    if (run && run.lines.length > 1) run.lines.forEach(({ index, text }) => result.set(index, { start: run.start, text, level }));
    runs.delete(level);
  };
  lines.forEach((line, index) => {
    const match = /^(\s*)(\d{1,4})\. (.*)$/.exec(line);
    const level = Math.min(8, Math.floor((match ? match[1] : /^\s*/.exec(line)![0]).length / 2));
    [...runs.keys()].filter((open) => open > level || (open === level && Number(match?.[2]) !== runs.get(open)!.next)).forEach(close);
    if (!match) return;
    const run = runs.get(level) ?? { start: Number(match[2]), next: Number(match[2]), lines: [] };
    run.lines.push({ index, text: match[3] });
    run.next += 1;
    runs.set(level, run);
  });
  [...runs.keys()].forEach(close);
  return result;
}

const BASELINE_UNITS = 20;
const NUMBERED_LABEL = /^(\s*)(\(?[\p{L}\d]{1,8}[.)]?\s)(.*)$/u;
const RUN_OPTIONS = ['bold', 'italic', 'underline', 'strike', 'highlight', 'transparency'] as const;

const lineSpacing = (lineHeight: number) => Math.max(0.6, Math.round((lineHeight / 1.2) * 100) / 100);

function textTransparency(color: string | undefined, opacity: number | undefined) {
  const alpha = clampOpacity(opacity ?? 1) * cssAlpha(color);
  return alpha < 1 ? Math.round((1 - alpha) * 100) : undefined;
}

function runOptions(box: PptxGenJS.TextPropsOptions, el: SlideElement, mark: SlideTextMark | undefined, linked: boolean): PptxGenJS.TextPropsOptions {
  const format = runFormat(mark);
  const color = parseCssColor(format.color) ?? undefined;
  return {
    bold: format.bold ?? box.bold,
    italic: format.italic ?? box.italic,
    underline: format.underline === undefined ? box.underline : format.underline ? { style: 'sng' } : undefined,
    strike: format.strike === undefined ? box.strike : format.strike ? 'sngStrike' : undefined,
    highlight: format.highlight === undefined ? box.highlight : parseCssColor(format.highlight) ?? undefined,
    transparency: color ? textTransparency(format.color, el.opacity) : box.transparency,
    ...(color || !linked ? { color: color ?? box.color } : {}),
    ...(format.fontSize ? { fontSize: format.fontSize } : {}),
    ...(format.fontFamily ? { fontFace: fontFace({ fontFamily: format.fontFamily }) } : {}),
  };
}

function withoutRunOptions(options: PptxGenJS.TextPropsOptions): PptxGenJS.TextPropsOptions {
  return Object.fromEntries(Object.entries(options).filter(([name]) => !(RUN_OPTIONS as readonly string[]).includes(name)));
}

export function textRuns(text: string, links?: SlideElement['textLinks'], slides?: PresentationData['slides'], list?: SlideElement, box?: PptxGenJS.TextPropsOptions): PptxGenJS.TextProps[] {
  const lines = text.split('\n');
  const numbered = list?.isBullet ? undefined : numberedLines(lines);
  const formats = list ? lineFormats(list) : undefined;
  let offset = 0;
  return lines.flatMap((line, index) => {
    const format = formats?.get(offset);
    const bullet = /^(\s*)•\s?(.*)$/.exec(line);
    const label = !bullet && format?.number ? NUMBERED_LABEL.exec(line) : null;
    const number = label ? { start: format!.number!.start, text: label[3], level: Math.min(8, Math.floor(label[1].length / 2)) } : numbered?.get(index);
    const end = offset + line.length;
    const segments = slideTextPieces(text, bullet ? end - bullet[2].length : number ? end - number.text.length : offset, end, links, list?.field ? undefined : list?.textMarks);
    offset = end + 1;
    return segments.map((segment, i) => {
      const options: PptxGenJS.TextPropsOptions = {
        breakLine: i === segments.length - 1 && index < lines.length - 1,
        ...(box && list ? runOptions(box, list, segment.mark, Boolean(segment.link)) : {}),
        ...(format?.textAlign ? { align: format.textAlign } : {}),
        ...(format?.lineHeight ? { lineSpacingMultiple: lineSpacing(format.lineHeight) } : {}),
        ...(format?.spaceBefore ? { paraSpaceBefore: format.spaceBefore } : {}),
        ...(format?.spaceAfter ? { paraSpaceAfter: format.spaceAfter } : {}),
        ...(format?.indentLevel ? { indentLevel: format.indentLevel } : {}),
        ...(format?.rtl ? { rtlMode: true } : {}),
      };
      if (bullet && i === 0) {
        options.bullet = { indent: 18, ...(format?.bullet ? { characterCode: format.bullet.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') } : {}) };
        options.indentLevel = Math.floor(bullet[1].length / 2);
      } else if (number && i === 0) {
        options.bullet = { type: 'number', indent: 24, style: (label ? format!.number!.type : 'arabicPeriod') as 'arabicPeriod', numberStartAt: number.start };
        options.indentLevel = number.level;
      } else if (list?.isBullet && line.trim() && i === 0) {
        options.bullet = listBullet(list);
        options.indentLevel = Math.max(0, Math.min(8, format?.indentLevel ?? list.indentLevel ?? 0));
      }
      const caps = segment.mark?.caps ?? list?.textCaps;
      const baseline = markBaseline(segment.mark);
      if (caps === 'all' || caps === 'small') options.lang = capsToken(caps);
      if (baseline) options.baseline = baseline * BASELINE_UNITS;
      if (segment.mark?.equation) options.lang = equationToken(list!.textMarks!.indexOf(segment.mark));
      if (segment.link) {
        const { slideId, tooltip, color, underline } = segment.link;
        const url = safeSlideLinkUrl(segment.link.url);
        const target = slideId ? slides?.findIndex((slide) => slide.id === slideId) ?? -1 : -1;
        if (url || target >= 0) {
          options.hyperlink = { ...(url ? { url } : { slide: target + 1 }), tooltip };
          if (color) options.color = parseCssColor(color) ?? undefined;
          if (underline !== undefined) options.underline = { style: underline ? 'sng' : 'none' };
        }
      }
      return { text: segment.text, options };
    });
  });
}

const VERTICAL_TEXT: Record<string, 'vert' | 'vert270' | 'wordArtVert'> = { 'rotate-90': 'vert', 'rotate-270': 'vert270', stacked: 'wordArtVert' };
const INDENT_STEP_PT = 28;

function textMargin(el: SlideElement, padding: number): number | [number, number, number, number] {
  const indent = el.isBullet ? 0 : Math.max(0, Math.min(8, el.indentLevel ?? 0)) * INDENT_STEP_PT;
  return indent ? [padding + indent, padding, padding, padding] : padding;
}

function textOptions(el: SlideElement, defaults: { color: string; size: number; align: string; valign: string }) {
  const outlineColor = parseCssColor(el.textOutline);
  const glowColor = parseCssColor(el.textGlow);
  return {
    fontSize: el.fontSize || defaults.size,
    fontFace: fontFace(el),
    color: colorOr(el.color, defaults.color),
    transparency: textTransparency(el.color, el.opacity),
    bold: isBold(el),
    italic: el.fontStyle === 'italic',
    underline: el.textDecoration === 'underline' ? ({ style: 'sng' } as const) : undefined,
    strike: el.textDecoration === 'line-through' || el.strikethrough ? ('sngStrike' as const) : undefined,
    align: (el.textAlign || defaults.align) as PptxGenJS.HAlign,
    valign: (el.verticalAlign || defaults.valign) as PptxGenJS.VAlign,
    lineSpacingMultiple: el.lineHeight ? lineSpacing(el.lineHeight) : undefined,
    charSpacing: el.letterSpacing || undefined,
    highlight: parseCssColor(el.highlight) ?? undefined,
    vert: VERTICAL_TEXT[el.textDirection ?? ''],
    outline: outlineColor ? { size: 1, color: outlineColor } : undefined,
    glow: glowColor ? { size: 8, opacity: 0.6, color: glowColor } : undefined,
  };
}

function shadowOf(el: SlideElement): PptxGenJS.ShadowProps | undefined {
  if (!el.shapeShadow) return undefined;
  return {
    type: 'outer',
    color: parseCssColor(el.shadowColor) ?? '000000',
    opacity: 0.3,
    blur: el.shadowBlur ?? 12,
    offset: Math.max(1, el.shadowOffsetY ?? 6),
    angle: 90,
  };
}

type GeometryPoints = NonNullable<PptxGenJS.ShapeProps['points']>;

function customGeometryPoints(d: string, widthIn: number, heightIn: number): GeometryPoints {
  const points: GeometryPoints = [];
  const px = (value: number) => Math.round((value / 100) * widthIn * 10000) / 10000;
  const py = (value: number) => Math.round((value / 100) * heightIn * 10000) / 10000;
  for (const command of parseSimplePath(d)) {
    const v = command.points;
    if (command.type === 'M' && v.length >= 2) points.push({ x: px(v[0]), y: py(v[1]), moveTo: true });
    else if (command.type === 'L' && v.length >= 2) points.push({ x: px(v[0]), y: py(v[1]) });
    else if (command.type === 'C' && v.length >= 6) {
      points.push({ x: px(v[4]), y: py(v[5]), curve: { type: 'cubic', x1: px(v[0]), y1: py(v[1]), x2: px(v[2]), y2: py(v[3]) } });
    } else if (command.type === 'Q' && v.length >= 4) {
      points.push({ x: px(v[2]), y: py(v[3]), curve: { type: 'quadratic', x1: px(v[0]), y1: py(v[1]) } });
    } else if (command.type === 'Z') points.push({ close: true });
  }
  return points;
}

function scatterX(series: ChartSeries) {
  return series.values.map((_, i) => series.xValues?.[i] ?? i + 1);
}

function scatterData(series: ChartSeries[]) {
  const xValues = series.flatMap(scatterX);
  let offset = 0;
  const columns = series.map((item) => {
    const values = new Array<number>(offset);
    for (const value of item.values) values.push(value);
    offset += item.values.length;
    return { name: item.name, values };
  });
  return [{ name: 'X', values: xValues }, ...columns];
}

function scatterRanges(xml: string, series: ChartSeries[]) {
  let index = 0;
  let row = 2;
  return xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (source) => {
    const item = series[index++];
    const first = row;
    row += item.values.length;
    const last = Math.max(first, row - 1);
    const ranges = source.replace(/<c:(xVal|yVal)>[\s\S]*?<\/c:\1>/g, (block: string, axis: string) => {
      const column = block.match(/Sheet1!\$(\w+)\$/)?.[1] ?? 'A';
      const values = axis === 'xVal' ? scatterX(item) : item.values;
      const points = values.map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('');
      return `<c:${axis}><c:numRef><c:f>Sheet1!$${column}$${first}:$${column}$${last}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numCache></c:numRef></c:${axis}>`;
    });
    const marker = ranges.replace(/<c:marker>[\s\S]*?<\/c:marker>/, (tag: string) => item.markerSize === 0
      ? '<c:marker><c:symbol val="none"/></c:marker>'
      : tag.replace(/<c:size val="[^"]*"\/>/, `<c:size val="${Math.min(72, Math.max(2, Math.round(item.markerSize ?? 5)))}"/>`));
    return item.showLine ? marker : marker.replace(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/, '<a:ln><a:noFill/></a:ln>');
  });
}

export function bubbleChart(xml: string, series: ChartSeries[]): string {
  if (!series.length || !series.every((item) => item.bubbleSizes?.length)) return xml;
  let index = 0;
  return xml.replace(/<c:scatterChart>([\s\S]*?)<\/c:scatterChart>/, (_, body: string) => {
    const inner = body
      .replace(/<c:scatterStyle\b[^>]*\/>/, '')
      .replace(/<c:marker\b[^>]*\/>|<c:marker>[\s\S]*?<\/c:marker>|<c:smooth\b[^>]*\/>/g, '')
      .replace(/<c:dLbls>[\s\S]*?<\/c:dLbls>/g, '')
      .replace(/<\/c:ser>/g, () => {
        const sizes = series[index++]?.bubbleSizes ?? [];
        const points = sizes.map((size, i) => `<c:pt idx="${i}"><c:v>${Number(size) || 0}</c:v></c:pt>`).join('');
        return `<c:bubbleSize><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${sizes.length}"/>${points}</c:numLit></c:bubbleSize><c:bubble3D val="0"/></c:ser>`;
      });
    const axes = inner.search(/<c:axId\b/);
    return `<c:bubbleChart>${inner.slice(0, axes)}<c:bubbleScale val="100"/><c:showNegBubbles val="0"/>${inner.slice(axes)}</c:bubbleChart>`;
  });
}

const PARAGRAPH_PROPS = /<a:pPr\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/a:pPr>)/g;

export function singleParagraphProps(xml: string): string {
  return xml.replace(/<a:p>[\s\S]*?<\/a:p>/g, (paragraph) => {
    let seen = false;
    return paragraph.replace(PARAGRAPH_PROPS, (props) => {
      if (!seen) {
        seen = true;
        return props;
      }
      return '';
    });
  });
}

export function uniqueShapeIds(xml: string): string {
  const used = new Set<number>();
  let highest = 0;
  for (const match of xml.matchAll(/<p:cNvPr\b[^>]*?\bid="(\d+)"/g)) highest = Math.max(highest, Number(match[1]));
  return xml.replace(/(<p:cNvPr\b[^>]*?\bid=")(\d+)(")/g, (_, before: string, id: string, after: string) => {
    let value = Number(id);
    if (used.has(value)) value = ++highest;
    used.add(value);
    return `${before}${value}${after}`;
  });
}

const noteParagraphs = (xml: string) =>
  xml.replace(/<a:p>(<a:r>(?:<a:rPr\b[^>]*\/>)?<a:t>)([^<]*[\r\n][^<]*)<\/a:t><\/a:r>(<a:endParaRPr\b[^>]*\/>)?<\/a:p>/, (_, open: string, value: string, end = '') =>
    value.split(/\r\n?|\n/).map((line) => `<a:p>${line ? `${open}${line}</a:t></a:r>` : ''}${end}</a:p>`).join(''));

function withCustomShows(xml: string, { customShows, slides }: PresentationData): string {
  const links = [...xml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map((match) => match[1]);
  const shows = (customShows ?? []).flatMap((show, id) => {
    const listed = show.slideIds.flatMap((slideId) => links[slides.findIndex((slide) => slide.id === slideId)] ?? []);
    return listed.length ? [`<p:custShow name="${escapeHtml(show.name)}" id="${id}"><p:sldLst>${listed.map((link) => `<p:sld r:id="${link}"/>`).join('')}</p:sldLst></p:custShow>`] : [];
  });
  return shows.length ? xml.replace(/(?=<p:defaultTextStyle\b|<p:extLst\b|<\/p:presentation>)/, () => `<p:custShowLst>${shows.join('')}</p:custShowLst>`) : xml;
}

async function removeUnusedMedia(zip: JSZip) {
  const relationships = (await Promise.all(zip.file(/\.rels$/).map((part) => part.async('string')))).join('');
  for (const part of zip.file(/^ppt\/media\//)) if (!relationships.includes(`media/${part.name.slice('ppt/media/'.length)}"`)) zip.remove(part.name);
}

export async function addSlideTransitions(
  file: ArrayBuffer | Uint8Array,
  presentation: PresentationData,
  scatterCharts: ChartSeries[][] = [],
  shapeIds: PptxShapeIds = new Map()
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(file);
  const parts = zip.file(/^ppt\/charts\/chart\d+\.xml$/).sort((a, b) =>
    Number(a.name.match(/(\d+)\.xml$/)?.[1]) - Number(b.name.match(/(\d+)\.xml$/)?.[1]));
  let scatterIndex = 0;
  for (const part of parts) {
    const source = await part.async('string');
    const xml = source.replace(/<c:lineChart>(?!\s*<c:grouping\b)/g, '<c:lineChart><c:grouping val="standard"/>');
    if (xml !== source) zip.file(part.name, xml);
    if (!xml.includes('<c:scatterChart>')) continue;
    const series = scatterCharts[scatterIndex++];
    if (!series) continue;
    zip.file(part.name, bubbleChart(scatterRanges(xml, series), series));
  }
  for (let index = 0; index < presentation.slides.length; index++) {
    const slide = presentation.slides[index];
    const tables = slide.elements.filter((el) => el.type === 'table' && el.tableData)
      .sort((a, b) => (a.zIndex ?? 10) - (b.zIndex ?? 10));
    const part = zip.file(`ppt/slides/slide${index + 1}.xml`);
    if (!part) continue;
    const relsPath = `ppt/slides/_rels/slide${index + 1}.xml.rels`;
    let source = uniqueShapeIds(singleParagraphProps(await part.async('string')));
    const importedFrom = /^imported-slide-(\d+)-/.exec(slide.id);
    if (importedFrom) source = source.replace(/<p:cSld\b[^>]*>/, `<p:cSld name="${sourceSlideName(Number(importedFrom[1]))}">`);
    let tableIndex = 0;
    source = source.replace(/<a:tblPr\/>/g, (original) => tables[tableIndex++]?.tableHeaderRow ? '<a:tblPr firstRow="1"/>' : original);
    const finished = finishSlideXml({ xml: source, rels: (await zip.file(relsPath)?.async('string')) ?? '', slide, slides: presentation.slides, ratio: slideWidthIn(presentation) / SLIDE_HEIGHT_IN, dateFormat: autoDateFormat(presentation, slide) });
    zip.file(part.name, finished.xml);
    if (finished.rels) zip.file(relsPath, finished.rels);
    for (const [elementId, shapeId] of finished.shapeIds) shapeIds.set(shapeKey(slide.id, elementId), shapeId);
  }
  const [cx, cy] = [slideWidthIn(presentation), SLIDE_HEIGHT_IN].map((inches) => Math.round(inches * 914400));
  for (const [path, layer] of [['ppt/slideLayouts/slideLayout1.xml', 'layout'], ['ppt/slideMasters/slideMaster1.xml', 'master']] as const) {
    const xml = await zip.file(path)?.async('string');
    if (xml) zip.file(path, withFooterPlaceholders(xml, layer, cx, cy));
  }
  for (const part of zip.file(/^ppt\/notesSlides\/notesSlide\d+\.xml$/)) zip.file(part.name, noteParagraphs(await part.async('string')));
  const notesHeader = presentation.notesMaster?.header || presentation.headerFooter?.notesHeader;
  const notesFooter = presentation.notesMaster?.footer || presentation.headerFooter?.notesFooter;
  if (notesHeader || notesFooter) {
    for (const part of zip.file(/^ppt\/notesSlides\/notesSlide\d+\.xml$/)) zip.file(part.name, withNotesHeaderFooter(await part.async('string'), notesHeader, notesFooter));
  }
  const sections = presentationSections(presentation);
  const shows = presentation.customShows ?? [];
  const main = sections.length || shows.length ? await zip.file('ppt/presentation.xml')?.async('string') : undefined;
  if (main) {
    const slideIds = [...main.matchAll(/<p:sldId\b[^>]*?\bid="(\d+)"/g)].map((match) => Number(match[1]));
    zip.file('ppt/presentation.xml', withCustomShows(withSectionList(main, sections, slideIds), presentation));
  }
  const types = await zip.file('[Content_Types].xml')?.async('string');
  if (types) zip.file('[Content_Types].xml', types.replace(/<Override\b[^>]*PartName="\/([^"]+)"[^>]*\/>/g, (tag, part: string) => (zip.file(part) ? tag : '')));
  await cleanXmlParts(zip);
  await removeUnusedMedia(zip);
  await orderPackage(zip);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

const LINKED_PICTURE_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export const WATERMARK_OBJECT_NAME = 'MinhWatermark';
const WATERMARK_TEXT_PADDING_IN = 0.2;

function addWatermark(slide: PptxGenJS.Slide, spec: WatermarkSpec, widthIn: number) {
  const rotate = spec.layout === 'horizontal' ? 0 : 360 - WATERMARK_ANGLE;
  const transparency = Math.round((1 - clampOpacity(spec.opacity)) * 100);
  if (spec.kind === 'image') {
    const image = decodeDataUrl(spec.image);
    if (!image) return;
    const natural = imageSize(image.bytes);
    const box = fitBox(natural?.width ?? 4, natural?.height ?? 3, widthIn * 0.7, SLIDE_HEIGHT_IN * 0.7);
    slide.addImage({ data: spec.image!, x: (widthIn - box.width) / 2, y: (SLIDE_HEIGHT_IN - box.height) / 2, w: box.width, h: box.height, rotate, transparency, objectName: WATERMARK_OBJECT_NAME });
    return;
  }
  const size = spec.size ?? 48;
  const w = Math.min(widthIn, estimateTextWidth(spec.text ?? '', size) * 1.1 / 72 + WATERMARK_TEXT_PADDING_IN);
  const h = (size * 1.4) / 72;
  slide.addText(spec.text ?? '', {
    x: (widthIn - w) / 2,
    y: (SLIDE_HEIGHT_IN - h) / 2,
    w,
    h,
    fontFace: spec.font ?? 'Arial',
    fontSize: size,
    bold: true,
    color: watermarkColorHex(spec.color),
    transparency,
    rotate,
    align: 'center',
    valign: 'middle',
    margin: 0,
    objectName: WATERMARK_OBJECT_NAME,
  });
}

const COMBO_TYPES = new Set(['bar', 'column', 'line']);

type ComboPlot = { type: 'bar' | 'column' | 'line'; secondary: boolean; series: ChartSeries[] };

export function comboPlots(el: SlideElement): ComboPlot[] | undefined {
  const main = el.chartType ?? 'column';
  const plots: ComboPlot[] = [];
  for (const series of el.chartSeries ?? []) {
    const type = series.plotType ?? main;
    if (!COMBO_TYPES.has(type)) return undefined;
    const secondary = Boolean(series.secondaryAxis);
    const plot = plots.find((item) => item.type === type && item.secondary === secondary);
    if (plot) plot.series.push(series);
    else plots.push({ type: type as ComboPlot['type'], secondary, series: [series] });
  }
  const directions = new Set(plots.filter((plot) => plot.type !== 'line').map((plot) => plot.type));
  if (plots.length < 2 || directions.has('bar') || plots.every((plot) => plot.secondary)) return undefined;
  return plots.sort((a, b) => Number(a.secondary) - Number(b.secondary));
}

function addComboChart(slide: PptxGenJS.Slide, el: SlideElement, plots: ComboPlot[], options: PptxGenJS.IChartOpts) {
  const secondary = plots.some((plot) => plot.secondary);
  const types = plots.map((plot) => ({
    type: (plot.type === 'line' ? 'line' : 'bar') as PptxGenJS.CHART_NAME,
    data: plot.series.map((series) => ({ name: series.name, labels: el.chartCategories!, values: series.values })),
    options: {
      chartColors: plot.series.map((series) => parseCssColor(series.color) ?? DEFAULT_SHAPE_FILL),
      ...(plot.type === 'line' ? { barGrouping: 'standard' as const } : { barDir: 'col' as const, barGrouping: el.chartGrouping ?? 'clustered', barGapWidthPct: el.chartGapWidth ?? 150 }),
      ...(plot.secondary ? { secondaryValAxis: true, secondaryCatAxis: true } : {}),
    },
  }));
  const axes = secondary ? { valAxes: [{ showValAxisTitle: options.showValAxisTitle, valAxisTitle: options.valAxisTitle }, { showValAxisTitle: false }], catAxes: [{ catAxisTitle: options.catAxisTitle }, { catAxisHidden: true }] } : {};
  slide.addChart(types as unknown as PptxGenJS.CHART_NAME, { ...options, chartColors: undefined, ...axes } as never);
}

const VIDEO_EXTENSIONS: Record<string, string> = { mp4: 'mp4', quicktime: 'mov', webm: 'webm', 'x-m4v': 'm4v', mpeg: 'mpg', ogg: 'ogv', 'x-msvideo': 'avi', 'x-ms-wmv': 'wmv' };
const AUDIO_EXTENSIONS: Record<string, string> = { mpeg: 'mp3', mp3: 'mp3', wav: 'wav', 'x-wav': 'wav', wave: 'wav', mp4: 'm4a', 'x-m4a': 'm4a', aac: 'm4a', webm: 'webm', ogg: 'ogg' };

function fittedSquare(x: number, y: number, w: number, h: number) {
  const size = Math.min(w, h);
  return { x: x + (w - size) / 2, y: y + (h - size) / 2, w: size, h: size };
}

function addMasterItems(slide: PptxGenJS.Slide, presentation: PresentationData, slideData: PresentationData['slides'][number], slideIndex: number, widthIn: number, now: Date) {
  const master = masterForSlide(presentation, slideData, now);
  if (!master?.enabled) return;
  const pt = (value: number) => value / 72;
  const text = (value: string, x: number, y: number, w: number, options: PptxGenJS.TextPropsOptions) =>
    slide.addText(value, { x, y, w, h: pt(20), margin: 0, fontFace: 'Segoe UI', valign: 'middle', ...options });
  const bottom = SLIDE_HEIGHT_IN - pt(28);
  if (master.headerText) text(master.headerText, pt(24), pt(8), widthIn - pt(48), { fontSize: 11, bold: true, color: '64748B', align: 'left' });
  if (master.footerText) {
    const centred = Boolean(master.dateText);
    text(master.footerText, centred ? widthIn * 0.35 : pt(24), bottom, centred ? widthIn * 0.3 : widthIn - pt(94), { fontSize: 10, color: '94A3B8', align: centred ? 'center' : 'left', objectName: FOOTER_NAMES.footer });
  }
  if (master.logoUrl?.startsWith('data:image')) {
    const image = decodeDataUrl(master.logoUrl);
    const natural = image && imageSize(image.bytes);
    const size = fitBox(natural?.width ?? 120, natural?.height ?? 28, pt(120), pt(28));
    slide.addImage({ data: master.logoUrl, x: widthIn - pt(24) - size.width, y: pt(10), w: size.width, h: size.height });
  }
  if (master.dateText) text(master.dateText, widthIn * 0.04, bottom, widthIn * 0.3, { fontSize: 10, color: '64748B', align: 'left', objectName: FOOTER_NAMES.date });
  if (master.showSlideNumber) text(`Trang ${slideIndex + 1}`, widthIn - pt(104), bottom, pt(80), { fontSize: 11, bold: true, color: 'D83B01', align: 'right', objectName: FOOTER_NAMES.number });
}

export function createPptxDocument(presentation: PresentationData, scatterCharts: ChartSeries[][] = []): PptxGenJS {
  const pres = new PptxGenJS();
  const widthIn = slideWidthIn(presentation);

  if (presentation.aspectRatio === '4:3') pres.layout = 'LAYOUT_4x3';
  else if (presentation.aspectRatio === '16:9' || !presentation.aspectRatio) pres.layout = 'LAYOUT_WIDE';
  else {
    pres.defineLayout({ name: 'MINH_CUSTOM', width: widthIn, height: SLIDE_HEIGHT_IN });
    pres.layout = 'MINH_CUSTOM';
  }
  pres.title = presentation.title || 'Office 23 Presentation';
  pres.author = presentation.author || 'Office 23';

  const watermark = slideWatermarkSpec(presentation.watermark);
  presentation.slides.forEach((slideData, slideIndex) => {
    const slide = pres.addSlide();
    if (slideData.hidden) slide.hidden = true;
    slide.background = mapSlideBackground(slideData.background);
    if (watermark) addWatermark(slide, watermark, widthIn);

    if (slideData.notes) {
      slide.addNotes(slideData.notes);
    }

    const ordered = slideData.elements
      .map((el, order) => ({ el, order }))
      .sort((a, b) => (a.el.zIndex ?? 10) - (b.el.zIndex ?? 10) || a.order - b.order)
      .map((item) => item.el);

    const now = new Date();
    addMasterItems(slide, presentation, slideData, slideIndex, widthIn, now);

    for (const el of ordered) {
      const x = (el.x / 100) * widthIn;
      const y = (el.y / 100) * SLIDE_HEIGHT_IN;
      const w = (el.width / 100) * widthIn;
      const h = (el.height / 100) * SLIDE_HEIGHT_IN;
      const objectName = elementToken(slideData.elements.indexOf(el));
      const box = { x, y, w, h, objectName };
      const text = displayText(el, slideIndex);
      const formatted = usableMarks(el).some((mark) => Object.keys(runFormat(mark)).length > 0);
      const addRuns = (options: PptxGenJS.TextPropsOptions) =>
        slide.addText(textRuns(text, el.textLinks, presentation.slides, el, formatted ? options : undefined), formatted ? withoutRunOptions(options) : options);
      const rotate = el.rotation ? Math.round((((el.rotation % 360) + 360) % 360) * 100) / 100 : undefined;
      const flips = { flipH: el.flipH || undefined, flipV: el.flipV || undefined };
      const transparency = el.opacity !== undefined && el.opacity < 1 ? Math.round((1 - el.opacity) * 100) : undefined;

      if (el.type === 'text' && text) {
        addRuns({
          ...box,
          rotate,
          ...textOptions(el, { color: '000000', size: 18, align: 'left', valign: 'top' }),
          margin: textMargin(el, Math.round((el.padding ?? 8) * 0.75)),
        });
      } else if (el.type === 'shape') {
        const def = getShapeDef(el.shapeType);
        const geometry = activeGeometry(el);
        if (!geometry && el.shapeType !== 'custom' && def.line) {
          const color = parseCssColor(el.stroke) ?? parseCssColor(el.fill) ?? DEFAULT_SHAPE_FILL;
          slide.addShape('line', {
            x,
            y: y + h / 2,
            w,
            h: 0,
            rotate,
            objectName,
            line: {
              color,
              width: el.strokeWidth || 2,
              dashType: el.borderStyle === 'dashed' ? 'dash' : el.borderStyle === 'dotted' ? 'sysDot' : undefined,
              beginArrowType: def.line === 'both' ? 'triangle' : undefined,
              endArrowType: def.line !== 'none' ? 'triangle' : undefined,
            },
          });
          continue;
        }
        const baseFill = mapShapeFill(el);
        const fill = baseFill && transparency !== undefined ? { ...baseFill, transparency } : baseFill;
        const line = mapShapeLine(el);
        const shadow = shadowOf(el);
        const custom = !geometry && el.shapeType === 'custom' && el.customPath ? customGeometryPoints(el.customPath, w, h) : undefined;
        const shapeName = (custom ? 'custGeom' : geometry ? geometry.prst ?? 'rect' : def.prst) as PptxGenJS.SHAPE_NAME;
        if (line && geometry?.arrows?.head) line.beginArrowType = 'triangle';
        if (line && geometry?.arrows?.tail) line.endArrowType = 'triangle';
        if (text && !custom) {
          addRuns({
            ...box,
            rotate,
            ...flips,
            shape: shapeName,
            fill,
            line,
            shadow,
            ...textOptions(el, { color: 'FFFFFF', size: 16, align: 'center', valign: 'middle' }),
            bold: el.fontWeight === undefined ? true : isBold(el),
          });
        } else {
          slide.addShape(shapeName, { ...box, rotate, ...flips, fill, line, shadow, points: custom });
          if (text) {
            addRuns({
              ...box,
              rotate,
              ...textOptions(el, { color: 'FFFFFF', size: 16, align: 'center', valign: 'middle' }),
            });
          }
        }
      } else if (el.type === 'image' && el.src) {
        const image = { ...box, ...(croppedImageFrame(el, x, y, w, h) ?? fittedImageFrame(el, x, y, w, h)), rotate, ...flips, rounding: el.imageMask === 'circle' || undefined, transparency };
        if (linkedPictureTarget(el)) slide.addImage({ data: LINKED_PICTURE_PIXEL, ...image });
        else if (el.src.startsWith('data:image')) slide.addImage({ data: el.src, ...image });
        else if (el.src.startsWith('http')) slide.addImage({ path: el.src, ...image });
      } else if (el.type === 'table' && el.tableData) {
        const spanAt = tableSpanLookup(el);
        const tableRows = el.tableData.map((row, rIdx) => row.flatMap((cell, cIdx) => {
          const span = spanAt(rIdx, cIdx);
          if (!span) return [];
          const style = tableCellStyle(el, rIdx, cIdx);
          const fill = parseCssColor(style.fill);
          return [{
            text: cell,
            options: {
              ...(span.colSpan > 1 ? { colspan: span.colSpan } : {}),
              ...(span.rowSpan > 1 ? { rowspan: span.rowSpan } : {}),
              fill: fill ? { color: fill } : { color: 'FFFFFF', transparency: 100 },
              color: parseCssColor(style.color) ?? '000000',
              bold: style.bold,
              fontSize: style.fontSize,
              fontFace: style.fontFace,
              align: style.align,
              valign: style.verticalAlign,
              margin: style.padding?.map((n) => n / 72),
            },
          }];
        }));

        slide.addTable(tableRows as PptxGenJS.TableRow[], {
          ...box,
          colW: tableFractions(el.tableColumnWidths, el.tableCols ?? el.tableData[0]?.length ?? 0)?.map((part) => part * w),
          rowH: tableFractions(el.tableRowHeights, el.tableData.length)?.map((part) => part * h),
          border: { type: 'solid', pt: 1, color: colorOr(el.tableBorderColor, 'CBD5E1') },
        });
      } else if (el.type === 'chart' && el.chartSeries && el.chartCategories) {
        let presChartType = pres.ChartType.bar;
        if (el.chartType === 'line') presChartType = pres.ChartType.line;
        else if (el.chartType === 'scatter') presChartType = pres.ChartType.scatter;
        else if (el.chartType === 'pie') presChartType = pres.ChartType.pie;
        else if (el.chartType === 'doughnut') presChartType = pres.ChartType.doughnut;

        const scatter = el.chartType === 'scatter';
        if (scatter) scatterCharts.push(el.chartSeries);
        const chartData = scatter ? scatterData(el.chartSeries) : el.chartSeries.map((s) => ({
          name: s.name,
          labels: el.chartCategories!,
          values: s.values,
        }));
        const colors = el.chartSeries.map((s) => parseCssColor(s.color)).filter((hex): hex is string => hex !== null);
        const perSeriesColors =
          colors.length === el.chartSeries.length;

        const round = presChartType === pres.ChartType.pie || presChartType === pres.ChartType.doughnut;
        const pieColors = Array.from({ length: el.chartSeries[0]?.values.length ?? 0 }, (_, index) => PIE_COLORS[index % PIE_COLORS.length].slice(1));
        const [catAxis, valAxis] = el.chartType === 'bar' ? [el.chartYAxis, el.chartXAxis] : [el.chartXAxis, el.chartYAxis];

        const combo = comboPlots(el);
        const chartOptions: PptxGenJS.IChartOpts = {
          ...box,
          barDir: el.chartType === 'bar' ? 'bar' : 'col',
          barGrouping: el.chartGrouping,
          barGapWidthPct: el.chartGapWidth,
          catAxisTitle: catAxis?.title,
          valAxisTitle: valAxis?.title,
          showCatAxisTitle: Boolean(catAxis?.title),
          showValAxisTitle: Boolean(valAxis?.title),
          catAxisMinVal: catAxis?.min,
          catAxisMaxVal: catAxis?.max,
          catAxisMajorUnit: catAxis?.majorUnit,
          valAxisMinVal: valAxis?.min,
          valAxisMaxVal: valAxis?.max,
          valAxisMajorUnit: valAxis?.majorUnit,
          catGridLine: catAxis?.gridLines === false ? { style: 'none' } : undefined,
          valGridLine: valAxis?.gridLines === false ? { style: 'none' } : undefined,
          chartColors: round ? pieColors : perSeriesColors ? colors : undefined,
          showLegend: el.chartLegend ?? (round || el.chartSeries.length > 1),
          legendPos: 'b',
          showTitle: Boolean(el.chartTitle),
          title: el.chartTitle || '',
        };
        if (combo) addComboChart(slide, el, combo, chartOptions);
        else slide.addChart(presChartType, chartData, chartOptions);
      } else if (el.type === 'ink' && el.inkPoints && el.inkPoints.length >= 4) {
        const points: GeometryPoints = [];
        for (let i = 0; i + 1 < el.inkPoints.length; i += 2) {
          const point = { x: (el.inkPoints[i] / 100) * w, y: (el.inkPoints[i + 1] / 100) * h };
          points.push(i === 0 ? { ...point, moveTo: true } : point);
        }
        slide.addShape('custGeom' as PptxGenJS.SHAPE_NAME, {
          ...box,
          rotate,
          ...flips,
          points,
          line: { color: parseCssColor(el.inkColor) ?? '000000', width: el.inkWidth || 3 },
        });
      } else if (el.type === 'smartart' && el.smartArtItems && el.smartArtItems.length > 0) {
        const gap = 0.12;
        const pad = 0.1;
        const count = el.smartArtItems.length;
        const cardW = (w - pad * 2 - gap * (count - 1)) / count;
        el.smartArtItems.forEach((item, i) => {
          slide.addText(
            [
              { text: item.title, options: { bold: true, fontSize: 16, breakLine: true } },
              { text: item.desc, options: { fontSize: 13 } },
            ],
            {
              objectName,
              x: x + pad + i * (cardW + gap),
              y: y + pad,
              w: cardW,
              h: h - pad * 2,
              shape: 'roundRect' as PptxGenJS.SHAPE_NAME,
              rectRadius: 0.08,
              fill: { color: colorOr(item.color, DEFAULT_SHAPE_FILL) },
              color: WHITE,
              fontFace: 'Segoe UI',
              align: 'left',
              valign: 'top',
              margin: 10,
            }
          );
        });
      } else if (el.type === 'code') {
        slide.addText(el.codeContent || el.text || '', {
          ...box,
          rotate,
          shape: 'roundRect' as PptxGenJS.SHAPE_NAME,
          rectRadius: 0.06,
          fill: { color: '0F172A' },
          color: 'E2E8F0',
          fontFace: 'Consolas',
          fontSize: 12,
          align: 'left',
          valign: 'top',
          margin: 10,
        });
      } else if (el.type === 'math') {
        slide.addText(el.mathFormula || el.text || '', {
          ...box,
          rotate,
          fontFace: 'Cambria Math',
          fontSize: el.fontSize || 22,
          italic: true,
          color: colorOr(el.color, '1E293B'),
          align: 'center',
          valign: 'middle',
        });
      } else if (el.type === 'zoom') {
        const target = presentation.slides.findIndex((item) => item.id === el.zoomSlideId);
        slide.addText(el.zoomSlideTitle || 'Slide Zoom', {
          ...box,
          shape: 'roundRect' as PptxGenJS.SHAPE_NAME,
          rectRadius: 0.06,
          fill: { color: 'F1F5F9' },
          line: { color: '94A3B8', width: 1 },
          color: '1E293B',
          fontSize: 14,
          bold: true,
          align: 'center',
          valign: 'middle',
          hyperlink: target >= 0 ? { slide: target + 1 } : undefined,
        });
      } else if (el.type === 'video') {
        const url = el.videoData?.url ?? '';
        const poster = el.videoData?.poster;
        const video = /^data:video\/([\w.+-]+)[^,]*;base64,/i.exec(url);
        if (video) slide.addMedia({ type: 'video', data: url.replace(/^data:([^;,]+)[^,]*;base64,/i, 'data:$1;base64,'), extn: VIDEO_EXTENSIONS[video[1].toLowerCase()] ?? video[1].toLowerCase().replace(/[^a-z0-9]/g, ''), ...(poster && /^data:image\/(png|jpe?g|gif)[^,]*;base64,/i.test(poster) ? { cover: poster } : {}), ...box });
        else slide.addText('▶ Video', {
          ...box,
          shape: 'rect' as PptxGenJS.SHAPE_NAME,
          fill: { color: '000000' },
          color: WHITE,
          fontSize: 20,
          bold: true,
          align: 'center',
          valign: 'middle',
          hyperlink: /^https?:\/\//i.test(url) ? { url } : undefined,
        });
      } else if (el.type === 'countdown') {
        const remaining = el.countdownData?.remaining ?? el.countdownData?.duration ?? 300;
        const clock = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
        slide.addText(
          [
            { text: el.countdownData?.title || 'Đồng hồ đếm ngược', options: { fontSize: 13, color: '94A3B8', breakLine: true } },
            { text: clock, options: { fontSize: 38, bold: true, color: '38BDF8', fontFace: 'Consolas' } },
          ],
          {
            ...box,
            shape: 'roundRect' as PptxGenJS.SHAPE_NAME,
            rectRadius: 0.08,
            fill: { color: '0F172A' },
            line: { color: '38BDF8', width: 2 },
            align: 'center',
            valign: 'middle',
          }
        );
      } else if (el.type === 'poll' && el.pollData) {
        const poll = el.pollData;
        const total = poll.options.reduce((sum, option) => sum + option.votes, 0) || 1;
        slide.addText(
          [
            { text: poll.question, options: { bold: true, fontSize: 15, color: '0F172A', breakLine: true } },
            ...poll.options.map((option, i) => ({
              text: `${option.text}: ${Math.round((option.votes / total) * 100)}% (${option.votes})`,
              options: { fontSize: 13, color: '1E293B', bullet: true, breakLine: i < poll.options.length - 1 },
            })),
          ],
          {
            ...box,
            shape: 'roundRect' as PptxGenJS.SHAPE_NAME,
            rectRadius: 0.05,
            fill: { color: WHITE },
            line: { color: 'E2E8F0', width: 1 },
            align: 'left',
            valign: 'top',
            margin: 12,
          }
        );
      } else if (el.type === 'icon') {
        const image = typeof Image === 'undefined' ? null : iconDataUrl(el);
        if (image) slide.addImage({ data: image, ...box, ...fittedSquare(x, y, w, h), rotate, ...flips, transparency, altText: el.altText || el.iconName });
        else slide.addText(el.altText || el.iconName || 'Biểu tượng', { ...box, rotate, fontSize: 12, color: colorOr(el.fill ?? el.color, '1E293B'), align: 'center', valign: 'middle' });
      } else if (el.type === 'audio' && el.audioData) {
        const { url, name } = el.audioData;
        const audio = /^data:audio\/([\w.+-]+)[^,]*;base64,/i.exec(url);
        if (audio) slide.addMedia({ type: 'audio', data: url.replace(/^data:([^;,]+)[^,]*;base64,/i, 'data:$1;base64,'), extn: AUDIO_EXTENSIONS[audio[1].toLowerCase()] ?? audio[1].toLowerCase().replace(/[^a-z0-9]/g, ''), ...box });
        else slide.addText(`♪ ${name || 'Âm thanh'}`, { ...box, shape: 'roundRect' as PptxGenJS.SHAPE_NAME, rectRadius: 0.06, fill: { color: 'F1F5F9' }, line: { color: '94A3B8', width: 1 }, color: '1E293B', fontSize: 12, align: 'center', valign: 'middle', hyperlink: /^https?:\/\//i.test(url) ? { url } : undefined });
      } else if (el.type === 'object' && el.objectData) {
        slide.addText(el.objectData.name || 'Tệp đính kèm', { ...box, rotate, shape: 'rect' as PptxGenJS.SHAPE_NAME, fill: { color: 'F8FAFC' }, line: { color: '94A3B8', width: 1 }, color: '1E293B', fontSize: 11, align: 'center', valign: 'middle' });
      } else if (el.type === 'cameo') {
        slide.addText('Camera', { ...box, rotate, shape: (el.cameoData?.shape === 'circle' ? 'ellipse' : el.cameoData?.shape === 'rect' ? 'rect' : 'roundRect') as PptxGenJS.SHAPE_NAME, fill: { color: '1E293B' }, color: 'E2E8F0', fontSize: 12, align: 'center', valign: 'middle' });
      } else if (el.type === '3d') {
        slide.addShape('cube' as PptxGenJS.SHAPE_NAME, {
          ...box,
          fill: { color: colorOr(el.model3d?.color, DEFAULT_SHAPE_FILL) },
          line: { color: WHITE, width: 1 },
        });
      }
    }
  });

  return pres;
}

export async function buildPptxFile(presentation: PresentationData, shapeIds: PptxShapeIds = new Map()): Promise<Uint8Array> {
  const scatterCharts: ChartSeries[][] = [];
  const pres = createPptxDocument(presentation, scatterCharts);
  const raw = (await pres.write({ outputType: 'arraybuffer' })) as ArrayBuffer;
  const bytes = await addSlideTransitions(raw, presentation, scatterCharts, shapeIds);
  if (!hasComments(presentation)) return bytes;
  return writePptxComments(bytes, presentation.slides.map((slide) => ({ slide, shapeOf: (elementId) => shapeIds.get(shapeKey(slide.id, elementId)) })));
}

export async function exportToPptx(
  presentation: PresentationData,
  fileName = 'Bai-thuyet-trinh.pptx',
  sourceId?: string
): Promise<void> {
  const bytes = await buildPptxKeepingSource(sourceId, presentation, buildPptxFile);
  const outName = fileName.endsWith('.pptx') ? fileName : `${fileName}.pptx`;
  const blob = new Blob([bytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  downloadBlob(blob, outName);
}
