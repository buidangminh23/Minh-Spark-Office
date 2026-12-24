import type { JSONContent } from '@tiptap/core';
import { labelWith, listLabel, numberText } from './docxNumbering';

export type ListFrame = { style: string; from: number; ordered: number; path: number[] };

const OUTLINE_FORMATS = ['decimal', 'lower-alpha', 'lower-roman'];
const isMultilevel = (style: string) => style.startsWith('multi-');

export function listStart(list: JSONContent): number {
  const start = Math.floor(Number(list.attrs?.start ?? 1));
  return start >= 0 && Number.isFinite(start) ? start : 1;
}
export const outlineFormat = (depth: number) => OUTLINE_FORMATS[depth] ?? 'decimal';

export function listFrame(list: JSONContent, depth: number, outer: ListFrame | null): ListFrame {
  const own = String(list.attrs?.listStyle ?? '');
  const inherited = outer && isMultilevel(outer.style) && (!own || (own === 'multi-legal' && outer.style === own)) ? outer : null;
  return { style: inherited?.style ?? own, from: inherited?.from ?? depth, ordered: outer?.ordered ?? depth, path: [...(outer?.path ?? []), 0] };
}

export function frameLabel({ style, from, path }: ListFrame, depth: number): string {
  const value = path.at(-1)!;
  const label = listLabel(style);
  if (label) return labelWith(label.text, numberText(label.format, value), path.join('.'));
  if (style === 'multi-legal') return `${path.slice(from - depth - 1).join('.')}.`;
  return `${numberText(style === 'multi-outline' ? outlineFormat(depth - from) : style, value)}.`;
}

export function withListMarkers(root: JSONContent): JSONContent {
  const mark = (node: JSONContent, depth: number, outer: ListFrame | null): JSONContent => {
    if (!node.content) return node;
    if (node.type !== 'orderedList') {
      const list = node.type === 'bulletList' || node.type === 'taskList';
      return { ...node, content: node.content.map((child) => mark(child, depth + (list ? 1 : 0), list ? null : outer)) };
    }
    const frame = listFrame(node, depth, outer);
    const start = listStart(node);
    const content = node.content.map((item, index) => {
      const own = { ...frame, path: [...frame.path.slice(0, -1), start + index] };
      const label = frameLabel(own, depth);
      const marked = mark(item, depth + 1, own);
      return item.attrs?.marker !== undefined || label === `${start + index}.` ? marked : { ...marked, attrs: { ...item.attrs, marker: label } };
    });
    return { ...node, content };
  };
  return mark(root, 0, null);
}
