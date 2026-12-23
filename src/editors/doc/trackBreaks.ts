import type { Fragment, Node as PMNode, NodeType } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { ReplaceAroundStep, ReplaceStep, type Step, type Transform } from '@tiptap/pm/transform';
import { readStamp, writeStamp, type BreakStamp } from './breakStamp';

export type BreakFlags = { ins: string | null; del: string | null };
export type BreakKind = 'insertion' | 'deletion';

export const BREAK_TYPES = ['paragraph', 'heading'];
export const NO_FLAGS: BreakFlags = { ins: null, del: null };

const breakAttribute = (name: string) => ({
  default: null,
  keepOnSplit: false,
  parseHTML: (el: HTMLElement) => {
    const stamp = readStamp(el.getAttribute(name));
    return stamp ? writeStamp(stamp) : null;
  },
  renderHTML: (attrs: Record<string, unknown>) => {
    const raw = attrs[name === 'data-inserted-break' ? 'insertedBreak' : 'deletedBreak'];
    const stamp = readStamp(raw);
    return stamp ? { [name]: String(raw), [`${name}-author`]: stamp.author } : {};
  },
});

export const breakAttributes = () => [{
  types: BREAK_TYPES,
  attributes: { insertedBreak: breakAttribute('data-inserted-break'), deletedBreak: breakAttribute('data-deleted-break') },
}];

export const marksBreaks = (type: NodeType) => type.isTextblock && Boolean(type.spec.attrs && 'insertedBreak' in type.spec.attrs);

export const flagsOf = (node: PMNode): BreakFlags => ({ ins: (node.attrs.insertedBreak as string | null) ?? null, del: (node.attrs.deletedBreak as string | null) ?? null });

const sameFlags = (a: BreakFlags, b: BreakFlags) => a.ins === b.ins && a.del === b.del;

export const isOwnBreak = (flags: BreakFlags | undefined, author: string) => {
  if (!flags) return true;
  const stamp = readStamp(flags.ins);
  return Boolean(stamp && stamp.author === author);
};

export const setFlags = (tr: Transform, end: number, flags: BreakFlags) => {
  const $end = tr.doc.resolve(end);
  const node = $end.parent;
  if (!marksBreaks(node.type) || $end.parentOffset !== node.content.size || sameFlags(flagsOf(node), flags)) return false;
  const pos = $end.before();
  if (flags.ins !== flagsOf(node).ins) tr.setNodeAttribute(pos, 'insertedBreak', flags.ins);
  if (flags.del !== flagsOf(node).del) tr.setNodeAttribute(pos, 'deletedBreak', flags.del);
  return true;
};

const walls = (node: PMNode) => Boolean(node.type.spec.isolating || node.type.spec.tableRole);

export const nextTextStart = (doc: PMNode, end: number): number | null => {
  const $end = doc.resolve(end);
  for (let depth = $end.depth - 1; depth >= 0; depth--) {
    const parent = $end.node(depth);
    let pos = $end.after(depth + 1);
    for (let index = $end.index(depth) + 1; index < parent.childCount; index++) {
      let node = parent.child(index);
      let start = pos;
      while (!node.isTextblock && node.childCount && !walls(node)) {
        node = node.child(0);
        start += 1;
      }
      if (node.isTextblock) return start + 1;
      if (!node.isLeaf) return null;
      pos += parent.child(index).nodeSize;
    }
    if (depth > 0 && walls(parent)) return null;
  }
  return null;
};

const removeTextblock = (tr: Transform, end: number, next: number | null) => {
  const $end = tr.doc.resolve(end);
  let depth = $end.depth;
  while (depth > 1 && $end.node(depth - 1).childCount === 1 && !walls($end.node(depth - 1))) depth -= 1;
  const $next = next === null ? null : tr.doc.resolve(next);
  if ($next && depth === $end.depth && $next.depth === depth && $next.start(depth - 1) !== $end.start(depth - 1)) {
    tr.delete($end.before(), $next.before());
    return true;
  }
  const parent = $end.node(depth - 1);
  if (parent.childCount === 1 || !parent.canReplace($end.index(depth - 1), $end.index(depth - 1) + 1)) return false;
  tr.delete($end.before(depth), $end.after(depth));
  return true;
};

export const joinBreak = (tr: Transform, end: number) => {
  const node = tr.doc.resolve(end).parent;
  const next = nextTextStart(tr.doc, end);
  if (!node.content.size && removeTextblock(tr, end, next)) return;
  if (next === null) {
    setFlags(tr, end, NO_FLAGS);
    return;
  }
  const following = tr.doc.resolve(next).parent;
  const flags = marksBreaks(following.type) ? flagsOf(following) : NO_FLAGS;
  tr.delete(end, next);
  const $merged = tr.doc.resolve(end);
  if ($merged.parent.isTextblock) setFlags(tr, $merged.end(), flags);
};

export type Closings = Map<number, BreakFlags>;

export const closingsOf = (doc: PMNode): Closings => {
  const closings: Closings = new Map();
  doc.descendants((node, pos) => {
    if (node.isTextblock && marksBreaks(node.type)) closings.set(pos + 1 + node.content.size, flagsOf(node));
    return !node.isTextblock;
  });
  return closings;
};

const openingsOf = (doc: PMNode) => {
  const openings = new Set<number>();
  doc.descendants((node, pos) => {
    if (node.isTextblock) openings.add(pos);
    return !node.isTextblock;
  });
  return openings;
};

const retypes = (step: Step): step is ReplaceAroundStep => step instanceof ReplaceAroundStep
  && step.gapFrom === step.from + 1 && step.gapTo === step.to - 1 && step.insert === 1 && step.slice.size === 2;

const mapToken = (step: Step, pos: number) => {
  if (retypes(step) && (pos === step.from || pos === step.gapTo)) return pos;
  const result = step.getMap().mapResult(pos, 1);
  return result.deletedAfter ? null : result.pos;
};

export const mapClosings = (closings: Closings, step: Step): Closings => {
  const mapped: Closings = new Map();
  closings.forEach((flags, end) => {
    const pos = mapToken(step, end);
    if (pos !== null) mapped.set(pos, flags);
  });
  return mapped;
};

const mapOpenings = (openings: Set<number>, step: Step) => {
  const mapped = new Set<number>();
  openings.forEach((start) => {
    const pos = mapToken(step, start);
    if (pos !== null) mapped.add(pos);
  });
  return mapped;
};

export type DeadBreak = { end: number; index: number; node: PMNode; flags: BreakFlags | undefined; inCell: boolean };

export const deadBreaks = (doc: PMNode, step: Step, from: number, to: number, closings: Closings): DeadBreak[] => {
  const dead: DeadBreak[] = [];
  if (retypes(step)) return dead;
  let index = 0;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + 1 + node.content.size;
    if (marksBreaks(node.type) && end >= from && end < to) {
      const $pos = doc.resolve(pos);
      let inCell = false;
      for (let depth = $pos.depth; depth > 0 && $pos.before(depth) >= from; depth--) inCell ||= Boolean($pos.node(depth).type.spec.tableRole);
      dead.push({ end, index, node, flags: closings.get(end), inCell });
    }
    index += 1;
    return false;
  });
  return dead;
};

export const insertedClosings = (doc: PMNode, from: number, to: number) => {
  const ends: { end: number; alone: boolean }[] = [];
  if (to <= from) return ends;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + 1 + node.content.size;
    if (marksBreaks(node.type) && end >= from && end < to) {
      const $pos = doc.resolve(pos);
      let depth = $pos.depth;
      while (depth > 0 && !walls($pos.node(depth)) && $pos.index(depth) === $pos.node(depth).childCount - 1) depth -= 1;
      ends.push({ end, alone: depth > 0 && walls($pos.node(depth)) && $pos.before(depth) >= from && $pos.index(depth) === $pos.node(depth).childCount - 1 });
    }
    return false;
  });
  return ends;
};

export const isTrailingFiller = (tr: Transaction, step: Step, before: PMNode) => step instanceof ReplaceStep
  && Boolean(tr.getMeta('appendedTransaction')) && step.from === step.to && step.to === before.content.size
  && step.slice.content.childCount === 1 && !step.slice.openStart && !step.slice.openEnd
  && Boolean(step.slice.content.firstChild?.isTextblock) && !step.slice.content.firstChild?.content.size;

export const isStructural = (tr: Transaction) => tr.steps.some((step, index) => {
  if (step instanceof ReplaceAroundStep) return true;
  if (!(step instanceof ReplaceStep)) return false;
  if (step.slice.openStart || step.slice.openEnd || (step.slice.content.firstChild && !step.slice.content.firstChild.isInline)) return true;
  const $from = tr.docs[index].resolve(step.from);
  return !$from.parent.inlineContent || step.to > $from.end();
});

export const restoredEnds = (content: Fragment, base: number) => {
  const ends: number[] = [];
  content.descendants((node, pos) => {
    if (node.isTextblock) ends.push(base + pos + 1 + node.content.size);
    return !node.isTextblock;
  });
  return ends;
};

export const settleClosings = (out: Transaction, doc: PMNode, closings: Closings, stamp: BreakStamp | null) => {
  let changed = false;
  const flag = stamp ? { ins: writeStamp(stamp), del: null } : null;
  const wanted: { end: number; flags: BreakFlags }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (!marksBreaks(node.type)) return false;
    const end = pos + 1 + node.content.size;
    const flags = closings.get(end) ?? flag;
    if (flags) wanted.push({ end, flags });
    return false;
  });
  for (const { end, flags } of wanted) {
    const result = out.mapping.mapResult(end, 1);
    if (!result.deletedAfter && setFlags(out, result.pos, flags)) changed = true;
  }
  return changed;
};

export const carryBreaks = (transactions: readonly Transaction[], oldState: EditorState, newState: EditorState, skip: (tr: Transaction) => boolean) => {
  if (!marksBreaks(newState.schema.nodes.paragraph) || !transactions.some((tr) => tr.docChanged && !skip(tr) && isStructural(tr))) return null;
  let closings = closingsOf(oldState.doc);
  let openings = openingsOf(oldState.doc);
  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    if (skip(tr)) {
      closings = closingsOf(tr.doc);
      openings = openingsOf(tr.doc);
      continue;
    }
    for (const step of tr.steps) {
      closings = mapClosings(closings, step);
      openings = mapOpenings(openings, step);
    }
  }
  newState.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + 1 + node.content.size;
    if (!closings.has(end) && openings.has(pos)) closings.set(end, NO_FLAGS);
    return false;
  });
  const out = newState.tr;
  if (!settleClosings(out, newState.doc, closings, null)) return null;
  if (newState.storedMarks) out.setStoredMarks(newState.storedMarks);
  return out;
};

export const collectBreaks = (doc: PMNode, ranges: { from: number; to: number }[], kind: BreakKind) => {
  const ends = new Set<number>();
  for (const range of ranges) {
    doc.nodesBetween(range.from, Math.min(range.to, doc.content.size), (node, pos) => {
      if (!node.isTextblock) return true;
      const end = pos + 1 + node.content.size;
      if (marksBreaks(node.type) && range.from <= end && range.to > end && flagsOf(node)[kind === 'insertion' ? 'ins' : 'del']) ends.add(end);
      return false;
    });
  }
  return [...ends].sort((a, b) => a - b);
};
