import { css, readColor, readFill, readLine, type ColorContext, type Fill, type Line } from './drawingStyle';
import { child, localName, type XmlNode } from './miniXml';
import { arrowHead, customGeometry, presetGeometry, readAdjustments } from './shapeGeometry';
import { isFilledPath, parseSimplePath, TONE_OVERLAYS } from './slideShapes';
import type { ShapeGeometryPath } from './slideTypes';
import type { ShapeObject } from './docShapeBlocks';

const EMU_PER_PX = 9525;
const PX_PER_PT = 4 / 3;
const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BASE_LAYER = 251658240;
const DRAWN_TEXT_LIMIT = 120;
const MAX_DEPTH = 12;
const CHAR_WIDTH = 0.52;
const TEXT_FRAMES = /^(rect|roundRect|snip\w*Rect|round\w*Rect|flowChartProcess|flowChartAlternateProcess)$/;
export const SHAPE_NODES = new Set(['wsp', 'sp', 'cxnSp']);
export const OBJECT_NODE = 'graphicFrame';
export const GROUP_NODES = new Set(['wgp', 'grpSp', 'wpc', 'spTree']);

type Matrix = [number, number, number, number, number, number];
type Point = [number, number];
type Bounds = [number, number, number, number];
type Inset = { top: number; right: number; bottom: number; left: number };

export interface DrawingContext {
  color: ColorContext;
  media: (relationship: string) => string | undefined;
  diagram: (graphicData: Element) => Element | undefined;
  object?: (graphicData: Element) => ShapeObject | undefined;
  chart?: (key: string) => ChartPicture | undefined;
  contentWidth: number;
  marginLeft: number;
}

export interface ChartPicture {
  svg: string;
  background: string;
}

export interface ChartArea {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DrawnText {
  content: Element;
  attributes: string;
}

export interface DrawnShape {
  html: string;
  texts: DrawnText[];
}

export interface DrawnLine {
  text: string;
  size: number;
  align: string;
  bold: boolean;
  italic: boolean;
  color?: string;
}

export interface TextArea {
  member: number;
  left: number;
  top: number;
  width: number;
  height: number;
  angle: number;
  padding: [number, number, number, number];
  anchor: string;
  grows: boolean;
  color: string;
  vertical?: boolean;
  upright?: boolean;
}

export interface Canvas {
  single: boolean;
  parts: string[];
  labels: string[];
  texts: DrawnText[];
  bounds: Bounds;
  definitions: number;
  areas?: TextArea[];
  written?: Map<number, DrawnLine[]>;
  charts?: ChartArea[];
}

export type DrawNode = XmlNode & { source?: Element };

interface Frame {
  width: number;
  height: number;
}

const escapeXml = (value: string) => value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
export const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/'/g, '%27')}`;
export const elementsOf = (el: Element | undefined | null) => (el ? Array.from(el.children) : []);
export const childElement = (el: Element | undefined | null, name: string) => elementsOf(el).find((node) => node.localName === name);
export const allElements = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const wordValue = (el: Element | undefined) => (el ? el.getAttribute('w:val') ?? el.getAttribute('val') : null);
export const round = (value: number) => Math.round(value * 100) / 100 || 0;

export function toXmlNode(el: Element): DrawNode {
  const attrs: Record<string, string> = {};
  for (const item of Array.from(el.attributes)) attrs[item.namespaceURI === REL_NS ? `r:${item.localName}` : item.name] = item.value;
  return {
    name: el.namespaceURI === DRAWING_NS ? `a:${el.localName}` : el.localName,
    attrs,
    children: el.localName === 'txbxContent' ? [] : elementsOf(el).map(toXmlNode),
    text: '',
    ...(el.localName === 'txbxContent' || el.localName === 'txBody' || el.localName === 'graphicData' ? { source: el } : {}),
  };
}

export const multiply = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1],
  outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3],
  outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
  outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

const project = (matrix: Matrix, x: number, y: number): Point => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];

export function boxMatrix(xfrm: XmlNode | undefined, x: number, y: number, { width, height }: Frame): Matrix {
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
export const shapeText = (content: Element) => paragraphsOf(content).map(paragraphText).join('\n').trim();
export const isComplexText = (text: string) => text.length > DRAWN_TEXT_LIMIT;
export const isComplex = (content: Element, text: string) => isComplexText(text) || ['tbl', 'drawing', 'pict', 'object', 'numPr'].some((name) => allElements(content, name).length > 0);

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

function linesOf(content: Element, color: ColorContext): DrawnLine[] {
  return paragraphsOf(content).map((paragraph) => {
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
    return {
      text: paragraphText(paragraph),
      size: points * PX_PER_PT,
      align,
      bold: enabled('b'),
      italic: enabled('i'),
      color: own && /^[0-9a-f]{6}$/i.test(own) ? `#${own}` : drawn?.kind === 'solid' ? css(drawn.color) : undefined,
    };
  });
}

const wrappedLines = (paragraphs: DrawnLine[], room: number) => paragraphs.flatMap((item) => {
  const limit = Math.max(4, Math.floor(room / (item.size * CHAR_WIDTH)));
  const lines = item.text.split('\n').flatMap((line) => wrapLine(line, limit));
  const align = /^(ctr|center|both|just|distribute|justify)$/.test(item.align) ? 'middle' : /^(r|right|end)$/.test(item.align) ? 'end' : 'start';
  return (lines.length ? lines : ['']).map((line) => ({ ...item, line, align }));
});

export const isVertical = (direction: string | undefined) => /^(?:vert|vert270|eaVert)$/.test(direction ?? '');

function textArea(body: XmlNode | undefined, matrix: Matrix, frame: Frame, inset: Inset | undefined, color: string, member: number): TextArea {
  const margin = (name: string, standard: number) => Number(body?.attrs[name] ?? standard) / EMU_PER_PX || 0;
  const width = frame.width * Math.hypot(matrix[0], matrix[1]);
  const height = frame.height * Math.hypot(matrix[2], matrix[3]);
  const [x, y] = project(matrix, frame.width / 2, frame.height / 2);
  const mirrored = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0;
  const side = (share: number | undefined, whole: number, pad: number) => round(((share ?? 0) / 100) * whole + pad);
  const vertical = isVertical(body?.attrs.vert);
  const upward = body?.attrs.vert === 'vert270';
  const sides = [side(inset?.top, height, margin('tIns', 45720)), side(inset?.right, width, margin('rIns', 91440)), side(inset?.bottom, height, margin('bIns', 45720)), side(inset?.left, width, margin('lIns', 91440))];
  const angle = (mirrored ? 0 : (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI) + (upward ? 180 : 0);
  return {
    member,
    left: round(x - width / 2),
    top: round(y - height / 2),
    width: round(width),
    height: round(height),
    angle: round(angle > 180 ? angle - 360 : angle),
    padding: (upward ? [sides[2], sides[3], sides[0], sides[1]] : sides) as TextArea['padding'],
    anchor: body?.attrs.anchor ?? 't',
    grows: Boolean(child(body, 'a:spAutoFit')) && !vertical,
    color,
    ...(vertical ? { vertical } : {}),
    ...(body?.attrs.vert === 'eaVert' ? { upright: true } : {}),
  };
}

function drawText(canvas: Canvas, paragraphs: DrawnLine[], area: TextArea) {
  const { anchor } = area;
  const turned = Boolean(area.vertical);
  const [width, height] = turned ? [area.height, area.width] : [area.width, area.height];
  const angle = area.angle + (turned ? 90 : 0);
  const [above, after, below, before] = area.padding;
  const [top, end, foot, left] = turned ? [after, below, before, above] : [above, after, below, before];
  const [right, bottom] = [width - end, height - foot];
  const lines = wrappedLines(paragraphs, right - left);
  const total = lines.reduce((sum, item) => sum + item.size * 1.2, 0);
  let y = anchor === 'ctr' ? (top + bottom - total) / 2 : anchor === 'b' ? bottom - total : top;
  const place = `translate(${round(area.left + area.width / 2)} ${round(area.top + area.height / 2)})${angle ? ` rotate(${angle})` : ''} translate(${round(-width / 2)} ${round(-height / 2)})`;
  const drawn = lines.map((item) => {
    y += item.size * 1.2;
    if (!item.line) return '';
    const x = item.align === 'middle' ? (left + right) / 2 : item.align === 'end' ? right : left;
    return `<text x="${round(x)}" y="${round(y - item.size * 0.28)}" text-anchor="${item.align}" font-size="${round(item.size)}" fill="${escapeXml(item.color ?? area.color)}"${item.bold ? ' font-weight="700"' : ''}${item.italic ? ' font-style="italic"' : ''}>${escapeXml(item.line)}</text>`;
  }).join('');
  if (drawn) canvas.parts.push(`<g transform="${place}" font-family="Calibri, Arial, sans-serif">${drawn}</g>`);
}

function imageMarkup(src: string, matrix: Matrix, frame: Frame): string {
  const values = [matrix[0] * frame.width, matrix[1] * frame.width, matrix[2] * frame.height, matrix[3] * frame.height, matrix[4], matrix[5]];
  return `<image href="${escapeXml(src)}" width="1" height="1" preserveAspectRatio="none" transform="matrix(${values.map((value) => Math.round(value * 1e4) / 1e4).join(' ')})"/>`;
}

export function shapeLine(properties: XmlNode | undefined, style: XmlNode | undefined, color: ColorContext): (Line & { color: NonNullable<Line['color']> }) | undefined {
  const reference = child(style, 'a:lnRef');
  const index = Number(reference?.attrs.idx) || 0;
  const themed = readColor(reference, color);
  const own = readLine(child(properties, 'a:ln'), color, themed);
  const paint = own?.color ?? (index > 0 ? themed : undefined);
  if (own?.none || !paint) return undefined;
  const width = own && Number.isFinite(own.width) ? own.width : color.theme.lineWidths[Math.max(0, index - 1)] ?? 1;
  return { color: paint, width, dash: own?.dash, head: Boolean(own?.head), tail: Boolean(own?.tail), none: false };
}

export function shapeFill(properties: XmlNode | undefined, style: XmlNode | undefined, color: ColorContext): Fill | undefined {
  const reference = child(style, 'a:fillRef');
  const themed = readColor(reference, color);
  return readFill(properties, color, themed) ?? (themed && Number(reference?.attrs.idx) > 0 ? { kind: 'solid', color: themed } : undefined);
}

const contentOf = (node: DrawNode): Element | undefined => {
  for (const item of node.children as DrawNode[]) {
    const found = item.source ?? (localName(item.name) === 'txbx' ? contentOf(item) : undefined);
    if (found) return found;
  }
  return undefined;
};

function drawShape(node: DrawNode, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext, parent?: Matrix) {
  const part = (name: string) => node.children.find((item) => localName(item.name) === name);
  const [properties, style] = [part('spPr'), part('style')];
  const fill = shapeFill(properties, style, context.color);
  const line = shapeLine(properties, style, context.color);
  const preset = child(properties, 'a:prstGeom');
  const custom = customGeometry(child(properties, 'a:custGeom'), frame.width, frame.height);
  const geometry = custom ?? presetGeometry(preset?.attrs.prst ?? 'rect', frame.width, frame.height, readAdjustments(preset));
  const content = contentOf(node);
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
  const member = Number(node.attrs.member) || 0;
  const written = canvas.written?.get(member);
  if (member || (content && text && !framed)) {
    const fontColor = readColor(child(style, 'a:fontRef'), context.color);
    const own = parent && textFrame(node, matrix, parent);
    const area = textArea(part('bodyPr') ?? child(part('txBody'), 'a:bodyPr'), own?.matrix ?? matrix, own?.frame ?? frame, own ? undefined : geometry?.text, fontColor ? css(fontColor) : '#000000', member);
    if (member) canvas.areas?.push(area);
    if (text) canvas.labels.push(text);
    if (written) drawText(canvas, written, area);
    else if (content && !member) drawText(canvas, linesOf(content, context.color), area);
  }
}

function drawPicture(source: XmlNode, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext) {
  const blip = child(source.children.find((item) => localName(item.name) === 'blipFill'), 'a:blip')?.attrs;
  const id = blip?.['r:embed'] || blip?.['r:link'];
  const src = id ? context.media(id) : undefined;
  if (!src) return;
  for (const [x, y] of [[0, 0], [frame.width, 0], [0, frame.height], [frame.width, frame.height]]) grow(canvas, project(matrix, x, y), 0);
  canvas.parts.push(imageMarkup(src, matrix, frame));
}

const partOf = (node: XmlNode, name: string) => node.children.find((item) => localName(item.name) === name);

function textFrame(node: XmlNode, matrix: Matrix, parent: Matrix): { matrix: Matrix; frame: Frame } | undefined {
  const xfrm = partOf(node, 'txXfrm');
  const [width, height] = pairOf(child(xfrm, 'a:ext'), 'cx', 'cy');
  if (!width || !height) return undefined;
  const [x, y] = pairOf(child(xfrm, 'a:off'), 'x', 'y');
  const placed = project(parent, x + width / 2, y + height / 2);
  const turned = multiply([matrix[0], matrix[1], matrix[2], matrix[3], ...placed], boxMatrix(xfrm, 0, 0, { width: 0, height: 0 }));
  return { matrix: multiply(turned, [1, 0, 0, 1, -width / 2, -height / 2]), frame: { width, height } };
}

function drawChart(key: string, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext) {
  const picture = context.chart?.(key);
  if (!picture) return;
  const corners = [[0, 0], [frame.width, 0], [0, frame.height], [frame.width, frame.height]].map(([x, y]) => project(matrix, x, y));
  for (const corner of corners) grow(canvas, corner, 0);
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  canvas.charts?.push({ key, left: round(left), top: round(top), width: round(Math.max(...xs) - left), height: round(Math.max(...ys) - top) });
  const [across, down] = [Math.hypot(matrix[0], matrix[1]) || 1, Math.hypot(matrix[2], matrix[3]) || 1];
  const [width, height] = [round(frame.width * across), round(frame.height * down)];
  const turn = [matrix[0] / across, matrix[1] / across, matrix[2] / down, matrix[3] / down].map((value) => Math.round(value * 1e4) / 1e4);
  canvas.parts.push(`<g transform="matrix(${turn.join(' ')} ${round(matrix[4])} ${round(matrix[5])})" font-family="Calibri, Arial, sans-serif"><rect width="${width}" height="${height}" fill="${escapeXml(picture.background)}"/><svg width="${width}" height="${height}" viewBox="0 0 400 240">${picture.svg}</svg></g>`);
}

function drawObject(source: DrawNode, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext, depth: number) {
  const shapes = (source.children as DrawNode[]).find((item) => GROUP_NODES.has(item.name));
  if (shapes) drawGroup(shapes, matrix, frame, canvas, context, depth);
  else drawChart(source.attrs.object, matrix, frame, canvas, context);
}

function drawMember(source: DrawNode, parent: Matrix, canvas: Canvas, context: DrawingContext, depth: number) {
  if (depth > MAX_DEPTH) return;
  const group = GROUP_NODES.has(source.name);
  const object = source.name === OBJECT_NODE;
  const xfrm = child(object ? source : partOf(source, group ? 'grpSpPr' : 'spPr'), 'a:xfrm');
  const [x, y] = pairOf(child(xfrm, 'a:off'), 'x', 'y');
  const [width, height] = pairOf(child(xfrm, 'a:ext'), 'cx', 'cy');
  const frame = { width, height };
  const matrix = multiply(parent, boxMatrix(xfrm, x, y, frame));
  if (group) drawGroup(source, matrix, frame, canvas, context, depth);
  else if (object) drawObject(source, matrix, frame, canvas, context, depth);
  else if (source.name === 'pic') drawPicture(source, matrix, frame, canvas, context);
  else drawShape(source, matrix, frame, canvas, context, parent);
}

function drawGroup(source: DrawNode, matrix: Matrix, frame: Frame, canvas: Canvas, context: DrawingContext, depth: number) {
  const xfrm = child(partOf(source, 'grpSpPr'), 'a:xfrm');
  const [chX, chY] = pairOf(child(xfrm, 'a:chOff'), 'x', 'y');
  const [chW, chH] = pairOf(child(xfrm, 'a:chExt'), 'cx', 'cy');
  const inner: Matrix = chW && chH ? multiply([frame.width / chW, 0, 0, frame.height / chH, 0, 0], [1, 0, 0, 1, -chX, -chY]) : [1, 0, 0, 1, 0, 0];
  for (const member of source.children) {
    if (GROUP_NODES.has(member.name) || SHAPE_NODES.has(member.name) || member.name === 'pic' || (member.name === OBJECT_NODE && member.attrs.object)) drawMember(member, multiply(matrix, inner), canvas, context, depth + 1);
  }
}

export function placement(holder: Element, width: number, [left, top]: Point, context: DrawingContext): { attributes: string; align: 'left' | 'center' | 'right' } {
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

export function drawRoot(root: DrawNode, frame: Frame, canvas: Canvas, context: DrawingContext) {
  if (root.name === OBJECT_NODE) {
    const [width, height] = pairOf(child(child(root, 'a:xfrm'), 'a:ext'), 'cx', 'cy');
    const own = { width: width || frame.width, height: height || frame.height };
    drawObject(root, [frame.width / (own.width || 1) / EMU_PER_PX, 0, 0, frame.height / (own.height || 1) / EMU_PER_PX, 0, 0], own, canvas, context, 0);
    return;
  }
  const xfrm = child(partOf(root, canvas.single ? 'spPr' : 'grpSpPr'), 'a:xfrm');
  const matrix = multiply([1 / EMU_PER_PX, 0, 0, 1 / EMU_PER_PX, 0, 0], boxMatrix(xfrm, 0, 0, frame));
  if (canvas.single) drawShape(root, matrix, frame, canvas, context);
  else drawGroup(root, matrix, frame, canvas, context, 0);
}

export const blankCanvas = (single: boolean): Canvas => ({ single, parts: [], labels: [], texts: [], bounds: [Infinity, Infinity, -Infinity, -Infinity], definitions: 0 });

export const svgMarkup = ([left, top]: Point, [w, h]: Point, parts: string[]) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${left} ${top} ${w} ${h}">${parts.join('')}</svg>`;

export function drawnBounds({ bounds }: Canvas): { corner: Point; size: Point } | undefined {
  if (!Number.isFinite(bounds[0])) return undefined;
  const [left, top] = [Math.floor(bounds[0]), Math.floor(bounds[1])];
  return { corner: [left, top], size: [Math.max(1, Math.ceil(bounds[2]) - left), Math.max(1, Math.ceil(bounds[3]) - top)] };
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
  const canvas = blankCanvas(single);
  drawRoot(toXmlNode(root), frame, canvas, context);

  const width = frame.width / EMU_PER_PX;
  const percent = Math.round((width / Math.max(1, context.contentWidth)) * 100);
  const size = single && percent > 0 && percent < 92 ? ` data-align="${placement(holder, width, [0, 0], context).align}" data-boxWidth="${Math.max(15, percent)}"` : '';
  const texts = canvas.texts.map((item) => ({ ...item, attributes: `${item.attributes}${size}` }));
  const drawn = drawnBounds(canvas);
  if (!canvas.parts.length || !drawn) return { html: '', texts };
  const { corner: [left, top], size: [w, h] } = drawn;
  const svg = svgMarkup([left, top], [w, h], canvas.parts);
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
