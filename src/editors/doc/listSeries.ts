import { Extension } from '@tiptap/core';
import type { Node as PMNode, Slice } from '@tiptap/pm/model';
import { Fragment, Slice as PMSlice } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';

type ListAt = { pos: number; node: PMNode; parent: number; scope: number };
type SeriesState = { scope: number; next: number; id: string };

const LIST = 'orderedList';
const ITEM = 'listItem';
const OUTSIDE = -1;
const seriesKey = new PluginKey('listSeries');
const FOREIGN_META = ['y-sync$', 'history$'];

const startOf = (node: PMNode) => Number(node.attrs.start) || 1;
const seriesOf = (node: PMNode) => (node.attrs.series as string | null) ?? null;
const baseOf = (series: string) => Number(series.slice(series.lastIndexOf(':') + 1)) || 1;
const newSeries = (base: number) => `${Math.random().toString(36).slice(2, 10)}:${base}`;
const isForeign = (tr: Transaction) => {
  const root = tr.getMeta('appendedTransaction') as Transaction | undefined;
  return tr.getMeta('preventUpdate') !== undefined || FOREIGN_META.some((meta) => tr.getMeta(meta) ?? root?.getMeta(meta));
};

function orderedLists(doc: PMNode): ListAt[] {
  const lists: ListAt[] = [];
  const visit = (parent: PMNode, start: number, scope: number) => parent.forEach((node, offset) => {
    if (node.isTextblock || node.isLeaf) return;
    const pos = start + offset;
    if (node.type.name === LIST) lists.push({ pos, node, parent: start, scope });
    visit(node, pos + 1, node.type.name === ITEM ? pos : scope);
  });
  visit(doc, 0, OUTSIDE);
  return lists;
}

function listHolding(doc: PMNode, pos: number): number | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 1; depth -= 1) if ($pos.node(depth).type.name === ITEM) return $pos.node(depth - 1).type.name === LIST ? $pos.before(depth - 1) : null;
  return null;
}

function partsOf(list: ListAt, mapping: Mapping, doc: PMNode): number[] {
  const parts: number[] = [];
  list.node.forEach((_item, offset) => {
    const mapped = mapping.mapResult(list.pos + offset + 3, 1);
    const holder = mapped.deletedAcross ? null : listHolding(doc, mapped.pos);
    if (holder !== null && !parts.includes(holder)) parts.push(holder);
  });
  return parts;
}

export function continueLists(transactions: readonly Transaction[], oldState: EditorState, newState: EditorState): Transaction | null {
  const lists = orderedLists(newState.doc);
  if (!lists.length) return null;
  const mapping = new Mapping(transactions.flatMap((tr) => tr.mapping.maps));
  const byPos = new Map(lists.map((list) => [list.pos, list]));
  const series = new Map(lists.map((list) => [list.pos, seriesOf(list.node)]));
  const restarted = new Set<number>();
  const owners = new Map<number, number>();
  const divided: { parts: ListAt[]; old: ListAt }[] = [];
  for (const old of orderedLists(oldState.doc)) {
    const same = byPos.get(mapping.map(old.pos, 1));
    if (same?.node === old.node) continue;
    if (same && seriesOf(old.node) && seriesOf(same.node) === seriesOf(old.node) && startOf(same.node) !== startOf(old.node)) restarted.add(same.pos);
    const parts = partsOf(old, mapping, newState.doc);
    parts.forEach((pos) => owners.set(pos, (owners.get(pos) ?? 0) + 1));
    if (parts.length > 1) divided.push({ old, parts: parts.flatMap((pos) => byPos.get(pos) ?? []) });
  }
  for (const { old, parts } of divided) {
    for (const parent of new Set(parts.map((part) => part.parent))) {
      const siblings = parts.filter((part) => part.parent === parent && owners.get(part.pos) === 1);
      if (siblings.length < 2) continue;
      const id = seriesOf(old.node) ?? newSeries(startOf(old.node));
      siblings.forEach((part) => series.set(part.pos, id));
    }
  }
  const tr = newState.tr;
  const known = new Map<string, SeriesState>();
  const settled: ListAt[] = [];
  for (const list of lists) {
    const own = series.get(list.pos);
    if (!own) continue;
    const before = known.get(own);
    let id: string | null = before?.id ?? own;
    let start = before ? before.next : baseOf(own);
    if (restarted.has(list.pos)) {
      start = startOf(list.node);
      id = newSeries(start);
    } else if (before && before.scope !== list.scope) {
      start = baseOf(id);
      id = null;
    }
    if (id) known.set(own, { id, scope: list.scope, next: start + list.node.childCount });
    if (startOf(list.node) !== start) tr.setNodeAttribute(list.pos, 'start', start);
    if (seriesOf(list.node) !== id) tr.setNodeAttribute(list.pos, 'series', id);
    if (id) settled.push(list);
  }
  settled.reverse().forEach(({ pos }) => {
    const list = tr.doc.nodeAt(pos)!;
    const before = tr.doc.resolve(pos).nodeBefore;
    if (before?.type === list.type && seriesOf(before) === seriesOf(list) && before.attrs.listStyle === list.attrs.listStyle) tr.join(pos);
  });
  return tr.docChanged ? tr : null;
}

const detached = (fragment: Fragment): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (node.isTextblock || node.isLeaf) nodes.push(node);
    else nodes.push(seriesOf(node) ? node.type.create({ ...node.attrs, series: null }, detached(node.content), node.marks) : node.copy(detached(node.content)));
  });
  return Fragment.fromArray(nodes);
};

export const ListSeries = Extension.create({
  name: 'listSeries',
  addGlobalAttributes() {
    return [{
      types: [LIST],
      attributes: {
        series: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-series'),
          renderHTML: (attributes: Record<string, unknown>) => (attributes.series ? { 'data-series': attributes.series } : {}),
        },
      },
    }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: seriesKey,
      props: { transformPasted: (slice: Slice) => new PMSlice(detached(slice.content), slice.openStart, slice.openEnd) },
      appendTransaction(transactions, oldState, newState) {
        const changes = transactions.filter((tr) => tr.docChanged);
        if (!changes.length || changes.some(isForeign) || changes.every((tr) => tr.getMeta(seriesKey))) return null;
        return continueLists(changes, oldState, newState)?.setMeta(seriesKey, true) ?? null;
      },
    })];
  },
});
