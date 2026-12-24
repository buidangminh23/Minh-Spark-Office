import type { XmlNode } from './miniXml';

export type ShapeAttach = 'next' | 'prev' | 'own';

export interface ShapeSpot {
  offset: number;
  before: string;
}

export interface ShapePlace {
  attach: ShapeAttach;
  wrap?: 'square' | 'topBottom' | 'front' | 'behind';
  align?: string;
  offsetX: number;
  offsetY: number;
  zIndex: number;
  row?: boolean;
  at?: ShapeSpot;
  anchor?: XmlNode;
}

export interface ObjectPart {
  path: string;
  type: string;
  data: string;
  binary?: boolean;
  rels?: { id: string; type: string; target: string; external: boolean }[];
}

export interface ShapeObject {
  kind: 'chart' | 'diagram';
  links: { name: string; id: string; type: string; path: string }[];
  parts: ObjectPart[];
  colors: Record<string, string>;
}

export interface WordShape {
  width: number;
  height: number;
  tree: XmlNode;
  place: ShapePlace;
  name: string;
  alt: string;
  objects?: Record<string, ShapeObject>;
}

export interface MemberArea {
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

export type BlockNode = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: BlockNode[]; marks?: unknown[] };

const MAX_SIZE = 20000;
const TREE_ROOTS = new Set(['wsp', 'wgp', 'graphicFrame']);
const NEW_ATTRIBUTES = ['insertedBreak', 'deletedBreak', 'wordShape', 'wordObjects', 'numberLabel', 'numberSlot', 'series'];
const BARE_AMPERSAND = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i;
const HOSTS = new Set(['paragraph', 'heading']);

const parsed = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== 'string' || !value) return null;
  try {
    const item: unknown = JSON.parse(value);
    return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const isNode = (value: unknown): value is XmlNode => {
  const node = value as XmlNode | undefined;
  return typeof node?.name === 'string' && typeof node.attrs === 'object' && Array.isArray(node.children) && node.children.every(isNode);
};

const texts = (item: Record<string, unknown> | null | undefined, ...names: string[]) => Boolean(item) && names.every((name) => typeof item?.[name] === 'string');
const listed = (value: unknown, test: (item: Record<string, unknown>) => boolean) => Array.isArray(value) && value.every((item) => item && typeof item === 'object' && test(item as Record<string, unknown>));

const isPartPath = (path: string) => !/^\[content_types\]\.xml$/i.test(path) && path.split('/').every((piece) => /^(?!\.{1,2}$|_rels$)[^\\]+$/i.test(piece));

export function isShapeObject(value: unknown): value is ShapeObject {
  const item = value as Record<string, unknown> | null;
  if (!item || (item.kind !== 'chart' && item.kind !== 'diagram') || !item.colors || typeof item.colors !== 'object') return false;
  const relations = (rels: unknown) => rels === undefined || listed(rels, (rel) => texts(rel, 'id', 'type', 'target') && !/["<>]/.test(`${rel.id}${rel.type}${rel.target}`) && !BARE_AMPERSAND.test(`${rel.id}${rel.type}${rel.target}`));
  return Object.values(item.colors).every((color) => /^[0-9a-f]{6}$/i.test(String(color)))
    && listed(item.links, (link) => texts(link, 'name', 'id', 'type', 'path') && !/["<>&]/.test(`${link.id}${link.type}`) && isPartPath(String(link.path)))
    && listed(item.parts, (part) => texts(part, 'path', 'type', 'data') && isPartPath(String(part.path)) && !/["<>&]/.test(String(part.type)) && relations(part.rels));
}

const sized = (value: unknown) => typeof value === 'number' && value >= 0 && value <= MAX_SIZE;

const known = new Map<string, WordShape | null>();
const knownObjects = new Map<string, Record<string, ShapeObject> | undefined>();
const MAX_KNOWN = 300;

export function readShape(value: unknown): WordShape | null {
  if (typeof value !== 'string' || !value) return null;
  const cached = known.get(value);
  if (cached !== undefined) return cached;
  if (known.size >= MAX_KNOWN) known.clear();
  const shape = shapeFrom(parsed(value));
  known.set(value, shape);
  return shape;
}

function shapeFrom(item: Record<string, unknown> | null): WordShape | null {
  if (!item || !sized(item.width) || !sized(item.height) || !isNode(item.tree) || !TREE_ROOTS.has(item.tree.name)) return null;
  const place = (item.place ?? {}) as Partial<ShapePlace>;
  const at = place.at && Number.isInteger(place.at.offset) && typeof place.at.before === 'string' ? place.at : undefined;
  const number = (key: 'offsetX' | 'offsetY' | 'zIndex') => (Number.isFinite(place[key]) ? Number(place[key]) : 0);
  return {
    width: Number(item.width),
    height: Number(item.height),
    tree: item.tree,
    name: String(item.name ?? ''),
    alt: String(item.alt ?? ''),
    place: { ...place, attach: place.attach ?? 'own', offsetX: number('offsetX'), offsetY: number('offsetY'), zIndex: number('zIndex'), at, anchor: isNode(place.anchor) ? place.anchor : undefined },
  };
}

function readObjects(value: unknown): Record<string, ShapeObject> | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  if (knownObjects.has(value)) return knownObjects.get(value);
  if (knownObjects.size >= MAX_KNOWN) knownObjects.clear();
  const entries = Object.entries(parsed(value) ?? {}).filter((entry): entry is [string, ShapeObject] => isShapeObject(entry[1]));
  const objects = entries.length ? Object.fromEntries(entries) : undefined;
  knownObjects.set(value, objects);
  return objects;
}

export function shapeOf(attrs: Record<string, unknown> | null | undefined): WordShape | null {
  const shape = readShape(attrs?.wordShape);
  const objects = shape && readObjects(attrs?.wordObjects);
  if (shape?.tree.name === 'graphicFrame' && !objects?.[shape.tree.attrs.object]) return null;
  return shape && objects ? { ...shape, objects } : shape;
}

export function readArea(value: unknown): MemberArea | null {
  const item = parsed(value);
  const sides = ['member', 'left', 'top', 'width', 'height', 'angle'];
  if (!item || !sides.every((key) => Number.isFinite(item[key])) || !Array.isArray(item.padding) || item.padding.length !== 4 || !item.padding.every(Number.isFinite)) return null;
  return item as unknown as MemberArea;
}

export const isShapeBox = (node: BlockNode | undefined): boolean => (node?.type === 'textBox' || node?.type === 'shapeGroup') && Boolean(node.attrs?.wordShape);

export const writeShape = ({ objects: _objects, ...shape }: WordShape): string => JSON.stringify(shape);
export const writeObjects = (objects: WordShape['objects']): string | null => (objects ? JSON.stringify(objects) : null);
export const shapeAttributes = (shape: WordShape) => ({ wordShape: writeShape(shape), wordObjects: writeObjects(shape.objects) });

export const floatsFree = (node: { type: { name: string }; attrs: Record<string, unknown> }): boolean =>
  (node.type.name === 'textBox' || node.type.name === 'shapeGroup') && ['front', 'behind'].includes(readShape(node.attrs.wordShape)?.place.wrap ?? '');

const plainText = (node: BlockNode): string => node.text ?? (node.type === 'hardBreak' ? '\n' : node.content?.map(plainText).join('') ?? '\ufffc');
const boxless = (node: BlockNode) => (isShapeBox(node) ? '' : plainText(node));

function spotOf(text: string, { offset, before }: ShapeSpot): number {
  if (!before.trim()) return 0;
  if (text.slice(0, offset).endsWith(before)) return offset;
  for (let from = 0; before.length - from >= 3 || from === 0; from += 1) {
    const words = before.slice(from).split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const ends = [...text.matchAll(new RegExp(`(?=(${words}))`, 'g'))].map((match) => match.index + match[1].length);
    if (ends.length) return ends.reduce((best, end) => (Math.abs(end - offset) < Math.abs(best - offset) ? end : best));
  }
  return text.length;
}

function insertShape(content: BlockNode[], node: BlockNode, spot: ShapeSpot | undefined): BlockNode[] {
  if (!spot) return [...content, node];
  let left = spotOf(content.map(boxless).join(''), spot);
  let index = 0;
  while (index < content.length && (isShapeBox(content[index]) || (left > 0 && boxless(content[index]).length <= left))) {
    left -= boxless(content[index]).length;
    index += 1;
  }
  const split = content[index]?.text;
  if (!left || split === undefined) return [...content.slice(0, index), node, ...content.slice(index)];
  return [...content.slice(0, index), { ...content[index], text: split.slice(0, left) }, node, { ...content[index], text: split.slice(left) }, ...content.slice(index + 1)];
}

export type HostedBlock = { node: BlockNode; from: number; count: number };

export function hostShapes(nodes: BlockNode[]): HostedBlock[] {
  const blocks: HostedBlock[] = [];
  let waiting: BlockNode[] = [];
  let start = 0;
  const add = (node: BlockNode, end: number) => {
    blocks.push({ node, from: start, count: end - start });
    start = end;
    waiting = [];
  };
  nodes.forEach((node, index) => {
    if (isShapeBox(node)) {
      const attach = readShape(node.attrs?.wordShape)?.place.attach ?? 'own';
      const last = blocks[blocks.length - 1];
      if (attach === 'next') waiting.push(node);
      else if (attach === 'prev' && !waiting.length && last && HOSTS.has(last.node.type ?? '')) {
        last.node = { ...last.node, content: insertShape(last.node.content ?? [], node, readShape(node.attrs?.wordShape)?.place.at) };
        last.count += 1;
        start = index + 1;
      } else {
        const align = readShape(node.attrs?.wordShape)?.place.align;
        add({ type: 'paragraph', attrs: align ? { textAlign: align } : {}, content: [...waiting, node] }, index + 1);
      }
      return;
    }
    if (waiting.length && !HOSTS.has(node.type ?? '')) add({ type: 'paragraph', content: waiting }, index);
    add(waiting.length ? { ...node, content: [...waiting, ...(node.content ?? [])] } : node, index + 1);
  });
  if (waiting.length) add({ type: 'paragraph', content: waiting }, nodes.length);
  return blocks;
}

export const withHostedShapes = <T extends BlockNode>(nodes: T[] = []): T[] => (nodes.some(isShapeBox) ? (hostShapes(nodes).map((block) => block.node) as T[]) : nodes);

export function stampable<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stampable) as T;
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value).map(([key, item]) => {
    if (key !== 'attrs' || !item || typeof item !== 'object') return [key, key === 'content' ? stampable(item) : item];
    return [key, Object.fromEntries(Object.entries(item).filter(([name, own]) => own !== null || !NEW_ATTRIBUTES.includes(name)))];
  });
  return Object.fromEntries(entries) as T;
}
