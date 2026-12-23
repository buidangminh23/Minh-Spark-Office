import { DOMSerializer, Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { shapeOf, type BlockNode } from '../../lib/docShapeBlocks';
import { shapesAsPictures } from '../../lib/docShapePictures';

const CHANNEL = 'office-doc-shapes';
const MARK = 'data-office-shape';
const SHAPE = '[data-word-shape], [data-word-objects]';

type Copied = { token: string; shapes: string[] };

let copied: Copied | null = null;
let bus: BroadcastChannel | null | undefined;

export function joinShapeClipboard() {
  if (bus !== undefined || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  bus = new BroadcastChannel(CHANNEL);
  bus.onmessage = ({ data }: MessageEvent<Copied | 'hello'>) => {
    if (data !== 'hello') copied = data;
    else if (copied) bus?.postMessage(copied);
  };
  bus.postMessage('hello');
}

export function withoutShapeData(root: ParentNode) {
  root.querySelectorAll(SHAPE).forEach((element) => {
    element.removeAttribute('data-word-shape');
    element.removeAttribute('data-word-objects');
  });
}

const isShape = (node: PMNode) => Boolean(node.attrs.wordShape);

function shapesIn(fragment: Fragment): PMNode[] {
  const found: PMNode[] = [];
  fragment.descendants((node) => {
    if (isShape(node)) found.push(node);
    return !isShape(node);
  });
  return found;
}

function pictureOf(node: PMNode, serializer: DOMSerializer, target: Document): Node | null {
  if (!shapeOf(node.attrs)) return null;
  try {
    const { content } = shapesAsPictures<BlockNode>({ type: 'doc', content: [node.toJSON()] });
    return serializer.serializeFragment(Fragment.fromJSON(node.type.schema, content), { document: target });
  } catch {
    return null;
  }
}

function lighten(root: HTMLElement, nodes: PMNode[], serializer: DOMSerializer) {
  const elements = [...root.querySelectorAll('[data-word-shape]')].filter((element) => !element.parentElement?.closest('[data-word-shape]'));
  const next: Copied = { token: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, shapes: [] };
  elements.forEach((element, index) => {
    const picture = nodes[index] && pictureOf(nodes[index], serializer, root.ownerDocument);
    if (!picture) return;
    const holder = root.ownerDocument.createElement('div');
    holder.setAttribute(MARK, `${next.token}:${next.shapes.length}`);
    holder.append(picture);
    next.shapes.push(element.outerHTML);
    element.replaceWith(holder);
  });
  withoutShapeData(root);
  if (!next.shapes.length) return;
  copied = next;
  bus?.postMessage(next);
}

class ShapeSerializer extends DOMSerializer {
  serializeFragment(fragment: Fragment, options: { document?: Document } = {}, target?: HTMLElement | DocumentFragment) {
    const owner = options.document ?? document;
    if (!fragment.firstChild) return target ?? owner.createDocumentFragment();
    const plain = DOMSerializer.fromSchema(fragment.firstChild.type.schema);
    const nodes = shapesIn(fragment);
    if (!nodes.length) return plain.serializeFragment(fragment, options, target);
    const root = owner.createElement('div');
    plain.serializeFragment(fragment, options, root);
    lighten(root, nodes, plain);
    const result = target ?? owner.createDocumentFragment();
    result.append(...root.childNodes);
    return result;
  }
}

export const shapeSerializer: DOMSerializer = new ShapeSerializer({}, {});

export function copiedShapeText(slice: Slice): Slice {
  let { content, openStart, openEnd } = slice;
  let result = slice;
  while (openStart > 0 && openEnd > 0 && content.childCount === 1) {
    const node = content.firstChild!;
    const boxes = node.type.name === 'shapeGroup' && node.childCount > 1;
    [content, openStart, openEnd] = [node.content, openStart - 1, openEnd - 1];
    if (boxes && openStart > 0 && openEnd > 0) {
      const texts: PMNode[] = [];
      content.forEach((box) => box.forEach((block) => texts.push(block)));
      return new Slice(Fragment.fromArray(texts), openStart - 1, openEnd - 1);
    }
    if (isShape(node)) result = new Slice(content, openStart, openEnd);
  }
  return result;
}

export function restoreCopiedShapes(html: string): string {
  if (!html.includes(`${MARK}=`)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let lost = false;
  doc.querySelectorAll(`[${MARK}]`).forEach((element) => {
    const [token, index] = (element.getAttribute(MARK) ?? '').split(':');
    const shape = copied?.token === token ? copied.shapes[Number(index)] : undefined;
    const holder = doc.createElement('div');
    holder.innerHTML = shape ?? element.innerHTML;
    lost ||= !shape;
    const slice = element.getAttribute('data-pm-slice');
    if (slice) holder.firstElementChild?.setAttribute('data-pm-slice', slice);
    element.replaceWith(...holder.childNodes);
  });
  if (lost) doc.querySelectorAll('[data-pm-slice]').forEach((element) => element.setAttribute('data-pm-slice', (element.getAttribute('data-pm-slice') ?? '').replace(/^\d+ \d+/, '0 0')));
  return doc.body.innerHTML;
}
