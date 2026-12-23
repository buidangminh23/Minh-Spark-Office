import { css, readColor, readFill, readLine, type ColorContext, type Fill, type Line } from './drawingStyle';
import { child, localName, type XmlNode } from './miniXml';
import { arrowHead, customGeometry, presetGeometry, readAdjustments } from './shapeGeometry';
import { isFilledPath, parseSimplePath, TONE_OVERLAYS } from './slideShapes';
import type { ShapeGeometryPath } from './slideTypes';

const EMU_PER_PX = 9525;
const PX_PER_PT = 4 / 3;
const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BASE_LAYER = 251658240;
const DRAWN_TEXT_LIMIT = 120;
const MAX_DEPTH = 12;
const CHAR_WIDTH = 0.52;
const TEXT_FRAMES = /^(rect|roundRect|snip\w*Rect|round\w*Rect|flowChartProcess|flowChartAlternateProcess)$/;
const SHAPE_NODES = new Set(['wsp', 'sp', 'cxnSp']);
const GROUP_NODES = new Set(['wgp', 'grpSp', 'wpc', 'spTree']);

type Matrix = [number, number, number, number, number, number];
type Point = [number, number];
type Bounds = [number, number, number, number];
type Inset = { top: number; right: number; bottom: number; left: number };

export interface DrawingContext {
  color: ColorContext;
  media: (relationship: string) => string | undefined;
  diagram: (graphicData: Element) => Element | undefined;
  contentWidth: number;
  marginLeft: number;
}

export interface DrawnText {
  content: Element;
  attributes: string;
}

export interface DrawnShape {
  html: string;
  texts: DrawnText[];
}

interface Canvas {
  single: boolean;
  parts: string[];
  labels: string[];
  texts: DrawnText[];
  bounds: Bounds;
  definitions: number;
}

interface Frame {
  width: number;
  height: number;
}

const escapeXml = (value: string) => value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/'/g, '%27')}`;
const elementsOf = (el: Element | undefined | null) => (el ? Array.from(el.children) : []);
const childElement = (el: Element | undefined | null, name: string) => elementsOf(el).find((node) => node.localName === name);
const allElements = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const wordValue = (el: Element | undefined) => (el ? el.getAttribute('w:val') ?? el.getAttribute('val') : null);
const round = (value: number) => Math.round(value * 100) / 100 || 0;

function toXmlNode(el: Element): XmlNode {
  const attrs: Record<string, string> = {};
  for (const item of Array.from(el.attributes)) attrs[item.namespaceURI === REL_NS ? `r:${item.localName}` : item.name] = item.value;
  return {
    name: el.namespaceURI === DRAWING_NS ? `a:${el.localName}` : el.localName,
    attrs,
    children: elementsOf(el).map(toXmlNode),
    text: '',
  };
}

const multiply = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1],
  outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3],
  outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
  outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

const project = (matrix: Matrix, x: number, y: number): Point => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];

function boxMatrix(xfrm: XmlNode | undefined, x: number, y: number, { width, height }: Frame): Matrix {
  const angle = ((Number(xfrm?.attrs.rot) || 0) / 60000) * (Math.PI / 180);
  const mirror = (name: string) => (['1', 'true'].includes(xfrm?.attrs[name] ?? '') ? -1 : 1);
  const [flipX, flipY, cos, sin] = [mirror('flipH'), mirror('flipV'), Math.cos(angle), Math.sin(angle)];
  return multiply([cos * flipX, sin * flipX, -sin * flipY, cos * flipY, x + width / 2, y + height / 2], [1, 0, 0, 1, -width / 2, -height / 2]);
}

const pairOf = (node: XmlNode | undefined, first: string, second: string): Point => [Number(node?.attrs[first]) || 0, Number(node?.attrs[second]) || 0];

function grow({ bounds }: Canvas, [x, y]: Point, pad: number) {
  bounds[0] = Math.min(bounds[0], x - pad);
  bounds[1] = Math.min(bounds[1], y - pad);
  bounds[2] = Math.max(bounds[2], x + pad);
  bounds[3] = Math.max(bounds[3], y + pad);
}

const nextId = (canvas: Canvas) => `g${(canvas.definitions += 1)}`;

function gradientPaint(canvas: Canvas, source: string): string {
  const body = source.slice(source.indexOf('(') + 1, -1);
  const stops = [...body.matchAll(/(#[0-9a-f]{6}|rgba\([^)]*\))\s+(-?\d+)%/gi)].map(([, color, offset]) => `<stop offset="${offset}%" stop-color="${color}"/>`).join('');
  const id = nextId(canvas);
  if (source.startsWith('radial')) canvas.parts.push(`<defs><radialGradient id="${id}">${stops}</radialGradient></defs>`);
  else {
    const angle = ((Number(/(-?\d+)deg/.exec(body)?.[1]) || 0) * Math.PI) / 180;
    const [dx, dy] = [Math.sin(angle) / 2, -Math.cos(angle) / 2];
    canvas.parts.push(`<defs><linearGradient id="${id}" x1="${round(0.5 - dx)}" y1="${round(0.5 - dy)}" x2="${round(0.5 + dx)}" y2="${round(0.5 + dy)}">${stops}</linearGradient></defs>`);
  }
  return `url(#${id})`;
}

const paragraphText = (paragraph: Element) =>
  allElements(paragraph, '*').map((node) => {
    if (node.localName === 't') return node.textContent ?? '';
    if (node.localName === 'tab' && (node.parentNode as Element | null)?.localName === 'r') return ' ';
    return node.localName === 'br' || node.localName === 'cr' ? '\n' : '';
  }).join('');

const paragraphsOf = (content: Element) => (/^(txbxContent|txBody)$/.test(content.localName) ? allElements(content, 'p') : []);
const shapeText = (content: Element) => paragraphsOf(content).map(paragraphText).join('\n').trim();
const isComplex = (content: Element, text: string) => text.length > DRAWN_TEXT_LIMIT || ['tbl', 'drawing', 'pict', 'object', 'numPr'].some((name) => allElements(content, name).length > 0);

function wrapLine(line: string, limit: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of line.split(/\s+/).filter(Boolean)) {
    if (current && current.length + word.length + 1 > limit) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  return current ? [...lines, current] : lines;
}

function textLines(content: Element, room: number, fallback: string, color: ColorContext) {
  return paragraphsOf(content).flatMap((paragraph) => {
    const style = childElement(allElements(paragraph, 'r')[0], 'rPr');
    const drawing = style?.namespaceURI === DRAWING_NS ? toXmlNode(style) : undefined;
    const enabled = (name: string) => {
      if (drawing) return ['1', 'true'].includes(drawing.attrs[name] ?? '');
      const node = childElement(style, name);
      return node !== undefined && !['0', 'false', 'off'].includes(wordValue(node) ?? '');
    };
    const points = drawing ? (Number(drawing.attrs.sz) || 1800) / 100 : (Number(wordValue(childElement(style, 'sz'))) || 22) / 2;
    const own = wordValue(childElement(style, 'color'));
    const drawn = drawing && readFill(drawing, color);
    const properties = childElement(paragraph, 'pPr');
    const align = properties?.getAttribute('algn') ?? wordValue(childElement(properties, 'jc')) ?? 'left';
    const size = points * PX_PER_PT;
    const limit = Math.max(4, Math.floor(room / (size * CHAR_WIDTH)));
    const lines = paragraphText(paragraph).split('\n').flatMap((line) => wrapLine(line, limit));
    return (lines.length ? lines : ['']).map((line) => ({
      line,
      size,
      align: /^(ctr|center|both|just|distribute)$/.test(align) ? 'middle' : /^(r|right|end)$/.test(align) ? 'end' : 'start',
      bold: enabled('b'),
      italic: enabled('i'),
      color: own && /^[0-9a-f]{6}$/i.test(own) ? `#${own}` : drawn?.kind === 'solid' ? css(drawn.color) : fallback,
    }));
  });
}

function drawText(canvas: Canvas, content: Element, body: XmlNode | undefined, matrix: Matrix, frame: Frame, inset: Inset | undefined, fallback: string, context: DrawingContext) {
  const scale = 1 / EMU_PER_PX;
  const margin = (name: string, standard: number) => Number(body?.attrs[name] ?? standard) * scale || 0;
  const width = frame.width * Math.hypot(matrix[0], matrix[1]);
  const height = frame.height * Math.hypot(matrix[2], matrix[3]);
  const left = ((inset?.left ?? 0) / 100) * width + margin('lIns', 91440);
  const right = width - ((inset?.right ?? 0) / 100) * width - margin('rIns', 91440);
  const top = ((inset?.top ?? 0) / 100) * height + margin('tIns', 45720);
  const bottom = height - ((inset?.bottom ?? 0) / 100) * height - margin('bIns', 45720);
  const lines = textLines(content, right - left, fallback, context.color);
  const total = lines.reduce((sum, item) => sum + item.size * 1.2, 0);
  const anchor = body?.attrs.anchor ?? 't';
  let y = anchor === 'ctr' ? (top + bottom - total) / 2 : anchor === 'b' ? bottom - total : top;
  const center = project(matrix, frame.width / 2, frame.height / 2);
  const mirrored = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0;
  const angle = mirrored ? 0 : round((Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI);
  const place = `translate(${round(center[0])} ${round(center[1])})${angle ? ` rotate(${angle})` : ''} translate(${round(-width / 2)} ${round(-height / 2)})`;
  const drawn = lines.map((item) => {
    y += item.size * 1.2;
    if (!item.line) return '';
    const x = item.align === 'middle' ? (left + right) / 2 : item.align === 'end' ? right : left;
    return `<text x="${round(x)}" y="${round(y - item.size * 0.28)}" text-anchor="${item.align}" font-size="${round(item.size)}" fill="${item.color}"${item.bold ? ' font-weight="700"' : ''}${item.italic ? ' font-style="italic"' : ''}>${escapeXml(item.line)}</text>`;
  }).join('');
  if (drawn) canvas.parts.push(`<g transform="${place}" font-family="Calibri, Arial, sans-serif">${drawn}</g>`);
}

function imageMarkup(src: string, matrix: Matrix, frame: Frame): string {
  const values = [matrix[0] * frame.width, matrix[1] * frame.width, matrix[2] * frame.height, matrix[3] * frame.height, matrix[4], matrix[5]];
  return `<image href="${escapeXml(src)}" width="1" height="1" preserveAspectRatio="none" transform="matrix(${values.map((value) => Math.round(value * 1e4) / 1e4).join(' ')})"/>`;
}

function shapeLine(properties: XmlNode | undefined, style: XmlNode | undefined, color: ColorContext): (Line & { color: NonNullable<Line['color']> }) | undefined {
  const reference = child(style, 'a:lnRef');
  const index = Number(reference?.attrs.idx) || 0;
  const themed = readColor(reference, color);
  const own = readLine(child(properties, 'a:ln'), color, themed);
  const paint = own?.color ?? (index > 0 ? themed : undefined);
  if (own?.none || !paint) return undefined;
  const width = own && Number.isFinite(own.width) ? own.width : color.theme.lineWidths[Math.max(0, index - 1)] ?? 1;
  return { color: paint, width, dash: own?.dash, head: Boolean(own?.head), tail: Boolean(own?.tail), none: false };
}

function shapeFill(properties: XmlNode | undefined, style: XmlNode | undefined, color: ColorContext): Fill | undefined {
  const reference = child(style, 'a:fillRef');
  const themed = readColor(reference, color);
  return readFill(properties, color, themed) ?? (themed && Number(reference?.attrs.idx) > 0 ? { kind: 'solid', color: themed } : undefined);
}

function drawShape(source: Element, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext) {
  const node = toXmlNode(source);
  const part = (name: string) => node.children.find((item) => localName(item.name) === name);
  const [properties, style] = [part('spPr'), part('style')];
  const fill = shapeFill(properties, style, context.color);
  const line = shapeLine(properties, style, context.color);
  const preset = child(properties, 'a:prstGeom');
  const custom = customGeometry(child(properties, 'a:custGeom'), frame.width, frame.height);
  const geometry = custom ?? presetGeometry(preset?.attrs.prst ?? 'rect', frame.width, frame.height, readAdjustments(preset));
  const content = allElements(source, 'txbxContent')[0] ?? childElement(source, 'txBody');
  const text = content ? shapeText(content) : '';
  const wordContent = content?.localName === 'txbxContent';
  const frameLike = !custom && TEXT_FRAMES.test(preset?.attrs.prst ?? 'rect');
  const complex = Boolean(content && wordContent && isComplex(content, text));
  const framed = complex || Boolean(canvas.single && wordContent && text && frameLike);
  if (framed && content) {
    const stop = fill?.kind === 'gradient' ? [...fill.css.matchAll(/#[0-9a-f]{6}|rgba\([^)]*\)/gi)] : [];
    const paint = fill?.kind === 'solid' ? css(fill.color) : stop[Math.floor((stop.length - 1) / 2)]?.[0] ?? 'transparent';
    canvas.texts.push({ content, attributes: ` data-fill="${paint}" data-stroke="${line ? css(line.color) : 'transparent'}"` });
    if (canvas.single && frameLike) return;
  }

  const strokeWidth = line ? Math.max(0.5, line.width * PX_PER_PT) : 0;
  const toCanvas = (d: string, box = frame) => parseSimplePath(d).map(({ type, points }) => {
    const pairs: string[] = [];
    for (let index = 0; index + 1 < points.length; index += 2) {
      const point = project(matrix, (points[index] / 100) * box.width, (points[index + 1] / 100) * box.height);
      grow(canvas, point, strokeWidth / 2 + 0.5);
      pairs.push(`${round(point[0])} ${round(point[1])}`);
    }
    return `${type}${pairs.join(' ')}`;
  }).join('');
  const headBox = { width: Math.max(1 / Math.hypot(matrix[0], matrix[1]), frame.width), height: Math.max(1 / Math.hypot(matrix[2], matrix[3]), frame.height) };
  const paths: ShapeGeometryPath[] = [...(geometry?.paths ?? [])];
  if (line && paths.length && !paths.some(isFilledPath)) {
    const size = Math.max(6, strokeWidth * 3.2);
    const [w, h] = [headBox.width * Math.hypot(matrix[0], matrix[1]), headBox.height * Math.hypot(matrix[2], matrix[3])];
    const heads = [line.head && arrowHead(paths[0].d, false, w, h, size), line.tail && arrowHead(paths[paths.length - 1].d, true, w, h, size)];
    paths.push(...heads.filter((d): d is string => Boolean(d)).map((d) => ({ d, tone: 'stroke' as const })));
  }
  const picture = fill?.kind === 'image' ? context.media(fill.relId) : undefined;
  const paint = fill?.kind === 'solid' ? css(fill.color) : fill?.kind === 'gradient' ? gradientPaint(canvas, fill.css) : 'none';
  const stroke = line ? css(line.color) : 'none';
  const dash = line?.dash === 'dashed' ? ` stroke-dasharray="${round(strokeWidth * 4)} ${round(strokeWidth * 2.5)}"` : line?.dash === 'dotted' ? ` stroke-dasharray="${round(strokeWidth)} ${round(strokeWidth * 1.6)}"` : '';
  const outline = line ? ` stroke="${stroke}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"${dash}` : '';
  for (const path of paths) {
    const filled = isFilledPath(path);
    const own = path.tone === 'stroke' ? stroke : filled ? paint : 'none';
    const edge = path.outline !== false && path.tone !== 'stroke' ? outline : '';
    const pictured = picture && filled;
    if (own === 'none' && !edge && !pictured) continue;
    const d = toCanvas(path.d, path.tone === 'stroke' ? headBox : frame);
    if (pictured) {
      const id = nextId(canvas);
      canvas.parts.push(`<defs><clipPath id="${id}"><path d="${d}" clip-rule="evenodd"/></clipPath></defs><g clip-path="url(#${id})">${imageMarkup(picture, matrix, frame)}</g>`);
    }
    const overlay = filled && own !== 'none' ? TONE_OVERLAYS[path.tone ?? 'none'] : undefined;
    canvas.parts.push(`<path d="${d}" fill="${own}" fill-rule="evenodd"${overlay ? '' : edge}/>`);
    if (overlay) canvas.parts.push(`<path d="${d}" fill="${overlay}" fill-rule="evenodd"${edge}/>`);
  }
  if (content && text && !framed) {
    canvas.labels.push(text);
    const fontColor = readColor(child(style, 'a:fontRef'), context.color);
    drawText(canvas, content, part('bodyPr') ?? child(part('txBody'), 'a:bodyPr'), matrix, frame, geometry?.text, fontColor ? css(fontColor) : '#000000', context);
  }
}

function drawPicture(source: Element, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext) {
  const blip = allElements(source, 'blip')[0];
  const id = blip?.getAttributeNS(REL_NS, 'embed') || blip?.getAttribute('r:embed');
  const src = id ? context.media(id) : undefined;
  if (!src) return;
  for (const [x, y] of [[0, 0], [frame.width, 0], [0, frame.height], [frame.width, frame.height]]) grow(canvas, project(matrix, x, y), 0);
  canvas.parts.push(imageMarkup(src, matrix, frame));
}

function drawMember(source: Element, parent: Matrix, canvas: Canvas, context: DrawingContext, depth: number) {
  if (depth > MAX_DEPTH) return;
  const group = GROUP_NODES.has(source.localName);
  const transform = childElement(childElement(source, group ? 'grpSpPr' : 'spPr'), 'xfrm');
  const xfrm = transform && toXmlNode(transform);
  const [x, y] = pairOf(child(xfrm, 'a:off'), 'x', 'y');
  const [width, height] = pairOf(child(xfrm, 'a:ext'), 'cx', 'cy');
  const frame = { width, height };
  const matrix = multiply(parent, boxMatrix(xfrm, x, y, frame));
  if (group) drawGroup(source, matrix, frame, canvas, context, depth);
  else if (source.localName === 'pic') drawPicture(source, matrix, frame, canvas, context);
  else drawShape(source, matrix, frame, canvas, context);
}

function drawGroup(source: Element, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext, depth: number) {
  const transform = childElement(childElement(source, 'grpSpPr'), 'xfrm');
  const xfrm = transform && toXmlNode(transform);
  const [chX, chY] = pairOf(child(xfrm, 'a:chOff'), 'x', 'y');
  const [chW, chH] = pairOf(child(xfrm, 'a:chExt'), 'cx', 'cy');
  const inner: Matrix = chW && chH ? multiply([frame.width / chW, 0, 0, frame.height / chH, 0, 0], [1, 0, 0, 1, -chX, -chY]) : [1, 0, 0, 1, 0, 0];
  for (const member of elementsOf(source)) {
    if (GROUP_NODES.has(member.localName) || SHAPE_NODES.has(member.localName) || member.localName === 'pic') drawMember(member, multiply(matrix, inner), canvas, context, depth + 1);
  }
}

function placement(holder: Element, width: number, [left, top]: Point, context: DrawingContext): { attributes: string; align: 'left' | 'center' | 'right' } {
  if (holder.localName !== 'anchor') return { attributes: '', align: 'center' };
  const axis = (name: string) => {
    const node = childElement(holder, name);
    const offset = childElement(node, 'posOffset')?.textContent;
    return { from: node?.getAttribute('relativeFrom') ?? '', offset: offset ? Number(offset) / EMU_PER_PX || 0 : undefined, align: childElement(node, 'align')?.textContent ?? '' };
  };
  const [across, down] = [axis('positionH'), axis('positionV')];
  const { contentWidth, marginLeft } = context;
  let x = across.offset ?? 0;
  if (across.align) x = across.align === 'center' ? (contentWidth - width) / 2 : /right|outside/.test(across.align) ? contentWidth - width : 0;
  else if (/^(page|leftMargin|insideMargin)$/.test(across.from)) x -= marginLeft;
  else if (/^(rightMargin|outsideMargin)$/.test(across.from)) x += contentWidth;
  const middle = x + width / 2;
  const side = middle < contentWidth / 2 ? 'left' : 'right';
  const align = Math.abs(middle - contentWidth / 2) < contentWidth * 0.08 ? 'center' : side;
  const wrap = elementsOf(holder).find((node) => /^wrap(Square|Tight|Through|TopAndBottom)$/.test(node.localName))?.localName;
  const local = /^(paragraph|line)$/.test(down.from) && down.offset !== undefined;
  const y = Math.round((local ? down.offset ?? 0 : 0) + top);
  const offsets = (shift: number, drop: number) => ` data-offset-x="${Math.round(shift)}" data-offset-y="${drop}"`;
  if (wrap === 'wrapTopAndBottom') return { attributes: ` data-wrap="topBottom" data-align="left"${offsets(x + left, Math.max(0, y))}`, align };
  if (wrap) return { attributes: ` data-wrap="square" data-align="${side}"${offsets(side === 'left' ? x + left : x + width - contentWidth, y)}`, align };
  if (!local) return { attributes: align === 'center' ? ' data-align="center"' : '', align };
  const layer = Number(holder.getAttribute('relativeHeight')) || 0;
  const depth = Math.max(0, Math.min(500, layer >= BASE_LAYER ? Math.round((layer - BASE_LAYER) / 1024) : layer));
  const behind = ['1', 'true'].includes(holder.getAttribute('behindDoc') ?? '');
  return { attributes: ` data-wrap="${behind ? 'behind' : 'front'}" data-position="column" data-align="inline"${offsets(x + left, y)}${depth ? ` data-z-index="${depth}"` : ''}`, align };
}

export function picturePlacement(drawing: Element, context: DrawingContext): string {
  const holder = elementsOf(drawing).find((node) => node.localName === 'anchor');
  const transform = allElements(drawing, 'pic').map((picture) => childElement(childElement(picture, 'spPr'), 'xfrm'))[0];
  const turned = ((Number(transform?.getAttribute('rot')) || 0) / 60000) % 360;
  const flipped = (name: string) => ['1', 'true'].includes(transform?.getAttribute(name) ?? '');
  const width = (Number(childElement(holder, 'extent')?.getAttribute('cx')) || 0) / EMU_PER_PX;
  return `${holder ? placement(holder, width, [0, 0], context).attributes : ''}${turned ? ` data-rotate="${round(turned)}"` : ''}${flipped('flipH') ? ' data-flip-h="true"' : ''}${flipped('flipV') ? ' data-flip-v="true"' : ''}`;
}

export function drawingShapes(drawing: Element, context: DrawingContext): DrawnShape | undefined {
  const holder = elementsOf(drawing).find((node) => node.localName === 'anchor' || node.localName === 'inline');
  const data = childElement(childElement(holder, 'graphic'), 'graphicData');
  const diagram = data && childElement(data, 'relIds') ? context.diagram(data) : undefined;
  const root = diagram ? childElement(diagram, 'spTree') : elementsOf(data).find((node) => GROUP_NODES.has(node.localName) || SHAPE_NODES.has(node.localName));
  if (!holder || !root) return undefined;
  const info = childElement(holder, 'docPr');
  if (['1', 'true'].includes(info?.getAttribute('hidden') ?? '')) return { html: '', texts: [] };
  const extent = childElement(holder, 'extent');
  const frame = { width: Number(extent?.getAttribute('cx')) || 0, height: Number(extent?.getAttribute('cy')) || 0 };
  const single = SHAPE_NODES.has(root.localName);
  const canvas: Canvas = { single, parts: [], labels: [], texts: [], bounds: [Infinity, Infinity, -Infinity, -Infinity], definitions: 0 };
  const transform = childElement(childElement(root, single ? 'spPr' : 'grpSpPr'), 'xfrm');
  const matrix = multiply([1 / EMU_PER_PX, 0, 0, 1 / EMU_PER_PX, 0, 0], boxMatrix(transform && toXmlNode(transform), 0, 0, frame));
  if (single) drawShape(root, matrix, frame, canvas, context);
  else drawGroup(root, matrix, frame, canvas, context, 0);

  const width = frame.width / EMU_PER_PX;
  const percent = Math.round((width / Math.max(1, context.contentWidth)) * 100);
  const size = single && percent > 0 && percent < 92 ? ` data-align="${placement(holder, width, [0, 0], context).align}" data-boxWidth="${Math.max(15, percent)}"` : '';
  const texts = canvas.texts.map((item) => ({ ...item, attributes: `${item.attributes}${size}` }));
  if (!canvas.parts.length || !Number.isFinite(canvas.bounds[0])) return { html: '', texts };
  const [left, top] = [Math.floor(canvas.bounds[0]), Math.floor(canvas.bounds[1])];
  const [w, h] = [Math.max(1, Math.ceil(canvas.bounds[2]) - left), Math.max(1, Math.ceil(canvas.bounds[3]) - top)];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${left} ${top} ${w} ${h}">${canvas.parts.join('')}</svg>`;
  const label = canvas.labels.join(' ').replace(/\s+/g, ' ').trim();
  const alt = info?.getAttribute('descr') || label || info?.getAttribute('title') || info?.getAttribute('name') || '';
  return { html: `<img src="${svgUrl(svg)}" alt="${escapeXml(alt)}" width="${w}" height="${h}"${placement(holder, width, [left, top], context).attributes}>`, texts };
}

export const VML_PRESETS: Record<string, string> = {
  1: 'rect', 2: 'roundRect', 3: 'ellipse', 4: 'diamond', 5: 'triangle', 6: 'rtTriangle', 7: 'parallelogram', 8: 'trapezoid', 9: 'hexagon', 10: 'octagon', 11: 'plus', 12: 'star5',
  13: 'rightArrow', 15: 'homePlate', 16: 'cube', 19: 'arc', 20: 'line', 22: 'can', 23: 'donut', 32: 'line', 34: 'bentConnector3', 38: 'curvedConnector3', 55: 'chevron', 56: 'pentagon',
  61: 'wedgeRectCallout', 62: 'wedgeRoundRectCallout', 63: 'wedgeEllipseCallout', 64: 'wave', 65: 'foldedCorner', 66: 'leftArrow', 67: 'downArrow', 68: 'upArrow', 69: 'leftRightArrow',
  70: 'upDownArrow', 71: 'irregularSeal1', 72: 'irregularSeal2', 73: 'lightningBolt', 74: 'heart', 76: 'quadArrow', 85: 'leftBracket', 86: 'rightBracket', 87: 'leftBrace', 88: 'rightBrace',
  96: 'smileyFace', 106: 'cloudCallout', 109: 'flowChartProcess', 110: 'flowChartDecision', 111: 'flowChartInputOutput', 112: 'flowChartPredefinedProcess', 113: 'flowChartInternalStorage',
  114: 'flowChartDocument', 115: 'flowChartMultidocument', 116: 'flowChartTerminator', 117: 'flowChartPreparation', 118: 'flowChartManualInput', 119: 'flowChartManualOperation',
  120: 'flowChartConnector', 183: 'sun', 184: 'moon', 185: 'bracketPair', 186: 'bracePair', 187: 'star4', 202: 'rect',
};
const VML_ELEMENTS: Record<string, string> = { rect: 'rect', roundrect: 'roundRect', oval: 'ellipse', line: 'line' };
const VML_UNITS: Record<string, number> = { pt: PX_PER_PT, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16 };

function vmlLength(value: string | null | undefined): number {
  const match = /^(-?[\d.]+)(pt|px|in|cm|mm|pc)?$/.exec(value?.trim() ?? '');
  return match ? Number(match[1]) * VML_UNITS[match[2] ?? 'px'] || 0 : 0;
}

function vmlColor(value: string | null, fallback: string): string {
  const color = value?.replace(/\s*\[\d+\]\s*$/, '').trim() ?? '';
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) || /^[a-z]{3,20}$/i.test(color) ? color : fallback;
}

function vmlShape(shape: Element): string {
  const type = /_t(\d+)$/.exec(shape.getAttribute('type') ?? '')?.[1] ?? shape.getAttribute('o:spt') ?? '';
  const prst = VML_ELEMENTS[shape.localName] ?? (shape.localName === 'shape' ? VML_PRESETS[type] : undefined);
  if (!prst || ['txbxContent', 'imagedata', 'textpath'].some((name) => allElements(shape, name).length)) return '';
  const style: Record<string, string> = {};
  for (const item of (shape.getAttribute('style') ?? '').split(';')) {
    const at = item.indexOf(':');
    if (at > 0) style[item.slice(0, at).trim().toLowerCase()] = item.slice(at + 1).trim();
  }
  const isLine = shape.localName === 'line';
  const [from, to] = ['from', 'to'].map((name) => (shape.getAttribute(name) ?? '0,0').split(',').map(vmlLength));
  const width = isLine ? Math.abs(to[0] - from[0]) : vmlLength(style.width);
  const height = isLine ? Math.abs(to[1] - from[1]) : vmlLength(style.height);
  if (!(width + height > 0) || style.visibility === 'hidden') return '';
  const rising = isLine && (to[0] - from[0]) * (to[1] - from[1]) < 0;
  const geometry = presetGeometry(rising ? 'lineInv' : prst, width, height);
  if (!geometry) return '';
  const isOff = (name: string) => /^(f|false|0)$/i.test(shape.getAttribute(name) ?? '');
  const weight = vmlLength(shape.getAttribute('strokeweight') ?? '0.75pt') || 1;
  const stroke = isOff('stroked') ? 'none' : vmlColor(shape.getAttribute('strokecolor'), '#000000');
  const fill = isOff('filled') ? 'none' : vmlColor(shape.getAttribute('fillcolor'), '#FFFFFF');
  const pad = Math.ceil(weight / 2 + 1);
  const [w, h] = [Math.ceil(width + pad * 2), Math.ceil(height + pad * 2)];
  const paths = geometry.paths.map((path) => {
    const d = parseSimplePath(path.d).map(({ type: code, points }) => `${code}${points.map((value, index) => round((value / 100) * (index % 2 ? height : width) + pad)).join(' ')}`).join('');
    return `<path d="${d}" fill="${isFilledPath(path) ? fill : 'none'}" fill-rule="evenodd"${path.outline === false ? '' : ` stroke="${stroke}" stroke-width="${round(weight)}"`}/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${paths}</svg>`;
  const angle = /^-?[\d.]+$/.test(style.rotation ?? '') ? Number(style.rotation) || 0 : 0;
  const x = Math.round((isLine ? Math.min(from[0], to[0]) : vmlLength(style['margin-left'])) - pad);
  const y = Math.round((isLine ? Math.min(from[1], to[1]) : vmlLength(style['margin-top'])) - pad);
  const place = style.position === 'absolute' ? ` data-wrap="${Number(style['z-index']) < 0 ? 'behind' : 'front'}" data-position="column" data-align="inline" data-offset-x="${x}" data-offset-y="${y}"` : '';
  return `<img src="${svgUrl(svg)}" alt="${escapeXml(shape.getAttribute('alt') ?? '')}" width="${w}" height="${h}"${angle ? ` data-rotate="${angle}"` : ''}${place}>`;
}

const ENGINE_FRAME = /^Frame\d+$/;
const FRAME_TOLERANCE = 20000;

const parentElement = (node: Node) => (node.parentNode?.nodeType === 1 ? (node.parentNode as Element) : null);

function ancestor(node: Element, name: string): Element | null {
  let current = parentElement(node);
  while (current && current.localName !== name) current = parentElement(current);
  return current;
}

function middles(shape: Element, holder: Element) {
  const axis = (name: string) => {
    const node = childElement(holder, name);
    return { from: node?.getAttribute('relativeFrom'), offset: Number(childElement(node, 'posOffset')?.textContent) || 0 };
  };
  const [across, down] = [axis('positionH'), axis('positionV')];
  const transform = childElement(childElement(shape, 'spPr'), 'xfrm');
  const xfrm = transform && toXmlNode(transform);
  const [x, y] = pairOf(child(xfrm, 'a:off'), 'x', 'y');
  const [width, height] = pairOf(child(xfrm, 'a:ext'), 'cx', 'cy');
  return { from: `${across.from}`, x: across.offset + x + width / 2, y: down.from === 'paragraph' ? down.offset + y + height / 2 : undefined, width };
}

export function joinFrameText(document: Document) {
  const holders = Array.from(document.getElementsByTagNameNS('*', 'anchor')).filter((holder) => !ancestor(holder, 'Fallback'));
  const named = (holder: Element) => ENGINE_FRAME.test(childElement(holder, 'docPr')?.getAttribute('name') ?? '');
  for (const frame of holders.filter(named)) {
    const [source, text] = [allElements(frame, 'wsp')[0], allElements(frame, 'txbx')[0]];
    const paragraph = ancestor(frame, 'p');
    if (!source || !text || !paragraph || !childElement(frame, 'wrapNone')) continue;
    const place = middles(source, frame);
    const target = holders.filter((holder) => !named(holder) && ancestor(holder, 'p') === paragraph).flatMap((holder) => allElements(holder, 'wsp').map((shape) => ({ shape, ...middles(shape, holder) })))
      .find((item) => item.from === place.from && item.width + FRAME_TOLERANCE >= place.width && Math.abs(item.x - place.x) < FRAME_TOLERANCE
        && (item.y === undefined || place.y === undefined || Math.abs(item.y - place.y) < FRAME_TOLERANCE) && !allElements(item.shape, 'txbxContent').length)?.shape;
    if (!target) continue;
    const body = childElement(target, 'bodyPr');
    body?.setAttribute('anchor', 'ctr');
    target.insertBefore(text, body ?? null);
    const wrapper = ancestor(frame, 'AlternateContent') ?? ancestor(frame, 'drawing');
    wrapper?.parentNode?.removeChild(wrapper);
  }
}

export const vmlShapes = (picture: Element): string => elementsOf(picture).map(vmlShape).join('');
