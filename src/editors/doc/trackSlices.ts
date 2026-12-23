import { Fragment, type Slice, type Mark as PMMark, type Node as PMNode } from '@tiptap/pm/model';
import type { BreakFlags } from './trackBreaks';

export const WHOLE_BLOCK = 'block:';

const isOwnInsertion = (node: PMNode, author: string) => node.marks.some((mark) => mark.type.name === 'insertion' && mark.attrs.author === author);

export const markDeletedFragment = (fragment: Fragment, deletionMark: PMMark, author: string): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (!node.isInline) {
      nodes.push(node.copy(markDeletedFragment(node.content, deletionMark, author)));
      return;
    }
    if (isOwnInsertion(node, author)) return;
    nodes.push(node.mark(deletionMark.addToSet(node.marks.filter((m: PMMark) => m.type.name !== 'insertion' && m.type.name !== 'deletion'))));
  });
  return Fragment.fromArray(nodes);
};

export const hasInline = (fragment: Fragment) => {
  let found = false;
  fragment.descendants((node) => {
    if (node.isInline) found = true;
    return !found;
  });
  return found;
};

const withScope = (node: PMNode, scope: string) => {
  const mark = node.marks.find((item) => item.type.name === 'deletion');
  return mark ? node.mark(mark.type.create({ ...mark.attrs, scope }).addToSet(node.marks)) : node;
};

const scopeTextblocks = (fragment: Fragment, scopeOf: (index: number, first: boolean, last: boolean, depth: number) => string, depth = 0, counter = { value: 0 }): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (!node.isTextblock) {
      nodes.push(node.isLeaf ? node : node.copy(scopeTextblocks(node.content, scopeOf, depth + 1, counter)));
      return;
    }
    const index = counter.value++;
    const inline: PMNode[] = [];
    node.forEach((child, _offset, i) => {
      const scope = scopeOf(index, i === 0, i === node.childCount - 1, depth);
      inline.push(scope ? withScope(child, scope) : child);
    });
    nodes.push(node.copy(Fragment.fromArray(inline)));
  });
  return Fragment.fromArray(nodes);
};

export const flagTextblocks = (fragment: Fragment, flags: Map<number, BreakFlags>, counter = { value: 0 }): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (node.isTextblock) {
      const flag = flags.get(counter.value++);
      nodes.push(flag ? node.type.create({ ...node.attrs, insertedBreak: flag.ins, deletedBreak: flag.del }, node.content, node.marks) : node);
    } else nodes.push(node.isLeaf ? node : node.copy(flagTextblocks(node.content, flags, counter)));
  });
  return Fragment.fromArray(nodes);
};

const hasDeletedBreak = (node: PMNode) => {
  let found = Boolean(node.attrs.deletedBreak);
  node.descendants((inner) => { found ||= Boolean(inner.attrs.deletedBreak); });
  return found;
};

export const scopeDeletedSlice = (content: Fragment, closed: boolean, covered: Set<number> = new Set()): Fragment => {
  if (closed) {
    const kept: PMNode[] = [];
    content.forEach((node) => { if (hasInline(Fragment.from(node)) || hasDeletedBreak(node)) kept.push(node); });
    return scopeTextblocks(Fragment.fromArray(kept), (_index, _first, _last, depth) => `${WHOLE_BLOCK}${depth}`);
  }
  const filled: boolean[] = [];
  content.descendants((node) => {
    if (node.isTextblock) filled.push(node.childCount > 0);
    return !node.isTextblock;
  });
  const firstFilled = filled.indexOf(true);
  const lastFilled = filled.lastIndexOf(true);
  return scopeTextblocks(content, (index, first, last) => {
    const before = first && index > 0 && !covered.has(index - 1) ? (index > firstFilled ? 'b' : 'B') : '';
    const after = last && index < filled.length - 1 && !covered.has(index) ? (index < lastFilled ? 'a' : 'A') : '';
    return before + after;
  });
};

export const isBlank = (content: Fragment) => {
  let blank = content.childCount > 0;
  content.forEach((node) => { if (!node.isTextblock || node.childCount) blank = false; });
  return blank;
};

export const isEmptyChain = (content: Fragment): boolean => content.childCount === 1 && !content.firstChild!.isLeaf
  && (content.firstChild!.childCount === 0 || isEmptyChain(content.firstChild!.content));

const wrapperDepth = (node: PMNode): number => {
  if (node.isTextblock || node.isLeaf || node.childCount > 1) return -1;
  if (!node.childCount) return 1;
  const inner = wrapperDepth(node.child(0));
  return inner < 0 ? -1 : inner + 1;
};

export const isWrapperBridge = (slice: Slice) => slice.content.childCount === 2
  && wrapperDepth(slice.content.child(0)) === slice.openStart && wrapperDepth(slice.content.child(1)) === slice.openEnd;

export const isCellSlice = (content: Fragment) => ['cell', 'header_cell'].includes(String(content.firstChild?.type.spec.tableRole));
