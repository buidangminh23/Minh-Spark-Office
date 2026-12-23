import JSZip from 'jszip';
import { readShape, writeObjects, writeShape, type ShapeAttach, type ShapeSpot, type WordShape } from './docShapeBlocks';
import { shapeScene, wordShapeOf } from './docShapes';
import { objectBytes, readObjectSource, shapeObjectOf, withoutLinkedFiles } from './docxObjects';
import { drawingShapes, joinFrameText, picturePlacement, vmlShapes, type DrawingContext } from './docxDrawing';
import { DEFAULT_CLR_MAP, DEFAULT_THEME, parseTheme } from './drawingStyle';
import { decodeXmlEntities, parseXml as parseDrawingXml } from './miniXml';
import { missingImageSrc } from '../editors/doc/safeUrl';
import { openOfficeZip } from './openOfficeZip';
import { ommlToLatex } from './ommlLatex';
import { basePage, PAGE_SIZES, type PageSettings } from './storage';
import { readDocxWatermark } from './watermarkDocx';
import { symbolText } from './wordSymbols';
import { writeStamp } from '../editors/doc/breakStamp';

const TWIP_PER_PX = 15;
const EMU_PER_PX = 9525;

type StyleInfo = { name: string; basedOn: string | null; pPr: Element | null; rPr: Element | null };
type Numbering = Map<string, Map<number, { format: string; text: string; start: number }>>;
type Box = string | { shape: WordShape; texts: string[] };
type Context = { styles: Map<string, StyleInfo>; numbering: Numbering; rels: Map<string, string>; media: Map<string, string>; footnotes: Map<string, string>; endnotes: Map<string, string>; counters: Map<string, Map<number, number>>; counterKeys: Map<string, string>; boxes: Box[]; objectBytes: number; pictured: boolean; drawing: DrawingContext; picture?: DrawingContext };
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PAGE_BREAK = '\u0000';
const SHAPE_SPOT = '\u0001';
const SPOT_CONTEXT = 40;
const MAX_OBJECT_BYTES = 12_000_000;
const INLINE_CONTAINERS = new Set(['moveTo', 'smartTag', 'sdt', 'sdtContent', 'fldSimple', 'customXml', 'bdo', 'dir']);
const VISIBLE_CONTENT = /<img\b|data-latex=|data-footnote=/;
const hasVisibleContent = (html: string) => VISIBLE_CONTENT.test(html) || html.replace(/<[^>]+>/g, '').trim() !== '';

const NS_LOCAL = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const childrenOf = (el: Element) => Array.from(el.children);
const child = (el: Element | null | undefined, name: string) => (el ? childrenOf(el).find((c) => c.localName === name) ?? null : null);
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

function styleChain(ctx: Context, id: string | null) {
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

function runStyles(rPrList: (Element | null)[]) {
  const css: string[] = [];
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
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
    const u = child(rPr, 'u');
    if (u) {
      const value = attr(u, 'val');
      underline = value !== 'none';
      if (value && value !== 'single' && value !== 'none') {
        const map: Record<string, string> = { double: 'double', dotted: 'dotted', dash: 'dashed', dashed: 'dashed', wave: 'wavy', wavy: 'wavy' };
        if (map[value]) { props.underlineStyle = map[value]; underline = false; }
      }
    }
    const color = attr(child(rPr, 'color'), 'val');
    if (isHex(color)) props.color = `#${color.toLowerCase()}`;
    const size = attr(child(rPr, 'sz'), 'val');
    if (size) props.size = `${Number(size) / 2}pt`;
    const fonts = child(rPr, 'rFonts');
    const font = safeFontName(attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi') ?? attr(fonts, 'cs'));
    if (font) props.font = font;
    const highlight = attr(child(rPr, 'highlight'), 'val');
    if (highlight && HIGHLIGHT[highlight]) props.highlight = HIGHLIGHT[highlight];
    const shd = attr(child(rPr, 'shd'), 'fill');
    if (isHex(shd)) props.background = `#${shd.toLowerCase()}`;
    const vertAlign = attr(child(rPr, 'vertAlign'), 'val');
    if (vertAlign) vert = vertAlign;
    const spacing = attr(child(rPr, 'spacing'), 'val');
    if (spacing) props.spacing = `${Number(spacing) / TWIP_PER_PX}px`;
    if (on(child(rPr, 'caps'))) props.caps = 'uppercase';
    if (on(child(rPr, 'smallCaps'))) props.smallCaps = 'small-caps';
  }
  if (props.color) css.push(`color: ${props.color}`);
  if (props.size) css.push(`font-size: ${props.size}`);
  if (props.font) css.push(`font-family: "${props.font}"`);
  if (props.background) css.push(`background-color: ${props.background}`);
  if (props.spacing) css.push(`letter-spacing: ${props.spacing}`);
  if (props.caps) css.push(`text-transform: ${props.caps}`);
  if (props.smallCaps) css.push(`font-variant: ${props.smallCaps}`);
  return { css: css.join('; '), bold, italic, underline, strike, vert, highlight: props.highlight, underlineStyle: props.underlineStyle };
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
  const embed = blip ? (blip.getAttributeNS(REL_NS, 'embed') ?? blip.getAttribute('r:embed')) : vml ? (vml.getAttributeNS(REL_NS, 'id') ?? vml.getAttribute('r:id')) : null;
  const target = embed ? ctx.rels.get(embed) : null;
  if (!target) return '';
  const extent = NS_LOCAL(drawing, 'extent')[0];
  const vmlWidth = /width:\s*([\d.]+)pt/.exec(NS_LOCAL(drawing, 'shape')[0]?.getAttribute('style') ?? '')?.[1];
  const width = extent ? Math.round(Number(extent.getAttribute('cx')) / EMU_PER_PX) : vmlWidth ? Math.round(Number(vmlWidth) / 0.75) : 0;
  const doc = NS_LOCAL(drawing, 'docPr')[0];
  const alt = doc?.getAttribute('descr') ?? doc?.getAttribute('title') ?? '';
  const height = extent ? Math.round(Number(extent.getAttribute('cy')) / EMU_PER_PX) : 0;
  const src = ctx.media.get(target) ?? missingImageSrc(target, alt, width, height);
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
  const style = runStyles([...paragraphRuns, ...charChain, rPr]);
  const segments = [''];
  const append = (html: string) => { segments[segments.length - 1] += html; };
  const visit = (node: Element) => {
    switch (node.localName) {
      case 't':
      case 'delText': append(escapeHtml(node.textContent ?? '')); break;
      case 'tab': append('    '); break;
      case 'noBreakHyphen': append('-'); break;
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

function inlineHtml(nodes: Element[], baseRuns: (Element | null)[], ctx: Context): string {
  let html = '';
  for (const node of nodes) {
    if (node.localName === 'r') {
      html += runHtml(node, baseRuns, ctx);
    } else if (node.localName === 'hyperlink') {
      const id = node.getAttributeNS(REL_NS, 'id') ?? node.getAttribute('r:id');
      const href = id ? ctx.rels.get(id) : null;
      const anchor = attr(node, 'anchor');
      const inner = inlineHtml(childrenOf(node), baseRuns, ctx).replaceAll(PAGE_BREAK, '');
      html += href || anchor ? `<a href="${escapeHtml(href ?? `#${anchor}`)}">${inner}</a>` : inner;
    } else if (node.localName === 'oMath') {
      html += equationHtml(node, false);
    } else if (node.localName === 'oMathPara') {
      childrenOf(node).filter((math) => math.localName === 'oMath').forEach((math) => { html += equationHtml(math, true); });
    } else if (node.localName === 'ins' || node.localName === 'del') {
      const { author, date } = revisionStamp(node);
      const open = `<${node.localName} data-author="${escapeHtml(author)}" data-date="${date}">`;
      html += inlineHtml(childrenOf(node), baseRuns, ctx).split(PAGE_BREAK).map((segment) => (segment.replaceAll(SHAPE_SPOT, '') ? `${open}${segment}</${node.localName}>` : segment)).join(PAGE_BREAK);
    } else if (INLINE_CONTAINERS.has(node.localName)) {
      html += inlineHtml(childrenOf(node), baseRuns, ctx);
    }
  }
  return html;
}

function paragraphAttrs(pPrList: (Element | null)[]) {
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
  let border: { sides: string[]; style: string; color: string; width: number } | null = null;
  for (const pPr of pPrList) {
    if (!pPr) continue;
    const jc = attr(child(pPr, 'jc'), 'val');
    if (jc) align = ({ both: 'justify', distribute: 'justify', start: 'left', end: 'right', left: 'left', center: 'center', right: 'right', justify: 'justify' } as Record<string, string>)[jc] ?? align;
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
    if (ind) {
      const l = attr(ind, 'left') ?? attr(ind, 'start');
      const r = attr(ind, 'right') ?? attr(ind, 'end');
      const f = attr(ind, 'firstLine');
      const h = attr(ind, 'hanging');
      if (l !== null) left = Number(l) / TWIP_PER_PX;
      if (r !== null) right = Number(r) / TWIP_PER_PX;
      if (f !== null) first = Number(f) / TWIP_PER_PX;
      if (h !== null) first = -Number(h) / TWIP_PER_PX;
    }
    if (on(child(pPr, 'keepNext'))) keepNext = true;
    if (on(child(pPr, 'pageBreakBefore'))) breakBefore = true;
    const fill = attr(child(pPr, 'shd'), 'fill');
    if (isHex(fill)) shading = `#${fill.toLowerCase()}`;
    const pBdr = child(pPr, 'pBdr');
    if (pBdr) {
      const sides = childrenOf(pBdr).filter((c) => attr(c, 'val') !== 'none' && attr(c, 'val') !== 'nil');
      if (sides.length) {
        const sample = sides[0];
        const color = attr(sample, 'color');
        border = {
          sides: sides.map((s) => s.localName),
          style: attr(sample, 'val') === 'double' ? 'double' : attr(sample, 'val') === 'dashed' ? 'dashed' : attr(sample, 'val') === 'dotted' ? 'dotted' : 'solid',
          color: isHex(color) ? `#${color.toLowerCase()}` : '#334155',
          width: Math.max(1, Math.round(Number(attr(sample, 'sz') ?? 8) / 6)),
        };
      }
    }
  }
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
  if (border) {
    const b = border as { sides: string[]; style: string; color: string; width: number };
    const sides = b.sides.length === 4 ? 'box' : b.sides.join(',');
    data.push(`data-border-sides="${sides}" data-border-style="${b.style}" data-border-color="${b.color}" data-border-width="${b.width}"`);
  }
  return { attrs: `${data.length ? ` ${data.join(' ')}` : ''}${css.length ? ` style="${css.join('; ')}"` : ''}` };
}

type Block = { kind: 'html'; html: string } | { kind: 'item'; numId: string; level: number; number: number; html: string };

function listNumber(ctx: Context, numId: string, level: number) {
  const key = ctx.counterKeys.get(numId) ?? numId;
  const levels = ctx.counters.get(key) ?? new Map<number, number>();
  ctx.counters.set(key, levels);
  const value = (levels.get(level) ?? (ctx.numbering.get(numId)?.get(level)?.start ?? 1) - 1) + 1;
  levels.set(level, value);
  for (const deeper of [...levels.keys()]) if (deeper > level) levels.delete(deeper);
  return value;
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
  const chain = styleChain(ctx, styleId);
  const name = chain[chain.length - 1]?.name.toLowerCase() ?? '';
  const outerBoxes = ctx.boxes;
  ctx.boxes = [];
  const written = inlineHtml(childrenOf(paragraph), chain.map((s) => s.rPr), ctx);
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
  const plain = paragraphAttrs([...chain.map((s) => s.pPr), pPr]).attrs;
  const attrs = parts.length === 1 ? `${markAttrs}${plain}` : plain;
  const headingMatch = /^heading (\d)/.exec(name);
  const outline = attr(child(pPr, 'outlineLvl'), 'val');
  const heading = headingMatch ? Number(headingMatch[1]) : outline !== null && Number(outline) < 6 ? Number(outline) + 1 : 0;
  const numPr = child(pPr, 'numPr') ?? chain.map((s) => child(s.pPr, 'numPr')).reverse().find(Boolean) ?? null;
  const numId = attr(child(numPr, 'numId'), 'val');
  const pageBreak: Block = { kind: 'html', html: '<div data-page-break="true"></div>' };
  if (parts.length > 1 && !parts.some(hasVisibleContent)) return [...parts.slice(1).map(() => pageBreak), ...before, ...inline.map((box): Block => ({ kind: 'html', html: shapeHtml(box, 'own') })), ...boxes];
  const lead = (html: string): Block => {
    if (numId && numId !== '0' && !heading) {
      const level = Number(attr(child(numPr, 'ilvl'), 'val') ?? 0);
      return { kind: 'item', numId, level, number: listNumber(ctx, numId, level), html: `<p${attrs}>${html}</p>` };
    }
    if (heading) return { kind: 'html', html: `<h${Math.min(heading, 6)}${attrs}>${html}</h${Math.min(heading, 6)}>` };
    if (name === 'title') return { kind: 'html', html: `<p data-style="title"${attrs}>${html}</p>` };
    if (name === 'subtitle') return { kind: 'html', html: `<p data-style="subtitle"${attrs}>${html}</p>` };
    if (name === 'quote' || name === 'intense quote') return { kind: 'html', html: `<blockquote><p${attrs}>${html}</p></blockquote>` };
    return { kind: 'html', html: `<p${attrs}>${html}</p>` };
  };
  const listed = Boolean(numId && numId !== '0' && !heading);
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

function renderList(items: { numId: string; level: number; number: number; html: string }[], ctx: Context) {
  const tagFor = (numId: string, level: number, number?: number) => {
    const def = ctx.numbering.get(numId)?.get(level);
    if (!def || def.format === 'bullet') return { tag: 'ul', attrs: def?.text && !/[o·•]/.test(def.text) ? ` data-list-style="${escapeHtml(def.text)}"` : '' };
    const style = ({ lowerLetter: 'lower-alpha', upperLetter: 'upper-alpha', lowerRoman: 'lower-roman', upperRoman: 'upper-roman', decimalZero: 'decimal-leading-zero' } as Record<string, string>)[def.format];
    const first = number ?? def.start;
    return { tag: 'ol', attrs: `${style ? ` data-list-style="${style}"` : ''}${first !== 1 ? ` start="${first}"` : ''}` };
  };
  let html = '';
  const open: string[] = [];
  const numbers: string[] = [];
  let current = -1;
  for (const item of items) {
    if (item.level > current) {
      for (let l = current + 1; l <= item.level; l++) {
        const { tag, attrs } = tagFor(item.numId, l, l === item.level ? item.number : undefined);
        html += `<${tag}${attrs}><li>`;
        open.push(tag);
        numbers.push(item.numId);
      }
    } else {
      for (let l = current; l > item.level; l--) {
        html += `</li></${open.pop()}>`;
        numbers.pop();
      }
      if (numbers[numbers.length - 1] === item.numId) html += '</li><li>';
      else {
        const { tag, attrs } = tagFor(item.numId, item.level, item.number);
        html += `</li></${open.pop()}><${tag}${attrs}><li>`;
        open.push(tag);
        numbers[numbers.length - 1] = item.numId;
      }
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

function columnPlaces(grid: number[], rows: Element[]): (column: number) => number {
  const places = [0];
  grid.forEach((width, index) => places.push(places[index] + (width > 0 ? 1 : 0)));
  const place = (column: number) => places[Math.min(column, grid.length)] + Math.max(0, column - grid.length);
  const usable = grid.some(Boolean) && rows.every((row) => {
    let column = 0;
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
  const matrix: { html: string; colspan: number; rowspan: number; header: boolean; style: string; widths: number[] }[][] = [];
  rows.forEach((row, rowIndex) => {
    const cells: (typeof matrix)[number] = [];
    const header = on(child(child(row, 'trPr'), 'tblHeader')) === true;
    let gridColumn = 0;
    for (const cell of unwrapped(row, 'tc')) {
      const tcPr = child(cell, 'tcPr');
      const column = place(gridColumn);
      gridColumn += spanOf(cell);
      const span = place(gridColumn) - column;
      const merge = child(tcPr, 'vMerge');
      const mergeValue = merge ? attr(merge, 'val') ?? 'continue' : null;
      if (mergeValue === 'continue') {
        const origin = vMerge.get(column);
        if (origin) matrix[origin.row][origin.cell].rowspan += 1;
        continue;
      }
      const fill = attr(child(tcPr, 'shd'), 'fill');
      const vAlign = attr(child(tcPr, 'vAlign'), 'val');
      const css = [isHex(fill) ? `background-color: #${fill.toLowerCase()}` : '', vAlign === 'center' || vAlign === 'top' || vAlign === 'bottom' ? `vertical-align: ${vAlign === 'center' ? 'middle' : vAlign}` : ''].filter(Boolean).join('; ');
      if (mergeValue === 'restart') vMerge.set(column, { row: rowIndex, cell: cells.length });
      else vMerge.delete(column);
      cells.push({ html: bodyHtml(childrenOf(cell).filter((c) => c.localName !== 'tcPr'), ctx) || '<p></p>', colspan: span, rowspan: 1, header, style: css, widths: grid.slice(column, column + span) });
    }
    matrix.push(cells);
  });
  const body = matrix.map((cells) => `<tr>${cells.map((cell) => {
    const tag = cell.header ? 'th' : 'td';
    const widths = cell.widths.length && cell.widths.every(Boolean) ? ` data-colwidth="${cell.widths.join(',')}"` : '';
    return `<${tag}${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''}${widths}${cell.style ? ` style="${cell.style}"` : ''}>${cell.html}</${tag}>`;
  }).join('')}</tr>`).join('');
  return `<table>${body}</table>`;
}

function bodyHtml(nodes: Element[], ctx: Context): string {
  const blocks: Block[] = [];
  const pushBlocks = (node: Element) => {
    if (node.localName === 'p') blocks.push(...paragraphBlock(node, ctx));
    else if (node.localName === 'tbl') blocks.push({ kind: 'html', html: tableHtml(node, ctx) });
    else if (BLOCK_CONTAINERS.has(node.localName)) childrenOf(node).forEach(pushBlocks);
  };
  nodes.forEach(pushBlocks);
  let html = '';
  let items: { numId: string; level: number; number: number; html: string }[] = [];
  const flush = () => {
    if (items.length) html += renderList(items, ctx);
    items = [];
  };
  for (const block of blocks) {
    if (block.kind === 'item') {
      if (items.length && items[0].numId !== block.numId && block.level === 0) flush();
      items.push(block);
    } else {
      flush();
      html += block.html;
    }
  }
  flush();
  return html;
}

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
      if (withFieldTokens && closed) line += fieldTokenOf(closed.instr);
    }
    if (withFieldTokens && run.fieldToken) line += run.fieldToken;
    if (run.instr !== undefined) {
      const top = stack[stack.length - 1];
      if (top && !top.result) top.instr += run.instr;
    }
    const inInstruction = stack.length > 0 && !stack[stack.length - 1].result;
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

const runToken = (run: Element, seenFields: Set<Element>): RegionRunToken => {
  const token: RegionRunToken = {};
  const fldChar = child(run, 'fldChar');
  const type = attr(fldChar, 'fldCharType');
  if (type === 'begin' || type === 'separate' || type === 'end') token.fldChar = type;
  const instr = child(run, 'instrText');
  if (instr) token.instr = instr.textContent ?? '';
  const text = child(run, 't');
  if (text) token.text = text.textContent ?? '';
  if (child(run, 'tab')) token.tab = true;
  const simple = pageSimpleField(run);
  if (simple) {
    token.inPageField = true;
    if (!seenFields.has(simple)) {
      seenFields.add(simple);
      const fieldToken = fieldTokenOf(attr(simple, 'instr') ?? '');
      if (fieldToken) token.fieldToken = fieldToken;
    }
  }
  return token;
};

type RegionNumber = { align: 'left' | 'center' | 'right'; total: boolean };

const paragraphAlignment = (paragraph: Element): RegionNumber['align'] => {
  const pPr = child(paragraph, 'pPr');
  const value = attr(child(pPr, 'framePr'), 'xAlign') ?? attr(child(pPr, 'jc'), 'val');
  if (value === 'center') return 'center';
  return value === 'right' || value === 'end' || value === 'outside' ? 'right' : 'left';
};

function regionText(xml: string | null) {
  if (!xml) return { text: '', number: null as RegionNumber | null };
  const doc = parseXml(xml);
  const lines: string[] = [];
  let number: RegionNumber | null = null;
  const seenFields = new Set<Element>();
  for (const paragraph of NS_LOCAL(doc, 'p')) {
    const runs = NS_LOCAL(paragraph, 'r').map((run) => runToken(run, seenFields));
    const tokenised = regionLineFromRuns(runs, true).trim();
    if (!tokenised) continue;
    if (tokenised.includes('{page}') && !tokenised.replace(/\{pages?\}/g, '').replace(/[\s/\-\u2013\u2014.]/g, '')) {
      number = { align: paragraphAlignment(paragraph), total: tokenised.includes('{pages}') };
      continue;
    }
    lines.push(tokenised);
  }
  return { text: lines.join(' '), number };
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

export async function importDocxFull(buffer: ArrayBuffer): Promise<{ html: string; page: PageSettings; notice?: string }> {
  const zip = await openOfficeZip(buffer);
  const documentXml = await readText(zip, 'word/document.xml');
  if (!documentXml) throw new Error('Tệp không phải tài liệu Word hợp lệ.');
  const doc = parseXml(documentXml);
  joinFrameText(doc);
  const ctx: Context = { styles: new Map(), numbering: new Map(), rels: new Map(), media: new Map(), footnotes: new Map(), endnotes: new Map(), counters: new Map(), counterKeys: new Map(), boxes: [], objectBytes: 0, pictured: false, drawing: { color: { theme: DEFAULT_THEME, clrMap: DEFAULT_CLR_MAP }, media: () => undefined, diagram: () => undefined, contentWidth: 600, marginLeft: 0 } };
  const page = basePage();

  const stylesXml = await readText(zip, 'word/styles.xml');
  const themeXml = await readText(zip, 'word/theme/theme1.xml');
  if (stylesXml) {
    const styles = parseXml(stylesXml);
    NS_LOCAL(styles, 'style').forEach((el) => {
      const id = attr(el, 'styleId');
      if (id) ctx.styles.set(id, { name: attr(child(el, 'name'), 'val') ?? id, basedOn: attr(child(el, 'basedOn'), 'val'), pPr: child(el, 'pPr'), rPr: child(el, 'rPr') });
    });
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
    const normal = [...ctx.styles.values()].find((s) => s.name.toLowerCase() === 'normal');
    const normalFont = child(normal?.rPr, 'rFonts');
    const normalName = fontOf(normalFont);
    if (normalName) page.fontFamily = normalName;
    const normalSize = attr(child(normal?.rPr, 'sz'), 'val');
    if (normalSize) page.fontSize = Number(normalSize) / 2;
  }

  const numberingXml = await readText(zip, 'word/numbering.xml');
  if (numberingXml) {
    const numbering = parseXml(numberingXml);
    const readLevel = (lvl: Element) => ({ format: attr(child(lvl, 'numFmt'), 'val') ?? 'decimal', text: attr(child(lvl, 'lvlText'), 'val') ?? '', start: Number(attr(child(lvl, 'start'), 'val') ?? 1) });
    const abstracts = new Map<string, Map<number, { format: string; text: string; start: number }>>();
    NS_LOCAL(numbering, 'abstractNum').forEach((el) => {
      const levels = new Map<number, { format: string; text: string; start: number }>();
      childrenOf(el).filter((c) => c.localName === 'lvl').forEach((lvl) => levels.set(Number(attr(lvl, 'ilvl')), readLevel(lvl)));
      abstracts.set(attr(el, 'abstractNumId') ?? '', levels);
    });
    NS_LOCAL(numbering, 'num').forEach((el) => {
      const abstractId = attr(child(el, 'abstractNumId'), 'val') ?? '';
      const levels = abstracts.get(abstractId);
      if (!levels) return;
      const numId = attr(el, 'numId') ?? '';
      const overrides = childrenOf(el).filter((c) => c.localName === 'lvlOverride');
      const own = new Map(levels);
      overrides.forEach((override) => {
        const level = Number(attr(override, 'ilvl'));
        const replaced = child(override, 'lvl');
        const base = replaced ? readLevel(replaced) : levels.get(level);
        const start = attr(child(override, 'startOverride'), 'val');
        if (base) own.set(level, start === null ? base : { ...base, start: Number(start) });
      });
      ctx.numbering.set(numId, own);
      ctx.counterKeys.set(numId, overrides.length ? `num-${numId}` : `abstract-${abstractId}`);
    });
  }

  const relsXml = await readText(zip, 'word/_rels/document.xml.rels');
  const relTypes = new Map<string, string>();
  if (relsXml) {
    Array.from(parseXml(relsXml).getElementsByTagName('Relationship')).forEach((rel) => {
      const id = rel.getAttribute('Id') ?? '';
      ctx.rels.set(id, rel.getAttribute('Target') ?? '');
      relTypes.set(id, rel.getAttribute('Type') ?? '');
    });
  }
  for (const target of ctx.rels.values()) {
    if (!/^media\//.test(target) && !/\/media\//.test(target)) continue;
    const path = target.startsWith('/') ? target.slice(1) : `word/${target}`;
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
    const xml = await readText(zip, target.startsWith('/') ? target.slice(1) : `word/${target}`);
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
    media: (id) => ctx.media.get(ctx.rels.get(id) ?? ''),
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

  for (const [part, notes, tag] of [['word/footnotes.xml', ctx.footnotes, 'footnote'], ['word/endnotes.xml', ctx.endnotes, 'endnote']] as const) {
    const xml = await readText(zip, part);
    if (!xml) continue;
    NS_LOCAL(parseXml(xml), tag).forEach((el) => {
      const id = attr(el, 'id') ?? '';
      const type = attr(el, 'type');
      if (id === '-1' || (type && type !== 'normal')) return;
      notes.set(id, NS_LOCAL(el, 'p').map((p) => NS_LOCAL(p, 't').map((t) => t.textContent ?? '').join('').trim()).filter(Boolean).join(' '));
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
    const settingsXml = await readText(zip, 'word/settings.xml');
    page.differentOddEven = settingsXml ? on(NS_LOCAL(parseXml(settingsXml), 'evenAndOddHeaders')[0] ?? null) === true : false;
    const numbering = child(sect, 'pgNumType');
    const numberStart = Number(attr(numbering, 'start'));
    if (Number.isInteger(numberStart) && numberStart > 1 && numberStart < 100_000) page.pageNumberStart = numberStart;
    const romanNumbers = /Roman$/i.test(attr(numbering, 'fmt') ?? '');
    let numberZone: 'header' | 'footer' | null = null;
    for (const ref of sectionRefs.values()) {
      const id = ref.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? ref.getAttribute('r:id') ?? '';
      const target = ctx.rels.get(id);
      if (!target) continue;
      if (ref.localName === 'headerReference' && !page.watermark && !page.watermarkOptions) {
        const mark = await readDocxWatermark(zip, `word/${target}`);
        if (mark) {
          page.watermark = mark.watermark;
          page.watermarkOptions = mark.watermarkOptions;
        }
      }
      const kind = attr(ref, 'type') ?? 'default';
      if (kind !== 'default' && kind !== 'first' && kind !== 'even') continue;
      const zone = ref.localName === 'headerReference' ? 'header' : 'footer';
      const region = regionText(await readText(zip, `word/${target}`));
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
          page.pageNumberFormat = romanNumbers ? 'roman' : region.number.total ? 'page-of' : 'plain';
        }
      }
    }
  }
  const html = bodyHtml(childrenOf(body).filter((c) => c.localName !== 'sectPr'), ctx);
  return { html: html || '<p></p>', page, ...(ctx.pictured ? { notice: 'Đã nạp tệp Word. Một số biểu đồ hoặc sơ đồ chỉ hiện dưới dạng ảnh, chưa sửa được ở đây.' } : {}) };
}

export { markdownToHtml } from './markdownImport';

export const textToHtml = (source: string) => source.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`).join('') || '<p></p>';

export const extractHtmlBody = (source: string) => source.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
