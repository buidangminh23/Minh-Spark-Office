import type { XmlNode } from './miniXml';

export type ShapeAttach = 'next' | 'prev' | 'own';

export interface ShapePlace {
  attach: ShapeAttach;
  wrap?: 'square' | 'topBottom' | 'front' | 'behind';
  align?: string;
  offsetX: number;
  offsetY: number;
  zIndex: number;
  row?: boolean;
  anchor?: XmlNode;
}

export interface WordShape {
  width: number;
  height: number;
  tree: XmlNode;
  place: ShapePlace;
  name: string;
  alt: string;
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
}

export type BlockNode = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: BlockNode[]; marks?: unknown[] };

const MAX_SIZE = 20000;
const TREE_ROOTS = new Set(['wsp', 'wgp']);
const NEW_ATTRIBUTES = ['insertedBreak', 'deletedBreak', 'wordShape'];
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

const sized = (value: unknown) => typeof value === 'number' && value >= 0 && value <= MAX_SIZE;

const known = new Map<string, WordShape | null>();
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
  const number = (key: 'offsetX' | 'offsetY' | 'zIndex') => (Number.isFinite(place[key]) ? Number(place[key]) : 0);
  return {
    width: Number(item.width),
    height: Number(item.height),
    tree: item.tree,
    name: String(item.name ?? ''),
    alt: String(item.alt ?? ''),
    place: { ...place, attach: place.attach ?? 'own', offsetX: number('offsetX'), offsetY: number('offsetY'), zIndex: number('zIndex'), anchor: isNode(place.anchor) ? place.anchor : undefined },
  };
}

export function readArea(value: unknown): MemberArea | null {
  const item = parsed(value);
  const sides = ['member', 'left', 'top', 'width', 'height', 'angle'];
  if (!item || !sides.every((key) => Number.isFinite(item[key])) || !Array.isArray(item.padding) || item.padding.length !== 4 || !item.padding.every(Number.isFinite)) return null;
  return item as unknown as MemberArea;
}

export const isShapeBox = (node: BlockNode | undefined): boolean => (node?.type === 'textBox' || node?.type === 'shapeGroup') && Boolean(node.attrs?.wordShape);

export const writeShape = (shape: WordShape): string => JSON.stringify(shape);

export const floatsFree = (node: { type: { name: string }; attrs: Record<string, unknown> }): boolean =>
  (node.type.name === 'textBox' || node.type.name === 'shapeGroup') && ['front', 'behind'].includes(readShape(node.attrs.wordShape)?.place.wrap ?? '');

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
        last.node = { ...last.node, content: [...(last.node.content ?? []), node] };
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
