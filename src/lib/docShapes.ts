import {
  GROUP_NODES, OBJECT_NODE, SHAPE_NODES, allElements, blankCanvas, childElement, drawRoot, drawnBounds, elementsOf, isComplex, isVertical, placement, shapeFill, shapeLine, shapeText, svgMarkup, svgUrl, toXmlNode,
  type ChartArea, type DrawingContext, type DrawNode, type DrawnLine,
} from './docxDrawing';
import type { BlockNode, MemberArea, ShapeObject, ShapePlace, WordShape } from './docShapeBlocks';
import { chartPicture } from './docxChart';
import { diagramTexts, writeDiagramTexts } from './docxDiagram';
import { DRAWING_LINK, linkedPart, partMedia } from './docxObjects';
import { DEFAULT_CLR_MAP, DEFAULT_THEME, readColor, readColorNode, type ColorContext, type Rgba } from './drawingStyle';
import { child, localName, type XmlNode } from './miniXml';

const EMU_PER_PX = 9525;
const EMU_PER_PT = 12700;
const GROUP_PARTS = new Set(['cNvPr', 'nvGrpSpPr', 'cNvGrpSpPr', 'grpSpPr', 'bg', 'whole', 'extLst']);
const FILLS = /^a:(noFill|solidFill|gradFill|blipFill|pattFill|grpFill)$/;
const AFTER_FILL = /^a:(ln|effectLst|effectDag|scene3d|sp3d)$/;
const ANCHOR_PARTS = new Set(['simplePos', 'positionH', 'positionV', 'wrapNone', 'wrapSquare', 'wrapTight', 'wrapThrough', 'wrapTopAndBottom']);
const ANCHOR_ATTRIBUTES = ['distT', 'distB', 'distL', 'distR', 'simplePos', 'relativeHeight', 'behindDoc', 'locked', 'layoutInCell', 'allowOverlap'];

export interface ShapeText {
  member: number;
  content?: Element;
  html?: string;
}

interface Gathered {
  texts: ShapeText[];
  objects: Record<string, ShapeObject>;
  points?: Map<string, string>;
}

const element = (name: string, attrs: Record<string, string> = {}, children: XmlNode[] = []): XmlNode => ({ name, attrs, children, text: '' });

const colorNode = ({ hex, alpha }: Rgba) => element('a:srgbClr', { val: hex }, alpha < 0.995 ? [element('a:alpha', { val: String(Math.round(alpha * 100000)) })] : []);

function cleaned(node: XmlNode, context: DrawingContext): XmlNode[] {
  if (!node.name.startsWith('a:') || node.name === 'a:extLst') return [];
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attrs)) {
    if (name === 'r:embed' || (name === 'r:link' && !node.attrs['r:embed'])) attrs['r:embed'] = context.media(value) ?? '';
    else if (!name.includes(':') && name !== 'xmlns') attrs[name] = value;
  }
  const children = node.children.flatMap((item) => cleaned(item, context));
  if (node.name === 'a:schemeClr') {
    const color = readColorNode({ ...node, children: [] }, context.color);
    return [element('a:srgbClr', { val: color?.hex ?? '000000' }, children)];
  }
  if (node.name === 'a:blip' && !attrs['r:embed']) return [];
  if (node.name === 'a:blipFill' && !children.some((item) => item.name === 'a:blip')) return [element('a:noFill')];
  return [element(node.name, attrs, children)];
}

const partOf = (node: XmlNode, name: string) => node.children.find((item) => localName(item.name) === name);

function shapeProperties(node: DrawNode, context: DrawingContext): XmlNode {
  const [source, style] = [partOf(node, 'spPr'), partOf(node, 'style')];
  const children = (source?.children ?? []).flatMap((item) => cleaned(item, context));
  const place = (item: XmlNode, before: RegExp) => {
    const at = children.findIndex((other) => before.test(other.name));
    children.splice(at < 0 ? children.length : at, 0, item);
  };
  if (!children.some((item) => FILLS.test(item.name))) {
    const fill = shapeFill(source, style, context.color);
    place(fill?.kind === 'solid' ? element('a:solidFill', {}, [colorNode(fill.color)]) : element('a:noFill'), AFTER_FILL);
  }
  const line = shapeLine(source, style, context.color);
  let own = children.find((item) => item.name === 'a:ln');
  if (!own) {
    own = element('a:ln');
    place(own, /^a:(effectLst|effectDag|scene3d|sp3d)$/);
  }
  if (!own.children.some((item) => FILLS.test(item.name))) own.children.unshift(line ? element('a:solidFill', {}, [colorNode(line.color)]) : element('a:noFill'));
  if (line && !own.attrs.w) own.attrs.w = String(Math.round(line.width * EMU_PER_PT));
  return element('spPr', {}, children);
}

const boxOf = (width: number, height: number): XmlNode => element('a:xfrm', {}, [element('a:off', { x: '0', y: '0' }), element('a:ext', { cx: String(width), cy: String(height) })]);

const descendant = (node: XmlNode | undefined, name: string): DrawNode | undefined => {
  for (const item of node?.children ?? []) {
    const found = item.name === name ? item : descendant(item, name);
    if (found) return found;
  }
  return undefined;
};

function objectNode(data: Element | undefined, xfrm: XmlNode, context: DrawingContext, gathered: Gathered): XmlNode[] | null {
  try {
    return liveObject(data, xfrm, context, gathered);
  } catch {
    return null;
  }
}

function liveObject(data: Element | undefined, xfrm: XmlNode, context: DrawingContext, gathered: Gathered): XmlNode[] | null {
  const object = data && context.object?.(data);
  if (!object) return null;
  const key = `o${Object.keys(gathered.objects).length + 1}`;
  if (object.kind === 'chart') {
    if (!chartPicture(object)) return null;
    gathered.objects[key] = object;
    return [element(OBJECT_NODE, { object: key }, [xfrm])];
  }
  const drawing = linkedPart(object, DRAWING_LINK);
  const points = diagramTexts(object);
  const root = points && drawing ? childElement(new DOMParser().parseFromString(drawing.data, 'application/xml').documentElement, 'spTree') : undefined;
  if (!root) return null;
  gathered.objects[key] = object;
  const shapes = modelled(toXmlNode(root), { ...context, media: (id) => partMedia(object, drawing, id) }, { ...gathered, points });
  return shapes && [element(OBJECT_NODE, { object: key }, [xfrm, ...shapes])];
}

function pointText(node: DrawNode, gathered: Gathered, attrs: Record<string, string>): boolean {
  const content = (partOf(node, 'txBody') as DrawNode | undefined)?.source;
  const html = gathered.points?.get(node.attrs.modelId ?? '');
  if (html === undefined) return !content || !shapeText(content);
  gathered.texts.push({ member: gathered.texts.length + 1, html });
  attrs.member = String(gathered.texts.length);
  attrs.point = node.attrs.modelId;
  return true;
}

function modelled(node: DrawNode, context: DrawingContext, gathered: Gathered): XmlNode[] | null {
  const { texts } = gathered;
  if (node.name === OBJECT_NODE && !gathered.points) {
    const xfrm = partOf(node, 'xfrm');
    const inner = (xfrm?.children ?? []).flatMap((item) => cleaned(item, context));
    if (!child({ ...node, children: inner }, 'a:ext')) return null;
    return objectNode(descendant(node, 'a:graphicData')?.source, element('a:xfrm', xfrm?.attrs, inner), context, gathered);
  }
  if (GROUP_NODES.has(node.name)) {
    const children: XmlNode[] = [];
    for (const item of node.children) {
      if (GROUP_PARTS.has(item.name)) continue;
      const inner = modelled(item, context, gathered);
      if (!inner) return null;
      children.push(...inner);
    }
    const xfrm = child(partOf(node, 'grpSpPr'), 'a:xfrm');
    return [element('grpSp', {}, [element('grpSpPr', {}, xfrm ? cleaned(xfrm, context) : []), ...children])];
  }
  if (node.name === 'pic') {
    const fill = partOf(node, 'blipFill');
    const parts = (fill?.children ?? []).flatMap((item) => cleaned(item, context));
    if (!parts.some((item) => item.name === 'a:blip')) return [];
    return [element('pic', {}, [element('blipFill', {}, parts), element('spPr', {}, (partOf(node, 'spPr')?.children ?? []).flatMap((item) => cleaned(item, context)))])];
  }
  if (!SHAPE_NODES.has(node.name)) return null;
  const content = (partOf(partOf(node, 'txbx') ?? element(''), 'txbxContent') as DrawNode | undefined)?.source;
  const text = content ? shapeText(content) : '';
  const attrs: Record<string, string> = {};
  if (gathered.points && !pointText(node, gathered, attrs)) return null;
  if (content && (text || isComplex(content, text))) {
    texts.push({ member: texts.length + 1, content });
    attrs.member = String(texts.length);
  }
  if (partOf(node, 'cNvCnPr')) attrs.connector = '1';
  const font = readColor(child(partOf(node, 'style'), 'a:fontRef'), context.color);
  const body = partOf(node, 'bodyPr') ?? child(partOf(node, 'txBody'), 'a:bodyPr');
  const frame = partOf(node, 'txXfrm');
  return [element('wsp', attrs, [
    shapeProperties(node, context),
    ...(frame ? [element('txXfrm', frame.attrs, frame.children.flatMap((item) => cleaned(item, context)))] : []),
    ...(font ? [element('style', {}, [element('a:fontRef', { idx: 'minor' }, [colorNode(font)])])] : []),
    element('bodyPr', Object.fromEntries(Object.entries(body?.attrs ?? {}).filter(([name]) => !name.includes(':'))), (body?.children ?? []).flatMap((item) => cleaned(item, context))),
  ])];
}

function anchorNode(holder: Element): XmlNode | undefined {
  const copy = (el: Element): XmlNode => {
    const children = elementsOf(el);
    return { name: el.localName, attrs: Object.fromEntries(Array.from(el.attributes).filter((item) => !item.name.includes(':')).map((item) => [item.name, item.value])), children: children.map(copy), text: children.length ? '' : (el.textContent ?? '').trim() };
  };
  const parts = elementsOf(holder).filter((item) => ANCHOR_PARTS.has(item.localName)).map(copy);
  const placed = ['positionH', 'positionV'].every((name) => parts.find((item) => item.name === name)?.children.some((item) => item.name === 'posOffset' || item.name === 'align'));
  if (!placed) return undefined;
  const attrs = Object.fromEntries(ANCHOR_ATTRIBUTES.flatMap((name) => (holder.hasAttribute(name) ? [[name, holder.getAttribute(name) ?? '']] : [])));
  return { name: 'anchor', attrs, children: parts, text: '' };
}

function placeOf(holder: Element, width: number, context: DrawingContext): ShapePlace {
  if (holder.localName !== 'anchor') return { attach: 'own', offsetX: 0, offsetY: 0, zIndex: 0 };
  const values = Object.fromEntries([...placement(holder, width, [0, 0], context).attributes.matchAll(/data-([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
  return {
    attach: 'next',
    ...(values.wrap ? { wrap: values.wrap as ShapePlace['wrap'] } : {}),
    ...(values.align && values.align !== 'inline' ? { align: values.align } : {}),
    offsetX: Number(values['offset-x']) || 0,
    offsetY: Number(values['offset-y']) || 0,
    zIndex: Number(values['z-index']) || 0,
    anchor: anchorNode(holder),
  };
}

export function wordShapeOf(drawing: Element, context: DrawingContext): { shape: WordShape; texts: ShapeText[] } | undefined {
  const holder = elementsOf(drawing).find((node) => node.localName === 'anchor' || node.localName === 'inline');
  const data = childElement(childElement(holder, 'graphic'), 'graphicData');
  const source = elementsOf(data).find((node) => GROUP_NODES.has(node.localName) || SHAPE_NODES.has(node.localName));
  const framed = [data, ...(source ? allElements(source, 'graphicData') : [])].some((item) => childElement(item, 'chart') || childElement(item, 'relIds'));
  if (!holder || !data || (source ? !framed && !allElements(source, 'txbxContent').length : !framed)) return undefined;
  const info = childElement(holder, 'docPr');
  if (['1', 'true'].includes(info?.getAttribute('hidden') ?? '')) return undefined;
  const extent = childElement(holder, 'extent');
  const [cx, cy] = ['cx', 'cy'].map((name) => Math.max(0, Number(extent?.getAttribute(name)) || 0));
  const root = source && toXmlNode(source);
  if (root && SHAPE_NODES.has(root.name)) {
    const properties = partOf(root, 'spPr');
    const preset = child(properties, 'a:prstGeom')?.attrs.prst ?? 'rect';
    if (preset === 'rect' && !child(properties, 'a:custGeom') && !isVertical(partOf(root, 'bodyPr')?.attrs.vert)) return undefined;
  }
  const texts: ShapeText[] = [];
  const objects: Record<string, ShapeObject> = {};
  const gathered = { texts, objects };
  const tree = (root ? modelled(root, context, gathered) : objectNode(data, boxOf(cx, cy), context, gathered))?.[0];
  const known = Object.keys(objects).length > 0;
  if (!tree || !(texts.length || known)) return undefined;
  if (tree.name === 'grpSp') {
    tree.name = 'wgp';
    if (!child(tree.children[0], 'a:xfrm')) {
      const box = boxOf(cx, cy);
      tree.children[0].children = [{ ...box, children: [...box.children, ...box.children.map((item) => ({ ...item, name: item.name === 'a:off' ? 'a:chOff' : 'a:chExt' }))] }];
    }
  }
  const width = cx / EMU_PER_PX;
  return {
    texts,
    shape: { width, height: cy / EMU_PER_PX, tree, place: placeOf(holder, width, context), name: info?.getAttribute('name') ?? '', alt: info?.getAttribute('descr') ?? '', ...(known ? { objects } : {}) },
  };
}

const modelColors: ColorContext = { theme: DEFAULT_THEME, clrMap: DEFAULT_CLR_MAP };
const modelContext: DrawingContext = {
  color: modelColors,
  media: (source) => (/^data:image\/[\w.+-]+[;,]/.test(source) ? source : undefined),
  diagram: () => undefined,
  contentWidth: 600,
  marginLeft: 0,
};

export interface ShapeScene {
  art?: { src: string; left: number; top: number; width: number; height: number };
  areas: MemberArea[];
  charts: ChartArea[];
}

const objectKeys = new WeakMap<ShapeObject, number>();
let objectCount = 0;

function objectKey(object: ShapeObject): number {
  const key = objectKeys.get(object) ?? (objectCount += 1);
  objectKeys.set(object, key);
  return key;
}

const scenes = new Map<string, ShapeScene>();
const MAX_SCENES = 200;

export function shapeScene(shape: WordShape, written?: Map<number, DrawnLine[]>): ShapeScene {
  const key = written ? '' : JSON.stringify([shape.width, shape.height, shape.tree, ...Object.values(shape.objects ?? {}).map(objectKey)]);
  const known = key ? scenes.get(key) : undefined;
  if (known) return known;
  const canvas = blankCanvas(shape.tree.name === 'wsp');
  canvas.areas = [];
  canvas.charts = [];
  canvas.written = written;
  drawRoot(shape.tree, { width: shape.width * EMU_PER_PX, height: shape.height * EMU_PER_PX }, canvas, {
    ...modelContext,
    chart: (name) => {
      const object = shape.objects?.[name];
      return object?.kind === 'chart' ? chartPicture(object) : undefined;
    },
  });
  const drawn = canvas.parts.length ? drawnBounds(canvas) : undefined;
  const scene: ShapeScene = {
    areas: canvas.areas,
    charts: canvas.charts,
    ...(drawn ? { art: { src: svgUrl(svgMarkup(drawn.corner, drawn.size, canvas.parts)), left: drawn.corner[0], top: drawn.corner[1], width: drawn.size[0], height: drawn.size[1] } } : {}),
  };
  if (key) {
    if (scenes.size >= MAX_SCENES) scenes.clear();
    scenes.set(key, scene);
  }
  return scene;
}

const pointsOf = (node: XmlNode): [number, string][] => [...(node.attrs.point && node.attrs.member ? [[Number(node.attrs.member), node.attrs.point] as [number, string]] : []), ...node.children.flatMap(pointsOf)];
const objectNodes = (node: XmlNode): XmlNode[] => (node.name === OBJECT_NODE ? [node] : node.children.flatMap(objectNodes));

export const diagramMembers = (shape: WordShape): Set<number> => new Set(pointsOf(shape.tree).map(([member]) => member));

export function writtenShape(shape: WordShape, contents: Map<number, BlockNode[]>): WordShape {
  if (!shape.objects) return shape;
  const objects = { ...shape.objects };
  for (const node of objectNodes(shape.tree)) {
    const object = objects[node.attrs.object];
    const texts = pointsOf(node).flatMap(([member, point]): [string, BlockNode[]][] => (contents.has(member) ? [[point, contents.get(member)!]] : []));
    if (object?.kind === 'diagram' && texts.length) objects[node.attrs.object] = writeDiagramTexts(object, new Map(texts));
  }
  return { ...shape, objects };
}

export function shapePaint(shape: WordShape): { fill: string; stroke: string } {
  const properties = partOf(shape.tree, 'spPr');
  const fill = shapeFill(properties, undefined, modelColors);
  const line = shapeLine(properties, undefined, modelColors);
  return { fill: fill?.kind === 'solid' ? `#${fill.color.hex}` : 'transparent', stroke: line ? `#${line.color.hex}` : 'transparent' };
}

export function paintedShape(shape: WordShape, paint: { fill?: string; stroke?: string }): WordShape {
  const source = partOf(shape.tree, 'spPr');
  if (!source) return shape;
  const filling = (value: string) => (/^#?[0-9a-f]{6}$/i.test(value) ? element('a:solidFill', {}, [element('a:srgbClr', { val: value.replace('#', '').toUpperCase() })]) : element('a:noFill'));
  const swapped = (node: XmlNode, value: string): XmlNode => {
    const at = node.children.findIndex((item) => FILLS.test(item.name));
    return { ...node, children: at < 0 ? [filling(value), ...node.children] : node.children.map((item, index) => (index === at ? filling(value) : item)) };
  };
  const colored = paint.fill === undefined ? source : swapped(source, paint.fill);
  const properties = paint.stroke === undefined ? colored : { ...colored, children: colored.children.map((item) => (item.name === 'a:ln' ? swapped(item, paint.stroke ?? '') : item)) };
  return { ...shape, tree: { ...shape.tree, children: shape.tree.children.map((item) => (item === source ? properties : item)) } };
}
