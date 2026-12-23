import { Node, mergeAttributes, type Editor, type NodeViewRendererProps } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { DOMOutputSpec } from '@tiptap/pm/model';
import type { NodeView } from '@tiptap/pm/view';
import { readArea, shapeOf, writeObjects, writeShape, type MemberArea, type WordShape } from '../../lib/docShapeBlocks';
import { shapeScene } from '../../lib/docShapes';
import { wrapStyle } from './extLayout';
import { CURSORS, HANDLE_LABELS, isObjectHandleEvent, trackPointer, zoomOf, type HandleDirection } from './resizeObjects';

const MIN_SIDE = 16;
const HANDLES: HandleDirection[] = ['right', 'bottom', 'bottom-right'];
const ANCHORS: Record<string, string> = { ctr: 'center', b: 'flex-end' };
const FRAME = 'data-shape-text';
export const CHART_DATA_EVENT = 'doc-chart-data';

export const wordShapeAttribute = {
  wordShape: {
    default: null,
    parseHTML: (element: HTMLElement) => element.getAttribute('data-word-shape'),
    renderHTML: (attributes: Record<string, unknown>) => (attributes.wordShape ? { 'data-word-shape': attributes.wordShape } : {}),
  },
};

const wordObjectsAttribute = {
  wordObjects: {
    default: null,
    parseHTML: (element: HTMLElement) => element.getAttribute('data-word-objects'),
    renderHTML: (attributes: Record<string, unknown>) => (attributes.wordObjects ? { 'data-word-objects': attributes.wordObjects } : {}),
  },
};

export const shapeContent = (element: HTMLElement): HTMLElement => (Array.from(element.children).find((item) => item.hasAttribute(FRAME)) as HTMLElement | undefined) ?? element;

const safeColor = (value: string) => (/^(#[0-9a-f]{6}|rgba\([\d., ]+\))$/i.test(value) ? value : '#000000');

function areaStyle(area: MemberArea, flowing = false): string {
  const size = flowing ? `position: relative; min-height: ${area.height}px` : `position: absolute; left: ${area.left}px; top: ${area.top}px; height: ${area.height}px`;
  const turn = `${area.vertical ? `; writing-mode: vertical-rl${area.upright ? '' : '; text-orientation: sideways'}` : ''}${area.angle ? `; transform: rotate(${area.angle}deg)` : ''}`;
  return `${size}; width: ${area.width}px; padding: ${area.padding.map((side) => `${side}px`).join(' ')}; box-sizing: border-box; display: flex; flex-direction: column; justify-content: ${ANCHORS[area.anchor] ?? 'flex-start'}; color: ${safeColor(area.color)}${turn}`;
}

function frameStyle(shape: WordShape, grows: boolean): string {
  const { place } = shape;
  const size = `width: ${shape.width}px; ${grows ? 'min-height' : 'height'}: ${shape.height}px`;
  if (place.wrap) return `${wrapStyle({ ...place, align: place.align ?? 'left', wrapGap: null })}; ${size}`;
  if (place.row) return `position: relative; display: inline-block; vertical-align: top; margin: 4px 0; ${size}`;
  return `position: relative; margin: 4px ${place.align === 'center' ? 'auto' : 0} 4px ${place.align === 'center' || place.align === 'right' ? 'auto' : 0}; ${size}`;
}

const growing = (shape: WordShape, areas: MemberArea[]) => shape.tree.name === 'wsp' && Boolean(areas[0]?.grows && !areas[0].angle);

const artStyle = (art: { left: number; top: number; width: number; height: number }) => `position: absolute; left: ${art.left}px; top: ${art.top}px; width: ${art.width}px; height: ${art.height}px; max-width: none; margin: 0; border-radius: 0; pointer-events: none`;

const shapeClass = (shape: WordShape) => `doc-shape${shape.place.wrap ? ` wrap-${shape.place.wrap}` : ''}`;

export function shapeSpec(node: PMNode, attributes: Record<string, unknown>, marker: string): DOMOutputSpec | null {
  const area = node.type.name === 'textBox' ? readArea(node.attrs.wordShape) : null;
  if (area) return ['div', mergeAttributes(attributes, { [marker]: 'true', class: 'doc-shape-text doc-shape-member', style: areaStyle(area) }), 0];
  const shape = shapeOf(node.attrs);
  if (!shape) return null;
  const { art, areas } = shapeScene(shape);
  const grows = growing(shape, areas);
  const body = shape.tree.name === 'wsp' && areas[0] ? areaStyle(areas[0], grows) : 'position: absolute; inset: 0';
  return ['div', mergeAttributes(attributes, { [marker]: 'true', class: shapeClass(shape), style: frameStyle(shape, grows) }),
    ['img', { src: art?.src ?? 'data:,', alt: '', style: art ? artStyle(art) : 'display: none' }],
    ['div', { [FRAME]: 'true', class: shape.tree.name === 'wsp' ? 'doc-shape-text' : 'doc-shape-members', style: body }, 0]];
}

export function resizedShape(shape: WordShape, width: number, height: number): WordShape {
  return { ...shape, width: Math.max(MIN_SIDE, Math.round(width)), height: Math.max(MIN_SIDE, Math.round(height)) };
}

export function commitShape(editor: Editor, pos: number, shape: WordShape) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const tr = editor.state.tr.setNodeAttribute(pos, 'wordShape', writeShape(shape));
  if (node.type.name === 'shapeGroup') {
    if (shapeOf(node.attrs)?.objects !== shape.objects) tr.setNodeAttribute(pos, 'wordObjects', writeObjects(shape.objects));
    const { areas } = shapeScene(shape);
    node.forEach((child, offset) => {
      const area = areas.find((item) => item.member === readArea(child.attrs.wordShape)?.member);
      if (area) tr.setNodeAttribute(pos + 1 + offset, 'wordShape', JSON.stringify(area));
    });
  }
  tr.setSelection(NodeSelection.create(tr.doc, pos));
  editor.view.dispatch(tr);
}

export const movedShape = (shape: WordShape, dx: number, dy: number): WordShape => ({
  ...shape,
  place: { ...shape.place, anchor: undefined, offsetX: Math.round(shape.place.offsetX + dx), offsetY: Math.round(shape.place.offsetY + dy) },
});

export function memberView(props: NodeViewRendererProps): NodeView {
  let { node } = props;
  const dom = document.createElement('div');
  dom.dataset.textBox = 'true';
  dom.className = 'doc-shape-text doc-shape-member';
  const render = () => {
    const area = readArea(node.attrs.wordShape);
    if (area) dom.style.cssText = areaStyle(area);
  };
  render();
  return {
    dom,
    contentDOM: dom,
    update: (next) => {
      if (next.type !== node.type || !readArea(next.attrs.wordShape)) return false;
      node = next;
      render();
      return true;
    },
  };
}

export function shapeView({ node: initial, editor, getPos }: NodeViewRendererProps): NodeView {
  let node = initial;
  const dom = document.createElement('div');
  if (node.type.name === 'textBox') dom.dataset.textBox = 'true';
  else dom.dataset.shapeGroup = 'true';
  const art = document.createElement('img');
  art.alt = '';
  art.draggable = false;
  art.contentEditable = 'false';
  const body = document.createElement('div');
  body.setAttribute(FRAME, 'true');
  dom.append(art, body);
  let drawnHeight = 0;

  const draw = (shape: WordShape, height = shape.height) => {
    const scene = shapeScene(height === shape.height ? shape : { ...shape, height });
    drawnHeight = height;
    art.style.cssText = scene.art ? artStyle(scene.art) : 'display: none';
    if (scene.art && art.src !== scene.art.src) art.src = scene.art.src;
    return scene.areas;
  };
  const render = (shape = shapeOf(node.attrs)) => {
    if (!shape) return;
    const areas = draw(shape);
    const grows = growing(shape, areas);
    dom.classList.remove('wrap-front', 'wrap-behind', 'wrap-square', 'wrap-topBottom');
    dom.classList.add(...shapeClass(shape).split(' '));
    dom.style.cssText = `${frameStyle(shape, grows)}${node.attrs.hidden ? '; display: none' : ''}`;
    body.className = shape.tree.name === 'wsp' ? 'doc-shape-text' : 'doc-shape-members';
    body.style.cssText = shape.tree.name === 'wsp' && areas[0] ? areaStyle(areas[0], grows) : 'position: absolute; inset: 0';
    dom.toggleAttribute('data-shape-grows', grows);
  };
  render();

  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    const shape = shapeOf(node.attrs);
    if (!shape || !dom.hasAttribute('data-shape-grows') || dom.dataset.resizeState === 'true') return;
    const height = Math.max(shape.height, body.offsetHeight);
    if (Math.abs(height - drawnHeight) > 0.5) draw(shape, height);
  });
  observer?.observe(body);

  const select = (pos: number) => {
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    editor.view.focus();
  };

  const onHandle = (event: MouseEvent | TouchEvent, direction: HandleDirection) => {
    const shape = shapeOf(node.attrs);
    if (!editor.isEditable || !shape) return;
    event.preventDefault();
    event.stopPropagation();
    const zoom = zoomOf(dom);
    let next = shape;
    dom.dataset.resizeState = 'true';
    trackPointer(event, CURSORS[direction], (dx, dy) => {
      next = resizedShape(shape, shape.width + (direction.includes('right') ? dx / zoom : 0), shape.height + (direction.includes('bottom') ? dy / zoom : 0));
      render(next);
    }, (moved) => {
      dom.dataset.resizeState = 'false';
      const pos = getPos();
      if (pos === undefined) return;
      if (moved) commitShape(editor, pos, next);
      else select(pos);
    });
  };
  for (const direction of HANDLES) {
    const handle = document.createElement('div');
    handle.className = 'doc-object-handle';
    handle.dataset.objectHandle = direction;
    handle.contentEditable = 'false';
    handle.title = HANDLE_LABELS[direction];
    handle.setAttribute('aria-hidden', 'true');
    handle.addEventListener('mousedown', (event) => onHandle(event, direction));
    handle.addEventListener('touchstart', (event) => onHandle(event, direction), { passive: false });
    dom.append(handle);
  }

  const inText = (target: EventTarget | null) => target instanceof HTMLElement && Boolean(target.closest('.doc-shape-text > *')) && body.contains(target);

  const onFrame = (event: MouseEvent) => {
    const pos = getPos();
    const shape = shapeOf(node.attrs);
    if (event.button !== 0 || !editor.isEditable || pos === undefined || !shape || inText(event.target) || isObjectHandleEvent(event)) return;
    event.preventDefault();
    event.stopPropagation();
    select(pos);
    if (!shape.place.wrap) return;
    const zoom = zoomOf(dom);
    let shift = [0, 0];
    trackPointer(event, 'move', (dx, dy) => {
      shift = [dx / zoom, dy / zoom];
      dom.style.translate = `${shift[0]}px ${shift[1]}px`;
    }, (moved) => {
      dom.style.translate = '';
      const current = getPos();
      if (moved && current !== undefined) commitShape(editor, current, movedShape(shape, shift[0], shift[1]));
    });
  };
  const chartAt = (event: MouseEvent): string | undefined => {
    const shape = shapeOf(node.attrs);
    if (!shape?.objects || !editor.isEditable) return undefined;
    const [box, zoom] = [dom.getBoundingClientRect(), zoomOf(dom)];
    const [x, y] = [(event.clientX - box.left) / zoom, (event.clientY - box.top) / zoom];
    return shapeScene(shape).charts.findLast((area) => x >= area.left && x <= area.left + area.width && y >= area.top && y <= area.top + area.height)?.key;
  };
  const onEnter = (event: MouseEvent) => {
    const pos = getPos();
    if (pos === undefined || inText(event.target) || isObjectHandleEvent(event)) return;
    event.preventDefault();
    const chart = chartAt(event);
    if (chart) dom.dispatchEvent(new CustomEvent(CHART_DATA_EVENT, { bubbles: true, detail: { pos, key: chart } }));
    if (chart || !node.childCount) return;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos + 1))));
    editor.view.focus();
  };
  dom.addEventListener('mousedown', onFrame);
  dom.addEventListener('dblclick', onEnter);
  dom.addEventListener('contextmenu', (event) => {
    const pos = getPos();
    if (pos !== undefined && editor.isEditable && !inText(event.target)) select(pos);
  });

  return {
    dom,
    contentDOM: body,
    update: (next) => {
      if (next.type !== node.type || !shapeOf(next.attrs)) return false;
      const changed = next.attrs.wordShape !== node.attrs.wordShape || next.attrs.wordObjects !== node.attrs.wordObjects || next.attrs.hidden !== node.attrs.hidden;
      node = next;
      if (changed) render();
      return true;
    },
    stopEvent: (event) => isObjectHandleEvent(event) || (event.type === 'mousedown' && !inText(event.target)),
    ignoreMutation: (mutation) => mutation.type !== 'selection' && (!body.contains(mutation.target) || (mutation.type === 'attributes' && mutation.target === body)),
    destroy: () => observer?.disconnect(),
  };
}

export const ShapeGroup = Node.create({
  name: 'shapeGroup',
  group: 'block',
  content: 'textBox*',
  defining: true,
  isolating: true,
  addAttributes() {
    return { ...wordShapeAttribute, ...wordObjectsAttribute };
  },
  parseHTML() {
    return [{ tag: 'div[data-shape-group]', contentElement: (element) => shapeContent(element as HTMLElement) }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return shapeSpec(node, HTMLAttributes, 'data-shape-group') ?? ['div', mergeAttributes(HTMLAttributes, { 'data-shape-group': 'true' }), 0];
  },
  addNodeView() {
    return shapeView;
  },
});
