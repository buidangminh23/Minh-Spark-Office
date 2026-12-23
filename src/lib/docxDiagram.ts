import type { BlockNode, ShapeObject } from './docShapeBlocks';
import { DRAWING_LINK, linkedPart, withPart } from './docxObjects';
import { DEFAULT_CLR_MAP, DEFAULT_THEME, readColor, type ColorContext } from './drawingStyle';
import { applyPatches, escapeXml, parseSpans, part, partsOf, withAttribute, type Patch, type SpanNode } from './xmlSpans';

const DRAWING_MAIN = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const LINE_HEIGHT = 1.2;
const PX_PER_PT = 4 / 3;
const ALIGN: Record<string, string> = { ctr: 'center', r: 'right', just: 'justify', dist: 'justify' };
const ALIGN_CODES: Record<string, string> = { left: 'l', center: 'ctr', right: 'r', justify: 'just' };

export interface DiagramRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  size?: number;
  color?: string;
}

export interface DiagramParagraph {
  align: string;
  runs: DiagramRun[];
}

type DrawnParagraph = DiagramParagraph & { bullet: boolean; lineHeight: number; after: number };

export const objectColors = (object: ShapeObject): ColorContext => ({ theme: { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors, ...object.colors } }, clrMap: DEFAULT_CLR_MAP });

const BLANK: DiagramParagraph = { align: 'left', runs: [] };

const isOn = (value: string | undefined) => value === '1' || value === 'true';
const sameStyle = (left: DiagramRun, right: DiagramRun) => left.bold === right.bold && left.italic === right.italic && left.underline === right.underline && left.size === right.size && left.color === right.color;

function joined(runs: DiagramRun[]): DiagramRun[] {
  const result: DiagramRun[] = [];
  for (const run of runs) {
    const last = result[result.length - 1];
    if (!run.text) continue;
    if (last && sameStyle(last, run)) last.text += run.text;
    else result.push({ ...run });
  }
  return result;
}

function runStyle(properties: SpanNode | undefined, colors: ColorContext): Omit<DiagramRun, 'text'> {
  const size = Number(properties?.attrs.sz) / 100;
  const color = readColor(part(properties, 'solidFill'), colors);
  return {
    bold: isOn(properties?.attrs.b),
    italic: isOn(properties?.attrs.i),
    underline: Boolean(properties?.attrs.u && properties.attrs.u !== 'none'),
    ...(size > 0 ? { size } : {}),
    ...(color ? { color: `#${color.hex.toLowerCase()}` } : {}),
  };
}

const TEXT_RUNS = /(?:^|:)(?:r|br|fld)$/;
const runNodes = (paragraph: SpanNode | undefined) => (paragraph?.children ?? []).filter((item) => TEXT_RUNS.test(item.name));

function drawnParagraph(paragraph: SpanNode, colors: ColorContext): DrawnParagraph {
  const properties = part(paragraph, 'pPr');
  const share = (name: string, standard: number) => (Number(part(properties, name, 'spcPct')?.attrs.val) || standard * 100000) / 100000;
  const runs = runNodes(paragraph).map((item) => ({ text: /(?:^|:)br$/.test(item.name) ? '\n' : part(item, 't')?.text ?? '', ...runStyle(part(item, 'rPr'), colors) }));
  return {
    align: ALIGN[properties?.attrs.algn ?? ''] ?? 'left',
    bullet: Boolean(part(properties, 'buChar') ?? part(properties, 'buAutoNum')),
    lineHeight: share('lnSpc', 1) * LINE_HEIGHT,
    after: share('spcAft', 0) * (runs[0]?.size ?? 0) * PX_PER_PT,
    runs: joined(runs),
  };
}

function nodeRuns(nodes: BlockNode[]): DiagramRun[] {
  return nodes.flatMap((node): DiagramRun[] => {
    const marks = (node.marks ?? []) as { type: string; attrs?: Record<string, unknown> }[];
    const has = (type: string) => marks.some((mark) => mark.type === type);
    if (has('deletion')) return [];
    if (node.type !== 'text' && node.type !== 'hardBreak') return nodeRuns(node.content ?? []);
    const style = marks.find((mark) => mark.type === 'textStyle')?.attrs;
    const amount = parseFloat(String(style?.fontSize ?? ''));
    const size = amount > 0 ? Math.round((String(style?.fontSize).endsWith('px') ? amount / PX_PER_PT : amount) * 100) / 100 : undefined;
    const color = hexColor(style?.color);
    return [{ text: node.type === 'hardBreak' ? '\n' : node.text ?? '', bold: has('bold'), italic: has('italic'), underline: has('underline'), ...(size ? { size } : {}), ...(color ? { color } : {}) }];
  });
}

function hexColor(value: unknown): string | undefined {
  const text = String(value ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  const parts = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text);
  return parts ? `#${parts.slice(1, 4).map((item) => Math.min(255, Number(item)).toString(16).padStart(2, '0')).join('')}` : undefined;
}

export function writtenParagraphs(blocks: BlockNode[]): DiagramParagraph[] {
  return blocks.flatMap((block): DiagramParagraph[] => {
    if (block.type === 'paragraph' || block.type === 'heading') return [{ align: String(block.attrs?.textAlign ?? 'left'), runs: joined(nodeRuns(block.content ?? [])) }];
    return writtenParagraphs(block.content ?? []);
  });
}

const plain = (runs: DiagramRun[]) => runs.map((run) => run.text).join('');
const settled = (paragraphs: DiagramParagraph[]) => JSON.stringify(paragraphs.map(({ align, runs }) => {
  const even = joined(runs.map((run) => ({ ...run, text: run.text.replace(/[ \t\u00a0]+/g, ' ') })));
  if (even.length) {
    even[0].text = even[0].text.trimStart();
    even[even.length - 1].text = even[even.length - 1].text.trimEnd();
  }
  return [align, ...even.map(({ text, bold, italic, underline, size, color }) => [text, bold, italic, underline, size ?? 0, color ?? ''])];
}));

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);

function paragraphHtml(item: DrawnParagraph): string {
  const inner = item.runs.map((run) => {
    const style = [run.size && `font-size: ${run.size}pt`, run.color && `color: ${run.color}`].filter(Boolean).join('; ');
    let html = escapeHtml(run.text).replace(/\n/g, '<br>');
    if (style) html = `<span style="${style}">${html}</span>`;
    if (run.bold) html = `<strong>${html}</strong>`;
    if (run.italic) html = `<em>${html}</em>`;
    return run.underline ? `<u>${html}</u>` : html;
  }).join('');
  return `<p style="text-align: ${item.align}; margin-top: 0px; margin-bottom: ${Math.round(item.after * 10) / 10}px; line-height: ${Math.round(item.lineHeight * 100) / 100}">${inner}</p>`;
}

function paragraphsHtml(paragraphs: DrawnParagraph[]): string {
  let html = '';
  let listed = false;
  for (const item of paragraphs) {
    if (item.bullet !== listed) html += item.bullet ? '<ul>' : '</ul>';
    listed = item.bullet;
    html += item.bullet ? `<li>${paragraphHtml(item)}</li>` : paragraphHtml(item);
  }
  return (listed ? `${html}</ul>` : html) || '<p></p>';
}

interface DiagramPoint {
  node: SpanNode;
  paragraphs: number;
}

interface DiagramShape {
  model: string;
  body: SpanNode;
  paragraphs: SpanNode[];
  points: string[];
  open: boolean;
}

interface Diagram {
  data: { path: string; source: string };
  drawing: { path: string; source: string };
  points: Map<string, DiagramPoint>;
  shapes: Map<string, DiagramShape>;
}

const NODE_TYPES = new Set(['node', 'asst']);
const canonical = (root: SpanNode | undefined) => root !== undefined && Object.entries(root.attrs).some(([name, value]) => name === 'xmlns:a' && value === DRAWING_MAIN);

function drawnShapes(node: SpanNode | undefined): SpanNode[] {
  return (node?.children ?? []).flatMap((item) => (/(?:^|:)sp$/.test(item.name) ? [item] : /(?:^|:)grpSp$/.test(item.name) ? drawnShapes(item) : []));
}

function readDiagram(object: ShapeObject): Diagram | undefined {
  const [data, drawing] = [linkedPart(object, 'r:dm'), linkedPart(object, DRAWING_LINK)];
  const [model, drawn] = [data && parseSpans(data.data), drawing && parseSpans(drawing.data)];
  if (!data || !drawing || !canonical(model) || !canonical(drawn)) return undefined;
  const points = new Map<string, DiagramPoint>();
  const presented = new Map<string, string>();
  for (const node of partsOf(part(model, 'ptLst'), 'pt')) {
    const id = node.attrs.modelId;
    if (!id || points.has(id)) return undefined;
    points.set(id, { node, paragraphs: Math.max(1, partsOf(part(node, 't'), 'p').length) });
    const associated = part(node, 'prSet')?.attrs.presAssocID;
    if (node.attrs.type === 'pres' && associated) presented.set(id, associated);
  }
  const shownIn = new Map<string, { point: string; order: number }[]>();
  for (const { attrs } of partsOf(part(model, 'cxnLst'), 'cxn')) {
    if (attrs.type === 'presOf' && points.has(attrs.srcId)) shownIn.set(attrs.destId, [...(shownIn.get(attrs.destId) ?? []), { point: attrs.srcId, order: Number(attrs.destOrd) || 0 }]);
  }
  const shapes = new Map<string, DiagramShape>();
  const repeated = new Set<string>();
  for (const node of drawnShapes(part(drawn, 'spTree'))) {
    const id = node.attrs.modelId;
    const body = part(node, 'txBody');
    const paragraphs = partsOf(body, 'p');
    if (!id || !body || !paragraphs.length) continue;
    if (shapes.has(id)) repeated.add(id);
    const listed = [...(shownIn.get(id) ?? [])].sort((left, right) => left.order - right.order).map((item) => item.point);
    const single = presented.get(id) ?? (points.get(id)?.node.attrs.type === 'pres' ? undefined : id);
    const own = listed.length ? listed : single && points.has(single) ? [single] : [];
    const total = own.reduce((sum, point) => sum + points.get(point)!.paragraphs, 0);
    if (!own.length || new Set(own).size !== own.length || (own.length > 1 && total !== paragraphs.length)) continue;
    shapes.set(id, { model: id, body, paragraphs, points: own, open: listed.length > 0 && own.every((item) => NODE_TYPES.has(points.get(item)!.node.attrs.type ?? 'node')) });
  }
  repeated.forEach((id) => shapes.delete(id));
  return { data: { path: data.path, source: data.data }, drawing: { path: drawing.path, source: drawing.data }, points, shapes };
}

export function diagramTexts(object: ShapeObject): Map<string, string> | undefined {
  const diagram = readDiagram(object);
  if (!diagram) return undefined;
  const colors = objectColors(object);
  return new Map([...diagram.shapes.values()].flatMap((shape) => {
    const paragraphs = shape.paragraphs.map((item) => drawnParagraph(item, colors));
    return shape.open || paragraphs.some((item) => plain(item.runs).trim()) ? [[shape.model, paragraphsHtml(paragraphs)]] : [];
  }));
}

function styledProperties(source: string, base: SpanNode | undefined, from: DiagramRun | undefined, run: DiagramRun, name: string): string {
  const raw = base ? source.slice(base.start, base.end) : `<${name}/>`;
  const head = raw.slice(0, raw.indexOf('>') + 1);
  const closed = head.endsWith('/>');
  let tag = head.replace(/^<[\w:.-]+/, `<${name}`);
  let inner = closed ? '' : source.slice(base!.inner, base!.close);
  const flag = (key: string, now: boolean, before: boolean | undefined, on: string, off: string) => {
    if (now !== Boolean(before)) tag = withAttribute(tag, key, now ? on : off);
  };
  flag('b', run.bold, from?.bold, '1', '0');
  flag('i', run.italic, from?.italic, '1', '0');
  flag('u', run.underline, from?.underline, 'sng', 'none');
  if (run.size !== from?.size && run.size) tag = withAttribute(tag, 'sz', String(Math.round(run.size * 100)));
  if (run.color !== from?.color) {
    const fill = run.color ? `<a:solidFill><a:srgbClr val="${run.color.slice(1).toUpperCase()}"/></a:solidFill>` : '';
    const known = base?.children.find((item) => /^a:(?:noFill|solidFill|gradFill|blipFill|pattFill|grpFill)$/.test(item.name));
    const line = part(base, 'ln');
    const at = known ? known.start - base!.inner : line ? line.end - base!.inner : 0;
    inner = inner.slice(0, at) + fill + inner.slice(known ? known.end - base!.inner : at);
  }
  if (!inner) return closed ? tag : tag.replace(/\s*>$/, '/>');
  return `${closed ? tag.replace(/\s*\/>$/, '>') : tag}${inner}</${name}>`;
}

function paragraphXml(source: string, target: SpanNode | undefined, drawn: SpanNode | undefined, written: DiagramParagraph, colors: ColorContext): string {
  const [own, shown] = [runNodes(target), runNodes(drawn)];
  const before = drawn && drawnParagraph(drawn, colors);
  const styleOf = (node: SpanNode | undefined): DiagramRun => ({ text: '', ...runStyle(part(node, 'rPr'), colors) });
  const propertiesOf = (node: SpanNode | undefined) => part(node, 'rPr');
  const texts = written.runs.flatMap((run) => run.text.split(/(\n)/).filter(Boolean).map((text) => ({ ...run, text })));
  const endMark = part(target, 'endParaRPr');
  const runs = texts.map((run) => {
    const exact = shown.findIndex((node) => sameStyle(styleOf(node), run));
    const index = Math.max(0, exact);
    const from = shown.length ? styleOf(shown[index]) : undefined;
    const base = propertiesOf(own[index] ?? own[0]) ?? (own.length ? undefined : endMark);
    const properties = styledProperties(source, base, from, run, 'a:rPr');
    const written = properties === '<a:rPr/>' ? '' : properties;
    return run.text === '\n' ? `<a:br>${written}</a:br>` : `<a:r>${written}<a:t>${escapeXml(run.text)}</a:t></a:r>`;
  }).join('');
  const old = part(target, 'pPr');
  let properties = old ? source.slice(old.start, old.end) : '';
  if (written.align !== (before?.align ?? 'left') && ALIGN_CODES[written.align]) {
    const head = /^<[^>]*>/.exec(properties || '<a:pPr/>')![0];
    properties = withAttribute(head, 'algn', ALIGN_CODES[written.align]) + (properties || head).slice(head.length);
  }
  const ending = endMark ? source.slice(endMark.start, endMark.end) : runs ? '' : styledProperties(source, propertiesOf(own[0]), undefined, { text: '', bold: false, italic: false, underline: false }, 'a:endParaRPr');
  return `<a:p>${properties}${runs}${ending}</a:p>`;
}

const paragraphsXml = (source: string, targets: SpanNode[], drawn: SpanNode[], written: DiagramParagraph[], colors: ColorContext) =>
  written.map((item, index) => paragraphXml(source, targets[Math.min(index, targets.length - 1)], drawn[Math.min(index, drawn.length - 1)], item, colors)).join('');

const paragraphRange = (paragraphs: SpanNode[], body: SpanNode) => ({ start: paragraphs[0]?.start ?? body.close, end: paragraphs[paragraphs.length - 1]?.end ?? body.close });

function shared(written: DiagramParagraph[], counts: number[]): DiagramParagraph[][] {
  const last = counts.length - 1;
  let at = 0;
  return counts.map((count, index) => {
    const size = index === last ? Math.max(0, written.length - at) : Math.min(count, Math.max(0, written.length - at));
    const own = written.slice(at, at + size);
    at += size;
    return own;
  });
}

function pointPatches(source: string, point: SpanNode, text: (targets: SpanNode[]) => string): Patch[] {
  const patches: Patch[] = [];
  const [settings, body, look] = [part(point, 'prSet'), part(point, 't'), part(point, 'spPr')];
  if (settings && isOn(settings.attrs.phldr)) {
    const head = source.slice(settings.start, settings.inner);
    patches.push({ start: settings.start, end: settings.inner, text: withAttribute(head, 'phldr', undefined) });
  }
  if (body && body.inner < body.end) {
    const paragraphs = partsOf(body, 'p');
    patches.push({ ...paragraphRange(paragraphs, body), text: text(paragraphs) });
    return patches;
  }
  const prefix = point.name.slice(0, point.name.length - 'pt'.length);
  const fresh = `<${prefix}t><a:bodyPr/><a:lstStyle/>${text([])}</${prefix}t>`;
  if (body) patches.push({ start: body.start, end: body.end, text: fresh });
  else if (point.close === point.end) patches.push({ start: point.start, end: point.end, text: `${source.slice(point.start, point.end).replace(/\s*\/>$/, '>')}${fresh}</${point.name}>` });
  else {
    const at = look?.end ?? settings?.end ?? point.inner;
    patches.push({ start: at, end: at, text: fresh });
  }
  return patches;
}

export function writeDiagramTexts(object: ShapeObject, texts: Map<string, BlockNode[]>): ShapeObject {
  const diagram = readDiagram(object);
  if (!diagram) return object;
  const colors = objectColors(object);
  const changed = new Map<string, { written: DiagramParagraph[]; drawn: SpanNode[] }>();
  const drawingPatches: Patch[] = [];
  const edited = new Set<string>();
  for (const [model, blocks] of texts) {
    const shape = diagram.shapes.get(model);
    if (!shape) continue;
    const written = writtenParagraphs(blocks);
    if (settled(written.length ? written : [BLANK]) === settled(shape.paragraphs.map((item) => drawnParagraph(item, colors)))) continue;
    edited.add(model);
    const counts = shape.points.length > 1 ? shape.points.map((id) => diagram.points.get(id)!.paragraphs) : [shape.paragraphs.length];
    const parts = shared(written, counts).map((own) => (own.length ? own : [BLANK]));
    drawingPatches.push({ ...paragraphRange(shape.paragraphs, shape.body), text: paragraphsXml(diagram.drawing.source, shape.paragraphs, shape.paragraphs, parts.flat(), colors) });
    let at = 0;
    shape.points.forEach((id, index) => {
      const drawn = shape.paragraphs.slice(at, at + counts[index]);
      at += counts[index];
      if (settled(parts[index]) !== settled(drawn.map((item) => drawnParagraph(item, colors))) && !changed.has(id)) changed.set(id, { written: parts[index], drawn });
    });
  }
  if (!edited.size) return object;
  for (const shape of diagram.shapes.values()) {
    if (edited.has(shape.model)) continue;
    let at = 0;
    for (const id of shape.points) {
      const count = shape.points.length > 1 ? diagram.points.get(id)!.paragraphs : shape.paragraphs.length;
      const own = shape.paragraphs.slice(at, at + count);
      at += count;
      const change = changed.get(id);
      if (change && own.some((item) => plain(drawnParagraph(item, colors).runs))) drawingPatches.push({ ...paragraphRange(own, shape.body), text: paragraphsXml(diagram.drawing.source, own, change.drawn, change.written, colors) });
    }
  }
  const dataPatches = [...changed].flatMap(([id, { written, drawn }]) =>
    pointPatches(diagram.data.source, diagram.points.get(id)!.node, (targets) => paragraphsXml(diagram.data.source, targets, drawn, written, colors)));
  const withDrawing = withPart(object, diagram.drawing.path, applyPatches(diagram.drawing.source, drawingPatches));
  return withPart(withDrawing, diagram.data.path, applyPatches(diagram.data.source, dataPatches));
}
