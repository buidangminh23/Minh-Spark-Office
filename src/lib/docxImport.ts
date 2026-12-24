import JSZip from 'jszip';
import { readShape, writeObjects, writeShape, type ShapeAttach, type ShapeSpot, type WordShape } from './docShapeBlocks';
import { shapeScene, wordShapeOf } from './docShapes';
import { objectBytes, readObjectSource, shapeObjectOf, withoutLinkedFiles } from './docxObjects';
import { BLOCK_STYLE_MAP, markDocxBlocks, restoreCodeLines } from './docxBlockMarks';
import { drawingShapes, joinFrameText, picturePlacement, vmlShapes, type DrawingContext } from './docxDrawing';
import { DEFAULT_CLR_MAP, DEFAULT_THEME, parseTheme } from './drawingStyle';
import { decodeXmlEntities, parseXml as parseDrawingXml } from './miniXml';
import { missingImageSrc } from '../editors/doc/safeUrl';
import { linkedPictureSrc } from './linkedPictures';
import { openOfficeZip } from './openOfficeZip';
import { exposeDocxText } from './docxConversionText';
import { ommlToLatex } from './ommlLatex';
import { basePage, PAGE_SIZES, type PageSettings } from './storage';
import { readDocxWatermark } from './watermarkDocx';
import { symbolText } from './wordSymbols';
import { bulletStyle, joinList, levelLabel, linkedAbstract, NumberCounters, orderedStyle, type NumberInstance, type NumberLevel, type NumberLevels, type OpenList } from './docxNumbering';
import { BASE_STYLES } from '../editors/doc/docStyles';
import { writeStamp } from '../editors/doc/breakStamp';

const TWIP_PER_PX = 15;
const EMU_PER_PX = 9525;
const LIST_STEP = 48;

type StyleInfo = { name: string; basedOn: string | null; pPr: Element | null; rPr: Element | null };
type Numbering = Map<string, NumberLevels>;
type Box = string | { shape: WordShape; texts: string[] };
type Context = { styles: Map<string, StyleInfo>; defaultStyle: string | null; bookmarks: Set<string>; numbering: Numbering; rels: Map<string, string>; outside: Set<string>; media: Map<string, string>; footnotes: Map<string, string>; endnotes: Map<string, string>; counters: NumberCounters; boxes: Box[]; jumps: string; objectBytes: number; pictured: boolean; drawing: DrawingContext; picture?: DrawingContext };
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PAGE_BREAK = '\u0000';
const SHAPE_SPOT = '\u0001';
const SPOT_CONTEXT = 40;
const MAX_OBJECT_BYTES = 12_000_000;
const INLINE_CONTAINERS = new Set(['moveTo', 'smartTag', 'sdt', 'sdtContent', 'customXml', 'bdo', 'dir']);
const HYPERLINK_FIELD = /^\s*HYPERLINK\b/i;
const VISIBLE_CONTENT = /<img\b|data-latex=|data-footnote=/;
const hasVisibleContent = (html: string) => VISIBLE_CONTENT.test(html) || html.replace(/<[^>]+>/g, '').trim() !== '';

const NS_LOCAL = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const childrenOf = (el: Element) => Array.from(el.children);
const child = (el: Element | null | undefined, name: string) => (el ? childrenOf(el).find((c) => c.localName === name) ?? null : null);
const childrenByName = (el: Element | null, name: string) => (el ? childrenOf(el).filter((c) => c.localName === name) : []);
const attr = (el: Element | null | undefined, name: string) => (el ? el.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', name) ?? el.getAttribute(`w:${name}`) : null);
const on = (el: Element | null) => {
  if (!el) return null;
  const value = attr(el, 'val');
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'none';
};
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

const HIGHLIGHT: Record<string, string> = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', darkBlue: '#00008b', darkCyan: '#008b8b', darkGreen: '#006400', darkMagenta: '#8b008b', darkRed: '#8b0000', darkYellow: '#808000', darkGray: '#a9a9a9', lightGray: '#d3d3d3', black: '#000000' };

const isHex = (value: string | null | undefined): value is string => /^[0-9a-f]{3,8}$/i.test(value ?? '');

const safeFontName = (name: string | null | undefined) => {
  const cleaned = (name ?? '').replace(/[^\p{L}\p{M}\p{N} ._+-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return cleaned || null;
};

const parseXml = (text: string) => new DOMParser().parseFromString(text, 'application/xml');

type StyleSheet = Pick<Context, 'styles' | 'defaultStyle'>;

function styleChain(ctx: StyleSheet, id: string | null) {
  const chain: StyleInfo[] = [];
  let current = id;
  let guard = 0;
  while (current && guard++ < 12) {
    const style = ctx.styles.get(current);
    if (!style) break;
    chain.unshift(style);
    current = style.basedOn;
  }
  return chain;
}

const PAGE_LEVEL_FONT = new Set(['rFonts', 'sz', 'szCs', 'lang']);

const defaultChain = (ctx: Context) => styleChain(ctx, ctx.defaultStyle).map((style) => {
  if (!style.rPr) return style;
  const rPr = style.rPr.cloneNode(true) as Element;
  childrenOf(rPr).filter((node) => PAGE_LEVEL_FONT.has(node.localName)).forEach((node) => rPr.removeChild(node));
  return { ...style, rPr };
});

function runStyles(rPrList: (Element | null)[]) {
  const css: string[] = [];
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  let doubleStrike = false;
  let vert = '';
  const props: Record<string, string> = {};
  for (const rPr of rPrList) {
    if (!rPr) continue;
    const b = on(child(rPr, 'b'));
    if (b !== null) bold = b;
    const i = on(child(rPr, 'i'));
    if (i !== null) italic = i;
    const s = on(child(rPr, 'strike'));
    if (s !== null) strike = s;
    const d = on(child(rPr, 'dstrike'));
    if (d !== null) doubleStrike = d;
    const u = child(rPr, 'u');
    if (u) {
      const value = attr(u, 'val');
      underline = value !== 'none';
      delete props.underlineStyle;
      if (value && value !== 'single' && value !== 'none') {
        const map: Record<string, string> = { double: 'double', dotted: 'dotted', dash: 'dashed', dashed: 'dashed', wave: 'wavy', wavy: 'wavy' };
        if (map[value]) { props.underlineStyle = map[value]; underline = false; }
      }
    }
    const color = attr(child(rPr, 'color'), 'val');
    if (isHex(color)) props.color = `#${color.toLowerCase()}`;
    else if (color === 'auto') delete props.color;
    const size = attr(child(rPr, 'sz'), 'val');
    if (size) props.size = `${Number(size) / 2}pt`;
    const fonts = child(rPr, 'rFonts');
    const font = safeFontName(attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi') ?? attr(fonts, 'cs'));
    if (font) props.font = font;
    const highlight = attr(child(rPr, 'highlight'), 'val');
    if (highlight && HIGHLIGHT[highlight]) props.highlight = HIGHLIGHT[highlight];
    else if (highlight === 'none') delete props.highlight;
    const shd = attr(child(rPr, 'shd'), 'fill');
    if (isHex(shd)) props.background = `#${shd.toLowerCase()}`;
    else if (shd === 'auto') delete props.background;
    const vertAlign = attr(child(rPr, 'vertAlign'), 'val');
    if (vertAlign) vert = vertAlign;
    const spacing = attr(child(rPr, 'spacing'), 'val');
    if (spacing) props.spacing = `${Number(spacing) / TWIP_PER_PX}px`;
    for (const [name, key, value] of [['caps', 'caps', 'uppercase'], ['smallCaps', 'smallCaps', 'small-caps']]) {
      const shown = on(child(rPr, name));
      if (shown) props[key] = value;
      else if (shown === false) delete props[key];
    }
  }
  if (props.color) css.push(`color: ${props.color}`);
  if (props.size) css.push(`font-size: ${props.size}`);
  if (props.font) css.push(`font-family: "${props.font}"`);
  if (props.background) css.push(`background-color: ${props.background}`);
  if (props.spacing) css.push(`letter-spacing: ${props.spacing}`);
  if (props.caps) css.push(`text-transform: ${props.caps}`);
  if (props.smallCaps) css.push(`font-variant: ${props.smallCaps}`);
  return { css: css.join('; '), bold, italic, underline, strike: strike || doubleStrike, vert, highlight: props.highlight, underlineStyle: props.underlineStyle };
}

function wrapRun(html: string, style: ReturnType<typeof runStyles>) {
  let out = html;
  if (style.css || style.underlineStyle) out = `<span${style.underlineStyle ? ` data-underline="${style.underlineStyle}"` : ''}${style.css ? ` style="${escapeHtml(style.css)}"` : ''}>${out}</span>`;
  if (style.highlight) out = `<mark data-color="${style.highlight}" style="background-color: ${style.highlight}">${out}</mark>`;
  if (style.bold) out = `<strong>${out}</strong>`;
  if (style.italic) out = `<em>${out}</em>`;
  if (style.underline) out = `<u>${out}</u>`;
  if (style.strike) out = `<s>${out}</s>`;
  if (style.vert === 'superscript') out = `<sup>${out}</sup>`;
  if (style.vert === 'subscript') out = `<sub>${out}</sub>`;
  return out;
}

const insideTextBox = (el: Element, root: Element) => {
  for (let node = el.parentNode as Element | null; node && node !== root; node = node.parentNode as Element | null) if (node.localName === 'txbxContent') return true;
  return false;
};

function imageHtml(drawing: Element, ctx: Context) {
  const blip = NS_LOCAL(drawing, 'blip').find((item) => !insideTextBox(item, drawing));
  const vml = blip ? undefined : NS_LOCAL(drawing, 'imagedata').find((item) => !insideTextBox(item, drawing));
  const reference = (node: Element | undefined, name: string) => (node ? node.getAttributeNS(REL_NS, name) ?? node.getAttribute(`r:${name}`) : null);
  const target = [reference(blip, 'embed'), reference(blip, 'link'), reference(vml, 'id'), reference(vml, 'href')].map((id) => id && ctx.rels.get(id)).find(Boolean);
  if (!target) return '';
  const extent = NS_LOCAL(drawing, 'extent')[0];
  const vmlWidth = /width:\s*([\d.]+)pt/.exec(NS_LOCAL(drawing, 'shape')[0]?.getAttribute('style') ?? '')?.[1];
  const width = extent ? Math.round(Number(extent.getAttribute('cx')) / EMU_PER_PX) : vmlWidth ? Math.round(Number(vmlWidth) / 0.75) : 0;
  const doc = NS_LOCAL(drawing, 'docPr')[0];
  const alt = doc?.getAttribute('descr') ?? doc?.getAttribute('title') ?? '';
  const height = extent ? Math.round(Number(extent.getAttribute('cy')) / EMU_PER_PX) : 0;
  const src = ctx.media.get(target) ?? (ctx.outside.has(target) ? linkedPictureSrc(target, alt, width, height) : missingImageSrc(target, alt, width, height));
  return `<img src="${src}" alt="${escapeHtml(alt)}"${width ? ` style="width: ${width}px"` : ''}${picturePlacement(drawing, ctx.drawing)}>`;
}

const textBoxHtml = (content: Element, attributes: string, ctx: Context) =>
  `<div data-text-box="true"${attributes}>${bodyHtml(childrenOf(content), ctx) || '<p></p>'}</div>`;

const shapeAttr = (json: string) => ` data-word-shape="${escapeHtml(json)}"`;

function shapeHtml({ shape, texts }: Exclude<Box, string>, attach: ShapeAttach, align?: string, row = false, at?: ShapeSpot): string {
  const own = { ...shape.place, ...(align ? { align } : {}), ...(row ? { row } : {}), ...(at ? { at } : {}) };
  const objects = writeObjects(shape.objects);
  const attributes = `${shapeAttr(writeShape({ ...shape, place: { ...own, attach } }))}${objects ? ` data-word-objects="${escapeHtml(objects)}"` : ''}`;
  if (shape.tree.name === 'wsp') return `<div data-text-box="true"${attributes}>${texts[0]}</div>`;
  const areas = shapeScene(shape).areas;
  return `<div data-shape-group="true"${attributes}>${texts.map((html, index) => `<div data-text-box="true"${shapeAttr(JSON.stringify(areas.find((area) => area.member === index + 1)))}>${html}</div>`).join('')}</div>`;
}

const attempt = <T>(task: () => T): T | undefined => {
  try {
    return task();
  } catch {
    return undefined;
  }
};

function liveBox(node: Element, drawing: DrawingContext) {
  return attempt(() => {
    const box = wordShapeOf(node, drawing);
    return box && readShape(writeShape(box.shape)) ? { ...box, scene: shapeScene(box.shape) } : undefined;
  });
}

function objectPicture(node: Element, ctx: Context, src?: string): string {
  const data = NS_LOCAL(node, 'graphicData').find((item) => childrenOf(item).some((own) => own.localName === 'chart' || own.localName === 'relIds'));
  const info = NS_LOCAL(node, 'docPr')[0];
  if (!data || insideTextBox(data, node) || ['1', 'true'].includes(info?.getAttribute('hidden') ?? '')) return '';
  const extent = NS_LOCAL(node, 'extent')[0];
  const [width, height] = ['cx', 'cy'].map((name) => Math.round((Number(extent?.getAttribute(name)) || 0) / EMU_PER_PX));
  const alt = info?.getAttribute('descr') || info?.getAttribute('name') || '';
  ctx.pictured = true;
  const picture = src ?? (ctx.picture && liveBox(node, ctx.picture)?.scene.art?.src);
  return `<img src="${picture ?? missingImageSrc('', alt, width, height)}" alt="${escapeHtml(alt)}"${width ? ` style="width: ${width}px"` : ''}${picturePlacement(node, ctx.drawing)}>`;
}

function drawingHtml(node: Element, ctx: Context): string {
  const box = node.localName === 'drawing' ? liveBox(node, ctx.drawing) : undefined;
  const bytes = Object.values(box?.shape.objects ?? {}).reduce((sum, object) => sum + objectBytes(object), 0);
  if (box && ctx.objectBytes + bytes <= MAX_OBJECT_BYTES) {
    ctx.objectBytes += bytes;
    const texts = box.texts.map(({ content, html }) => html ?? ((content && bodyHtml(childrenOf(content), ctx)) || '<p></p>'));
    ctx.boxes.push({ shape: box.shape, texts });
    return box.shape.place.attach === 'next' ? '' : SHAPE_SPOT;
  }
  const shapes = node.localName === 'drawing' ? attempt(() => drawingShapes(node, ctx.drawing)) : undefined;
  if (shapes) {
    if (box) ctx.pictured = true;
    ctx.boxes.push(...shapes.texts.map(({ content, attributes }) => textBoxHtml(content, attributes, ctx)));
    return shapes.html;
  }
  const contents = NS_LOCAL(node, 'txbxContent').filter((item) => !insideTextBox(item, node));
  ctx.boxes.push(...contents.map((content) => textBoxHtml(content, '', ctx)));
  return (imageHtml(node, ctx) || objectPicture(node, ctx, box?.scene.art?.src)) + (node.localName === 'pict' ? vmlShapes(node) : '');
}

function runHtml(run: Element, paragraphRuns: (Element | null)[], ctx: Context): string {
  const rPr = child(run, 'rPr');
  const charStyle = attr(child(rPr, 'rStyle'), 'val');
  const charChain = styleChain(ctx, charStyle).map((s) => s.rPr);
  if (on(child(rPr, 'vanish'))) return '';
  const style = runStyles([...paragraphRuns, ...charChain, rPr]);
  const segments = [''];
  const append = (html: string) => { segments[segments.length - 1] += html; };
  const visit = (node: Element) => {
    switch (node.localName) {
      case 't':
      case 'delText': append(escapeHtml((node.textContent ?? '').replace(/[\t\r\n]+/g, ' '))); break;
      case 'tab': append('    '); break;
      case 'noBreakHyphen': append('\u2011'); break;
      case 'cr': append('<br>'); break;
      case 'sym': append(escapeHtml(symbolText(attr(node, 'font'), attr(node, 'char')))); break;
      case 'br':
        if (attr(node, 'type') === 'page') segments.push('');
        else append('<br>');
        break;
      case 'drawing':
      case 'object':
      case 'pict': append(drawingHtml(node, ctx)); break;
      case 'AlternateContent': {
        const branch = child(node, 'Choice') ?? child(node, 'Fallback');
        if (branch) childrenOf(branch).forEach(visit);
        break;
      }
      case 'ruby': childrenByName(child(node, 'rubyBase'), 'r').forEach((base) => append(runHtml(base, paragraphRuns, ctx).replaceAll(PAGE_BREAK, ''))); break;
      case 'footnoteReference':
        append(`<sup data-footnote="${escapeHtml(ctx.footnotes.get(attr(node, 'id') ?? '') ?? '')}" data-kind="foot"></sup>`);
        break;
      case 'endnoteReference':
        append(`<sup data-footnote="${escapeHtml(ctx.endnotes.get(attr(node, 'id') ?? '') ?? '')}" data-kind="end"></sup>`);
        break;
      default: break;
    }
  };
  childrenOf(run).forEach(visit);
  return segments.map((segment) => (segment.replaceAll(SHAPE_SPOT, '') ? wrapRun(segment, style) : segment)).join(PAGE_BREAK);
}

const equationHtml = (math: Element, display: boolean) => `<span data-latex="${escapeHtml(ommlToLatex(math))}" data-display="${display}"></span>`;

const anchorHref = (anchor: string, ctx: Context) => `#${ctx.bookmarks.has(anchor) ? 'bm-' : ''}${anchor}`;

function fieldHref(instruction: string, ctx: Context): string {
  if (!HYPERLINK_FIELD.test(instruction)) return '';
  const anchor = /\\l\s+(?:"([^"]*)"|([^\s"\\]+))/i.exec(instruction);
  const place = anchor?.[1] ?? anchor?.[2] ?? '';
  const target = /^\s*HYPERLINK\s+(?:"([^"]*)"|([^\s"\\][^\s"]*))/i.exec(instruction);
  const url = target?.[1] ?? target?.[2] ?? '';
  if (!url) return place ? anchorHref(place, ctx) : '';
  return place && !url.includes('#') ? `${url}#${place}` : url;
}

const linked = (href: string, inner: string) => (href && inner && !inner.includes(PAGE_BREAK) && !inner.includes('<a ') ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner);

function inlineHtml(nodes: Element[], baseRuns: (Element | null)[], ctx: Context): string {
  let html = '';
  const fields: { instruction: string; begin: number; from: number }[] = [];
  for (const node of nodes) {
    if (node.localName === 'r') {
      let closed = 0;
      for (const part of childrenOf(node)) {
        const field = fields[fields.length - 1];
        if (part.localName === 'instrText' && field && field.from < 0) field.instruction += part.textContent ?? '';
        if (part.localName !== 'fldChar') continue;
        const type = attr(part, 'fldCharType');
        if (type === 'begin') fields.push({ instruction: '', begin: html.length, from: -1 });
        else if (type === 'separate' && field) {
          if (!html.slice(field.begin).includes(SHAPE_SPOT) && !html.includes('<img', field.begin)) html = html.slice(0, field.begin);
          field.from = html.length;
        }
        else if (type === 'end') closed += 1;
      }
      html += runHtml(node, baseRuns, ctx);
      for (; closed; closed -= 1) {
        const field = fields.pop();
        if (field && field.from >= 0) html = html.slice(0, field.from) + linked(fieldHref(field.instruction, ctx), html.slice(field.from));
      }
    } else if (node.localName === 'bookmarkStart') {
      const name = attr(node, 'name') ?? '';
      if (ctx.bookmarks.has(name)) html += `<span data-bookmark="${escapeHtml(name)}"></span>`;
    } else if (node.localName === 'fldSimple') {
      html += linked(fieldHref(attr(node, 'instr') ?? '', ctx), inlineHtml(childrenOf(node), baseRuns, ctx));
    } else if (node.localName === 'hyperlink') {
      const id = node.getAttributeNS(REL_NS, 'id') ?? node.getAttribute('r:id');
      const href = id ? ctx.rels.get(id) : null;
      const anchor = attr(node, 'anchor');
      const inner = inlineHtml(childrenOf(node), baseRuns, ctx).replaceAll(PAGE_BREAK, '');
      html += linked(href ? `${href}${anchor && !href.includes('#') ? `#${anchor}` : ''}` : anchor ? anchorHref(anchor, ctx) : '', inner);
    } else if (node.localName === 'oMath') {
      html += equationHtml(node, false);
    } else if (node.localName === 'oMathPara') {
      childrenOf(node).filter((math) => math.localName === 'oMath').forEach((math) => { html += equationHtml(math, true); });
    } else if (node.localName === 'ins' || node.localName === 'del') {
      const { author, date } = revisionStamp(node);
      const open = `<${node.localName} data-author="${escapeHtml(author)}" data-date="${date}">`;
      html += inlineHtml(childrenOf(node), baseRuns, ctx).split(PAGE_BREAK).map((segment) => (segment.replaceAll(SHAPE_SPOT, '') ? `${open}${segment}</${node.localName}>` : segment)).join(PAGE_BREAK);
    } else if (node.localName === 'AlternateContent') {
      html += inlineHtml(childrenByName(node, child(node, 'Choice') ? 'Choice' : 'Fallback').slice(0, 1).flatMap(childrenOf), baseRuns, ctx);
    } else if (INLINE_CONTAINERS.has(node.localName)) {
      html += inlineHtml(childrenOf(node), baseRuns, ctx);
    }
  }
  return html;
}

const ALIGNMENTS: Record<string, string> = { both: 'justify', distribute: 'justify', start: 'left', end: 'right', left: 'left', center: 'center', right: 'right', justify: 'justify' };

const PARAGRAPH_SIDES = ['top', 'left', 'bottom', 'right'];

function paragraphAttrs(pPrList: (Element | null)[], level?: NumberLevel['indent']) {
  const css: string[] = [];
  const data: string[] = [];
  let align = '';
  let before: number | null = null;
  let after: number | null = null;
  let line: number | null = null;
  let left: number | null = null;
  let right: number | null = null;
  let first: number | null = null;
  let keepNext = false;
  let breakBefore = false;
  let shading = '';
  const borders = new Map<string, Element>();
  for (const [index, pPr] of pPrList.entries()) {
    if (!pPr) continue;
    const jc = attr(child(pPr, 'jc'), 'val');
    if (jc) align = ALIGNMENTS[jc] ?? align;
    const spacing = child(pPr, 'spacing');
    if (spacing) {
      const b = attr(spacing, 'before');
      const a = attr(spacing, 'after');
      const l = attr(spacing, 'line');
      if (b !== null) before = Number(b) / 20;
      if (a !== null) after = Number(a) / 20;
      if (l !== null && (attr(spacing, 'lineRule') ?? 'auto') === 'auto') line = Number(l) / 240;
    }
    const ind = child(pPr, 'ind');
    if (ind && (!level || index === pPrList.length - 1)) {
      const l = attr(ind, 'left') ?? attr(ind, 'start');
      const r = attr(ind, 'right') ?? attr(ind, 'end');
      const f = attr(ind, 'firstLine');
      const h = attr(ind, 'hanging');
      if (l !== null) left = Number(l) / TWIP_PER_PX;
      if (r !== null) right = Number(r) / TWIP_PER_PX;
      if (f !== null) first = Number(f) / TWIP_PER_PX;
      if (h !== null) first = -Number(h) / TWIP_PER_PX;
    }
    keepNext = on(child(pPr, 'keepNext')) ?? keepNext;
    breakBefore = on(child(pPr, 'pageBreakBefore')) ?? breakBefore;
    const fill = attr(child(pPr, 'shd'), 'fill');
    if (isHex(fill)) shading = `#${fill.toLowerCase()}`;
    else if (fill === 'auto') shading = '';
    for (const side of PARAGRAPH_SIDES.flatMap((name) => childrenByName(child(pPr, 'pBdr'), name))) {
      if (['none', 'nil'].includes(attr(side, 'val') ?? '')) borders.delete(side.localName);
      else borders.set(side.localName, side);
    }
  }
  if (level?.standard && left === level.left && (first ?? level.first) === level.first) { left = null; first = null; }
  if (align) css.push(`text-align: ${align}`);
  if (before !== null) css.push(`margin-top: ${before / 0.75}px`);
  if (after !== null) css.push(`margin-bottom: ${after / 0.75}px`);
  if (line !== null) css.push(`line-height: ${line}`);
  if (left) { data.push(`data-indent="${left / 48}"`); css.push(`margin-left: ${left}px`); }
  if (right) css.push(`margin-right: ${right}px`);
  if (first) css.push(`text-indent: ${first}px`);
  if (keepNext) data.push('data-keep-next="true"');
  if (breakBefore) data.push('data-break-before="true"');
  if (shading) data.push(`data-shading="${shading}"`);
  if (borders.size) {
    const [sample] = borders.values();
    const [value, color] = [attr(sample, 'val') ?? '', attr(sample, 'color')];
    data.push(`data-border-sides="${borders.size === 4 ? 'box' : [...borders.keys()].join(',')}" data-border-style="${['double', 'dashed', 'dotted'].includes(value) ? value : 'solid'}" data-border-color="${isHex(color) ? `#${color.toLowerCase()}` : '#334155'}" data-border-width="${Math.max(1, Math.round(Number(attr(sample, 'sz') ?? 8) / 6))}"`);
  }
  return { attrs: `${data.length ? ` ${data.join(' ')}` : ''}${css.length ? ` style="${css.join('; ')}"` : ''}` };
}

type ListEntry = { numId: string; level: number; numbers: number[]; html: string };
type Block = { kind: 'html'; html: string } | ({ kind: 'item' } & ListEntry);

function listNumber(ctx: Context, numId: string, level: number): number[] {
  const step = ctx.counters.next(numId, level);
  step.commit();
  return Array.from({ length: level + 1 }, (_, at) => step.at(at).value);
}

function headingLabel(ctx: Context, numId: string, level: number) {
  const levels = ctx.numbering.get(numId);
  if (!levels?.has(level)) return '';
  return levelLabel(levels, level, new Map(listNumber(ctx, numId, level).entries())).trim();
}

const revisionStamp = (el: Element) => {
  const stamp = Date.parse(attr(el, 'date') ?? '');
  return { author: attr(el, 'author') ?? '', date: Number.isFinite(stamp) ? stamp : 0 };
};

const breakAttr = (name: string, el: Element) => ` ${name}="${escapeHtml(writeStamp(revisionStamp(el)))}"`;

const spotText = (html: string) => decodeXmlEntities(html.replace(/<br>/g, '\n').replace(/<(?:img|sup data-footnote|span data-latex)\b[^>]*>/g, '\ufffc').replace(/<[^>]+>/g, ''));

const spotsIn = (html: string): ShapeSpot[] => html.split(SHAPE_SPOT).slice(0, -1).map((_, index, pieces) => {
  const text = spotText(pieces.slice(0, index + 1).join(''));
  return { offset: text.length, before: text.slice(-SPOT_CONTEXT) };
});

function paragraphBlock(paragraph: Element, ctx: Context): Block[] {
  const pPr = child(paragraph, 'pPr');
  const styleId = attr(child(pPr, 'pStyle'), 'val');
  const chain = styleId ? styleChain(ctx, styleId) : defaultChain(ctx);
  const name = chain[chain.length - 1]?.name.toLowerCase() ?? '';
  const outerBoxes = ctx.boxes;
  ctx.boxes = [];
  const jumps = ctx.jumps;
  ctx.jumps = '';
  const written = jumps + inlineHtml(childrenOf(paragraph), chain.map((s) => s.rPr), ctx);
  const spots = written.includes(PAGE_BREAK) ? [] : spotsIn(written);
  const parts = written.replaceAll(SHAPE_SPOT, '').split(PAGE_BREAK);
  const lastPart = parts.length - 1;
  const deletedMark = child(child(pPr, 'rPr'), 'del');
  const insertedMark = child(child(pPr, 'rPr'), 'ins');
  const scopedAt = deletedMark && parts[lastPart].endsWith('</del>') ? parts[lastPart].lastIndexOf('<del ') : -1;
  if (scopedAt >= 0) parts[lastPart] = `${parts[lastPart].slice(0, scopedAt)}<del data-scope="A" ${parts[lastPart].slice(scopedAt + 5)}`;
  const markAttrs = deletedMark ? (scopedAt < 0 ? breakAttr('data-deleted-break', deletedMark) : '') : insertedMark ? breakAttr('data-inserted-break', insertedMark) : '';
  const boxes: Block[] = ctx.boxes.flatMap((html) => (typeof html === 'string' ? [{ kind: 'html' as const, html }] : []));
  const shapes = ctx.boxes.filter((box) => typeof box !== 'string');
  ctx.boxes = outerBoxes;
  const [anchored, inline] = [shapes.filter((box) => box.shape.place.attach === 'next'), shapes.filter((box) => box.shape.place.attach !== 'next')];
  const before: Block[] = anchored.map((box) => ({ kind: 'html', html: shapeHtml(box, 'next') }));
  const ownNumber = child(pPr, 'numPr');
  const numberings = [ownNumber, ...chain.map((s) => child(s.pPr, 'numPr')).reverse()];
  const numbered = (name: string) => numberings.map((item) => attr(child(item, name), 'val')).find((value) => value !== null) ?? null;
  const numId = numbered('numId');
  const listLevel = Number(numbered('ilvl') ?? 0);
  const headingMatch = /^heading (\d)/.exec(name);
  const outline = attr(child(pPr, 'outlineLvl'), 'val');
  const heading = headingMatch ? Number(headingMatch[1]) : outline !== null && Number(outline) < 6 ? Number(outline) + 1 : 0;
  const listed = Boolean(numId && numId !== '0' && !heading);
  const levelIndent = listed && attr(child(ownNumber, 'numId'), 'val') ? ctx.numbering.get(numId!)?.get(listLevel)?.indent : undefined;
  const plain = paragraphAttrs([...chain.map((s) => s.pPr), pPr], levelIndent).attrs;
  const attrs = parts.length === 1 ? `${markAttrs}${plain}` : plain;
  const pageBreak: Block = { kind: 'html', html: '<div data-page-break="true"></div>' };
  if (parts.length > 1 && !parts.some(hasVisibleContent)) return [...parts.slice(1).map(() => pageBreak), ...before, ...inline.map((box): Block => ({ kind: 'html', html: shapeHtml(box, 'own') })), ...boxes];
  const lead = (html: string): Block => {
    if (numId && numId !== '0' && !heading) {
      return { kind: 'item', numId, level: listLevel, numbers: listNumber(ctx, numId, listLevel), html: `<p${attrs}>${html}</p>` };
    }
    if (heading) {
      const label = numId && numId !== '0' ? headingLabel(ctx, numId, listLevel) : '';
      return { kind: 'html', html: `<h${Math.min(heading, 6)}${label ? ` data-number-label="${escapeHtml(label)}"` : ''}${attrs}>${html}</h${Math.min(heading, 6)}>` };
    }
    if (name === 'title') return { kind: 'html', html: `<p data-style="title"${attrs}>${html}</p>` };
    if (name === 'subtitle') return { kind: 'html', html: `<p data-style="subtitle"${attrs}>${html}</p>` };
    if (name === 'quote' || name === 'intense quote') return { kind: 'html', html: `<blockquote><p${attrs}>${html}</p></blockquote>` };
    return { kind: 'html', html: `<p${attrs}>${html}</p>` };
  };
  if (inline.length && parts.length === 1 && !markAttrs && !listed && !heading && !/^(title|subtitle|quote|intense quote)$/.test(name) && !hasVisibleContent(parts[0])) {
    const align = /text-align:\s*(center|right)/.exec(plain)?.[1];
    return [...before, ...inline.map((box, index): Block => ({ kind: 'html', html: shapeHtml(box, index ? 'prev' : 'own', align, inline.length > 1) })), ...boxes];
  }
  const continued = plain.replace(' data-break-before="true"', '');
  const blocks: Block[] = [];
  parts.forEach((part, index) => {
    if (index) blocks.push(pageBreak);
    if (index === 0 && (parts.length === 1 || hasVisibleContent(part))) blocks.push(lead(part));
    else if (index > 0 && hasVisibleContent(part)) blocks.push({ kind: 'html', html: `<p${index === lastPart ? markAttrs : ''}${continued}>${part}</p>` });
  });
  const first = blocks[0];
  if (shapes.length && first?.kind === 'item') {
    first.html += shapes.map((box) => shapeHtml(box, 'prev', undefined, inline.length > 1 && inline.includes(box), spots[inline.indexOf(box)])).join('');
    return [...blocks, ...boxes];
  }
  return [...before, ...blocks, ...inline.map((box, index): Block => ({ kind: 'html', html: shapeHtml(box, 'prev', undefined, inline.length > 1, spots[index]) })), ...boxes];
}

function renderList(items: ListEntry[], ctx: Context) {
  const tagFor = ({ numId, numbers: values }: ListEntry, level: number) => {
    const def = ctx.numbering.get(numId)?.get(level);
    const bullet = !def || def.format === 'bullet';
    const style = bullet ? bulletStyle(def) : orderedStyle(ctx.numbering.get(numId)!, level);
    const { indent } = def ?? {};
    const follows = (item: ListEntry) => item.level === level && item.numId === numId && !/^<p\b[^>]* data-indent=/.test(item.html);
    const place = indent?.given && !indent.standard && items.some(follows) ? ` data-level-indent="${Math.round(indent.left * TWIP_PER_PX)},${Math.round(indent.first * TWIP_PER_PX)}"` : '';
    const styled = `${style ? ` data-list-style="${escapeHtml(style)}"` : ''}${place}`;
    if (bullet) return { tag: 'ul', attrs: styled };
    const first = values[level];
    return { tag: 'ol', attrs: `${styled}${first !== 1 ? ` start="${first}"` : ''}` };
  };
  let html = '';
  const open: string[] = [];
  const numbers: { numId: string; value: number }[] = [];
  let current = -1;
  for (const item of items) {
    if (item.level > current) {
      for (let l = current + 1; l <= item.level; l++) {
        const { tag, attrs } = tagFor(item, l);
        html += `<${tag}${attrs}><li>`;
        open.push(tag);
        numbers.push({ numId: item.numId, value: item.numbers[l] });
      }
    } else {
      for (let l = current; l > item.level; l--) {
        html += `</li></${open.pop()}>`;
        numbers.pop();
      }
      const last = numbers[numbers.length - 1];
      if (last.numId === item.numId && last.value + 1 === item.numbers[item.level]) html += '</li><li>';
      else {
        const { tag, attrs } = tagFor(item, item.level);
        html += `</li></${open.pop()}><${tag}${attrs}><li>`;
        open.push(tag);
      }
      numbers[numbers.length - 1] = { numId: item.numId, value: item.numbers[item.level] };
    }
    current = item.level;
    html += item.html;
  }
  while (open.length) html += `</li></${open.pop()}>`;
  return html;
}

const BLOCK_CONTAINERS = new Set(['sdt', 'sdtContent', 'customXml', 'smartTag', 'ins', 'moveTo']);

const unwrapped = (parent: Element, name: string): Element[] => childrenOf(parent).flatMap((node) => (node.localName === name ? [node] : BLOCK_CONTAINERS.has(node.localName) ? unwrapped(node, name) : []));

const spanOf = (cell: Element) => Math.min(100, Math.max(1, Math.floor(Number(attr(child(child(cell, 'tcPr'), 'gridSpan'), 'val') ?? 1)) || 1));

const gridBefore = (row: Element) => Math.min(100, Math.max(0, Math.floor(Number(attr(child(child(row, 'trPr'), 'gridBefore'), 'val') ?? 0)) || 0));

function columnPlaces(grid: number[], rows: Element[]): (column: number) => number {
  const places = [0];
  grid.forEach((width, index) => places.push(places[index] + (width > 0 ? 1 : 0)));
  const place = (column: number) => places[Math.min(column, grid.length)] + Math.max(0, column - grid.length);
  const usable = grid.some(Boolean) && rows.every((row) => {
    let column = gridBefore(row);
    return unwrapped(row, 'tc').every((cell) => {
      const start = place(column);
      column += spanOf(cell);
      return place(column) > start;
    });
  });
  return usable ? place : (column) => column;
}

function tableHtml(table: Element, ctx: Context) {
  const written = childrenOf(child(table, 'tblGrid') ?? table).filter((c) => c.localName === 'gridCol').map((c) => Math.round(Number(attr(c, 'w') ?? 0) / TWIP_PER_PX));
  const rows = unwrapped(table, 'tr');
  const place = columnPlaces(written, rows);
  const grid = place(written.length) === written.length ? written : written.filter(Boolean);
  const vMerge = new Map<number, { row: number; cell: number }>();
  const matrix: { html: string; colspan: number; rowspan: number; header: boolean; style: string; widths: number[]; blank?: boolean }[][] = [];
  rows.forEach((row, rowIndex) => {
    const cells: (typeof matrix)[number] = [];
    const header = on(child(child(row, 'trPr'), 'tblHeader')) === true;
    let gridColumn = gridBefore(row);
    const skipped = place(gridColumn);
    if (skipped) cells.push({ html: '<p></p>', colspan: skipped, rowspan: 1, header, style: '', widths: grid.slice(0, skipped), blank: true });
    for (const cell of unwrapped(row, 'tc')) {
      const tcPr = child(cell, 'tcPr');
      const column = place(gridColumn);
      gridColumn += spanOf(cell);
      const span = place(gridColumn) - column;
      const merge = child(tcPr, 'vMerge');
      const mergeValue = merge ? attr(merge, 'val') ?? 'continue' : null;
      if (mergeValue === 'continue') {
        const origin = vMerge.get(column);
        if (origin) {
          matrix[origin.row][origin.cell].rowspan += 1;
          continue;
        }
      }
      const fill = attr(child(tcPr, 'shd'), 'fill');
      const vAlign = attr(child(tcPr, 'vAlign'), 'val');
      const css = [isHex(fill) ? `background-color: #${fill.toLowerCase()}` : '', vAlign === 'center' || vAlign === 'top' || vAlign === 'bottom' ? `vertical-align: ${vAlign === 'center' ? 'middle' : vAlign}` : ''].filter(Boolean).join('; ');
      if (mergeValue !== null) vMerge.set(column, { row: rowIndex, cell: cells.length });
      else vMerge.delete(column);
      cells.push({ html: bodyHtml(childrenOf(cell).filter((c) => c.localName !== 'tcPr'), ctx) || '<p></p>', colspan: span, rowspan: 1, header, style: css, widths: grid.slice(column, column + span) });
    }
    matrix.push(cells);
  });
  const body = matrix.map((cells) => `<tr>${cells.map((cell) => {
    const tag = cell.header ? 'th' : 'td';
    const widths = cell.widths.length && cell.widths.every(Boolean) ? ` colwidth="${cell.widths.join(',')}"` : '';
    return `<${tag}${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''}${widths}${cell.blank ? ' data-cell-borders="none"' : ''}${cell.style ? ` style="${cell.style}"` : ''}>${cell.html}</${tag}>`;
  }).join('')}</tr>`).join('');
  return `<table>${body}</table>`;
}

function bodyHtml(nodes: Element[], ctx: Context): string {
  const blocks: Block[] = [];
  const pushBlocks = (node: Element) => {
    if (node.localName === 'p') blocks.push(...paragraphBlock(node, ctx));
    else if (node.localName === 'tbl') blocks.push({ kind: 'html', html: tableHtml(node, ctx) });
    else if (node.localName === 'bookmarkStart') {
      const name = attr(node, 'name') ?? '';
      if (ctx.bookmarks.has(name)) ctx.jumps += `<span data-bookmark="${escapeHtml(name)}"></span>`;
    } else if (BLOCK_CONTAINERS.has(node.localName)) childrenOf(node).forEach(pushBlocks);
  };
  nodes.forEach(pushBlocks);
  let html = '';
  let items: ListEntry[] = [];
  let open: OpenList[] = [];
  const flush = () => {
    if (items.length) html += renderList(items, ctx);
    items = [];
    open = [];
  };
  for (const block of blocks) {
    if (block.kind === 'item') {
      const next = joinList(open, block, ctx.numbering.get(block.numId) ?? new Map());
      if (!next.joined) flush();
      open = next.open;
      items.push(block);
    } else {
      flush();
      html += block.html;
    }
  }
  flush();
  return html;
}

function levelIndentOf(level: Element) {
  const ind = child(child(level, 'pPr'), 'ind');
  const px = (...names: string[]) => Number(names.map((name) => attr(ind, name)).find((value) => value !== null) ?? 0) / TWIP_PER_PX;
  const [left, first] = [px('left', 'start'), px('firstLine') || -px('hanging')];
  return { left, first, standard: left === LIST_STEP * (Number(attr(level, 'ilvl')) + 1) && first === -LIST_STEP / 2, given: !!ind };
}

const noteText = (paragraph: Element) => NS_LOCAL(paragraph, 'r').filter((run) => !hiddenRun(run, paragraph)).flatMap(childrenOf).map((node) => {
  switch (node.localName) {
    case 't': return node.textContent ?? '';
    case 'noBreakHyphen': return '-';
    case 'sym': return symbolText(attr(node, 'font'), attr(node, 'char'));
    case 'tab':
    case 'br':
    case 'cr': return ' ';
    default: return '';
  }
}).join('').trim();

async function readText(zip: JSZip, path: string) {
  const file = zip.file(path);
  return file ? file.async('string') : null;
}

export type RegionRunToken = { fldChar?: 'begin' | 'separate' | 'end'; instr?: string; text?: string; tab?: boolean; inPageField?: boolean; fieldToken?: '{page}' | '{pages}' };

const PAGE_FIELD = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i;

const fieldTokenOf = (instruction: string): '{page}' | '{pages}' | '' => (/^\s*PAGE\b/i.test(instruction) ? '{page}' : PAGE_FIELD.test(instruction) ? '{pages}' : '');

export function regionLineFromRuns(runs: RegionRunToken[], withFieldTokens = false): string {
  let line = '';
  const stack: { instr: string; result: boolean }[] = [];
  const hiddenByField = () => stack.some((field) => field.result && PAGE_FIELD.test(field.instr));
  for (const run of runs) {
    if (run.fldChar === 'begin') stack.push({ instr: '', result: false });
    else if (run.fldChar === 'separate') {
      const top = stack[stack.length - 1];
      if (top) top.result = true;
    } else if (run.fldChar === 'end') {
      const closed = stack.pop();
      if (withFieldTokens && closed && stack.every((field) => field.result)) line += fieldTokenOf(closed.instr);
    }
    if (withFieldTokens && run.fieldToken) line += run.fieldToken;
    if (run.instr !== undefined) {
      const top = stack[stack.length - 1];
      if (top && !top.result) top.instr += run.instr;
    }
    const inInstruction = stack.some((field) => !field.result);
    if (run.text !== undefined && !inInstruction && !hiddenByField() && !run.inPageField) line += run.text;
    if (run.tab && !inInstruction) line += '\t';
  }
  return line;
}

const pageSimpleField = (run: Element) => {
  let node = run.parentElement;
  while (node && node.localName !== 'p') {
    if (node.localName === 'fldSimple' && PAGE_FIELD.test(attr(node, 'instr') ?? '')) return node;
    node = node.parentElement;
  }
  return null;
};

const hiddenRun = (run: Element, root: Element) => {
  if (on(child(child(run, 'rPr'), 'vanish'))) return true;
  for (let node = run.parentNode as Element | null; node && node !== root; node = node.parentNode as Element | null) if (node.localName === 'moveFrom') return true;
  return false;
};

const runTokens = (run: Element, seenFields: Set<Element>, hidden = false): RegionRunToken[] => {
  const simple = pageSimpleField(run);
  const lead: RegionRunToken[] = [];
  if (simple && !seenFields.has(simple)) {
    seenFields.add(simple);
    const fieldToken = fieldTokenOf(attr(simple, 'instr') ?? '');
    if (fieldToken) lead.push({ fieldToken });
  }
  return [...lead, ...childrenOf(run).flatMap((node): RegionRunToken[] => {
    if (hidden && node.localName !== 'fldChar' && node.localName !== 'instrText') return [];
    const inPageField = simple ? { inPageField: true } : {};
    switch (node.localName) {
      case 'fldChar': {
        const type = attr(node, 'fldCharType');
        return type === 'begin' || type === 'separate' || type === 'end' ? [{ fldChar: type }] : [];
      }
      case 'instrText': return [{ instr: node.textContent ?? '' }];
      case 't': return [{ text: node.textContent ?? '', ...inPageField }];
      case 'noBreakHyphen': return [{ text: '\u2011', ...inPageField }];
      case 'br':
      case 'cr': return [{ text: ' ', ...inPageField }];
      case 'tab':
      case 'ptab': return [{ tab: true }];
      default: return [];
    }
  })];
};

type RegionNumber = { align: 'left' | 'center' | 'right'; format: 'plain' | 'page-of' | 'dash' };

const REGION_ALIGNS: RegionNumber['align'][] = ['left', 'center', 'right'];

const numberOf = (text: string): RegionNumber['format'] | null => {
  if (!text.includes('{page}') || text.replace(/\{pages?\}/g, '').replace(/[\s/\-\u2013\u2014.]/g, '')) return null;
  if (text.includes('{pages}')) return 'page-of';
  return /^[-\u2013\u2014]\s*\{page\}\s*[-\u2013\u2014]$/.test(text) ? 'dash' : 'plain';
};

const paragraphChain = (paragraph: Element, ctx: Context) => {
  const pPr = child(paragraph, 'pPr');
  const styleId = attr(child(pPr, 'pStyle'), 'val');
  return [...styleChain(ctx, styleId).map((style) => style.pPr), pPr];
};

const paragraphAlignment = (chain: (Element | null)[]): number => {
  const value = attr(child(chain[chain.length - 1], 'framePr'), 'xAlign') ?? chain.map((pPr) => attr(child(pPr, 'jc'), 'val')).reverse().find(Boolean);
  if (value === 'center') return 1;
  return value === 'right' || value === 'end' || value === 'outside' ? 2 : 0;
};

function tabSlots(chain: (Element | null)[]): number[] {
  const stops = new Map<number, string>();
  for (const pPr of chain) {
    for (const stop of childrenByName(child(pPr, 'tabs'), 'tab')) {
      const [position, kind] = [Number(attr(stop, 'pos')), attr(stop, 'val') ?? 'left'];
      if (kind === 'clear') stops.delete(position);
      else stops.set(position, kind);
    }
  }
  return [...stops].sort(([a], [b]) => a - b).map(([, kind]) => (kind === 'center' ? 1 : kind === 'right' || kind === 'end' ? 2 : 0));
}

function regionSlots(line: string, chain: (Element | null)[]): string[] {
  const slots = ['', '', ''];
  const parts = line.split('\t');
  const stops = tabSlots(chain);
  let slot = paragraphAlignment(chain);
  parts.forEach((part, index) => {
    if (index) slot = Math.max(slot, stops.length ? stops[index - 1] ?? slot : Math.min(2, index));
    const text = part.trim();
    if (text) slots[slot] += `${slots[slot] ? ' ' : ''}${text}`;
  });
  return slots;
}

function regionText(xml: string | null, ctx: Context, keepNumber = false) {
  if (!xml) return { text: '', number: null as RegionNumber | null };
  const doc = parseXml(xml);
  const slots = ['', '', ''];
  let number: RegionNumber | null = null;
  const seenFields = new Set<Element>();
  const spare = new Set(NS_LOCAL(doc, 'Fallback').filter((node) => child(node.parentNode as Element, 'Choice')).flatMap((node) => NS_LOCAL(node, 'p')));
  for (const paragraph of NS_LOCAL(doc, 'p').filter((node) => !spare.has(node))) {
    const line = regionLineFromRuns(NS_LOCAL(paragraph, 'r').filter((run) => ancestor(run, ['p']) === paragraph).flatMap((run) => runTokens(run, seenFields, hiddenRun(run, paragraph))), true);
    if (!line.trim()) continue;
    regionSlots(line, paragraphChain(paragraph, ctx)).forEach((text, slot) => {
      const format = keepNumber ? null : numberOf(text);
      if (format) number = { align: REGION_ALIGNS[slot], format };
      else if (text) slots[slot] += `${slots[slot] ? ' ' : ''}${text}`;
    });
  }
  return { text: slots[1] || slots[2] ? slots.join('\t').trimEnd() : slots[0], number: number as RegionNumber | null };
}

function closestSize(width: number, height: number) {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  let best: PageSettings['size'] = 'A4';
  let bestDelta = Infinity;
  (Object.keys(PAGE_SIZES) as PageSettings['size'][]).forEach((size) => {
    const delta = Math.abs(PAGE_SIZES[size].height - long) + Math.abs(PAGE_SIZES[size].width - short);
    if (delta < bestDelta) { best = size; bestDelta = delta; }
  });
  return best;
}

function readStyles(styles: Document, sheet: StyleSheet) {
  NS_LOCAL(styles, 'style').forEach((el) => {
    const id = attr(el, 'styleId');
    if (id && attr(el, 'type') === 'paragraph' && ['1', 'true', 'on'].includes(attr(el, 'default') ?? '')) sheet.defaultStyle = id;
    if (id) sheet.styles.set(id, { name: attr(child(el, 'name'), 'val') ?? id, basedOn: attr(child(el, 'basedOn'), 'val'), pPr: child(el, 'pPr'), rPr: child(el, 'rPr') });
  });
}

const LOOK = 'office23-look';
const INLINE_CONTENT = ['t', 'drawing', 'pict', 'object', 'sym', 'noBreakHyphen'];
const MIN_CONTRAST = 1.5;

function luminance(hex: string) {
  const digits = hex.length < 7 ? [...hex.slice(1, 4)].map((digit) => digit + digit) : [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)];
  const [red, green, blue] = digits.map((pair) => parseInt(pair, 16) / 255).map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function readable(color: string, background: string) {
  const [low, high] = [luminance(color), luminance(background)].sort((left, right) => left - right);
  return (high + 0.05) / (low + 0.05) >= MIN_CONTRAST;
}

const fillOf = (properties: Element | null | undefined) => {
  const fill = attr(child(properties, 'shd'), 'fill');
  return isHex(fill) ? `#${fill.toLowerCase()}` : undefined;
};

const ancestor = (node: Element, names: string[]) => {
  let parent = node.parentNode as Element | null;
  while (parent && !names.includes(parent.localName)) parent = parent.parentNode as Element | null;
  return parent;
};

function restoreLook(html: string, looks: string[], aligns: string[], fills: string[]) {
  const styled = html.replace(new RegExp(`<span class="${LOOK}-(\\d+)">`, 'g'), (_, index: string) => `<span style="${escapeHtml(looks[Number(index)])}">`);
  const filled = styled.replace(new RegExp(`(<t[dh]\\b[^>]*)(>(?:<(?:p|h[1-6]|ul|ol|li|blockquote|pre)(?: [^>]*)?>|<a id="[^"]*"></a>)*?)<a id="${LOOK}-c(\\d+)"></a>`, 'g'), (_, cell: string, lead: string, index: string) => `${cell} style="background-color: ${fills[Number(index)]}"${lead}`);
  let aligned = '';
  let from = 0;
  for (const match of filled.matchAll(new RegExp(`<(p|h[1-6]|li)>((?:<a id="[^"]*"></a>)*?)<a id="${LOOK}-p(\\d+)"></a>`, 'g'))) {
    const [whole, tag, anchors, index] = match;
    const style = ` style="text-align: ${aligns[Number(index)]}"`;
    const after = match.index + whole.length;
    aligned += filled.slice(from, match.index);
    from = after;
    if (tag !== 'li') {
      aligned += `<${tag}${style}>${anchors}`;
      continue;
    }
    const end = /<\/li>|<(?:ul|ol|table|p)\b/g;
    end.lastIndex = after;
    from = end.exec(filled)?.index ?? filled.length;
    aligned += `<li><p${style}>${anchors}${filled.slice(after, from)}</p>`;
  }
  aligned += filled.slice(from);
  return aligned
    .replace(new RegExp(`<a id="${LOOK}-[cp]\\d+"></a>`, 'g'), '')
    .replace(/((?:<a id="[^"]*"><\/a>)+)((?:<(?:strong|em|u|s|span)(?: style="[^"]*")?>)+)/g, '$2$1');
}

export async function markDocxLook(buffer: ArrayBuffer): Promise<{ buffer: ArrayBuffer; styleMap: string[]; restore: (html: string) => string }> {
  const zip = await openOfficeZip(buffer);
  const documentPath = await mainPart(zip);
  const exposed = await exposeDocxText(zip, documentPath);
  const documentXml = await readText(zip, documentPath);
  const unchanged = { buffer: exposed ? await zip.generateAsync({ type: 'arraybuffer' }) : buffer, styleMap: [], restore: (html: string) => html };
  if (!documentXml) return unchanged;
  const doc = parseXml(documentXml);
  const word = doc.documentElement.namespaceURI;
  const prefix = doc.documentElement.prefix ? `${doc.documentElement.prefix}:` : '';
  const relsXml = await readText(zip, documentPath.replace(/([^/]+)$/, '_rels/$1.rels'));
  const target = relsXml && Array.from(parseXml(relsXml).getElementsByTagName('Relationship')).find((rel) => /\/styles$/.test(rel.getAttribute('Type') ?? ''))?.getAttribute('Target');
  const folder = documentPath.slice(0, documentPath.lastIndexOf('/') + 1);
  const stylesXml = (target ? await readText(zip, target.startsWith('/') ? target.slice(1) : folder + target) : null) ?? (await readText(zip, 'word/styles.xml'));
  const sheet: StyleSheet = { styles: new Map(), defaultStyle: null };
  let base: Element | null = null;
  let basePPr: Element | null = null;
  if (stylesXml) {
    const styles = parseXml(stylesXml);
    readStyles(styles, sheet);
    base = child(NS_LOCAL(styles, 'rPrDefault')[0], 'rPr');
    basePPr = child(NS_LOCAL(styles, 'pPrDefault')[0], 'pPr');
  }
  const make = (name: string, attribute: string, value: string) => {
    const element = doc.createElementNS(word, prefix + name);
    element.setAttributeNS(word, prefix + attribute, value);
    return element;
  };
  const looks: string[] = [];
  const aligns: string[] = [];
  const fills: string[] = [];
  const known = new Map<string, number>();
  const mark = (paragraph: Element, name: string) => paragraph.insertBefore(make('bookmarkStart', 'name', name), child(paragraph, 'pPr')?.nextSibling ?? (child(paragraph, 'pPr') ? null : paragraph.firstChild));
  const paragraphs = NS_LOCAL(doc, 'p').filter((node) => node.namespaceURI === word);
  const runsOf = (paragraph: Element) => NS_LOCAL(paragraph, 'r').filter((run) => run.namespaceURI === word && ancestor(run, ['p']) === paragraph);
  const blocks = markDocxBlocks(paragraphs, word, prefix, (id) => styleChain(sheet, id ?? sheet.defaultStyle), runsOf);
  for (const paragraph of paragraphs) {
    const pPr = child(paragraph, 'pPr');
    const styleId = attr(child(pPr, 'pStyle'), 'val');
    const chain = styleChain(sheet, styleId ?? sheet.defaultStyle);
    const properties = [basePPr, ...chain.map((style) => style.pPr), pPr];
    const cell = ancestor(paragraph, ['tc', 'txbxContent']);
    const cellFill = cell?.localName === 'tc' ? fillOf(child(cell, 'tcPr')) : undefined;
    const shading = properties.map(fillOf).filter(Boolean).at(-1);
    const own = runsOf(paragraph);
    if (own.some((run) => childrenOf(run).some((node) => INLINE_CONTENT.includes(node.localName) || node.localName === 'AlternateContent'))) {
      const align = properties.map((item) => ALIGNMENTS[attr(child(item, 'jc'), 'val') ?? '']).filter(Boolean).at(-1);
      if (align && align !== 'left') mark(paragraph, `${LOOK}-p${aligns.push(align) - 1}`);
    }
    if (cell && cellFill && childrenOf(cell).find((node) => node.localName === 'p' || node.localName === 'tbl') === paragraph) mark(paragraph, `${LOOK}-c${fills.push(cellFill) - 1}`);
    for (const run of own) {
      if (blocks.inlineCode.has(run) || !childrenOf(run).some((node) => node.localName === 't' || node.localName === 'sym' || node.localName === 'noBreakHyphen')) continue;
      const rPr = child(run, 'rPr');
      const character = child(rPr, 'rStyle');
      const characterChain = styleChain(sheet, attr(character, 'val'));
      const style = runStyles([base, ...chain.map((item) => item.rPr), ...characterChain.map((item) => item.rPr), rPr]);
      const parts = new Map(style.css.split('; ').filter(Boolean).map((part) => [part.slice(0, part.indexOf(':')), part.slice(part.indexOf(':') + 2)] as [string, string]));
      const background = style.highlight ?? parts.get('background-color') ?? shading;
      const color = parts.get('color');
      const css = [
        ...(color && readable(color, background ?? cellFill ?? '#ffffff') ? [`color: ${color}`] : []),
        ...['font-size', 'font-family'].flatMap((name) => (parts.has(name) ? [`${name}: ${parts.get(name)}`] : [])),
        ...(background ? [`background-color: ${background}`] : []),
      ].join('; ');
      if (!css) continue;
      const index = known.get(css) ?? looks.push(css) - 1;
      known.set(css, index);
      const holder = rPr ?? run.insertBefore(doc.createElementNS(word, `${prefix}rPr`), run.firstChild);
      if (character) holder.removeChild(character);
      if (characterChain.some((item) => item.name.toLowerCase() === 'strong') && !child(holder, 'b')) holder.appendChild(make('b', 'val', '1'));
      holder.insertBefore(make('rStyle', 'val', `${LOOK}-${index}`), holder.firstChild);
    }
  }
  if (!blocks.apply() && !looks.length && !aligns.length && !fills.length) return unchanged;
  zip.file(documentPath, new XMLSerializer().serializeToString(doc));
  return {
    buffer: await zip.generateAsync({ type: 'arraybuffer' }),
    styleMap: [...BLOCK_STYLE_MAP, ...looks.map((_, index) => `r.${LOOK}-${index} => span.${LOOK}-${index}`)],
    restore: (html) => restoreCodeLines(restoreLook(html, looks, aligns, fills)),
  };
}

async function mainPart(zip: JSZip): Promise<string> {
  const rels = await readText(zip, '_rels/.rels');
  const main = rels && Array.from(parseXml(rels).getElementsByTagName('Relationship')).find((rel) => /\/officeDocument$/.test(rel.getAttribute('Type') ?? ''))?.getAttribute('Target')?.replace(/^\.?\//, '');
  return main && zip.file(main) ? main : 'word/document.xml';
}

export async function importDocxFull(buffer: ArrayBuffer): Promise<{ html: string; page: PageSettings; notice?: string }> {
  const zip = await openOfficeZip(buffer);
  const documentPath = await mainPart(zip);
  const documentXml = await readText(zip, documentPath);
  if (!documentXml) throw new Error('Tệp không phải tài liệu Word hợp lệ.');
  const doc = parseXml(documentXml);
  joinFrameText(doc);
  const ctx: Context = { styles: new Map(), defaultStyle: null, bookmarks: new Set(), numbering: new Map(), rels: new Map(), outside: new Set(), media: new Map(), footnotes: new Map(), endnotes: new Map(), counters: new NumberCounters((numId) => ({ abstractId: `num-${numId}`, levels: new Map(), starts: new Map() })), boxes: [], jumps: '', objectBytes: 0, pictured: false, drawing: { color: { theme: DEFAULT_THEME, clrMap: DEFAULT_CLR_MAP }, media: () => undefined, diagram: () => undefined, contentWidth: 600, marginLeft: 0 } };
  const page = basePage();

  const relsXml = await readText(zip, documentPath.replace(/([^/]+)$/, '_rels/$1.rels'));
  const relTypes = new Map<string, string>();
  if (relsXml) {
    Array.from(parseXml(relsXml).getElementsByTagName('Relationship')).forEach((rel) => {
      const id = rel.getAttribute('Id') ?? '';
      ctx.rels.set(id, rel.getAttribute('Target') ?? '');
      relTypes.set(id, rel.getAttribute('Type') ?? '');
      if (rel.getAttribute('TargetMode') === 'External') ctx.outside.add(rel.getAttribute('Target') ?? '');
    });
  }
  const located = (target: string) => (target.startsWith('/') ? target.slice(1) : `word/${target}`);
  const readPart = async (kind: string, fallback = `word/${kind}.xml`) => {
    const id = [...relTypes].find(([, type]) => type.endsWith(`/${kind}`))?.[0];
    return (id ? await readText(zip, located(ctx.rels.get(id) ?? '')) : null) ?? readText(zip, fallback);
  };

  const stylesXml = await readPart('styles');
  const themeXml = await readPart('theme', 'word/theme/theme1.xml');
  if (stylesXml) {
    const styles = parseXml(stylesXml);
    readStyles(styles, ctx);
    const theme = themeXml ? parseXml(themeXml) : null;
    const fontOf = (fonts: Element | null) => {
      const direct = attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi');
      if (direct) return safeFontName(direct);
      const themed = attr(fonts, 'asciiTheme') ?? attr(fonts, 'hAnsiTheme');
      if (!themed || !theme) return null;
      const scheme = NS_LOCAL(theme, /^major/i.test(themed) ? 'majorFont' : 'minorFont')[0];
      return safeFontName(child(scheme ?? null, 'latin')?.getAttribute('typeface'));
    };
    const defaults = NS_LOCAL(styles, 'rPrDefault')[0];
    const rPr = child(defaults, 'rPr');
    const fonts = child(rPr, 'rFonts');
    const font = fontOf(fonts);
    if (font) page.fontFamily = font;
    const size = attr(child(rPr, 'sz'), 'val');
    if (size) page.fontSize = Number(size) / 2;
    const spacing = child(child(NS_LOCAL(styles, 'pPrDefault')[0], 'pPr'), 'spacing');
    const [before, after, line] = ['before', 'after', 'line'].map((name) => attr(spacing, name));
    const base = {
      ...BASE_STYLES.normal,
      ...(before !== null ? { before: Number(before) / 20 } : {}),
      ...(after !== null ? { after: Number(after) / 20 } : {}),
      ...(line !== null && (attr(spacing, 'lineRule') ?? 'auto') === 'auto' ? { line: Math.round((Number(line) / 240) * 100) / 100 } : {}),
    };
    if ((base.before ?? 0) !== (BASE_STYLES.normal.before ?? 0) || base.after !== BASE_STYLES.normal.after || base.line !== BASE_STYLES.normal.line) page.styles = { normal: base };
    const normal = [...ctx.styles.values()].find((s) => s.name.toLowerCase() === 'normal');
    const normalFont = child(normal?.rPr, 'rFonts');
    const normalName = fontOf(normalFont);
    if (normalName) page.fontFamily = normalName;
    const normalSize = attr(child(normal?.rPr, 'sz'), 'val');
    if (normalSize) page.fontSize = Number(normalSize) / 2;
  }

  const numberingXml = await readPart('numbering');
  if (numberingXml) {
    const numbering = parseXml(numberingXml);
    const readLevel = (lvl: Element): NumberLevel => ({ format: attr(child(lvl, 'numFmt'), 'val') ?? 'decimal', text: attr(child(lvl, 'lvlText'), 'val') ?? '', start: Number(attr(child(lvl, 'start'), 'val') ?? 1), font: attr(child(child(lvl, 'rPr'), 'rFonts'), 'ascii'), legal: on(child(lvl, 'isLgl')) === true, indent: levelIndentOf(lvl), ...(child(lvl, 'lvlRestart') && { restart: Number(attr(child(lvl, 'lvlRestart'), 'val')) }) });
    const abstracts = new Map<string, NumberLevels>();
    const links = new Map<string, { style?: string; target?: string }>();
    const instances = new Map<string, NumberInstance>();
    NS_LOCAL(numbering, 'abstractNum').forEach((el) => {
      const levels: NumberLevels = new Map();
      childrenOf(el).filter((c) => c.localName === 'lvl').forEach((lvl) => levels.set(Number(attr(lvl, 'ilvl')), readLevel(lvl)));
      const id = attr(el, 'abstractNumId') ?? '';
      abstracts.set(id, levels);
      links.set(id, { style: attr(child(el, 'styleLink'), 'val') ?? undefined, target: attr(child(el, 'numStyleLink'), 'val') ?? undefined });
    });
    NS_LOCAL(numbering, 'num').forEach((el) => {
      const abstractId = linkedAbstract(attr(child(el, 'abstractNumId'), 'val') ?? '', links);
      const levels = abstracts.get(abstractId);
      if (!levels) return;
      const numId = attr(el, 'numId') ?? '';
      const overrides = childrenOf(el).filter((c) => c.localName === 'lvlOverride');
      const own = new Map(levels);
      const starts = new Map<number, number>();
      overrides.forEach((override) => {
        const level = Number(attr(override, 'ilvl'));
        const replaced = child(override, 'lvl');
        const start = attr(child(override, 'startOverride'), 'val');
        if (replaced) own.set(level, readLevel(replaced));
        if (start !== null) starts.set(level, Number(start));
      });
      ctx.numbering.set(numId, own);
      instances.set(numId, { abstractId, levels: own, starts });
    });
    ctx.counters = new NumberCounters((numId) => instances.get(numId) ?? { abstractId: `num-${numId}`, levels: new Map(), starts: new Map() });
  }

  for (const target of ctx.rels.values()) {
    if (!/^media\//.test(target) && !/\/media\//.test(target)) continue;
    const path = located(target);
    const file = zip.file(path);
    if (!file) continue;
    if (/\.(emf|wmf)$/i.test(path)) continue;
    const base64 = await file.async('base64');
    const ext = path.split('.').pop()?.toLowerCase() ?? 'png';
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : 'image/png';
    ctx.media.set(target, `data:${mime};base64,${base64}`);
  }

  const diagrams = new Map<string, Element>();
  for (const [id, target] of ctx.rels) {
    if (!/\/diagramDrawing$/.test(relTypes.get(id) ?? '')) continue;
    const xml = await readText(zip, located(target));
    if (xml) diagrams.set(/(\d*)\.xml$/.exec(target)?.[1] ?? '', parseXml(xml).documentElement);
  }
  const firstSection = NS_LOCAL(doc, 'sectPr')[0];
  const twips = (name: string, key: string, fallback: number) => Number(attr(child(firstSection, name), key) ?? fallback) / TWIP_PER_PX || 0;
  const marginLeft = twips('pgMar', 'left', 1440);
  const found = await readObjectSource(zip);
  const color = { theme: parseTheme(themeXml ? parseDrawingXml(themeXml) : undefined), clrMap: DEFAULT_CLR_MAP };
  const objects = found && { ...found, colors: color.theme.colors };
  ctx.drawing = {
    color,
    media: (id) => {
      const target = ctx.rels.get(id) ?? '';
      return ctx.media.get(target) ?? (ctx.outside.has(target) ? linkedPictureSrc(target, '', 0, 0) : undefined);
    },
    diagram: (data) => {
      const ids = child(data, 'relIds');
      const target = ctx.rels.get(ids?.getAttributeNS(REL_NS, 'dm') ?? ids?.getAttribute('r:dm') ?? '');
      return diagrams.get(/(\d*)\.xml$/.exec(target ?? '')?.[1] ?? '');
    },
    object: (data) => objects && shapeObjectOf(data, objects),
    contentWidth: Math.max(48, twips('pgSz', 'w', 11906) - marginLeft - twips('pgMar', 'right', 1440)),
    marginLeft,
  };
  const loose = objects && withoutLinkedFiles(objects);
  ctx.picture = loose && { ...ctx.drawing, object: (data) => shapeObjectOf(data, loose) };

  for (const [part, notes, tag] of [['footnotes', ctx.footnotes, 'footnote'], ['endnotes', ctx.endnotes, 'endnote']] as const) {
    const xml = await readPart(part);
    if (!xml) continue;
    NS_LOCAL(parseXml(xml), tag).forEach((el) => {
      const id = attr(el, 'id') ?? '';
      const type = attr(el, 'type');
      if (id === '-1' || (type && type !== 'normal')) return;
      notes.set(id, NS_LOCAL(el, 'p').map(noteText).filter(Boolean).join(' '));
    });
  }

  const body = NS_LOCAL(doc, 'body')[0];
  if (!body) throw new Error('Tệp không phải tài liệu Word hợp lệ.');
  const sections = NS_LOCAL(doc, 'sectPr').filter((el) => (el.parentNode as Element | null)?.localName !== 'sectPrChange');
  const sect = sections[0] ?? null;
  const sectionRefs = new Map<string, Element>();
  for (const section of sections) {
    for (const ref of childrenOf(section)) {
      if (ref.localName !== 'headerReference' && ref.localName !== 'footerReference') continue;
      const key = `${ref.localName}:${attr(ref, 'type') ?? 'default'}`;
      if (!sectionRefs.has(key)) sectionRefs.set(key, ref);
    }
  }
  if (sect) {
    const size = child(sect, 'pgSz');
    if (size) {
      const width = Number(attr(size, 'w')) / TWIP_PER_PX;
      const height = Number(attr(size, 'h')) / TWIP_PER_PX;
      page.size = closestSize(width, height);
      page.orientation = attr(size, 'orient') === 'landscape' || width > height ? 'landscape' : 'portrait';
    }
    const margin = child(sect, 'pgMar');
    if (margin) {
      const px = (name: string, fallback: number) => {
        const value = attr(margin, name);
        return value === null ? fallback : Math.round(Math.abs(Number(value)) / TWIP_PER_PX);
      };
      page.margins = { top: px('top', 96), right: px('right', 96), bottom: px('bottom', 96), left: px('left', 96) };
    }
    page.pageNumbers = false;
    page.differentFirstPage = on(child(sect, 'titlePg')) === true;
    const settingsXml = await readPart('settings');
    page.differentOddEven = settingsXml ? on(NS_LOCAL(parseXml(settingsXml), 'evenAndOddHeaders')[0] ?? null) === true : false;
    const numbering = child(sect, 'pgNumType');
    const numberStart = Number(attr(numbering, 'start'));
    if (attr(numbering, 'start') !== null && Number.isInteger(numberStart) && numberStart >= 0 && numberStart !== 1 && numberStart < 100_000) page.pageNumberStart = numberStart;
    const romanNumbers = /Roman$/i.test(attr(numbering, 'fmt') ?? '');
    let numberZone: 'header' | 'footer' | null = null;
    for (const ref of sectionRefs.values()) {
      const id = ref.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? ref.getAttribute('r:id') ?? '';
      const target = ctx.rels.get(id);
      if (!target) continue;
      if (ref.localName === 'headerReference' && !page.watermark && !page.watermarkOptions) {
        const mark = await readDocxWatermark(zip, located(target));
        if (mark) {
          page.watermark = mark.watermark;
          page.watermarkOptions = mark.watermarkOptions;
        }
      }
      const kind = attr(ref, 'type') ?? 'default';
      if (kind !== 'default' && kind !== 'first' && kind !== 'even') continue;
      const zone = ref.localName === 'headerReference' ? 'header' : 'footer';
      const region = regionText(await readText(zip, located(target)), ctx, kind === 'first');
      if (kind === 'first') {
        if (region.text) page[zone === 'header' ? 'headerFirst' : 'footerFirst'] = region.text;
      } else if (kind === 'even') {
        if (region.text) page[zone === 'header' ? 'headerEven' : 'footerEven'] = region.text;
      } else {
        page[zone] = region.text;
        if (region.number && (numberZone === null || zone === 'footer')) {
          numberZone = zone;
          page.pageNumbers = true;
          page.pageNumberPosition = `${zone === 'header' ? 'top' : 'bottom'}-${region.number.align}`;
          page.pageNumberFormat = romanNumbers ? 'roman' : region.number.format;
        }
      }
    }
  }
  const wanted = new Set([...NS_LOCAL(doc, 'hyperlink').map((el) => attr(el, 'anchor')), ...NS_LOCAL(doc, 'instrText').map((el) => /\\l\s+"([^"]+)"/.exec(el.textContent ?? '')?.[1])]);
  for (const el of NS_LOCAL(doc, 'bookmarkStart')) {
    const name = attr(el, 'name') ?? '';
    if (name && (!name.startsWith('_') || (wanted.has(name) && !/^_(?:Toc|Ref|GoBack)/.test(name)))) ctx.bookmarks.add(name);
  }
  const html = bodyHtml(childrenOf(body).filter((c) => c.localName !== 'sectPr'), ctx);
  return { html: html || '<p></p>', page, ...(ctx.pictured ? { notice: 'Đã nạp tệp Word. Một số biểu đồ hoặc sơ đồ chỉ hiện dưới dạng ảnh, chưa sửa được ở đây.' } : {}) };
}

export { markdownToHtml } from './markdownImport';

export const textToHtml = (source: string) => source.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`).join('') || '<p></p>';

const HTML_TOKEN = /<!--[\s\S]*?-->|<\/?([a-z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</gi;
const HTML_BLOCK = /^(?:address|article|aside|blockquote|br|caption|center|col|colgroup|dd|details|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/i;

function collapsedHtml(source: string): string {
  let out = '';
  let preformatted = 0;
  let edge: boolean = true;
  for (const [token, name] of source.matchAll(HTML_TOKEN)) {
    if (token.startsWith('<!--')) continue;
    if (name) {
      const kept = preformatted > 0;
      if (/^(?:pre|textarea)$/i.test(name)) preformatted = Math.max(0, preformatted + (token.startsWith('</') ? -1 : 1));
      if (HTML_BLOCK.test(name)) {
        out = kept ? out : out.replace(/ $/, '');
        edge = true;
      } else if (/^(?:img|input)$/i.test(name)) edge = false;
      out += token;
      continue;
    }
    if (preformatted) {
      out += token;
      continue;
    }
    const text = token.replace(/[ \t\r\n\f]+/g, ' ');
    const shown: string = edge ? text.replace(/^ /, '') : text;
    if (shown) edge = shown.endsWith(' ');
    out += shown;
  }
  return out.replace(/ $/, '');
}

export const extractHtmlBody = (source: string) => collapsedHtml(source.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ''));
