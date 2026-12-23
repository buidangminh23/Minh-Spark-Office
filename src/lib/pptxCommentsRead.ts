import { localName, type XmlNode } from './miniXml';
import type { SlideComment } from './slideTypes';

export const SHAPE_MARKERS: Record<string, string> = { sp: 'spMk', pic: 'picMk', graphicFrame: 'graphicFrameMk', cxnSp: 'cxnSpMk', grpSp: 'grpSpMk' };
const MARKER_NAMES = new Set(Object.values(SHAPE_MARKERS));
const EMU_PER_LEGACY_UNIT = 914400 / 576;
const MINUTE_MS = 60_000;

export type CommentAuthors = { modern: Map<string, string>; legacy: Map<string, string> };
export type SlideSize = { cx: number; cy: number };
type Reply = NonNullable<SlideComment['replies']>[number];

const kids = (node: XmlNode | undefined, name: string) => (node?.children ?? []).filter((item) => localName(item.name) === name);
const kid = (node: XmlNode | undefined, name: string) => kids(node, name)[0];

export function findAll(node: XmlNode | undefined, match: (name: string) => boolean, out: XmlNode[] = []): XmlNode[] {
  for (const item of node?.children ?? []) {
    if (match(localName(item.name))) out.push(item);
    findAll(item, match, out);
  }
  return out;
}

export function readCommentAuthors(modern: XmlNode | undefined, legacy: XmlNode | undefined): CommentAuthors {
  const names = (root: XmlNode | undefined, list: string, item: string) =>
    new Map(kids(kid(root, list), item).map((node) => [node.attrs.id ?? '', node.attrs.name ?? '']));
  return { modern: names(modern, 'authorLst', 'author'), legacy: names(legacy, 'cmAuthorLst', 'cmAuthor') };
}

function runText(node: XmlNode): string {
  const name = localName(node.name);
  if (name === 't') return node.text;
  if (name === 'br') return '\n';
  return node.children.map(runText).join('');
}

const bodyText = (node: XmlNode) => kids(kid(node, 'txBody'), 'p').map(runText).join('\n');
const percent = (value: number, total: number) => Math.round((value / total) * 1_000_000) / 10_000;

function readPosition(node: XmlNode, size: SlideSize, unit: number): SlideComment['position'] {
  const pos = kid(node, 'pos');
  const [x, y] = [Number(pos?.attrs.x), Number(pos?.attrs.y)];
  return pos && Number.isFinite(x) && Number.isFinite(y) ? { x: percent(x * unit, size.cx), y: percent(y * unit, size.cy) } : undefined;
}

const utcTime = (value: string | undefined) => {
  const time = Date.parse(value && !/(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? `${value}Z` : value ?? '');
  return Number.isFinite(time) ? time : 0;
};

function legacyTime(node: XmlNode): number {
  const bias = findAll(node, (name) => name === 'threadingInfo')[0]?.attrs.timeZoneBias;
  if (bias !== undefined && Number.isFinite(Number(bias))) return utcTime(node.attrs.dt) + Number(bias) * MINUTE_MS;
  const time = Date.parse(node.attrs.dt ?? '');
  return Number.isFinite(time) ? time : 0;
}

function modernComment(node: XmlNode, authors: CommentAuthors, size: SlideSize, elementOf?: (shapeId: string) => string | undefined): SlideComment {
  const entry = (item: XmlNode): Reply => ({ id: item.attrs.id ?? '', author: authors.modern.get(item.attrs.authorId ?? '') || 'Không rõ', text: bodyText(item), createdAt: utcTime(item.attrs.created) });
  const replies = kids(kid(node, 'replyLst'), 'reply').map(entry);
  const shapes = findAll(node, (name) => MARKER_NAMES.has(name));
  const elementId = elementOf?.(shapes.at(-1)?.attrs.id ?? '');
  const position = readPosition(node, size, 1);
  return {
    ...entry(node),
    ...(position ? { position } : {}),
    ...(elementId ? { elementId } : {}),
    ...(['resolved', 'closed'].includes(node.attrs.status ?? '') ? { resolved: true } : {}),
    ...(replies.length ? { replies } : {}),
  };
}

function legacyComments(nodes: XmlNode[], authors: CommentAuthors, size: SlideSize): SlideComment[] {
  const key = (authorId: string | undefined, idx: string | undefined) => `${authorId ?? ''}-${idx ?? ''}`;
  const parents = new Map(nodes.map((node) => {
    const parent = findAll(node, (name) => name === 'parentCm')[0];
    return [key(node.attrs.authorId, node.attrs.idx), parent ? key(parent.attrs.authorId, parent.attrs.idx) : undefined];
  }));
  const rootOf = (id: string) => {
    const seen = new Set<string>();
    let current = id;
    for (let parent = parents.get(current); parent !== undefined && parents.has(parent) && !seen.has(parent); parent = parents.get(current)) {
      seen.add(current);
      current = parent;
    }
    return current;
  };
  const roots = new Map<string, SlideComment>();
  const answers: Array<[string, Reply]> = [];
  for (const node of nodes) {
    const id = key(node.attrs.authorId, node.attrs.idx);
    const base: Reply = { id: `cm-${id}`, author: authors.legacy.get(node.attrs.authorId ?? '') || 'Không rõ', text: kid(node, 'text')?.text ?? '', createdAt: legacyTime(node) };
    const root = rootOf(id);
    if (root !== id) {
      answers.push([root, base]);
      continue;
    }
    const position = readPosition(node, size, EMU_PER_LEGACY_UNIT);
    roots.set(id, { ...base, ...(position ? { position } : {}) });
  }
  for (const [root, reply] of answers) {
    const comment = roots.get(root);
    if (comment) comment.replies = [...(comment.replies ?? []), reply];
  }
  return [...roots.values()];
}

export function readCommentList(root: XmlNode | undefined, authors: CommentAuthors, size: SlideSize, elementOf?: (shapeId: string) => string | undefined): SlideComment[] {
  const nodes = kids(kid(root, 'cmLst'), 'cm');
  const modern = nodes.filter((node) => node.attrs.created !== undefined);
  return [...modern.map((node) => modernComment(node, authors, size, elementOf)), ...legacyComments(nodes.filter((node) => node.attrs.created === undefined), authors, size)];
}
